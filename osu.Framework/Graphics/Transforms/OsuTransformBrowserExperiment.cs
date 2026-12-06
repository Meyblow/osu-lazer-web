// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

namespace osu.Framework.Graphics.Transforms
{
    public static class OsuTransformBrowserExperiment
    {
        public static bool SkipEmptyTrackers { get; set; }

        public static bool UsePropertyDelegates { get; private set; } = System.OperatingSystem.IsBrowser();
        public static bool CapturePropertyBindings { get; private set; }
        public static int DelegateBindings { get; private set; }
        public static int ReflectionBindings { get; private set; }
        public static string? FirstBindingFailure { get; private set; }

        public static void SetPropertyDelegateFixture(bool enabled)
        {
            UsePropertyDelegates = enabled;
            CapturePropertyBindings = true;
            DelegateBindings = ReflectionBindings = 0;
            FirstBindingFailure = null;
        }

        internal static void RecordPropertyBinding(bool direct)
        {
            if (direct)
                DelegateBindings++;
            else
                ReflectionBindings++;
        }

        internal static void RecordPropertyBindingFailure(string reason) => FirstBindingFailure ??= reason;
    }
}
