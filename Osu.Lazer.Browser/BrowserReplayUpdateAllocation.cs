using System;
using System.Collections.Generic;
using System.Runtime.InteropServices.JavaScript;
using System.Text.Json;
using osu.Game.Screens.Play;

internal static partial class BrowserLazerEntry
{
    private const double update_allocation_start = 43000;
    private const double update_allocation_end = 59000;
    private const int max_update_allocation_frames = 4096;
    private static List<UpdateAllocationRow>? updateAllocationRows;

    private readonly record struct UpdateAllocationRow(double ChartMs, double RafMs, bool Sampled,
        long TotalBytes, long TreeBytes, long MaskBytes, long DrawStateBytes, double UpdateMs, double RenderMs);

    [JSExport]
    internal static bool BeginReplayUpdateAllocations()
    {
        double now = ReplayFixtureTime();
        if (host == null || scene?.ScreenStack?.CurrentScreen is not ReplayPlayer || updateAllocationRows != null ||
            !double.IsFinite(now) || now < 39000 || now >= update_allocation_start)
            return false;
        updateAllocationRows = new List<UpdateAllocationRow>(max_update_allocation_frames);
        host.EnableFixtureUpdateAllocationProbe();
        host.SetFixtureFramePhases(true);
        return true;
    }

    [JSExport]
    internal static double TickReplayUpdateAllocations(double rafMs)
    {
        double before = ReplayFixtureTime();
        if (host == null || updateAllocationRows is not { } rows || before < update_allocation_start - 150 ||
            before >= update_allocation_end || !double.IsFinite(before))
            return Tick(rafMs);
        if (rows.Count == max_update_allocation_frames)
            throw new InvalidOperationException("Update allocation fixture exceeded its fixed sample cap.");

        bool sample = before >= update_allocation_start && rows.Count % 9 == 0;
        host.SetFixtureUpdateAllocationSampling(sample);
        double result;
        try { result = Tick(rafMs); }
        finally { host.SetFixtureUpdateAllocationSampling(false); }

        double now = ReplayFixtureTime();
        var phases = host.FixtureUpdateAllocationCounts;
        if (now >= update_allocation_start)
            rows.Add(new UpdateAllocationRow(now, rafMs, sample, host.LastStepAllocatedBytes, phases.Tree,
                phases.Mask, phases.DrawState, host.LastUpdateMilliseconds, host.LastDrawMilliseconds));
        return result;
    }

    [JSExport]
    internal static string EndReplayUpdateAllocations()
    {
        if (host == null || updateAllocationRows is not { } rows)
            throw new InvalidOperationException("Update allocation fixture is not running.");
        host.SetFixtureFramePhases(false);
        updateAllocationRows = null;
        using var sample = JsonDocument.Parse(host.FinishFixtureUpdateAllocationProbe());
        return JsonSerializer.Serialize(new { Rows = rows, Allocation = sample.RootElement });
    }
}
