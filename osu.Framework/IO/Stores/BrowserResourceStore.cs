// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace osu.Framework.IO.Stores
{
    /// <summary>In-memory assets staged by the browser before synchronous game loading.</summary>
    public sealed class BrowserResourceStore : IResourceStore<byte[]>
    {
        private readonly Dictionary<string, byte[]> files = new Dictionary<string, byte[]>(StringComparer.Ordinal);

        public void Add(string name, ReadOnlySpan<byte> bytes)
        {
            ArgumentException.ThrowIfNullOrEmpty(name);
            files.Add(name, bytes.ToArray());
        }

        public byte[]? Get(string name) => files.TryGetValue(name, out byte[]? bytes) ? (byte[])bytes.Clone() : null;

        public Stream? GetStream(string name) => files.TryGetValue(name, out byte[]? bytes) ? new MemoryStream(bytes, writable: false) : null;

        public Task<byte[]?> GetAsync(string name, CancellationToken cancellationToken = default) =>
            cancellationToken.IsCancellationRequested ? Task.FromCanceled<byte[]?>(cancellationToken) : Task.FromResult(Get(name));

        public IEnumerable<string> GetAvailableResources() => files.Keys;

        public void Dispose() => files.Clear();
    }
}