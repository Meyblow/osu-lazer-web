using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using osu.Framework.Graphics;
using osu.Game.Screens.Play;

internal static partial class BrowserLazerEntry
{
    private const double replay_probe_start = 340000;
    private const double replay_probe_end = 390000;
    private const double replay_probe_rewind = 330000;
    private const int max_replay_probe_frames = 20000;
    private static List<ReplayProbeRow>? replayProbeRows;
    private static bool replayProbeLifeCounts;
    private static bool replayProbeDrawAllocation;
    private static string replayProbeAllocationResult = "null";

    private readonly record struct ReplayProbeRow(
        double ChartMs, double RafMs, double StartedMs, double StepMs, double UpdateMs, double DrawStateMs, double RenderMs, double OtherStepMs,
        int Alive, int Entered, int Exited, int Gen0Collections, double CountMs,
        double PrepareDrawMs, double TraverseDrawMs, double FinishDrawMs, double BatchSubmitMs,
        long StepAllocatedBytes, long DrawAllocatedBytes, int DrawMaxGenCollections, bool DrawAllocationSampled);

    [JSExport]
    internal static bool BeginReplayMiddleCapture() => beginReplayMiddleCapture(lifeCounts: true);

    [JSExport]
    internal static bool BeginRenderReplayMiddleCapture() => beginReplayMiddleCapture(lifeCounts: false);

    [JSExport]
    internal static bool BeginAllocationReplayMiddleCapture() => beginReplayMiddleCapture(lifeCounts: false, allocations: true);

    [JSExport]
    internal static string ReadReplayDrawAllocations() => replayProbeAllocationResult;

    [JSExport]
    internal static void EnableSharedPathBatchFixture() => host!.EnableSharedPathBatchFixture();

    [JSExport]
    internal static int ReadSharedPathBatchUses() => host?.SharedPathBatchUses ?? 0;

    private static bool beginReplayMiddleCapture(bool lifeCounts, bool allocations = false)
    {
        if (host == null || scene?.ScreenStack?.CurrentScreen is not ReplayPlayer || replayProbeRows != null)
            return false;

        double time = ReplayFixtureTime();
        if (!double.IsFinite(time) || time < replay_probe_rewind || time >= replay_probe_start)
            return false;

        replayProbeRows = new List<ReplayProbeRow>(max_replay_probe_frames);
        replayProbeLifeCounts = lifeCounts;
        replayProbeDrawAllocation = allocations;
        replayProbeAllocationResult = "null";
        host.SetFixtureFramePhases(true);
        host.SetFixtureDrawPhases(!lifeCounts);
        host.SetFixtureDrawAllocationProbe(allocations);
        return true;
    }

    [JSExport]
    internal static double TickReplayMiddle(double rafMs, double startedMs)
    {
        double before = ReplayFixtureTime();
        if (replayProbeRows is not { } rows || host == null || !double.IsFinite(before) ||
            before < replay_probe_start - 150 || before >= replay_probe_end)
            return Tick(rafMs);

        if (rows.Count == max_replay_probe_frames)
            throw new InvalidOperationException("The replay trace reached its fixed frame cap.");

        if (replayProbeLifeCounts)
            BrowserReplayLifeProbe.BeginFrame();
        bool sample = replayProbeDrawAllocation && before >= replay_probe_start && rows.Count % 31 == 0;
        host.SampleFixtureDrawAllocation = sample;
        long stepStart = Stopwatch.GetTimestamp();
        double result;
        try
        {
            result = Tick(rafMs);
        }
        finally
        {
            host.SampleFixtureDrawAllocation = false;
            if (replayProbeLifeCounts)
                BrowserReplayLifeProbe.EndFrame();
        }

        long stepEnd = Stopwatch.GetTimestamp();
        double after = ReplayFixtureTime();
        if (after >= replay_probe_start && before < replay_probe_end)
        {
            int alive = replayProbeLifeCounts ? host.CountReplayAliveTree() : -1;
            double countMs = replayProbeLifeCounts ? Stopwatch.GetElapsedTime(stepEnd).TotalMilliseconds : 0;
            double stepMs = Stopwatch.GetElapsedTime(stepStart, stepEnd).TotalMilliseconds;
            var draw = host.LastFixtureDrawPhases;
            rows.Add(new ReplayProbeRow(after, rafMs, startedMs, stepMs, host.LastUpdateMilliseconds, host.LastDrawStateMilliseconds,
                host.LastDrawMilliseconds, stepMs - host.LastUpdateMilliseconds - host.LastDrawMilliseconds, alive,
                replayProbeLifeCounts ? BrowserReplayLifeProbe.Entered : -1, replayProbeLifeCounts ? BrowserReplayLifeProbe.Exited : -1,
                host.LastStepCollections, countMs, draw.Prepare, draw.Traverse, draw.Finish, draw.BatchSubmit,
                host.LastStepAllocatedBytes, host.LastFixtureDrawAllocatedBytes, host.LastFixtureDrawMaxGenCollections, sample));
        }

        return result;
    }

    [JSExport]
    internal static string EndReplayMiddleCapture()
    {
        if (replayProbeRows is not { } rows || host == null)
            throw new InvalidOperationException("No replay capture is active.");

        replayProbeRows = null;
        host.SetFixtureFramePhases(false);
        host.SetFixtureDrawPhases(false);
        replayProbeAllocationResult = host.ReadFixtureDrawAllocationProbe();
        host.SetFixtureDrawAllocationProbe(false);
        return JsonSerializer.Serialize(rows);
    }

    [JSExport]
    internal static bool RewindReplayMiddle()
    {
        if (replayProbeRows != null || scene?.ScreenStack?.CurrentScreen is not ReplayPlayer player ||
            ReplayFixtureTime() < replay_probe_end)
            return false;

        return player.QueueBrowserReplayFixtureSeek(replay_probe_rewind);
    }
}
