// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable disable

using System;
using System.Buffers;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Toolkit.HighPerformance;
using osu.Framework.Extensions;
using osu.Framework.IO.Stores;
using SharpCompress.Archives;
using SharpCompress.Archives.Zip;
using SharpCompress.Common;
using SharpCompress.Crypto;
using SharpCompress.Readers;
using SixLabors.ImageSharp.Memory;
using NativeZipArchive = System.IO.Compression.ZipArchive;
using NativeZipEntry = System.IO.Compression.ZipArchiveEntry;

namespace osu.Game.IO.Archives
{
    public sealed class ZipArchiveReader : ArchiveReader
    {
        /// <summary>
        /// Archives created by osu!stable still write out as Shift-JIS.
        /// We want to force this fallback rather than leave it up to the library/system.
        /// In the future we may want to change exports to set the zip UTF-8 flag and use that instead.
        /// </summary>
        public static readonly ArchiveEncoding DEFAULT_ENCODING;

        private readonly Stream archiveStream;
        private readonly IWritableArchive archive;
        private readonly bool useNativeDecompression;
        private NativeZipArchive nativeArchive;
        private bool nativeArchiveUnavailable;

        public static bool BrowserNativeZipFixture { get; set; }

        internal bool HasNativeArchive => nativeArchive != null;

        /// <summary>
        /// Specifies the maximum permitted size of files (in bytes) in the archive.
        /// If a ZIP archive specifies a file entry which exceeds this size,
        /// attempting to access this file via <see cref="GetStream"/> will fail with <see cref="InsufficientMemoryException"/>.
        /// </summary>
        public long MaximumEntrySize { get; set; } = 100 * 1024 * 1024; // bytes

        static ZipArchiveReader()
        {
            // Required to support rare code pages.
            Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);

            DEFAULT_ENCODING = new ArchiveEncoding
            {
                Default = Encoding.GetEncoding(932),
                Password = Encoding.GetEncoding(932),
            };
        }

        public ZipArchiveReader(Stream archiveStream, string name = null)
            : this(archiveStream, name, OperatingSystem.IsBrowser() && BrowserNativeZipFixture)
        {
        }

        internal ZipArchiveReader(Stream archiveStream, string name, bool useNativeDecompression)
            : base(name)
        {
            this.archiveStream = archiveStream;
            this.useNativeDecompression = useNativeDecompression && archiveStream.CanSeek;

            archive = ZipArchive.OpenArchive(archiveStream, new ReaderOptions
            {
                ArchiveEncoding = DEFAULT_ENCODING
            });
        }

        public override Stream GetStream(string name)
        {
            IArchiveEntry entry = archive.Entries.SingleOrDefault(e => e.Key == name);
            if (entry == null)
                return null;

            if (useNativeDecompression && entry.Size > MaximumEntrySize)
                throw new InsufficientMemoryException($@"Size of file ""{name}"" exceeds allowable limit of {MaximumEntrySize} bytes");

            NativeZipEntry nativeEntry = getNativeEntry(entry);
            if (nativeEntry != null)
                return readNativeEntry(nativeEntry, entry);

            using (Stream s = entry.OpenEntryStream())
            {
                if (entry.Size > MaximumEntrySize)
                    throw new InsufficientMemoryException($@"Size of file ""{name}"" exceeds allowable limit of {MaximumEntrySize} bytes");

                if (entry.Size > 0)
                {
                    var owner = MemoryAllocator.Default.Allocate<byte>((int)entry.Size);
                    s.ReadExactly(owner.Memory.Span);
                    return new MemoryOwnerMemoryStream(owner);
                }

                // due to a sharpcompress bug (https://github.com/adamhathcock/sharpcompress/issues/88),
                // in rare instances the `ZipArchiveEntry` will not contain a correct `Size` but instead report 0.
                // this would lead to the block above reading nothing, and the game basically seeing an archive full of empty files.
                // since the bug is years old now, and this is a rather rare situation anyways (reported once in years),
                // work around this locally by falling back to reading as many bytes as possible and using a standard non-pooled memory stream.
                return new MemoryStream(s.ReadAllRemainingBytesToArray());
            }
        }

        public override void Dispose()
        {
            nativeArchive?.Dispose();
            archive.Dispose();
            archiveStream.Dispose();
        }

        public override IEnumerable<string> Filenames => archive.Entries.Where(e => !e.IsDirectory).Select(e => e.Key).ExcludeSystemFileNames();

        private NativeZipEntry getNativeEntry(IArchiveEntry entry)
        {
            // SharpCompress remains authoritative for names and metadata. Keep its stream
            // path for encryption, split archives, uncommon codecs and unknown lengths.
            if (!useNativeDecompression || nativeArchiveUnavailable || entry.IsEncrypted || entry.IsSplitAfter ||
                entry.Size <= 0 || entry.Crc < 0 || entry.Crc > uint.MaxValue ||
                (entry.CompressionType != CompressionType.None && entry.CompressionType != CompressionType.Deflate))
                return null;

            try
            {
                nativeArchive ??= new NativeZipArchive(archiveStream, System.IO.Compression.ZipArchiveMode.Read, true, DEFAULT_ENCODING.Default);
                NativeZipEntry candidate = nativeArchive.GetEntry(entry.Key);
                return candidate?.Length == entry.Size ? candidate : null;
            }
            catch (Exception ex) when (ex is NotSupportedException || ex is InvalidDataException)
            {
                nativeArchive?.Dispose();
                nativeArchive = null;
                nativeArchiveUnavailable = true;
                return null;
            }
        }

        private static Stream readNativeEntry(NativeZipEntry entry, IArchiveEntry metadata)
        {
            using Stream source = entry.Open();
            var owner = MemoryAllocator.Default.Allocate<byte>((int)metadata.Size);
            try
            {
                source.ReadExactly(owner.Memory.Span);
                if (computeChecksum(owner.Memory.Span) != (uint)metadata.Crc)
                    throw new InvalidDataException($@"CRC mismatch for ZIP entry ""{metadata.Key}"".");

                return new MemoryOwnerMemoryStream(owner);
            }
            catch
            {
                owner.Dispose();
                throw;
            }
        }

        private static unsafe uint computeChecksum(ReadOnlySpan<byte> bytes)
        {
            if (!OperatingSystem.IsBrowser())
                return Crc32Stream.Compute(bytes.ToArray());

            // This is the runtime's already-linked zlib checksum, also used by DeflateStream.
            fixed (byte* data = bytes)
                return crc32(0, data, bytes.Length);
        }

        [DllImport("libSystem.IO.Compression.Native", EntryPoint = "CompressionNative_Crc32")]
        private static extern unsafe uint crc32(uint initial, byte* data, int length);

        private class MemoryOwnerMemoryStream : Stream
        {
            private readonly IMemoryOwner<byte> owner;
            private readonly Stream stream;

            public MemoryOwnerMemoryStream(IMemoryOwner<byte> owner)
            {
                this.owner = owner;

                stream = owner.Memory.AsStream();
            }

            protected override void Dispose(bool disposing)
            {
                owner?.Dispose();
                base.Dispose(disposing);
            }

            public override void Flush() => stream.Flush();

            public override int Read(byte[] buffer, int offset, int count) => stream.Read(buffer, offset, count);

            public override long Seek(long offset, SeekOrigin origin) => stream.Seek(offset, origin);

            public override void SetLength(long value) => stream.SetLength(value);

            public override void Write(byte[] buffer, int offset, int count) => stream.Write(buffer, offset, count);

            public override bool CanRead => stream.CanRead;

            public override bool CanSeek => stream.CanSeek;

            public override bool CanWrite => stream.CanWrite;

            public override long Length => stream.Length;

            public override long Position
            {
                get => stream.Position;
                set => stream.Position = value;
            }
        }
    }
}
