// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace osu.Framework.Graphics.Rendering.Browser
{
    // Single-threaded browser fixture only. No timing, buffer, or logging when disabled.
    public static class BrowserMaskCostProbe
    {
        private const int max_frames = 1200;
        private const int fields = 17;
        private const int sample_mask = 15;
        private static long[,]? rows;
        private static long[] row = null!;
        private static int frameIndex;
        private static long generation;
        private static long previousGeneration;
        private static bool enabled;

        public static bool Capturing => enabled;
        public static bool Active { get; private set; }

        public static void SetCapture(bool capture)
        {
            enabled = OperatingSystem.IsBrowser() && capture;
            Active = false;
            if (!enabled)
                return;
            rows = new long[max_frames, fields];
            row = new long[fields];
            frameIndex = 0;
        }

        public static void BeginFrame()
        {
            Active = enabled && frameIndex < max_frames;
            if (!Active)
                return;
            Array.Clear(row);
            previousGeneration = -1;
        }

        public static void EndFrame()
        {
            if (!Active)
                return;
            Active = false;
            if (row[0] == 0 || rows == null)
                return;
            for (int i = 0; i < fields; i++)
                rows[frameIndex, i] = row[i];
            frameIndex++;
        }

        internal static void Invalidate() => generation++;

        internal static long StartCopy() => ((row[0] + frameIndex) & sample_mask) == 0 ? Stopwatch.GetTimestamp() : 0;

        internal static void EndCopy(int layers, long start)
        {
            long ticks = start == 0 ? 0 : Stopwatch.GetTimestamp() - start;
            row[0]++;
            row[1] += layers;
            row[layers == 0 ? 3 : layers == 1 ? 4 : 5]++;
            bool reusable = generation == previousGeneration;
            if (reusable)
                row[2]++;
            if (start != 0)
            {
                row[6]++;
                row[7] += ticks;
                if (reusable && layers != 0)
                    row[8] += ticks;
            }
            previousGeneration = generation;
        }

        public static long StartSubmit() => ((row[9] + frameIndex) & sample_mask) == 0 ? Stopwatch.GetTimestamp() : 0;

        public static void EndSubmit(bool masksChanged, int encodedLayers, long start, long compared, long encoded, long submitted)
        {
            row[9]++;
            if (!masksChanged)
                row[10]++;
            row[11] += encodedLayers;
            if (start == 0)
                return;
            row[12]++;
            row[13] += compared - start;
            row[14] += encoded - compared;
            row[15] += submitted - encoded;
            if (!masksChanged)
                row[16] += compared - start;
        }

        public static string Read()
        {
            if (rows == null || frameIndex == 0)
                return string.Empty;
            var result = new StringBuilder().Append(Stopwatch.Frequency.ToString(CultureInfo.InvariantCulture));
            for (int frame = 0; frame < frameIndex; frame++)
            {
                result.Append(';');
                for (int field = 0; field < fields; field++)
                {
                    if (field != 0)
                        result.Append(',');
                    result.Append(rows[frame, field].ToString(CultureInfo.InvariantCulture));
                }
            }
            return result.ToString();
        }
    }
}
