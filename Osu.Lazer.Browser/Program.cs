using System;
using System.IO;
using System.IO.Compression;
using System.Threading.Tasks;
using osu.Game.Database;
using osu.Game.Beatmaps;
using osu.Game.Configuration;
using osu.Game.Scoring;
using osu.Game.Rulesets.Osu.Objects;
using osu.Game.Rulesets.Scoring;
using osu.Game.Skinning;
using osu.Game.Screens.Edit;
using osu.Game.Screens.Select;
using osu.Game.Extensions;
using osu.Framework.Logging;
using System.Linq;
using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using osu.Framework;
using osu.Framework.Allocation;
using osu.Framework.Graphics;
using osu.Framework.Graphics.Shapes;
using osu.Framework.Graphics.Colour;
using osu.Framework.Graphics.Primitives;
using osu.Framework.Graphics.Rendering;
using osu.Framework.Graphics.Containers;
using osu.Framework.Graphics.Effects;
using osu.Framework.Graphics.Sprites;
using osu.Framework.Graphics.Textures;
using osu.Framework.Graphics.UserInterface;
using osuTK;
using osuTK.Graphics;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using osu.Framework.Platform;
using osu.Framework.Input.Events;

using osu.Framework.Timing;
using osu.Framework.Audio.Sample;
using osu.Framework.Audio.Track;
using osu.Framework.Audio.Mixing;
using osu.Framework.IO.Stores;
using osu.Framework.Statistics;

// Browser sample exercising the native framework drawable path.
[SupportedOSPlatform("browser")]
internal static partial class BrowserLazerEntry
{
    private static readonly ManualClock clock = new() { Rate = 1 };
    private static double? lastFrame;
    private const string browser_game_name = "OsuLazerBrowser";
    private static BrowserGameHost? host;
    private static LazerBrowserGame? scene;
    private static bool modPanelProbeEnabled;
    private static double nextModPanelProbe;
    private static string modPanelSnapshot = string.Empty;

    private static int carrierParityRequest = -1;
    private static CarrierParityGame? carrierParityScene;

    [JSExport]
    internal static int ArgonCarrierParityAppliedState() => carrierParityScene?.AppliedState ?? int.MinValue;

    [JSExport]
    internal static void SetArgonCarrierParityRequest(int state) => carrierParityRequest = state;

    [JSExport]
    internal static void SetBrowserMaskCostCapture(bool enabled)
        => osu.Framework.Graphics.Rendering.Browser.BrowserMaskCostProbe.SetCapture(enabled);

    [JSExport]
    internal static string ReadBrowserMaskCost()
        => osu.Framework.Graphics.Rendering.Browser.BrowserMaskCostProbe.Read();

    private static void Main() { }

    // Integration probe only: never opens a desktop or game database.
    [JSExport]
    internal static string ProbeRealmDatabase(bool keepSession)
    {
        try { return probeRealmDatabase(keepSession); }
        catch (Exception error) { throw new InvalidOperationException(error.ToString(), error); }
    }

    private static string probeRealmDatabase(bool keepSession)
    {
        const string directory = "/osu-browser/realm-probe";
        Directory.CreateDirectory(directory);
        var config = new Realms.RealmConfiguration(Path.Combine(directory, $"{Guid.NewGuid():N}.realm"))
        {
            Schema = new[] { typeof(osu.Game.Rulesets.RulesetInfo) },
        };

        using var session = keepSession ? Realms.Realm.GetInstance(config) : null;
        int beforeClose;
        long beforeLength;
        using (var realm = Realms.Realm.GetInstance(config))
        {
            realm.Write(() => { realm.Add(new osu.Game.Rulesets.RulesetInfo("probe", "Local WASM probe", string.Empty, -1)); });
            beforeClose = realm.All<osu.Game.Rulesets.RulesetInfo>().Count();
            beforeLength = File.Exists(config.DatabasePath) ? new FileInfo(config.DatabasePath).Length : -1;
        }
        long closedLength = File.Exists(config.DatabasePath) ? new FileInfo(config.DatabasePath).Length : -1;

        using (var reopened = Realms.Realm.GetInstance(config))
        {
            var model = reopened.Find<osu.Game.Rulesets.RulesetInfo>("probe");
            if (model?.Name != "Local WASM probe" || (!keepSession && beforeLength < 0))
                throw new InvalidDataException($"Realm isolated write/reopen mismatch: before close={beforeClose}, lengths={beforeLength}/{closedLength}, rows={reopened.All<osu.Game.Rulesets.RulesetInfo>().Count()}, primary key found={model != null}, name={model?.Name ?? "<null>"}.");
        }

        return keepSession ? "Realm WASM session retention passed." : "Realm WASM write/reopen passed.";
    }

    [JSExport]
    internal static string ProbeRealmSnapshot()
    {
        const string directory = "/osu-browser/realm-probe";
        Directory.CreateDirectory(directory);
        var sourcePath = Path.Combine(directory, $"{Guid.NewGuid():N}.realm");
        var copyPath = sourcePath + ".wasm-snapshot";
        var schema = new[] { typeof(osu.Game.Rulesets.RulesetInfo) };
        try
        {
            using (var realm = Realms.Realm.GetInstance(new Realms.RealmConfiguration(sourcePath) { Schema = schema }))
            {
                realm.Write(() => realm.Add(new osu.Game.Rulesets.RulesetInfo("probe", "Local WASM probe", string.Empty, -1)));
                realm.WriteCopy(new Realms.RealmConfiguration(copyPath));
            }

            var size = new FileInfo(copyPath).Length;
            using var copy = Realms.Realm.GetInstance(new Realms.RealmConfiguration(copyPath)
            {
                Schema = schema,
                IsReadOnly = true,
            });
            if (size == 0 || copy.Find<osu.Game.Rulesets.RulesetInfo>("probe")?.Name != "Local WASM probe")
                throw new InvalidDataException($"Could not verify the Realm snapshot ({size} bytes).");

            return "Realm WASM snapshot readback passed.";
        }
        catch (Exception error) { throw new InvalidOperationException(error.ToString(), error); }
    }

    [JSExport]
    internal static string ProbeRealmMutableRestore()
    {
        const string directory = "/osu-browser/realm-probe";
        Directory.CreateDirectory(directory);
        var source = Path.Combine(directory, $"{Guid.NewGuid():N}.realm");
        var target = Path.Combine(directory, $"{Guid.NewGuid():N}.realm");
        var next = Path.Combine(directory, $"{Guid.NewGuid():N}.realm");
        var schema = new[] { typeof(osu.Game.Rulesets.RulesetInfo) };
        try
        {
            using (var original = Realms.Realm.GetInstance(new Realms.RealmConfiguration(source) { Schema = schema, SchemaVersion = 2 }))
            {
                original.Write(() => original.Add(new osu.Game.Rulesets.RulesetInfo("probe", "original", string.Empty, -1)));
                original.WriteCopy(new Realms.RealmConfiguration(target + ".wasm-snapshot"));
            }

            using (var restored = Realms.Realm.GetInstance(new Realms.RealmConfiguration(target) { Schema = schema, SchemaVersion = 2 }))
            {
                var model = restored.Find<osu.Game.Rulesets.RulesetInfo>("probe");
                if (model?.Name != "original")
                    throw new InvalidDataException("Realm snapshot did not restore the expected record.");
                restored.Write(() => model.Name = "changed");
                restored.WriteCopy(new Realms.RealmConfiguration(next + ".wasm-snapshot"));
            }

            using var final = Realms.Realm.GetInstance(new Realms.RealmConfiguration(next) { Schema = schema, SchemaVersion = 2 });
            if (final.Find<osu.Game.Rulesets.RulesetInfo>("probe")?.Name != "changed")
                throw new InvalidDataException("The update made after restore did not survive the next restore.");
            return "Realm WASM mutable snapshot restore passed.";
        }
        catch (Exception error) { throw new InvalidOperationException(error.ToString(), error); }
    }

    private static BrowserLibrarySnapshot.RestoreTimings? lastRestoreTimings;

    [JSExport]
    internal static string ReadBootLibraryRestoreTimings()
    {
        var t = lastRestoreTimings;
        return t == null ? "{}" : FormattableString.Invariant($"{{\"decodeMs\":{t.DecodeMs:F3},\"openAndValidateMs\":{t.OpenAndValidateMs:F3},\"extractMs\":{t.ExtractMs:F3},\"databaseEntryMs\":{t.DatabaseEntryMs:F3},\"zipBytes\":{t.ZipBytes},\"expandedBytes\":{t.ExpandedBytes},\"entries\":{t.Entries}}}");
    }

    [JSExport]
    internal static void EnableFixtureResultsGlyphCrop(int mode)
    {
        if (host != null)
            throw new InvalidOperationException("Choose the fixture glyph crop before starting the game.");

        TimedExpiryGlyphStore.ConfigureBrowserFixtureCrop(mode);
    }

    [JSExport]
    internal static void EnableFixtureSongSelectGlyphCrop(int mode)
    {
        if (host != null)
            throw new InvalidOperationException("Choose the fixture glyph crop before starting the game.");

        TimedExpiryGlyphStore.ConfigureBrowserFixtureSongSelectCrop(mode);
    }

    [JSExport]
    internal static void EnableFixtureSongSelectPageRetention(int mode)
    {
        if (host != null)
            throw new InvalidOperationException("Choose the fixture page retention before starting the game.");
        TimedExpiryGlyphStore.ConfigureBrowserFixturePageRetention(mode);
    }

    [JSExport]
    internal static void MarkFixtureSongSelectPageRetentionStage(int stage)
        => TimedExpiryGlyphStore.MarkBrowserFixturePageRetentionStage(stage);

    [JSExport]
    internal static void StartGame(string storedConfig, string userFiles, string sampleData, bool fixtureMode, string storedLibrary, bool reuseDrawState, bool batchGlState, bool measureFramePhases, bool singleDrawRoot, string storedGameSettings, bool mergeEquivalentDraws, bool usePinnedVertices, bool measureRestore, bool carrierParityFixture)
        => startGame(storedConfig, userFiles, sampleData, fixtureMode, storedLibrary, null,
            reuseDrawState, batchGlState, measureFramePhases, singleDrawRoot, storedGameSettings, mergeEquivalentDraws, usePinnedVertices, measureRestore, carrierParityFixture);

    [JSExport]
    internal static void StartGameWithLibraryZip(string storedConfig, string userFiles, string sampleData, bool fixtureMode, [JSMarshalAs<JSType.Array<JSType.Number>>] byte[]? storedLibraryZip, bool reuseDrawState, bool batchGlState, bool measureFramePhases, bool singleDrawRoot, string storedGameSettings, bool mergeEquivalentDraws, bool usePinnedVertices, bool measureRestore, bool carrierParityFixture)
    {
        if (carrierParityFixture || storedLibraryZip is not { Length: > 0 })
            throw new InvalidOperationException("Checkpoint byte transport requires a populated browser library.");

        startGame(storedConfig, userFiles, sampleData, fixtureMode, string.Empty, storedLibraryZip,
            reuseDrawState, batchGlState, measureFramePhases, singleDrawRoot, storedGameSettings, mergeEquivalentDraws, usePinnedVertices, measureRestore, false);
    }

    [JSImport("capture", "web-screenshot")]
    [return: JSMarshalAs<JSType.Promise<JSType.Boolean>>]
    private static partial Task<bool> captureBrowserScreenshot(string mime, int frames);

    private static void startGame(string storedConfig, string userFiles, string sampleData, bool fixtureMode, string storedLibrary, byte[]? storedLibraryZip, bool reuseDrawState, bool batchGlState, bool measureFramePhases, bool singleDrawRoot, string storedGameSettings, bool mergeEquivalentDraws, bool usePinnedVertices, bool measureRestore, bool carrierParityFixture)
    {
        if (host != null) return;
        var next = new BrowserGameHost(browser_game_name,
            new WebGlInterop(reuseDrawState, batchGlState, supportsPaths: true, mergeEquivalentDraws: mergeEquivalentDraws,
                             usePinnedVertices: usePinnedVertices), new WebAudioInterop())
        {
            MeasureFramePhases = measureFramePhases,
            ReuseSingleThreadDrawRoot = singleDrawRoot,
            CaptureScreenshot = captureBrowserScreenshot,
        };
        try
        {
            if (fixtureMode && carrierParityFixture)
            {
                carrierParityRequest = -1;
                var parity = new CarrierParityGame();
                Logger.NewEntry += traceGameLog;
                next.Start(parity);
                host = next;
                carrierParityScene = parity;
                return;
            }

            string root = Path.Combine("/osu-browser", browser_game_name);
            var restoreTimings = measureRestore && fixtureMode && (storedLibrary.Length > 0 || storedLibraryZip != null)
                ? new BrowserLibrarySnapshot.RestoreTimings() : null;
            if (storedLibraryZip == null)
                BrowserLibrarySnapshot.Restore(root, storedLibrary, restoreTimings);
            else
                BrowserLibrarySnapshot.RestoreZipBytes(root, storedLibraryZip, restoreTimings);
            lastRestoreTimings = restoreTimings;
            // The small preferences record is more recent than the last full library snapshot.
            if (storedGameSettings.Length is > 0 and <= 1024 * 1024)
            {
                Directory.CreateDirectory(root);
                File.WriteAllText(Path.Combine(root, "game.ini"), storedGameSettings);
            }
            if (storedConfig.Length is > 0 and <= 65536)
                next.RestoreConfig(storedConfig);
            BrowserFileSnapshot.Restore(next.GetUserFiles(), userFiles);
            if (sampleData.Length is 0 or > 500000)
                throw new InvalidDataException("Built-in sample preload missing or too large.");
            next.PreloadedResources.Add("Samples/test-tone.wav", Convert.FromBase64String(sampleData));
            loadBuiltInRulesets();
            var game = new LazerBrowserGame();
            Console.WriteLine("[lazer boot] starting framework host");
            next.Start(game);
            Console.WriteLine("[lazer boot] framework host started");
            if (fixtureMode)
            {
                game.SuppressFirstRunForFixture();
                Logger.NewEntry += traceGameLog;
            }
            host = next;
            scene = game;
        }
        catch (Exception error)
        {
            try { next.Dispose(); }
            catch (Exception cleanup) { Console.Error.WriteLine(cleanup); }
            throw new InvalidOperationException(error.ToString(), error);
        }
    }

    private static BrowserLibrarySnapshot.CaptureTimings? lastCheckpointTimings;

    [JSExport]
    internal static string SaveLibrary(bool measurePhases)
    {
        if (host == null || scene == null)
            throw new InvalidOperationException("The game has not started yet.");
        lastCheckpointTimings = null;
        var timings = measurePhases ? new BrowserLibrarySnapshot.CaptureTimings() : null;
        string checkpoint = scene.SaveLibrary(host.Storage.GetFullPath("."), timings);
        lastCheckpointTimings = timings;
        return checkpoint;
    }

    // The pinned range belongs to Capture; the JS import must consume it synchronously.
    // It may retain only the encoded string, never the view or its backing buffer.
    [JSImport("tryEncode", "library-save-fixture")]
    private static partial bool TryEncodeLibraryZip(int pointer, int length);

    private static unsafe bool tryEncodeLibraryZip(byte[] buffer, int length)
    {
        fixed (byte* pointer = buffer)
            return TryEncodeLibraryZip(unchecked((int)(nuint)pointer), length);
    }

    [JSExport]
    internal static string SaveLibraryNativeBase64(bool measurePhases, bool verifyBrowserEncode)
    {
        if (host == null || scene == null)
            throw new InvalidOperationException("The game has not started yet.");
        lastCheckpointTimings = null;
        var timings = measurePhases ? new BrowserLibrarySnapshot.CaptureTimings() : null;
        string checkpoint = scene.SaveLibrary(host.Storage.GetFullPath("."), timings, tryEncodeLibraryZip, verifyBrowserEncode);
        lastCheckpointTimings = timings;
        return checkpoint;
    }

    [JSExport]
    internal static string ReadCheckpointTimings()
    {
        var timings = lastCheckpointTimings;
        if (timings == null)
            return "{}";

        return FormattableString.Invariant($"{{\"configMs\":{timings.ConfigMs:F3},\"realmCopyMs\":{timings.RealmCopyMs:F3},\"zipMs\":{timings.ZipMs:F3},\"zipAssetsMs\":{timings.ZipAssetsMs:F3},\"zipFinalizeMs\":{timings.ZipFinalizeMs:F3},\"base64Ms\":{timings.Base64Ms:F3},\"zipBytes\":{timings.ZipBytes},\"entries\":{timings.Entries}}}");
    }

    [JSExport]
    internal static int ScoreCheckpointVersion() => scene?.ScoreCheckpointVersion ?? 0;

    [JSExport]
    internal static bool SetFixtureHostTickPhases(bool enabled)
    {
        if (host == null || scene?.IsFixtureMode != true)
            return false;

        host.SetFixtureFramePhases(enabled);
        return true;
    }

    [JSExport]
    internal static string ReadFixtureHostTickPhases()
    {
        if (host == null || scene?.IsFixtureMode != true)
            return string.Empty;

        return FormattableString.Invariant(
            $"{{\"steps\":{host.FixtureMeasuredSteps},\"updates\":{host.FixtureMeasuredUpdates},\"draws\":{host.FixtureMeasuredDraws},\"updateMs\":{host.LastUpdateMilliseconds:R},\"treeMs\":{host.LastTreeMilliseconds:R},\"maskingMs\":{host.LastMaskingMilliseconds:R},\"drawStateMs\":{host.LastDrawStateMilliseconds:R},\"drawMs\":{host.LastDrawMilliseconds:R},\"allocatedBytes\":{host.LastStepAllocatedBytes},\"gen0Collections\":{host.LastStepCollections}}}");
    }

    [JSExport]
    internal static double LastUpdateMilliseconds() => host?.LastUpdateMilliseconds ?? 0;

    [JSExport]
    internal static double LastDrawMilliseconds() => host?.LastDrawMilliseconds ?? 0;

    [JSExport]
    internal static void ConfigureFixtureQuadEmit(int mode) => osu.Framework.Graphics.Rendering.Browser.BrowserQuadEmitTrial.Configure(mode);

    [JSExport]
    internal static bool ReadAndResetFixtureQuadEmit() => osu.Framework.Graphics.Rendering.Browser.BrowserQuadEmitTrial.ReadAndResetActivation();

    [JSExport]
    internal static double LastStepAllocatedBytes() => host?.LastStepAllocatedBytes ?? 0;

    [JSExport]
    internal static int LastStepCollections() => host?.LastStepCollections ?? 0;

    [JSExport]
    internal static double LastTreeMilliseconds() => host?.LastTreeMilliseconds ?? 0;

    [JSExport]
    internal static double LastMaskingMilliseconds() => host?.LastMaskingMilliseconds ?? 0;

    [JSExport]
    internal static double LastDrawStateMilliseconds() => host?.LastDrawStateMilliseconds ?? 0;

    [JSExport]
    internal static void SetDrawableTypeProfiler(bool enabled) => host?.SetDrawableTypeProfiler(enabled);

    [JSExport]
    internal static void SetFixtureNativeZip(bool enabled) => osu.Game.IO.Archives.ZipArchiveReader.BrowserNativeZipFixture = enabled;

    [JSExport]
    internal static void SetFixturePropertyDelegates(bool enabled) => osu.Framework.Graphics.Transforms.OsuTransformBrowserExperiment.SetPropertyDelegateFixture(enabled);

    [JSExport]
    internal static string ReadFixturePropertyBindings() => System.Text.Json.JsonSerializer.Serialize(new
    {
        direct = osu.Framework.Graphics.Transforms.OsuTransformBrowserExperiment.DelegateBindings,
        reflection = osu.Framework.Graphics.Transforms.OsuTransformBrowserExperiment.ReflectionBindings,
        failure = osu.Framework.Graphics.Transforms.OsuTransformBrowserExperiment.FirstBindingFailure,
    });

    [JSExport]
    internal static void SetDrawableFrameProfiler(bool enabled)
    {
        if (scene?.IsFixtureMode == true)
            host?.SetFixtureDrawableFrameProfiler(enabled);
    }

    [JSExport]
    internal static string ReadDrawableTypeProfile() => System.Text.Json.JsonSerializer.Serialize(
        GlobalStatistics.GetStatistics().Where(stat => stat.Group == "Update (Top CPU consumers)")
                        .Select(stat => new { name = stat.Name, ms = stat.DisplayValue }).ToArray());

    [JSExport]
    internal static bool OpenFixtureEditor() => scene?.OpenFixtureEditor() == true;

    [JSExport]
    internal static void EnableFixtureModPanels() => modPanelProbeEnabled = true;

    [JSExport]
    internal static void EnableFixtureModPanelTrace() => osu.Game.Overlays.Mods.ModSelectOverlay.BrowserFixtureTraceEnabled = true;

    [JSExport]
    internal static void EnableFixtureModPresetCallbackProbe() => osu.Game.Overlays.Mods.ModPresetColumn.BrowserFixtureCallbackProbeEnabled = true;

    [JSExport]
    internal static string FixtureModPanels() => modPanelSnapshot;

    [JSExport]
    internal static bool PrepareFixtureFirstSlider(string setId, bool relax)
        => scene != null && Guid.TryParse(setId, out Guid key) && scene.PrepareFixtureFirstSlider(key, relax);

    [JSExport]
    internal static string FixtureFirstSliderState(string setId)
        => scene != null && Guid.TryParse(setId, out Guid key) ? scene.FixtureFirstSliderState(key) : string.Empty;

    [JSExport]
    internal static bool SetFixtureNoFail() => scene?.SetFixtureNoFail() == true;

    [JSExport]
    internal static bool FixtureNoFailSelected() => scene?.FixtureNoFailSelected == true;

    [JSExport]
    internal static double InputFixtureTime() => scene?.InputFixtureTime() ?? double.NaN;

    [JSExport]
    internal static double ReplayFixtureTime() => scene?.ReplayFixtureTime() ?? double.NaN;

    [JSExport]
    internal static string InputFixtureProjection() => scene?.InputFixtureProjection() ?? string.Empty;

    [JSExport]
    internal static int InputFixtureGreats() => scene?.InputFixtureGreats() ?? 0;

    [JSExport]
    internal static string ResultsControlsFixtureState(string setId)
        => scene != null && Guid.TryParse(setId, out Guid key) ? scene.ResultsControlsFixtureState(key) : string.Empty;

    [JSExport]
    internal static string InputSliderFixtureManifest(string setId)
        => scene != null && Guid.TryParse(setId, out Guid key) ? scene.InputSliderFixtureManifest(key) : string.Empty;

    [JSExport]
    internal static string InputSliderFixtureScore(string setId, string beatmapId)
        => scene != null && Guid.TryParse(setId, out Guid setKey) && Guid.TryParse(beatmapId, out Guid mapKey)
            ? scene.InputSliderFixtureScore(setKey, mapKey)
            : string.Empty;

    [JSExport]
    internal static bool QueueFixtureReplaySummary(string id)
        => scene != null && Guid.TryParse(id, out Guid key) && scene.QueueFixtureReplaySummary(key);

    [JSExport]
    internal static string ReadFixtureReplaySummary() => scene?.FixtureReplaySummary ?? string.Empty;

    [JSExport]
    [return: JSMarshalAs<JSType.Promise<JSType.Boolean>>]
    internal static Task<bool> SaveFixtureEditor() => scene?.SaveFixtureEditor() ?? Task.FromResult(false);

    [JSExport]
    internal static int CurrentRuleset() => scene?.CurrentRulesetId ?? -1;

    [JSExport]
    internal static string FixtureCarouselState() => scene?.FixtureCarouselState() ?? string.Empty;

    [JSExport]
    internal static bool QueueFixtureCarouselFilter(int narrow) => scene?.QueueFixtureCarouselFilter(narrow) == true;

    [JSExport]
    internal static int CountLocalScores() => scene?.CountLocalScores() ?? 0;

    [JSExport]
    internal static string ReadImportedBeatmap(string id)
        => scene != null && host != null && Guid.TryParse(id, out Guid key) ? scene.ReadImportedBeatmap(key, host.Storage.GetFullPath(".")) : string.Empty;

    [JSExport]
    internal static string ReadImportedBeatmapParity(string id)
        => scene != null && Guid.TryParse(id, out Guid key) ? scene.ReadImportedBeatmapParity(key) : string.Empty;

    [JSExport]
    internal static void ShowImportedBeatmap(int rulesetId)
        => scene?.ShowImportedBeatmap(rulesetId);

    [JSExport]
    internal static void StartFixtureOuterUpdateTree() => osu.Framework.Statistics.BrowserUpdateTreeAttribution.Start();

    [JSExport]
    internal static string StopFixtureOuterUpdateTree() => osu.Framework.Statistics.BrowserUpdateTreeAttribution.Stop();

    private static void traceGameLog(LogEntry entry)
    {
        if (entry.Level >= LogLevel.Error && entry.Exception != null)
            Console.WriteLine("[lazer boot] game log: " + System.Text.Json.JsonSerializer.Serialize(new { target = entry.Target?.ToString(), entry.Message, error = entry.Exception.ToString() }));
    }

    private static void loadBuiltInRulesets()
    {
        // WebCIL assets are not files in the runtime's virtual filesystem.
        // Load the bundled assemblies so RulesetStore can discover them in the AppDomain.
        foreach (Type ruleset in new[]
        {
            typeof(osu.Game.Rulesets.Osu.OsuRuleset),
            typeof(osu.Game.Rulesets.Taiko.TaikoRuleset),
            typeof(osu.Game.Rulesets.Catch.CatchRuleset),
            typeof(osu.Game.Rulesets.Mania.ManiaRuleset),
        })
            _ = ruleset.Assembly;
    }

    [JSExport]
    internal static string CurrentScreen() => carrierParityScene != null ? "ArgonCarrierParityScene" : scene?.ScreenStack?.CurrentScreen?.GetType().Name ?? string.Empty;

    [JSExport]
    internal static bool CurrentScreenReady() => scene?.ScreenStack?.CurrentScreen is Drawable drawable && drawable.IsLoaded;

    [JSExport]
    internal static void EnableBrowserLazyCircleJudgementPools()
        => osu.Game.Rulesets.Osu.UI.OsuPlayfield.BrowserLazyCircleJudgementPoolsEnabled = true;

    [JSExport]
    internal static void EnablePlayerLoadPhases()
    {
        osu.Game.Screens.Play.Player.BrowserLoadPhasesEnabled = true;
        osu.Game.Beatmaps.BeatmapDifficultyCache.BrowserLoadPhaseDiagnostics = true;
        osu.Game.Rulesets.Osu.Difficulty.OsuDifficultyCalculator.ProfileTimedCalculation = true;
    }

    [JSExport]
    internal static void EnableFixtureDeferredGameplayPools()
        => osu.Game.Screens.Play.PlayerLoader.BrowserDeferredAllGameplayPoolsFixture = true;

    [JSExport]
    internal static void EnableFixtureDeferredSliderPools()
        => osu.Game.Screens.Play.PlayerLoader.BrowserDeferredSliderPoolsFixture = true;

    [JSExport]
    internal static void EnableFixtureAimStableMerge()
        => osu.Game.Rulesets.Osu.Difficulty.OsuDifficultyCalculator.BrowserAimStableMerge = true;

    [JSExport]
    internal static void EnableFixtureCooperativeTimedDifficulty()
        => osu.Game.Beatmaps.BeatmapDifficultyCache.BrowserCooperativeTimedDifficulty = true;

    [JSExport]
    internal static void EnableFixtureProgressiveDifficulty()
        => osu.Game.Rulesets.Osu.Difficulty.OsuDifficultyCalculator.BrowserProgressiveCalculationEnabled = true;

    [JSExport]
    internal static void EnableFixtureTimedDifficultyVerification()
        => osu.Game.Rulesets.Osu.Difficulty.OsuDifficultyCalculator.VerifyBrowserTimedAttributes = true;

    [JSExport]
    internal static void EnableFixtureNativeDifficultyMath()
        => osu.Game.Rulesets.Difficulty.Utils.BrowserDifficultyMath.Enabled = true;

    [JSExport]
    internal static void EnableFixtureFirstSoloLoaderDelay(int mode)
    {
        if (mode is not (1 or 2)) throw new ArgumentOutOfRangeException(nameof(mode));
        osu.Game.Screens.Play.PlayerLoader.BrowserFirstSoloLoaderFixtureMode = mode;
    }

    [JSExport]
    internal static string ReadPlayerLoadPhases() => scene?.ScreenStack?.CurrentScreen is osu.Game.Screens.Play.Player player
        ? player.BrowserReadLoadPhases() : string.Empty;

    [JSExport]
    internal static string ReadPlayerLoaderState() => scene?.ScreenStack?.CurrentScreen is osu.Game.Screens.Play.PlayerLoader loader
        ? loader.BrowserReadLoadState() : string.Empty;

    [JSExport]
    internal static bool MenuReached() => scene?.MenuReached == true || carrierParityScene?.Updates > 1;

    [JSExport]
    [return: JSMarshalAs<JSType.Promise<JSType.String>>]
    internal static async Task<string> ImportBeatmapArchive(string name, [JSMarshalAs<JSType.Array<JSType.Number>>] byte[]? bytes)
    {
        const int uploadLimit = 32 * 1024 * 1024;
        const long decodedArchiveLimit = 128L * 1024 * 1024;
        var game = scene ?? throw new InvalidOperationException("The game has not started yet.");
        if (!game.MenuReached)
            throw new InvalidOperationException("Wait until the game menu opens.");
        bool skin = name?.EndsWith(".osk", StringComparison.OrdinalIgnoreCase) == true;
        if (string.IsNullOrWhiteSpace(name) || name.Length > 240 || name.Contains('/') || name.Contains('\\') ||
            (!skin && !name.EndsWith(".osz", StringComparison.OrdinalIgnoreCase)) || bytes is { Length: > uploadLimit })
            throw new InvalidDataException("Select an .osz or .osk archive no larger than 32 MiB.");

        if (bytes is null || bytes.Length == 0)
            throw new InvalidDataException("Invalid archive size.");

        // The byte array is copied by the runtime, so the stream owns managed data across awaits.
        using var stream = new MemoryStream(bytes, writable: false);
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true))
        {
            if (zip.Entries.Count is 0 or > 2048 || zip.Entries.Sum(entry => entry.Length) > decodedArchiveLimit)
                throw new InvalidDataException("This archive exceeds the browser's decompression limits.");
            if (skin)
            {
                var names = new System.Collections.Generic.HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in zip.Entries)
                {
                    string path = entry.FullName.TrimEnd('/');
                    string[] parts = path.Split('/');
                    if (path.Length is 0 or > 240 || path.Contains('\\') || path.Contains(':') || path.Any(char.IsControl)
                        || parts.Any(part => part.Length == 0 || part.Trim() != part || part.EndsWith('.'))
                        || parts[^1].Equals("skininfo.json", StringComparison.OrdinalIgnoreCase)
                        || !names.Add(path))
                        throw new InvalidDataException("Only legacy .osk skins with safe archive paths are supported.");
                }
            }
        }

        stream.Position = 0;
        if (skin)
            return await game.ImportSkin(stream, name).ConfigureAwait(false);
        return await game.ImportArchive(stream, name).ConfigureAwait(false);
    }

    [JSExport]
    internal static void EnableFixtureSharedQuadBatch()
        => osu.Framework.Graphics.Containers.CompositeDrawable.BrowserShareAutomaticQuadBatchFixture = true;

    [JSExport]
    internal static void EnableFixtureDirectDrawNode()
        => DrawNode.BrowserDirectDrawNodeFixture = true;

    [JSExport]
    internal static void EnableFixtureDirectJudgementLine()
        => osu.Game.Screens.Play.HUD.HitErrorMeters.HitErrorMeter.BrowserDirectJudgementLineFixture = true;

    [JSExport]
    internal static void EnableFixtureSkipEmptyTrackers()
        => osu.Framework.Graphics.Transforms.OsuTransformBrowserExperiment.SkipEmptyTrackers = true;

    [JSExport]
    internal static void EnableFixtureReuseFirstOsuDecode()
        => osu.Game.Beatmaps.BeatmapImporter.BrowserReuseFirstDecodeFixture = true;

    [JSExport]
    internal static void EnableFixtureManagedImportPhases()
        => osu.Game.Database.RealmArchiveModelImporter<osu.Game.Beatmaps.BeatmapSetInfo>.BrowserImportPhaseDiagnostics = true;

    [JSExport]
    internal static string ReadGameSettings()
    {
        if (host == null || scene?.MenuReached != true)
            return string.Empty;
        string path = host.Storage.GetFullPath("game.ini");
        return File.Exists(path) && new FileInfo(path).Length <= 1024 * 1024 ? File.ReadAllText(path) : string.Empty;
    }

    [JSExport]
    internal static bool FixtureHitLighting() => scene?.FixtureHitLighting ?? false;

    [JSExport]
    internal static void SetFixtureHitLighting(bool value) => scene?.SetFixtureHitLighting(value);

    [JSExport]
    internal static string ReadFixtureSkin(string id)
        => scene != null && host != null && Guid.TryParse(id, out Guid key)
            ? scene.ReadFixtureSkin(key, host.Storage.GetFullPath(".")) : string.Empty;

    [JSExport]
    internal static void SelectFixtureSkin(string id)
    {
        if (scene != null && Guid.TryParse(id, out Guid key))
            scene.SelectFixtureSkin(key);
    }

    [JSExport]
    internal static int SceneUpdates() => scene?.Updates ?? carrierParityScene?.Updates ?? 0;

    [JSExport]
    internal static double SceneInput() => 0;

    [JSExport]
    internal static string SaveSettings() => host?.SaveConfig() ?? string.Empty;

    [JSExport]
    internal static string SaveFiles() => host == null ? "{}" : BrowserFileSnapshot.Capture(host.GetUserFiles());

    [JSExport]
    internal static string PrepareImport(string name, string base64)
    {
        if (host == null || base64.Length > BrowserFileSnapshot.MaximumFileSize * 2)
            throw new InvalidDataException("Cannot import this file.");
        return BrowserFileSnapshot.Capture(host.GetUserFiles(), name, Convert.FromBase64String(base64));
    }

    [JSExport]
    internal static void ImportFile(string name, string base64)
    {
        if (host == null || base64.Length > BrowserFileSnapshot.MaximumFileSize * 2)
            throw new InvalidDataException("Cannot import this file.");
        BrowserFileSnapshot.Write(host.GetUserFiles(), name, Convert.FromBase64String(base64));
    }

    [JSExport]
    internal static double Volume() => host?.VolumeEffect ?? 1;

    [JSExport]
    internal static void SetVolume(double value)
    {
        if (host != null && double.IsFinite(value))
            host.VolumeEffect = value;
    }

    [JSExport]
    internal static void PlaySound(bool exerciseTrack) { }

    [JSExport]
    internal static int SoundResult() => 0;

    [JSExport]
    internal static string SoundDiagnostic() => string.Empty;

    [JSExport]
    internal static void Resize(int width, int height) => host?.Resize(width, height);

    [JSExport]
    internal static void Pointer(double x, double y, double time) => host?.PointerMoved(x, y, time);

    [JSExport]
    internal static void TouchContact(int id, double x, double y, int phase, bool pen, double time) => host?.PointerContact(id, x, y, phase, pen, time);

    [JSExport]
    internal static string SceneTouch() => string.Empty;

    [JSExport]
    internal static void Button(int button, bool down, double time) => host?.PointerButton(button, down, time);

    [JSExport]
    internal static void Key(string code, bool down, double time) => host?.KeyEvent(code, down, time);

    [JSExport]
    internal static void Wheel(double x, double y, bool precise, double time) => host?.Wheel(x, y, precise, time);

    [JSExport]
    internal static void Focus(bool focused) => host?.SetFocus(focused);

    [JSExport]
    internal static bool AcceptsText() => host?.AcceptsTextInput == true;

    [JSExport]
    internal static double CaretX() => host?.TextInputCaret.Left ?? 0;

    [JSExport]
    internal static double CaretY() => host?.TextInputCaret.Bottom ?? 0;

    [JSExport]
    internal static void Text(string text) => host?.ReceiveText(text);

    [JSExport]
    internal static void Composition(string text) => host?.ReceiveComposition(text);

    [JSExport]
    internal static void CommitComposition(string text) => host?.CommitComposition(text);

    [JSExport]
    internal static string SceneText() => string.Empty;

    [JSExport]
    internal static void EnableArgonRingCost() => BrowserDrawableCostProbe.Enabled = true;

    [JSExport]
    internal static void EnableArgonInlineCarrier()
        => osu.Game.Rulesets.Osu.Skinning.Argon.ArgonJudgementPiece.BrowserInlineExplosionCarriers = true;

    [JSExport]
    internal static void SetArgonRingCapture(bool enabled) => BrowserDrawableCostProbe.SetCapture(enabled);

    [JSExport]
    internal static string ReadArgonRingCost() => BrowserDrawableCostProbe.Read();

    [JSExport]
    internal static void StopGame()
    {
        Logger.NewEntry -= traceGameLog;
        host?.Dispose();
        host = null;
        scene = null;
        carrierParityScene = null;
        modPanelProbeEnabled = false;
        nextModPanelProbe = 0;
        modPanelSnapshot = string.Empty;
        Pause();
    }

    [JSExport]
    internal static void Resume()
    {
        lastFrame = null;
        clock.IsRunning = true;
    }

    [JSExport]
    internal static void Pause()
    {
        clock.IsRunning = false;
        lastFrame = null;
    }

    [JSExport]
    internal static double Tick(double timestamp)
    {
        if (!clock.IsRunning || !double.IsFinite(timestamp))
            return clock.CurrentTime;
        if (carrierParityScene != null)
            clock.CurrentTime += 16;
        else if (lastFrame is double previous)
            clock.CurrentTime += Math.Clamp(timestamp - previous, 0, 100);
        lastFrame = timestamp;
        bool captureRings = BrowserDrawableCostProbe.Capturing;
        if (captureRings)
            BrowserDrawableCostProbe.BeginFrame();
        bool captureMasks = osu.Framework.Graphics.Rendering.Browser.BrowserMaskCostProbe.Capturing;
        if (captureMasks)
            osu.Framework.Graphics.Rendering.Browser.BrowserMaskCostProbe.BeginFrame();
        host?.Step();
        if (captureMasks)
            osu.Framework.Graphics.Rendering.Browser.BrowserMaskCostProbe.EndFrame();
        if (captureRings)
            BrowserDrawableCostProbe.EndFrame();
        if (modPanelProbeEnabled && timestamp >= nextModPanelProbe)
        {
            nextModPanelProbe = timestamp + 80;
            modPanelSnapshot = scene?.FixtureModPanels() ?? string.Empty;
        }

        return clock.CurrentTime;
    }

    // Never instantiate OsuGame: no menu, input cursor, auto overlays, Realm, or beatmap playback.
    private sealed partial class CarrierParityGame : osu.Framework.Game
    {
        private readonly osu.Game.Rulesets.Osu.Skinning.Argon.ArgonJudgementPiece.BrowserCarrierParity fixture = new();
        public int Updates { get; private set; }
        public int AppliedState { get; private set; } = int.MinValue;

        protected override void LoadComplete()
        {
            base.LoadComplete();
            Add(new Box { RelativeSizeAxes = Axes.Both, Colour = new Color4(37, 46, 22, 255) });
            Add(fixture);
        }

        protected override void Update()
        {
            base.Update();
            if (carrierParityRequest != AppliedState)
            {
                fixture.Select(carrierParityRequest);
                AppliedState = carrierParityRequest;
            }

            Updates++;
        }
    }

    private sealed partial class LazerBrowserGame : osu.Game.OsuGame
    {
        public int Updates { get; private set; }
        public bool MenuReached { get; private set; }
        private Live<BeatmapSetInfo>? lastImportedBeatmap;
        private IDisposable? scoreNotifications;
        private IDisposable? keyBindingNotifications;
        private bool fixtureMode;
        internal bool IsFixtureMode => fixtureMode;
        private bool fixtureReplaySummaryQueued;
        public string FixtureReplaySummary { get; private set; } = string.Empty;
        public int ScoreCheckpointVersion { get; private set; }
        public int CurrentRulesetId => Ruleset.Value?.OnlineID ?? -1;

        public string FixtureCarouselState() => fixtureMode && ScreenStack?.CurrentScreen is SoloSongSelect select
            ? select.BrowserFixtureCarouselState() : string.Empty;

        public bool QueueFixtureCarouselFilter(int narrow) => fixtureMode && ScreenStack?.CurrentScreen is SoloSongSelect select
            && select.BrowserQueueFixtureCarouselFilter(narrow);
        public bool FixtureNoFailSelected => SelectedMods.Value.Any(mod => mod is osu.Game.Rulesets.Osu.Mods.OsuModNoFail);

        public string FixtureModPanels()
            => fixtureMode && ScreenStack?.CurrentScreen is SoloSongSelect select
                && Beatmap.Value?.BeatmapInfo.Metadata.Title == "Local Browser Timing Fixture"
                ? select.BrowserFixtureModPanels() : string.Empty;

        public bool SetFixtureNoFail()
        {
            if (ScreenStack?.CurrentScreen is not SoloSongSelect || CurrentRulesetId != 0 ||
                Beatmap.Value?.BeatmapInfo.Metadata.Title != "Local Browser Timing Fixture")
                return false;

            Schedule(() => SelectedMods.Value = new osu.Game.Rulesets.Mods.Mod[] { new osu.Game.Rulesets.Osu.Mods.OsuModNoFail() });
            return true;
        }

        public string ResultsControlsFixtureState(Guid setId)
        {
            if (!fixtureMode || setId == Guid.Empty || Beatmap.Value?.BeatmapInfo is not { } map ||
                map.BeatmapSet?.ID != setId || map.OnlineID > 0 ||
                map.DifficultyName != "Standard" || map.Metadata.Title != "Local Browser Timing Fixture" ||
                map.Metadata.Artist != "Synthetic Sine Clicks")
                return string.Empty;

            var screen = ScreenStack?.CurrentScreen;
            if (screen is osu.Game.Screens.Ranking.SoloResultsScreen results &&
                results.Score?.BeatmapInfo?.ID == map.ID && results.BrowserResultsControlsFixtureState() is { } controls)
            {
                return System.Text.Json.JsonSerializer.Serialize(new
                {
                    screen = "SoloResultsScreen",
                    mapId = map.ID,
                    alpha = controls.Alpha,
                    retry = new[] { controls.Retry.X, controls.Retry.Y },
                    collection = new[] { controls.Collection.X, controls.Collection.Y },
                    popoverOpen = controls.PopoverOpen,
                });
            }

            return screen is osu.Game.Screens.Play.Player { IsLoaded: true, LoadedBeatmapSuccessfully: true } player &&
                   player.GetType().Name == "SoloPlayer" && player.GameplayState.Beatmap.BeatmapInfo.ID == map.ID
                ? System.Text.Json.JsonSerializer.Serialize(new { screen = "SoloPlayer", mapId = map.ID })
                : string.Empty;
        }

        public double InputFixtureTime() => ScreenStack?.CurrentScreen is osu.Game.Screens.Play.Player player
            ? player.BrowserInputFixtureTime() : double.NaN;

        public double ReplayFixtureTime() => ScreenStack?.CurrentScreen is osu.Game.Screens.Play.Player player
            ? player.BrowserReplayFixtureTime() : double.NaN;

        public string InputFixtureProjection()
        {
            if (ScreenStack?.CurrentScreen is not osu.Game.Screens.Play.Player player ||
                player.BrowserInputFixtureProjection() is not { } p)
                return string.Empty;
            return System.Text.Json.JsonSerializer.Serialize(new { x = p.Origin.X, y = p.Origin.Y, right = p.Limit.X, bottom = p.Limit.Y });
        }

        public int InputFixtureGreats() => Dependencies.Get<RealmAccess>().Run(db =>
        {
            var score = db.All<ScoreInfo>().AsEnumerable().Where(s => s.BeatmapInfo?.Metadata.Title == "Local Browser Timing Fixture" &&
                        s.BeatmapInfo.Metadata.Artist == "Synthetic Sine Clicks").OrderByDescending(s => s.Date).FirstOrDefault();
            return score != null && score.Statistics.TryGetValue(osu.Game.Rulesets.Scoring.HitResult.Great, out int count) ? count : 0;
        });

        private static bool matchesSliderFixture(BeatmapInfo? map, Guid setId) =>
            map != null && map.BeatmapSet?.ID == setId && map.OnlineID <= 0 && map.DifficultyName == "Standard"
            && map.Metadata.Title == "Local Browser Timing Fixture" && map.Metadata.Artist == "Synthetic Sine Clicks";

        private bool? fixtureFirstSliderRelax;

        public bool PrepareFixtureFirstSlider(Guid setId, bool relax)
        {
            if (!fixtureMode || setId == Guid.Empty || ScreenStack?.CurrentScreen is not SoloSongSelect ||
                CurrentRulesetId != 0 || !matchesSliderFixture(Beatmap.Value?.BeatmapInfo, setId))
                return false;

            Schedule(() =>
            {
                if (ScreenStack?.CurrentScreen is not SoloSongSelect || !matchesSliderFixture(Beatmap.Value?.BeatmapInfo, setId))
                    return;

                SelectedMods.Value = relax
                    ? new osu.Game.Rulesets.Mods.Mod[] { new osu.Game.Rulesets.Osu.Mods.OsuModRelax() }
                    : Array.Empty<osu.Game.Rulesets.Mods.Mod>();
                fixtureFirstSliderRelax = relax;
            });
            return true;
        }

        public string FixtureFirstSliderState(Guid setId)
        {
            if (!fixtureMode || setId == Guid.Empty || fixtureFirstSliderRelax is not bool wantsRelax ||
                !matchesSliderFixture(Beatmap.Value?.BeatmapInfo, setId))
                return string.Empty;

            if (ScreenStack?.CurrentScreen is SoloSongSelect &&
                SelectedMods.Value.Count == (wantsRelax ? 1 : 0) &&
                SelectedMods.Value.Any(m => m is osu.Game.Rulesets.Osu.Mods.OsuModRelax) == wantsRelax)
                return System.Text.Json.JsonSerializer.Serialize(new { screen = "SoloSongSelect", relax = wantsRelax });

            if (ScreenStack?.CurrentScreen is not osu.Game.Screens.Play.Player { IsLoaded: true, LoadedBeatmapSuccessfully: true } player ||
                player.GetType().Name != "SoloPlayer" || player.GameplayState.Beatmap.HitObjects.FirstOrDefault() is not Slider first ||
                Math.Abs(first.StartTime - 1000) > 0.1 || Math.Abs(first.EndTime - 1600) > 0.1 ||
                player.GameplayState.Mods.Count != (wantsRelax ? 1 : 0) ||
                player.GameplayState.Mods.Any(m => m is osu.Game.Rulesets.Osu.Mods.OsuModRelax) != wantsRelax)
                return string.Empty;

            var stats = player.GameplayState.ScoreProcessor.Statistics;
            int count(HitResult result) => stats.TryGetValue(result, out int value) ? value : 0;
            return System.Text.Json.JsonSerializer.Serialize(new
            {
                screen = "SoloPlayer", relax = wantsRelax, start = first.StartTime, end = first.EndTime,
                great = count(HitResult.Great), ok = count(HitResult.Ok), meh = count(HitResult.Meh), miss = count(HitResult.Miss),
                tick = count(HitResult.LargeTickHit), tail = count(HitResult.SliderTailHit),
            });
        }

        public string InputSliderFixtureManifest(Guid setId)
        {
            if (!fixtureMode || setId == Guid.Empty || ScreenStack?.CurrentScreen is not osu.Game.Screens.Play.Player player
                || player.BrowserInputFixtureGamefieldToScreenSpace() is not { } project
                || !matchesSliderFixture(Beatmap.Value?.BeatmapInfo, setId)
                || player.GameplayState.Beatmap.HitObjects.Count != 92)
                return string.Empty;

            var mapId = Beatmap.Value!.BeatmapInfo.ID;
            var playable = player.GameplayState.Beatmap.HitObjects;
            var sliders = playable.OfType<Slider>().ToArray();
            if (sliders.Length != 20 || playable.Count(o => o is HitCircle) != 72
                || sliders.Any(s => s.ClassicSliderBehaviour || s.RepeatCount != 0 || Math.Abs(s.Duration - 600) > 0.1
                    || s.NestedHitObjects.Count(o => o is SliderHeadCircle) != 1
                    || s.NestedHitObjects.Count(o => o is SliderTick) != 1
                    || s.NestedHitObjects.Count(o => o is SliderTailCircle) != 1))
                return string.Empty;

            const int samples = 24;
            var events = playable.OfType<OsuHitObject>().Select(o =>
            {
                var slider = o as Slider;
                var positions = Enumerable.Range(0, slider == null ? 1 : samples + 1).Select(i =>
                {
                    var p = project(slider == null ? o.StackedPosition : slider.StackedPositionAt((double)i / samples));
                    return new[] { p.X, p.Y };
                }).ToArray();
                return new { start = o.StartTime, end = slider?.EndTime ?? o.StartTime, positions };
            }).ToArray();
            return System.Text.Json.JsonSerializer.Serialize(new { mapId, events });
        }

        public string InputSliderFixtureScore(Guid setId, Guid mapId)
        {
            if (!fixtureMode || setId == Guid.Empty || mapId == Guid.Empty)
                return string.Empty;

            return Dependencies.Get<RealmAccess>().Run(db =>
            {
                var matching = db.All<ScoreInfo>().AsEnumerable()
                    .Where(s => s.BeatmapInfo is BeatmapInfo map && map.ID == mapId && matchesSliderFixture(map, setId) && s.Ruleset.OnlineID == 0)
                    .Take(2).ToArray();
                if (matching.Length != 1)
                    return string.Empty;
                var stats = matching[0].Statistics;
                int count(HitResult result) => stats.TryGetValue(result, out int value) ? value : 0;
                return System.Text.Json.JsonSerializer.Serialize(new
                {
                    great = count(HitResult.Great),
                    otherCircle = count(HitResult.Miss) + count(HitResult.Meh) + count(HitResult.Ok) + count(HitResult.Good) + count(HitResult.Perfect),
                    tick = count(HitResult.LargeTickHit),
                    tickMiss = count(HitResult.LargeTickMiss),
                    tail = count(HitResult.SliderTailHit)
                });
            });
        }

        public bool QueueFixtureReplaySummary(Guid setId)
        {
            if (!fixtureMode || !MenuReached || fixtureReplaySummaryQueued)
                return false;

            fixtureReplaySummaryQueued = true;
            Schedule(() =>
            {
                try
                {
                    FixtureReplaySummary = readFixtureReplaySummary(setId);
                }
                catch (Exception e)
                {
                    FixtureReplaySummary = "decoder-error:" + e.GetType().Name;
                }
            });
            return true;
        }

        private string readFixtureReplaySummary(Guid setId)
        {
            var selected = Dependencies.Get<RealmAccess>().Run(db => db.All<ScoreInfo>().AsEnumerable()
                .Where(s => s.BeatmapInfo is BeatmapInfo map && map.BeatmapSet?.ID == setId && map.OnlineID <= 0 &&
                            map.Metadata.Title == "Local Browser Timing Fixture" &&
                            map.Metadata.Artist == "Synthetic Sine Clicks" &&
                            !s.DeletePending && s.OnlineID <= 0 && s.Ruleset.OnlineID == 0 &&
                            s.Statistics.TryGetValue(osu.Game.Rulesets.Scoring.HitResult.Great, out int greats) && greats == 320)
                .OrderByDescending(s => s.Date).FirstOrDefault()?.Detach());
            if (selected == null)
                return "missing-synthetic-score";

            var replay = ScoreManager.GetScore(selected)?.Replay;
            if (replay == null || replay.Frames.Count is 0 or > 50000)
                return "missing-or-invalid-replay";

            using var numericFrames = new MemoryStream();
            using var writer = new BinaryWriter(numericFrames, System.Text.Encoding.UTF8, leaveOpen: true);
            bool held = false;
            int presses = 0;
            double previous = double.NegativeInfinity;
            double firstPress = 0;
            double lastPress = 0;
            foreach (var frame in replay.Frames)
            {
                if (frame is not osu.Game.Rulesets.Osu.Replays.OsuReplayFrame osuFrame || !double.IsFinite(frame.Time) || frame.Time < previous ||
                    !float.IsFinite(osuFrame.Position.X) || !float.IsFinite(osuFrame.Position.Y))
                    return "invalid-decoded-frame";

                previous = frame.Time;
                writer.Write(frame.Time);
                writer.Write(osuFrame.Position.X);
                writer.Write(osuFrame.Position.Y);
                writer.Write(osuFrame.Actions.Count);
                foreach (var action in osuFrame.Actions)
                    writer.Write((int)action);

                bool down = osuFrame.Actions.Contains(osu.Game.Rulesets.Osu.OsuAction.LeftButton);
                if (down && !held)
                {
                    if (presses == 0)
                        firstPress = frame.Time;
                    lastPress = frame.Time;
                    presses++;
                }
                held = down;
            }

            writer.Flush();
            string hash = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(numericFrames.GetBuffer().AsSpan(0, (int)numericFrames.Length)));
            return FormattableString.Invariant($"{replay.Frames.Count}|{presses}|{firstPress:F0}|{lastPress:F0}|{hash}");
        }

        public bool FixtureHitLighting => fixtureMode && LocalConfig.Get<bool>(OsuSetting.HitLighting);

        public void SetFixtureHitLighting(bool value)
        {
            if (fixtureMode)
                LocalConfig.SetValue(OsuSetting.HitLighting, value);
        }

        public bool OpenFixtureEditor()
        {
            if (ScreenStack?.CurrentScreen is not SoloSongSelect select ||
                Beatmap.Value?.BeatmapInfo.Metadata.Title != "Local Browser Timing Fixture")
                return false;
            var selected = Beatmap.Value.BeatmapInfo;
            Schedule(() => select.Edit(selected));
            return true;
        }

        public Task<bool> SaveFixtureEditor()
        {
            if (ScreenStack?.CurrentScreen is not Editor editor)
                return Task.FromResult(false);
            var result = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            Schedule(() =>
            {
                try { result.TrySetResult(editor.SaveBrowserIntegrationFixture()); }
                catch (Exception ex) { result.TrySetException(ex); }
            });
            return result.Task;
        }

        public void SuppressFirstRunForFixture()
        {
            fixtureMode = true;
            LocalConfig.SetValue(OsuSetting.ShowFirstRunSetup, false);
        }

        public void ShowImportedBeatmap(int rulesetId)
        {
            if (lastImportedBeatmap == null || rulesetId is < 0 or > 3)
                return;
            var set = lastImportedBeatmap.PerformRead(model => model.Detach());
            Schedule(() => PresentBeatmap(set, difficulty => difficulty.Ruleset.OnlineID == rulesetId));
        }

        public string SaveLibrary(string root, BrowserLibrarySnapshot.CaptureTimings? timings,
                                  Func<byte[], int, bool>? tryBrowserEncode = null, bool verifyBrowserEncode = false)
        {
            long configStart = timings == null ? 0 : System.Diagnostics.Stopwatch.GetTimestamp();
            LocalConfig.Save();
            if (timings != null)
                timings.ConfigMs = System.Diagnostics.Stopwatch.GetElapsedTime(configStart).TotalMilliseconds;
            return BrowserLibrarySnapshot.Capture(root, path =>
                Dependencies.Get<RealmAccess>().Run(db => db.WriteCopy(new Realms.RealmConfiguration(path))), timings, tryBrowserEncode, verifyBrowserEncode);
        }

        public int CountLocalScores() => Dependencies.Get<RealmAccess>().Run(db => db.All<ScoreInfo>().Count());

        public string ReadImportedBeatmap(Guid id, string root)
            => Dependencies.Get<RealmAccess>().Run(db =>
            {
                var set = db.Find<BeatmapSetInfo>(id);
                return set == null || set.DeletePending ? string.Empty : describe(set, root);
            });

        public string ReadImportedBeatmapParity(Guid id) => Dependencies.Get<RealmAccess>().Run(db =>
        {
            var set = db.Find<BeatmapSetInfo>(id);
            if (set == null || set.DeletePending)
                return string.Empty;

            var shape = new
            {
                set.OnlineID,
                set.Hash,
                files = set.Files.OrderBy(f => f.Filename, StringComparer.Ordinal).Select(f => new { f.Filename, f.File.Hash }).ToArray(),
                maps = set.Beatmaps.Select(b => new
                {
                    b.OnlineID, b.Hash, b.MD5Hash, b.DifficultyName, b.BeatDivisor, b.EndTimeObjectCount, b.TotalObjectCount,
                    ruleset = b.Ruleset.OnlineID,
                    values = new[] { b.Difficulty.DrainRate, b.Difficulty.CircleSize, b.Difficulty.OverallDifficulty, b.Difficulty.ApproachRate,
                                    b.Difficulty.SliderMultiplier, b.Difficulty.SliderTickRate },
                    metadata = new
                    {
                        b.Metadata.Title, b.Metadata.TitleUnicode, b.Metadata.Artist, b.Metadata.ArtistUnicode,
                        b.Metadata.Author.OnlineID, b.Metadata.Author.Username, b.Metadata.Source, b.Metadata.Tags,
                        b.Metadata.PreviewTime, b.Metadata.AudioFile, b.Metadata.BackgroundFile,
                    },
                }).ToArray(),
            };
            return Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(shape)));
        });

        private static string describe(BeatmapSetInfo set, string? root = null)
            => System.Text.Json.JsonSerializer.Serialize(new
            {
                id = set.ID,
                title = set.Metadata.Title,
                difficulties = set.Beatmaps.Count,
                difficultyNames = set.Beatmaps.Select(beatmap => beatmap.DifficultyName).ToArray(),
                files = set.Files.Count,
                filesPresent = root == null ? (int?)null : set.Files.Count(file => File.Exists(Path.Combine(root, "files", file.File.GetStoragePath()))),
                rulesets = set.Beatmaps.Select(beatmap => beatmap.Ruleset.OnlineID).Distinct().Order().ToArray(),
            });

        public async Task<string> ImportArchive(Stream archive, string name)
        {
            var imported = await BeatmapManager.Import(new ImportTask(archive, name)).ConfigureAwait(false);
            if (imported == null)
                throw new InvalidDataException("osu!lazer did not import this beatmap archive.");

            lastImportedBeatmap = imported;
            return imported.PerformRead(set => describe(set));
        }

        public async Task<string> ImportSkin(Stream archive, string name)
        {
            var imported = await SkinManager.Import(new ImportTask(archive, name)).ConfigureAwait(false);
            if (imported == null)
                throw new InvalidDataException("osu!lazer did not import this .osk archive.");

            return imported.PerformRead(skin => System.Text.Json.JsonSerializer.Serialize(new
            {
                kind = "skin", id = skin.ID, name = skin.Name, files = skin.Files.Count,
            }));
        }

        public string ReadFixtureSkin(Guid id, string root)
        {
            if (!fixtureMode)
                return string.Empty;
            Guid selected = SkinManager.CurrentSkinInfo.Value.ID;
            return Dependencies.Get<RealmAccess>().Run(db =>
            {
                var skin = db.Find<SkinInfo>(id);
                if (skin == null || skin.DeletePending || skin.Name != "Local Browser Skin Fixture")
                    return string.Empty;
                return System.Text.Json.JsonSerializer.Serialize(new
                {
                    id = skin.ID, name = skin.Name, files = skin.Files.Count,
                    filesPresent = skin.Files.Count(file => File.Exists(Path.Combine(root, "files", file.File.GetStoragePath()))),
                    selected = selected == skin.ID,
                });
            });
        }

        public void SelectFixtureSkin(Guid id) => Schedule(() =>
        {
            if (!fixtureMode)
                return;
            var skin = SkinManager.GetAllUsableSkins().FirstOrDefault(available =>
                available.PerformRead(model => model.ID == id && model.Name == "Local Browser Skin Fixture"));
            if (skin != null)
                SkinManager.CurrentSkinInfo.Value = skin;
        });

        public LazerBrowserGame()
        {
            // There is no online session in the local browser port. DummyAPIAccess defaults to
            // Online, which would make SoloPlayer wait for an unsupported score-token request.
            var localApi = new osu.Game.Online.API.DummyAPIAccess();
            localApi.SetState(osu.Game.Online.API.APIState.Offline);
            API = localApi;
        }

        protected override void LoadComplete()
        {
            base.LoadComplete();
            scoreNotifications = Dependencies.Get<RealmAccess>().RegisterForNotifications(
                db => db.All<ScoreInfo>(), (_, changes) =>
                {
                    if (changes != null)
                        ScoreCheckpointVersion++;
                });
            keyBindingNotifications = Dependencies.Get<RealmAccess>().RegisterForNotifications(
                db => db.All<osu.Game.Input.Bindings.RealmKeyBinding>(), (_, changes) =>
                {
                    if (changes != null)
                        ScoreCheckpointVersion++;
                });
        }

        protected override void Dispose(bool isDisposing)
        {
            if (isDisposing)
            {
                scoreNotifications?.Dispose();
                keyBindingNotifications?.Dispose();
            }
            base.Dispose(isDisposing);
        }

        protected override void Update()
        {
            base.Update();
            Updates++;
            MenuReached |= ScreenStack?.CurrentScreen is osu.Game.Screens.Menu.MainMenu;
        }
    }
}
