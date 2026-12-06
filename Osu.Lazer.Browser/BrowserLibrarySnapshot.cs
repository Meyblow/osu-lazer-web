using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text.RegularExpressions;

// Checkpoints never read the desktop osu! directory. They only contain the
// native Realm snapshot and content-addressed assets in the WASM filesystem.
internal static class BrowserLibrarySnapshot
{
    internal const string DatabaseSnapshot = "client.realm.wasm-snapshot";
    private const string game_config = "game.ini";
    private const int maxSize = 96 * 1024 * 1024;
    private const int maxEntries = 20000;
    private const int maxEncodedLength = (maxSize + 2) / 3 * 4 + 8 * 1024 * 1024;
    private static readonly Regex assetPath = new(@"\Afiles/[0-9a-f]/[0-9a-f]{2}/[0-9a-f]{64}\z", RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    internal sealed class CaptureTimings
    {
        internal double ConfigMs, RealmCopyMs, ZipMs, ZipAssetsMs, ZipFinalizeMs, Base64Ms;
        internal long ZipBytes;
        internal int Entries;
    }

    internal static string Capture(string root, Action<string> writeDatabase, CaptureTimings? timings = null, Func<byte[], int, bool>? tryBrowserEncode = null, bool verifyBrowserEncode = false)
    {
        string temporary = Path.Combine(Path.GetTempPath(), $"lazer-{Guid.NewGuid():N}.wasm-snapshot");
        try
        {
            long phaseStart = timings == null ? 0 : Stopwatch.GetTimestamp();
            writeDatabase(temporary);
            if (timings != null)
            {
                timings.RealmCopyMs = Stopwatch.GetElapsedTime(phaseStart).TotalMilliseconds;
                phaseStart = Stopwatch.GetTimestamp();
            }
            if (new FileInfo(temporary).Length is < 24 or > 64 * 1024 * 1024)
                throw new InvalidDataException("Realm snapshot is too large for this browser build.");
            using var output = new MemoryStream();
            long finalizeStart = 0;
            using (var zip = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
            {
                long bytes = 0;
                int count = 0;
                add(DatabaseSnapshot, temporary);
                string config = Path.Combine(root, game_config);
                if (File.Exists(config) && new FileInfo(config).Length <= 1024 * 1024)
                    add(game_config, config);
                long assetsStart = timings == null ? 0 : Stopwatch.GetTimestamp();
                string files = Path.Combine(root, "files");
                if (Directory.Exists(files))
                {
                    foreach (string file in Directory.EnumerateFiles(files, "*", SearchOption.AllDirectories))
                    {
                        string relative = Path.GetRelativePath(root, file).Replace('\\', '/');
                        if (isAsset(relative))
                            add(relative, file);
                    }
                }

                if (timings != null)
                {
                    timings.ZipAssetsMs = Stopwatch.GetElapsedTime(assetsStart).TotalMilliseconds;
                    timings.Entries = count;
                    finalizeStart = Stopwatch.GetTimestamp();
                }

                void add(string relative, string file)
                {
                    bytes += new FileInfo(file).Length;
                    if (++count > maxEntries || bytes > maxSize)
                        throw new InvalidDataException("The browser library is too large to checkpoint.");
                    using var input = File.OpenRead(file);
                    using var entry = zip.CreateEntry(relative, CompressionLevel.Fastest).Open();
                    input.CopyTo(entry);
                }
            }

            if (timings != null)
            {
                timings.ZipFinalizeMs = Stopwatch.GetElapsedTime(finalizeStart).TotalMilliseconds;
                timings.ZipMs = Stopwatch.GetElapsedTime(phaseStart).TotalMilliseconds;
                timings.ZipBytes = output.Length;
            }

            byte[] buffer = output.GetBuffer();
            int length = (int)output.Length;
            bool browserEncoded = tryBrowserEncode != null && length is > 0 and <= maxEncodedLength / 4 * 3
                                  && tryBrowserEncode(buffer, length);
            if (browserEncoded && !verifyBrowserEncode)
                return string.Empty; // Only the fixture wrapper consumes this sentinel.

            phaseStart = timings == null ? 0 : Stopwatch.GetTimestamp();
            string encoded = Convert.ToBase64String(buffer, 0, length);
            if (timings != null)
                timings.Base64Ms = Stopwatch.GetElapsedTime(phaseStart).TotalMilliseconds;
            return encoded;
        }
        finally
        {
            if (File.Exists(temporary))
                File.Delete(temporary);
        }
    }

    internal sealed class RestoreTimings
    {
        internal double DecodeMs, OpenAndValidateMs, ExtractMs, DatabaseEntryMs;
        internal long ZipBytes, ExpandedBytes;
        internal int Entries;
    }

    internal static void Restore(string root, string? encoded, RestoreTimings? timings = null)
    {
        if (string.IsNullOrEmpty(encoded))
            return;
        if (encoded.Length > maxEncodedLength)
            throw new InvalidDataException("The browser library checkpoint is too large.");

        long phase = timings == null ? 0 : Stopwatch.GetTimestamp();
        byte[] bytes = Convert.FromBase64String(encoded);
        if (timings != null)
            timings.DecodeMs = Stopwatch.GetElapsedTime(phase).TotalMilliseconds;
        restoreZipBytes(root, bytes, timings);
    }

    internal static void RestoreZipBytes(string root, byte[] bytes, RestoreTimings? timings)
    {
        if (bytes.Length == 0 || bytes.Length > maxEncodedLength / 4 * 3)
            throw new InvalidDataException("Invalid browser library checkpoint byte length.");

        restoreZipBytes(root, bytes, timings);
    }

    private static void restoreZipBytes(string root, byte[] bytes, RestoreTimings? timings)
    {
        long phase = timings == null ? 0 : Stopwatch.GetTimestamp();
        if (timings != null)
            timings.ZipBytes = bytes.Length;

        using var buffer = new MemoryStream(bytes, writable: false);
        using var zip = new ZipArchive(buffer, ZipArchiveMode.Read);
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        if (zip.Entries.Count is 0 or > maxEntries)
            throw new InvalidDataException("Invalid browser library checkpoint.");
        foreach (ZipArchiveEntry entry in zip.Entries)
        {
            string path = entry.FullName;
            if ((path != DatabaseSnapshot && path != game_config && !isAsset(path)) || !paths.Add(path) ||
                entry.Length < 0 || entry.Length > maxSize - total)
                throw new InvalidDataException("Invalid file in browser library checkpoint.");
            total += entry.Length;
        }

        if (!paths.Contains(DatabaseSnapshot))
            throw new InvalidDataException("Browser library checkpoint does not contain a database.");

        if (timings != null)
        {
            timings.OpenAndValidateMs = Stopwatch.GetElapsedTime(phase).TotalMilliseconds;
            timings.ExpandedBytes = total;
            timings.Entries = zip.Entries.Count;
            phase = Stopwatch.GetTimestamp();
        }

        foreach (ZipArchiveEntry entry in zip.Entries.OrderBy(e => e.FullName == DatabaseSnapshot))
        {
            long databaseEntry = timings != null && entry.FullName == DatabaseSnapshot ? Stopwatch.GetTimestamp() : 0;
            string destination = Path.Combine(root, entry.FullName);
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            using var input = entry.Open();
            using var output = File.Open(destination, FileMode.CreateNew);
            byte[] copyBuffer = new byte[32768];
            long remaining = entry.Length;
            while (remaining > 0)
            {
                int read = input.Read(copyBuffer, 0, (int)Math.Min(remaining, copyBuffer.Length));
                if (read == 0)
                    throw new InvalidDataException("Incomplete browser checkpoint entry.");
                output.Write(copyBuffer, 0, read);
                remaining -= read;
            }
            if (input.ReadByte() != -1)
                throw new InvalidDataException("Browser checkpoint entry grew during decode.");
            if (timings != null && entry.FullName == DatabaseSnapshot)
                timings.DatabaseEntryMs = Stopwatch.GetElapsedTime(databaseEntry).TotalMilliseconds;
        }

        if (timings != null)
            timings.ExtractMs = Stopwatch.GetElapsedTime(phase).TotalMilliseconds;
    }

    private static bool isAsset(string path)
    {
        if (!assetPath.IsMatch(path))
            return false;
        string hash = path.Substring(path.LastIndexOf('/') + 1);
        return path[6] == hash[0] && path.AsSpan(8, 2).SequenceEqual(hash.AsSpan(0, 2));
    }
}
