using System;
using System.Linq;
using System.Runtime.InteropServices.JavaScript;
using System.Threading.Tasks;
using osu.Framework.Allocation;
using osu.Game.Database;
using osu.Game.Rulesets;
using osu.Game.Rulesets.Mods;
using osu.Game.Rulesets.Osu.Mods;
using osu.Game.Screens.Select;

internal static partial class BrowserLazerEntry
{
    [JSExport]
    [return: JSMarshalAs<JSType.Promise<JSType.String>>]
    internal static async Task<string> FixturePresetLiveCommand(string operation, bool explicitlyEnabled)
        => explicitlyEnabled && scene != null ? await scene.RunFixturePresetLiveCommand(operation) : "disabled";

    private sealed partial class LazerBrowserGame
    {
        private static readonly Guid fixture_preset_a = new("5e5dd4e0-fd5c-493e-978b-fd012e8687a1");
        private static readonly Guid fixture_preset_b = new("5e5dd4e0-fd5c-493e-978b-fd012e8687b2");

        public Task<string> RunFixturePresetLiveCommand(string operation)
        {
            var result = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            Schedule(() =>
            {
                try
                {
                    if (!OperatingSystem.IsBrowser() || !fixtureMode || ScreenStack?.CurrentScreen is not SoloSongSelect select
                        || CurrentRulesetId != 0 || Beatmap.Value?.BeatmapInfo.Metadata is not { Title: "Local Browser Timing Fixture", Artist: "Synthetic Sine Clicks" })
                    {
                        result.TrySetResult("disabled");
                        return;
                    }

                    string panels = select.BrowserFixturePresetPanels(fixture_preset_a, fixture_preset_b);
                    if (operation == "read" || !panels.StartsWith("open|", StringComparison.Ordinal))
                    {
                        result.TrySetResult(panels);
                        return;
                    }

                    Dependencies.Get<RealmAccess>().Write(db =>
                    {
                        switch (operation)
                        {
                            case "create":
                                if (db.Find<ModPreset>(fixture_preset_a) != null || db.Find<ModPreset>(fixture_preset_b) != null || db.All<ModPreset>().Count() != 0)
                                    throw new InvalidOperationException("Preset smoke requires a fresh synthetic library.");
                                var ruleset = db.Find<RulesetInfo>("osu") ?? throw new InvalidOperationException("Standard ruleset missing.");
                                db.Add(new ModPreset { ID = fixture_preset_b, Name = "B-fixture", Description = "second", Ruleset = ruleset, Mods = new[] { new OsuModHidden() } });
                                db.Add(new ModPreset { ID = fixture_preset_a, Name = "A-fixture", Description = "first", Ruleset = ruleset, Mods = new[] { new OsuModHidden() } });
                                break;

                            case "rename":
                                var preset = db.Find<ModPreset>(fixture_preset_b) ?? throw new InvalidOperationException("Fixture preset missing.");
                                preset.Name = "0B-fixture";
                                preset.Description = "renamed";
                                break;

                            case "delete":
                                foreach (var id in new[] { fixture_preset_a, fixture_preset_b })
                                    (db.Find<ModPreset>(id) ?? throw new InvalidOperationException("Fixture preset missing.")).DeletePending = true;
                                break;

                            default:
                                throw new ArgumentOutOfRangeException(nameof(operation));
                        }
                    });

                    result.TrySetResult("written");
                }
                catch (Exception ex) { result.TrySetException(ex); }
            });
            return result.Task;
        }
    }
}
