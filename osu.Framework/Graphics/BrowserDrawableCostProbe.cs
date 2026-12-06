// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;

namespace osu.Framework.Graphics
{
    /// <summary>Fixture profiling for the browser's real Argon particle path. Not production telemetry.</summary>
    public static class BrowserDrawableCostProbe
    {
        private const string ring_tag = "__browser_fixture_argon_explosion_ring";
        private const string leaf_tag = "__browser_fixture_argon_explosion_leaf";
        private const int max_frames = 4096;

        // Per-role slots: update visits/ticks, ApplyState calls/ticks, draw visits/ticks.
        private static readonly long[] totals = new long[12];
        private const int row_width = 13;
        private static HashSet<Drawable>? rings;
        private static long[]? samples;
        private static int frameCount;

        public static bool Enabled { get; set; }
        public static bool Capturing { get; private set; }

        public static void MarkExplosionRing(Drawable ring, Drawable? leaf)
        {
            if (!Enabled)
                return;

            // Reuse the diagnostic name field rather than adding state or subclasses to every drawable.
            ring.Name = ring_tag;
            if (leaf != null)
                leaf.Name = leaf_tag;
        }

        public static void SetCapture(bool capturing)
        {
            Capturing = capturing && Enabled;
            if (Capturing)
            {
                samples ??= new long[max_frames * row_width];
                rings ??= new HashSet<Drawable>(256, ReferenceEqualityComparer.Instance);
                frameCount = 0;
            }
        }

        public static void BeginFrame()
        {
            Array.Clear(totals);
            rings!.Clear();
        }

        public static void EndFrame()
        {
            if (frameCount >= max_frames)
                return;

            int offset = frameCount++ * row_width;
            totals.CopyTo(samples!, offset);
            samples![offset + totals.Length] = rings!.Count;
        }

        internal static int Role(IDrawable source)
        {
            if (source is Drawable drawable)
            {
                if (ReferenceEquals(drawable.Name, ring_tag))
                    return 1;
                if (ReferenceEquals(drawable.Name, leaf_tag))
                    return 2;
            }

            return 0;
        }

        internal static long StartUpdate(Drawable source, int role)
        {
            if (role == 1)
                rings!.Add(source);

            return Stopwatch.GetTimestamp();
        }

        internal static void Record(int role, int phase, long start)
        {
            long elapsed = Stopwatch.GetTimestamp() - start;
            int index = (role - 1) * 6 + phase * 2;
            totals[index]++;
            totals[index + 1] += elapsed;
        }

        public static string Read()
        {
            var result = new StringBuilder().Append(Stopwatch.Frequency);
            for (int frame = 0; frame < frameCount; frame++)
            {
                result.Append(';');
                for (int i = 0; i < row_width; i++)
                {
                    if (i > 0)
                        result.Append(',');
                    result.Append(samples![frame * row_width + i]);
                }
            }

            return result.ToString();
        }
    }
}
