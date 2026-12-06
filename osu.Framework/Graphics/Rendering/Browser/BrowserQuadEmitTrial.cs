// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;

namespace osu.Framework.Graphics.Rendering.Browser
{
    /// <summary>Loopback-browser fixture switch for the ordinary quad emission A/B.</summary>
    public static class BrowserQuadEmitTrial
    {
        internal static int Mode { get; private set; }
        internal static bool Activated { get; set; }

        public static void Configure(int mode)
        {
            if (!OperatingSystem.IsBrowser() || mode is < 0 or > 1)
                throw new InvalidOperationException("The quad emit trial is browser-fixture only.");

            Mode = mode;
            Activated = false;
        }

        public static bool ReadAndResetActivation()
        {
            bool activated = Activated;
            Activated = false;
            return activated;
        }
    }
}
