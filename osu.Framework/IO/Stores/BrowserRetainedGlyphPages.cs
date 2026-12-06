// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#nullable enable

using System;
using System.Diagnostics;
using System.Threading;
using osu.Framework.Graphics.Textures;

namespace osu.Framework.IO.Stores
{
    internal sealed class BrowserRetainedGlyphPages : IDisposable
    {
        private const int lifetime_ms = 120_000;
        private readonly Slot[] slots = { new Slot(5), new Slot(7) };
        private readonly bool trace;
        private Timer? timer;
        private bool disposed;

        // The caller must hold this lock for GetPageImage AND use of its returned pixel span.
        // Disposal and expiry acquire the same lock, even on a threaded browser runtime.
        public object Gate { get; } = new object();

        public BrowserRetainedGlyphPages(bool trace) => this.trace = trace;

        private Slot getSlot(int page) => page switch
        {
            5 => slots[0],
            7 => slots[1],
            _ => throw new ArgumentOutOfRangeException(nameof(page))
        };

        public TextureUpload? TryGet(int page, string? owner, int phase)
        {
            Debug.Assert(Monitor.IsEntered(Gate));
            var slot = getSlot(page);
            if (slot.Image != null && remaining(slot) <= 0)
                expire(slot, "expire");
            if (trace && slot.Image != null && slot.LastLoggedPhase != phase)
            {
                slot.LastLoggedPhase = phase;
                Report(page, "reuse", owner ?? "-", Stopwatch.GetElapsedTime(slot.LoadedAt).TotalMilliseconds);
            }
            return slot.Image;
        }

        public bool TryAdd(int page, TextureUpload image, string? owner, double decodeMs)
        {
            Debug.Assert(Monitor.IsEntered(Gate));
            if (disposed || getSlot(page).Image != null)
                throw new InvalidOperationException("The retained page slot is not available.");

            var slot = getSlot(page);
            // Allocate/arm infrastructure before taking ownership so caller can fall back if it fails.
            try
            {
                timer ??= new Timer(_ => sweep(), null, Timeout.Infinite, Timeout.Infinite);
                slot.LoadedAt = Stopwatch.GetTimestamp();
                slot.LastLoggedPhase = -1;
                slot.Image = image;
                schedule();
            }
            catch (NotSupportedException)
            {
                slot.Image = null;
                return false;
            }
            if (trace)
                Report(page, "admit", owner ?? "-", decodeMs);
            return true;
        }

        private void sweep()
        {
            lock (Gate)
            {
                if (disposed) return;
                foreach (var slot in slots)
                {
                    if (slot.Image != null && remaining(slot) <= 0)
                        expire(slot, "expire");
                }
                schedule();
            }
        }

        private void schedule()
        {
            double left = double.PositiveInfinity;
            foreach (var slot in slots)
            {
                if (slot.Image != null)
                    left = Math.Min(left, remaining(slot));
            }

            timer?.Change(double.IsPositiveInfinity(left) ? Timeout.Infinite : Math.Max(1, (int)Math.Ceiling(left)), Timeout.Infinite);
        }

        private static double remaining(Slot slot) => lifetime_ms - Stopwatch.GetElapsedTime(slot.LoadedAt).TotalMilliseconds;

        private void expire(Slot slot, string path)
        {
            var image = slot.Image;
            slot.Image = null;
            if (image == null) return;
            image.Dispose();
            if (trace)
                Report(slot.Page, path, "-", Stopwatch.GetElapsedTime(slot.LoadedAt).TotalMilliseconds);
        }

        public void Dispose()
        {
            lock (Gate)
            {
                if (disposed) return;
                disposed = true;
                timer?.Dispose();
                foreach (var slot in slots)
                    expire(slot, "dispose");
            }
        }

        public static void Report(int page, string path, string owner, double ms)
            => Console.WriteLine(FormattableString.Invariant($"Song Select retained page: page={page} event={path} owner={owner} ms={ms:F2}"));

        private sealed class Slot
        {
            public readonly int Page;
            public TextureUpload? Image;
            public long LoadedAt;
            public int LastLoggedPhase;

            public Slot(int page) => Page = page;
        }
    }
}
