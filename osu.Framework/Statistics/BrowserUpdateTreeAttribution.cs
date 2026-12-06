using System;
using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace osu.Framework.Statistics
{
    /// <summary>Bounded, single update-thread diagnostics for the isolated browser fixture.</summary>
    public static class BrowserUpdateTreeAttribution
    {
        private const int max_frames = 2048;
        private const int stride = 32;
        private const int fields = 10;
        private static long[,]? records;
        private static int frameIndex;
        private static bool inTree;
        private static long treeStart;
        private static int containers, clockPasses, childPasses, trackerCalls, emptyCalls, emptySamples;
        private static long innerUpdateTicks, innerMaskTicks, emptyTicks;

        public static bool InTree => inTree;

        public static void Start()
        {
            if (!OperatingSystem.IsBrowser() || records != null || frameIndex != 0)
                throw new InvalidOperationException("Update tree attribution is a one-shot browser fixture.");
            records = new long[max_frames, fields];
        }

        public static bool BeginTree()
        {
            if (records == null || frameIndex >= max_frames)
                return false;
            containers = clockPasses = childPasses = trackerCalls = emptyCalls = emptySamples = 0;
            innerUpdateTicks = innerMaskTicks = emptyTicks = 0;
            treeStart = Stopwatch.GetTimestamp();
            return inTree = true;
        }

        public static void EndTree()
        {
            long elapsed = Stopwatch.GetTimestamp() - treeStart;
            inTree = false;
            var target = records!;
            int i = frameIndex++;
            target[i, 0] = elapsed;
            target[i, 1] = containers;
            target[i, 2] = clockPasses;
            target[i, 3] = childPasses;
            target[i, 4] = innerUpdateTicks;
            target[i, 5] = innerMaskTicks;
            target[i, 6] = trackerCalls;
            target[i, 7] = emptyCalls;
            target[i, 8] = emptySamples;
            target[i, 9] = emptyTicks;
        }

        public static void CountContainer() => containers++;
        public static void CountClockPass() => clockPasses++;
        public static void AddChildPass(long updateTicks, long maskTicks)
        {
            childPasses++;
            innerUpdateTicks += updateTicks;
            innerMaskTicks += maskTicks;
        }

        public static long BeginTracker(bool empty)
        {
            trackerCalls++;
            if (!empty || ((emptyCalls++ & (stride - 1)) != (frameIndex & (stride - 1))))
                return -1;
            return Stopwatch.GetTimestamp();
        }

        public static void EndTracker(long start)
        {
            emptyTicks += Stopwatch.GetTimestamp() - start;
            emptySamples++;
        }

        public static string Stop()
        {
            var target = records ?? throw new InvalidOperationException("Capture never started.");
            if (inTree || frameIndex == 0 || frameIndex >= max_frames)
                throw new InvalidOperationException("Capture empty, incomplete or exceeded its bounded frame store.");

            records = null;
            var output = new StringBuilder().Append(Stopwatch.Frequency.ToString(CultureInfo.InvariantCulture));
            for (int i = 0; i < frameIndex; i++)
            {
                for (int j = 0; j < fields; j++)
                    output.Append(j == 0 ? ';' : ',').Append(target[i, j].ToString(CultureInfo.InvariantCulture));
            }
            return output.ToString();
        }
    }
}
