// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

namespace osu.Game.Rulesets.Difficulty.Utils
{
    /// <summary>
    /// Optional scalar WASM kernels using the runtime's native double-precision math library.
    /// </summary>
    public static class BrowserDifficultyMath
    {
        public static bool Enabled { get; set; }
        public static bool IsEnabled => OperatingSystem.IsBrowser() && Enabled;

        public static unsafe double SumLogistic(List<double> values, double normalizer, double midpoint, double multiplier, double maximum = 1)
        {
            // The synchronous call cannot outlive this pin or mutate the managed list.
            fixed (double* data = CollectionsMarshal.AsSpan(values))
                return sumLogistic(data, values.Count, normalizer, midpoint, multiplier, maximum);
        }

        [DllImport("browser-difficulty-math", EntryPoint = "osu_browser_sum_logistic")]
        private static extern unsafe double sumLogistic(double* values, int count, double normalizer, double midpoint, double multiplier, double maximum);
    }
}
