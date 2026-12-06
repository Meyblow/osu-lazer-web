// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.Versioning;
using System.Threading.Tasks;
using osu.Framework.Configuration;
using osu.Framework.Audio;
using osu.Framework.Graphics.Rendering.Browser;
using osuTK;
using System.IO;
using osu.Framework.IO.Stores;
using osu.Framework.Input.Handlers;
using osu.Framework.Input;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Threading;
using osu.Framework.Statistics;

namespace osu.Framework.Platform
{
    /// <summary>
    /// Externally driven browser host with WebGL rendering and optional Web Audio.
    /// </summary>
    [SupportedOSPlatform("browser")]
    public sealed class BrowserGameHost : GameHost
    {
        private readonly BrowserQuadRenderer renderer;
        private readonly BrowserTextInputSource textInput = new BrowserTextInputSource();
        private readonly BrowserInputHandler input = new BrowserInputHandler();
        private Vector2 size = new Vector2(640, 360);

        public BrowserGameHost(string name, IBrowserGraphics graphics, IBrowserAudio? audio = null)
            : base(name)
        {
            renderer = new BrowserQuadRenderer(graphics);
            BrowserAudio = audio;
        }

        public void Resize(int width, int height)
        {
            var next = new Vector2(Math.Max(1, width), Math.Max(1, height));
            if (size == next) return;
            size = next;
            // Logical canvas size is independent of the desktop window constraints.
        }

        public override IEnumerable<string> UserStoragePaths => new[] { "/osu-browser" };

        protected override bool RequireWindowExists => false;

        internal override bool UseNativeAudio => false;

        internal IBrowserAudio? BrowserAudio { get; }

        public BrowserResourceStore PreloadedResources { get; } = new BrowserResourceStore();

        public void Start(Game game) => StartExternalLoop(game);
        public Func<string, int, Task<bool>>? CaptureScreenshot { get; init; }

        public void Step()
        {
            if (ExecutionState != ExecutionState.Running)
                return;

            if (!MeasureUpdatePhases)
            {
                StepExternalLoop();
                return;
            }

            if (fixtureFramePhases)
                FixtureMeasuredSteps++;

            long allocStart = GC.GetAllocatedBytesForCurrentThread();
            int collectionStart = GC.CollectionCount(0);
            StepExternalLoop();
            LastStepAllocatedBytes = GC.GetAllocatedBytesForCurrentThread() - allocStart;
            LastStepCollections = GC.CollectionCount(0) - collectionStart;
        }

        /// <summary>Enables optional timing of CPU-side frame phases; disabled for normal play.</summary>
        public bool MeasureFramePhases { get; init; }
        protected override bool MeasureUpdatePhases => MeasureFramePhases || fixtureFramePhases;
        private bool fixtureFramePhases;
        private bool fixtureDrawPhases;
        public (double Prepare, double Traverse, double Finish, double BatchSubmit) LastFixtureDrawPhases { get; private set; }
        public long LastFixtureDrawAllocatedBytes { get; private set; }
        public int LastFixtureDrawMaxGenCollections { get; private set; }
        private int fixtureDrawMaxGeneration;
        private BrowserDrawAllocationProbe? fixtureDrawAllocationProbe;
        public bool SampleFixtureDrawAllocation { get; set; }
        public void SetFixtureDrawAllocationProbe(bool enabled)
        {
            fixtureDrawAllocationProbe = enabled ? new BrowserDrawAllocationProbe() : null;
            SampleFixtureDrawAllocation = false;
        }

        public void EnableSharedPathBatchFixture() => renderer.CaptureSharedPathBatchUses = true;
        public int SharedPathBatchUses => renderer.SharedPathBatchUses;

        public string ReadFixtureDrawAllocationProbe()
            => readAllocationProbe(fixtureDrawAllocationProbe);

        private BrowserDrawAllocationProbe? fixtureUpdateAllocationProbe;
        public (long Tree, long Mask, long DrawState) FixtureUpdateAllocationCounts => UpdateAllocationCounts;

        public void EnableFixtureUpdateAllocationProbe()
        {
            fixtureUpdateAllocationProbe = new BrowserDrawAllocationProbe();
            MeasureUpdateAllocations = true;
        }

        public void SetFixtureUpdateAllocationSampling(bool sample) =>
            UpdateAllocationProbe = sample ? fixtureUpdateAllocationProbe : null;

        public string FinishFixtureUpdateAllocationProbe()
        {
            SetFixtureUpdateAllocationSampling(false);
            MeasureUpdateAllocations = false;
            var probe = fixtureUpdateAllocationProbe;
            fixtureUpdateAllocationProbe = null;
            return readAllocationProbe(probe);
        }

        private static string readAllocationProbe(BrowserDrawAllocationProbe? value)
        {
            if (value is not { } probe)
                return "null";
            return System.Text.Json.JsonSerializer.Serialize(new
            {
                probe.SampledFrames,
                probe.OverflowedCalls,
                probe.OverflowedBytes,
                Buckets = probe.Read(),
            });
        }
        public void SetFixtureDrawPhases(bool enabled)
        {
            fixtureDrawPhases = enabled;
            renderer.MeasureFixtureSubmission = enabled;
            LastFixtureDrawPhases = default;
            LastFixtureDrawAllocatedBytes = 0;
            LastFixtureDrawMaxGenCollections = 0;
            if (enabled)
                fixtureDrawMaxGeneration = GC.MaxGeneration;
        }
        public int FixtureMeasuredSteps { get; private set; }
        public int FixtureMeasuredUpdates { get; private set; }
        public int FixtureMeasuredDraws { get; private set; }

        public void SetFixtureFramePhases(bool enabled)
        {
            fixtureFramePhases = enabled;
            if (enabled)
                FixtureMeasuredSteps = FixtureMeasuredUpdates = FixtureMeasuredDraws = 0;
        }
        public double LastTreeMilliseconds => LastUpdateTreeTime;
        public double LastMaskingMilliseconds => LastMaskingTime;
        public double LastDrawStateMilliseconds => LastDrawStateTime;
        public int CountReplayAliveTree() => Root == null ? 0 : countReplayAlive(Root);

        private static int countReplayAlive(osu.Framework.Graphics.Drawable drawable)
        {
            int count = 1;
            if (drawable is osu.Framework.Graphics.Containers.CompositeDrawable composite)
            {
                var children = composite.AliveInternalChildren;
                for (int i = 0; i < children.Count; i++)
                    count += countReplayAlive(children[i]);
            }
            return count;
        }

        public void SetDrawableTypeProfiler(bool enabled)
        {
            TypePerformanceMonitor.Active = enabled;
            if (!enabled)
                TypePerformanceMonitor.BrowserReportEveryFrame = false;
        }

        public void SetFixtureDrawableFrameProfiler(bool enabled)
        {
            TypePerformanceMonitor.BrowserReportEveryFrame = enabled;
            SetDrawableTypeProfiler(enabled);
        }
        public bool ReuseSingleThreadDrawRoot { get; init; }
        protected override bool UseSingleThreadDrawRoot => ReuseSingleThreadDrawRoot;

        public double LastUpdateMilliseconds { get; private set; }
        public double LastDrawMilliseconds { get; private set; }
        public long LastStepAllocatedBytes { get; private set; }
        public int LastStepCollections { get; private set; }

        public void Stop() => StopExternalLoop();

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                SetDrawableTypeProfiler(false);
                Stop();
            }
            base.Dispose(disposing);
        }

        protected override IWindow CreateWindow(GraphicsSurfaceType preferredSurface) => null!;

        protected override TextInputSource CreateTextInput() => textInput;

        public bool AcceptsTextInput => textInput.Active;

        public RectangleF TextInputCaret => textInput.Caret;

        public void ReceiveText(string text) => textInput.Input(text);

        public void ReceiveComposition(string text) => textInput.Composition(text);

        public void CommitComposition(string text) => textInput.Commit(text);

        protected override Clipboard CreateClipboard() => new HeadlessClipboard();

        protected override IEnumerable<InputHandler> CreateAvailableInputHandlers() => new[] { input };

        public void PointerMoved(double x, double y, double time) => input.Move(x, y, time);

        public void PointerContact(int id, double x, double y, int phase, bool pen, double time) => input.Contact(id, x, y, phase, pen, time);

        public void PointerButton(int button, bool pressed, double time) => input.Button(button, pressed, time);

        public void KeyEvent(string code, bool pressed, double time) => input.Keyboard(code, pressed, time);

        public void Wheel(double x, double y, bool precise, double time) => input.Scroll(x, y, precise, time);

        public void SetFocus(bool focused)
        {
            ((osu.Framework.Bindables.Bindable<bool>)IsActive).Value = focused;
            if (!focused)
                input.Release();
        }

        protected override void ChooseAndSetupRenderer()
        {
            SetupRendererAndWindow(renderer, GraphicsSurfaceType.OpenGL);
            renderer.InitialiseWindowless();
        }

        protected override ThreadRunner CreateThreadRunner(InputThread mainThread) => new ThreadRunner(mainThread, false, true);

        protected override void SetupConfig(IDictionary<FrameworkSetting, object> defaultOverrides)
        {
            defaultOverrides[FrameworkSetting.ExecutionMode] = ExecutionMode.SingleThread;
            base.SetupConfig(defaultOverrides);
            Config.SetValue(FrameworkSetting.ExecutionMode, ExecutionMode.SingleThread);

        }

        protected override Vector2 GetWindowlessSize() => size;

        protected override void UpdateFrame()
        {
            if (!MeasureUpdatePhases)
            {
                base.UpdateFrame();
                return;
            }

            long start = Stopwatch.GetTimestamp();
            base.UpdateFrame();
            LastUpdateMilliseconds = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            if (fixtureFramePhases)
                FixtureMeasuredUpdates++;
        }

        protected override void DrawFrame()
        {
            if (!MeasureUpdatePhases)
            {
                DrawWindowlessFrame(size);
                return;
            }

            long start = Stopwatch.GetTimestamp();
            if (fixtureDrawPhases)
            {
                long allocBefore = GC.GetAllocatedBytesForCurrentThread();
                int majorBefore = GC.CollectionCount(fixtureDrawMaxGeneration);
                renderer.FixtureSubmissionTicks = 0;
                var sample = SampleFixtureDrawAllocation ? fixtureDrawAllocationProbe : null;
                sample?.StartFrame();
                (double Prepare, double Traverse, double Finish) phases;
                try
                {
                    phases = DrawWindowlessFrameWithPhases(size);
                }
                finally
                {
                    sample?.EndFrame();
                }
                LastFixtureDrawPhases = (phases.Prepare, phases.Traverse, phases.Finish,
                    renderer.FixtureSubmissionTicks * 1000.0 / Stopwatch.Frequency);
                LastFixtureDrawAllocatedBytes = GC.GetAllocatedBytesForCurrentThread() - allocBefore;
                LastFixtureDrawMaxGenCollections = GC.CollectionCount(fixtureDrawMaxGeneration) - majorBefore;
            }
            else
                DrawWindowlessFrame(size);
            LastDrawMilliseconds = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
            if (fixtureFramePhases)
                FixtureMeasuredDraws++;
        }

        public void RestoreConfig(string text)
        {
            if (ExecutionState != ExecutionState.Idle)
                throw new InvalidOperationException("Restore config before starting the game.");
            using var stream = GetDefaultGameStorage().CreateFileSafely(FrameworkConfigManager.FILENAME);
            using var writer = new StreamWriter(stream);
            writer.Write(text);
        }

        public string SaveConfig()
        {
            if (Config?.Save() != true)
                return string.Empty;
            using var stream = Storage.GetStream(FrameworkConfigManager.FILENAME);
            using var reader = new StreamReader(stream);
            return reader.ReadToEnd();
        }

        public double VolumeEffect
        {
            get => Config.Get<double>(FrameworkSetting.VolumeEffect);
            set => Config.SetValue(FrameworkSetting.VolumeEffect, Math.Clamp(value, 0, 1));
        }

        /// <summary>Gets the browser game's persistent data directory, including before game startup.</summary>
        public Storage GetUserFiles() => (Storage ?? GetDefaultGameStorage()).GetStorageForDirectory("user-files");

        public override Storage GetStorage(string path) => new NativeStorage(path, this);

        public override bool OpenFileExternally(string filename) => false;

        public override bool PresentFileExternally(string filename) => false;

        public override void OpenUrlExternally(string url) => throw new PlatformNotSupportedException();
    }
}


