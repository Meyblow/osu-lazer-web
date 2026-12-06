// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using osu.Framework.Allocation;
using osu.Framework.Bindables;
using osu.Framework.Graphics;
using osu.Framework.Input.Events;
using osu.Game.Database;
using osu.Game.Graphics;
using osu.Game.Localisation;
using osu.Game.Rulesets;
using osu.Game.Rulesets.Mods;
using osuTK;
using osuTK.Input;
using Realms;

namespace osu.Game.Overlays.Mods
{
    public partial class ModPresetColumn : ModSelectColumn
    {
        [Resolved]
        private RealmAccess realm { get; set; } = null!;

        [Resolved]
        private IBindable<RulesetInfo> ruleset { get; set; } = null!;

        private const float contracted_width = WIDTH - 120;

        private readonly Key[] toggleKeys = { Key.Number1, Key.Number2, Key.Number3, Key.Number4, Key.Number5, Key.Number6, Key.Number7, Key.Number8, Key.Number9, Key.Number0 };

        [BackgroundDependencyLoader]
        private void load(OsuColour colours)
        {
            AccentColour = colours.Orange1;
            HeaderText = ModSelectOverlayStrings.PersonalPresets;

            AddPresetButton addPresetButton;
            ItemsFlow.Add(addPresetButton = new AddPresetButton());
            ItemsFlow.SetLayoutPosition(addPresetButton, float.PositiveInfinity);
        }

        protected override void LoadComplete()
        {
            base.LoadComplete();

            ruleset.BindValueChanged(_ => rulesetChanged(), true);

            Width = contracted_width;
        }

        private IDisposable? presetSubscription;

        public static bool BrowserFixtureCallbackProbeEnabled { get; set; }
        private bool browserCallbackFailureReported;

        private int browserSubscriptionGeneration;

        private static IQueryable<ModPreset> queryPresets(Realm database, string rulesetName)
            => database.All<ModPreset>()
                       .Filter($"{nameof(ModPreset.Ruleset)}.{nameof(RulesetInfo.ShortName)} == $0"
                               + $" && {nameof(ModPreset.DeletePending)} == false", rulesetName)
                       .OrderBy(preset => preset.Name);

        private void rulesetChanged()
        {
            bool browser = OperatingSystem.IsBrowser();
            int generation = browser ? Interlocked.Increment(ref browserSubscriptionGeneration) : 0;
            presetSubscription?.Dispose();

            if (!browser)
            {
                presetSubscription = realm.RegisterForNotifications(r => queryPresets(r, ruleset.Value.ShortName), asyncLoadPanels);
                return;
            }

            cancellationTokenSource?.Cancel();
            string rulesetName = ruleset.Value.ShortName;
            var scheduler = Scheduler;
            bool probe = BrowserFixtureCallbackProbeEnabled;
            int latestSignal = 0;

            if (probe)
                Console.WriteLine("[mod preset callback] registration begin");
            presetSubscription = realm.RegisterForNotifications(r => queryPresets(r, rulesetName), queueNotification);
            if (probe)
                Console.WriteLine("[mod preset callback] registration returned");

            void queueNotification(IRealmCollection<ModPreset> presets, ChangeSet? changes)
            {
                if (generation != Volatile.Read(ref browserSubscriptionGeneration))
                    return;

                // Browser Realm's native callback can run outside the drawable update
                // context. Carry only the reset signal; never queue its live collection
                // or ChangeSet. Read a fresh snapshot on the drawable's update thread.
                bool reset = presets is RealmResetEmptySet<ModPreset>;
                int signal = Interlocked.Increment(ref latestSignal);
                if (probe)
                    Console.WriteLine(reset
                        ? "[mod preset callback] managed entry (reset)"
                        : changes == null ? "[mod preset callback] managed entry (initial)" : "[mod preset callback] managed entry (changes)");

                scheduler.Add(() =>
                {
                    if (!isCurrent())
                        return;

                    if (!probe)
                    {
                        refreshBrowserPresetPanels(reset, rulesetName, isCurrent);
                        return;
                    }

                    try
                    {
                        Console.WriteLine("[mod preset callback] update-thread refresh begin");
                        refreshBrowserPresetPanels(reset, rulesetName, isCurrent);
                        Console.WriteLine("[mod preset callback] update-thread refresh returned");
                    }
                    catch (Exception ex)
                    {
                        if (!browserCallbackFailureReported)
                        {
                            browserCallbackFailureReported = true;
                            Console.Error.WriteLine("[mod preset callback failure] " + ex.GetType().FullName + ": " + ex.Message);
                        }
                    }
                });

                bool isCurrent() => !IsDisposed && generation == Volatile.Read(ref browserSubscriptionGeneration)
                                                 && signal == Volatile.Read(ref latestSignal);
            }
        }

        private void refreshBrowserPresetPanels(bool reset, string rulesetName, Func<bool> isCurrent)
        {
            Live<ModPreset>[] snapshot = reset
                ? Array.Empty<Live<ModPreset>>()
                : realm.Run(r => queryPresets(r, rulesetName).AsEnumerable().Select(preset => preset.ToLive(realm)).ToArray());

            if (!isCurrent())
                return;

            cancellationTokenSource?.Cancel();
            if (beginPanelRefresh(snapshot.Length > 0))
                queuePanelLoad(snapshot.Length, index => snapshot[index], isCurrent);
        }

        private CancellationTokenSource? cancellationTokenSource;

        private Task? latestLoadTask;
        internal bool ItemsLoaded => latestLoadTask?.IsCompleted == true;

        private void asyncLoadPanels(IRealmCollection<ModPreset> presets, ChangeSet? changes)
        {
            cancellationTokenSource?.Cancel();
            if (beginPanelRefresh(presets.Any()))
                queuePanelLoad(presets.Count, index => presets[index].ToLive(realm));
        }

        private bool beginPanelRefresh(bool hasPresets)
        {
            this.ResizeWidthTo(hasPresets ? WIDTH : contracted_width, 200, Easing.OutQuint);

            if (!hasPresets)
                removeAndDisposePresetPanels();

            return hasPresets;
        }

        private void queuePanelLoad(int count, Func<int, Live<ModPreset>> getPreset, Func<bool>? isCurrent = null)
        {
            var panels = new List<ModPresetPanel>(count);
            for (int i = 0; i < count; i++)
            {
                panels.Add(new ModPresetPanel(getPreset(i))
                {
                    Index = i < 10 ? (i + 1) % 10 : null,
                    Shear = Vector2.Zero,
                });
            }

            latestLoadTask = LoadComponentsAsync(panels, loaded =>
            {
                if (isCurrent != null && !isCurrent())
                {
                    foreach (var panel in loaded)
                        panel.Dispose();
                    return;
                }

                removeAndDisposePresetPanels();
                ItemsFlow.AddRange(loaded);
            }, (cancellationTokenSource = new CancellationTokenSource()).Token);
        }

        private void removeAndDisposePresetPanels()
        {
            foreach (var panel in ItemsFlow.OfType<ModPresetPanel>().ToArray())
                panel.RemoveAndDisposeImmediately();
        }

        internal string ReadBrowserFixturePanels(Guid first, Guid second)
        {
            var panels = new List<string>();
            foreach (var panel in ItemsFlow.OfType<ModPresetPanel>())
            {
                if (!panel.IsLoaded || !panel.IsPresent)
                    return "waiting";

                var id = panel.Preset.ID;
                if (id != first && id != second)
                    return "unexpected";

                panels.Add(FormattableString.Invariant($"{(id == first ? "A" : "B")}:{panel.Title}:{panel.Description}:{panel.Index}"));
            }

            return "open|" + string.Join("|", panels);
        }

        protected override bool OnKeyDown(KeyDownEvent e)
        {
            if (e.ControlPressed || e.AltPressed || e.SuperPressed || e.Repeat)
                return false;

            int index = Array.IndexOf(toggleKeys, e.Key);
            if (index < 0)
                return false;

            var panel = ItemsFlow.OfType<ModPresetPanel>().ElementAtOrDefault(index);
            if (panel == null)
                return false;

            panel.Toggle();

            return true;
        }

        protected override void Dispose(bool isDisposing)
        {
            if (OperatingSystem.IsBrowser())
            {
                Interlocked.Increment(ref browserSubscriptionGeneration);
                cancellationTokenSource?.Cancel();
            }

            base.Dispose(isDisposing);

            presetSubscription?.Dispose();
        }
    }
}
