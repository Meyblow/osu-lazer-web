// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;

namespace osu.Framework.Graphics.Rendering.Browser
{
    // Sampled single-thread browser diagnostic. Buckets are bounded and preallocated.
    internal sealed class BrowserDrawAllocationProbe
    {
        private readonly long[] childBytes = new long[256];
        private readonly Dictionary<Type, (long Bytes, int Calls)> totals = new Dictionary<Type, (long, int)>(512);
        private int depth;
        public static BrowserDrawAllocationProbe? Active { get; set; }
        public int SampledFrames { get; private set; }
        public int OverflowedCalls { get; private set; }
        public long OverflowedBytes { get; private set; }

        public void StartFrame()
        {
            if (Active != null)
                throw new InvalidOperationException("Draw allocation sample already active.");
            depth = 0;
            Active = this;
            SampledFrames++;
        }

        public void EndFrame()
        {
            Active = null;
        }

        public long Enter()
        {
            if (depth >= childBytes.Length)
            {
                OverflowedCalls++;
                return -1;
            }

            childBytes[depth++] = 0;
            return GC.GetAllocatedBytesForCurrentThread();
        }

        public void Exit(long before, object node)
        {
            if (before < 0)
                return;

            long after = GC.GetAllocatedBytesForCurrentThread();
            long inclusive = after - before;
            long exclusive = Math.Max(0, inclusive - childBytes[--depth]);
            if (exclusive > 0)
            {
                Type type = node.GetType();
                if (totals.TryGetValue(type, out var previous))
                    totals[type] = (previous.Bytes + exclusive, previous.Calls + 1);
                else if (totals.Count < 512)
                    totals[type] = (exclusive, 1);
                else
                    OverflowedBytes += exclusive;
            }

            if (depth > 0)
                childBytes[depth - 1] += GC.GetAllocatedBytesForCurrentThread() - before;
        }

        public List<Bucket> Read()
        {
            var result = new List<Bucket>(totals.Count);
            foreach (var (type, total) in totals)
                result.Add(new Bucket(type.FullName ?? type.Name, total.Bytes, total.Calls));
            result.Sort((a, b) => b.Bytes.CompareTo(a.Bytes));
            return result;
        }

        public record struct Bucket(string Type, long Bytes, int AllocatingCalls);
    }
}
