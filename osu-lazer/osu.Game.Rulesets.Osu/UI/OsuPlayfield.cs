// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Linq;
using osu.Framework.Allocation;
using osu.Framework.Graphics;
using osu.Framework.Graphics.Containers;
using osu.Framework.Graphics.Primitives;
using osu.Game.Beatmaps;
using osu.Game.Rulesets.Judgements;
using osu.Game.Rulesets.Mods;
using osu.Game.Rulesets.Objects;
using osu.Game.Rulesets.Objects.Drawables;
using osu.Game.Rulesets.Objects.Legacy;
using osu.Game.Rulesets.Osu.Beatmaps;
using osu.Game.Rulesets.Osu.Configuration;
using osu.Game.Rulesets.Osu.Mods;
using osu.Game.Rulesets.Osu.Objects;
using osu.Game.Rulesets.Osu.Objects.Drawables;
using osu.Game.Rulesets.Osu.Objects.Drawables.Connections;
using osu.Game.Rulesets.Osu.UI.Cursor;
using osu.Game.Rulesets.Scoring;
using osu.Game.Rulesets.UI;
using osu.Game.Screens.Play;
using osuTK;

namespace osu.Game.Rulesets.Osu.UI
{
    [Cached]
    public partial class OsuPlayfield : Playfield
    {
        private readonly Container borderContainer;
        private readonly PlayfieldBorder playfieldBorder;
        private readonly ProxyContainer approachCircles;
        private readonly ProxyContainer spinnerProxies;
        private readonly JudgementContainer<DrawableOsuJudgement> judgementLayer;

        private readonly JudgementPooler<DrawableOsuJudgement> judgementPooler;

        // For osu! gameplay, everything is always on screen.
        // Skipping masking calculations improves performance in intense beatmaps (ie. https://osu.ppy.sh/beatmapsets/150945#osu/372245)
        public override bool UpdateSubTreeMasking() => false;

        public SmokeContainer Smoke { get; }
        public FollowPointRenderer FollowPoints { get; }

        public static readonly Vector2 BASE_SIZE = new Vector2(512, 384);

        protected override GameplayCursorContainer? CreateCursor() => new OsuCursorContainer();

        public override Quad SkinnableComponentScreenSpaceDrawQuad => playfieldBorder.ScreenSpaceDrawQuad;

        private readonly Container judgementAboveHitObjectLayer;

        // A/B fixture opt-in only. Native/desktop and ordinary browser sessions use the stock path.
        public static bool BrowserLazyCircleJudgementPoolsEnabled { get; set; }

        public OsuPlayfield()
        {
            Anchor = Anchor.Centre;
            Origin = Anchor.Centre;

            InternalChildren = new Drawable[]
            {
                borderContainer = new Container
                {
                    RelativeSizeAxes = Axes.Both,
                    Child = playfieldBorder = new PlayfieldBorder { RelativeSizeAxes = Axes.Both },
                },
                Smoke = new SmokeContainer { RelativeSizeAxes = Axes.Both },
                spinnerProxies = new ProxyContainer { RelativeSizeAxes = Axes.Both },
                FollowPoints = new FollowPointRenderer { RelativeSizeAxes = Axes.Both },
                judgementLayer = new JudgementContainer<DrawableOsuJudgement> { RelativeSizeAxes = Axes.Both },
                HitObjectContainer,
                judgementAboveHitObjectLayer = new Container { RelativeSizeAxes = Axes.Both },
                approachCircles = new ProxyContainer { RelativeSizeAxes = Axes.Both },
            };

            HitPolicy = new StartTimeOrderedHitPolicy();

            AddInternal(judgementPooler = new JudgementPooler<DrawableOsuJudgement>(new[]
            {
                HitResult.Great,
                HitResult.Ok,
                HitResult.Meh,
                HitResult.Miss,
                HitResult.LargeTickHit,
                HitResult.SliderTailHit,
                HitResult.LargeTickMiss,
                HitResult.IgnoreMiss,
            }, onJudgementLoaded, OperatingSystem.IsBrowser() && BrowserLazyCircleJudgementPoolsEnabled
                ? selectBrowserLazyCircleJudgements
                : null));

            NewResult += onNewResult;
        }

        private Predicate<HitResult>? selectBrowserLazyCircleJudgements(IReadOnlyDependencyContainer dependencies)
        {
            // JudgementPooler loads before OsuPlayfield's own dependency loader. Resolve from its
            // inherited scope rather than reading the later object-family prefill decision.
            if (GetType() != typeof(OsuPlayfield) || dependencies.Get<Player>() is not SoloPlayer player
                || player.GetType() != typeof(SoloPlayer)
                || player.GameplayState?.Ruleset.GetType() != typeof(OsuRuleset)
                || player.Ruleset.Value?.OnlineID != 0
                || player.Beatmap.Value?.BeatmapInfo is not { OnlineID: <= 0, Ruleset.OnlineID: 0, BeatmapSet.OnlineID: <= 0 } source
                || source.ID == Guid.Empty
                || dependencies.Get<IBeatmap>() is not OsuBeatmap beatmap
                || beatmap.GetType() != typeof(OsuBeatmap)
                || beatmap.BeatmapInfo.ID != source.ID || beatmap.BeatmapInfo.Ruleset?.OnlineID != 0
                || dependencies.Get<IReadOnlyList<Mod>>() is not { } mods
                || (mods.Count != 0 && (mods.Count != 1 || mods[0]?.GetType() != typeof(OsuModNoFail)))
                || beatmap.HitObjects.Count == 0
                || beatmap.HitObjects.Any(o => o.GetType() != typeof(HitCircle) || o.NestedHitObjects.Count != 0))
                return null;

            // Exact HitCircle/OsuHitWindows use Great, Ok, Meh and Miss only. Keep the
            // other registrations intact, so an unexpected request still creates the original drawable.
            return static result => result is HitResult.LargeTickHit or HitResult.SliderTailHit
                or HitResult.LargeTickMiss or HitResult.IgnoreMiss;
        }

        private IHitPolicy hitPolicy;

        public IHitPolicy HitPolicy
        {
            get => hitPolicy;
            [MemberNotNull(nameof(hitPolicy))]
            set
            {
                hitPolicy = value ?? throw new ArgumentNullException(nameof(value));
                hitPolicy.HitObjectContainer = HitObjectContainer;
            }
        }

        protected override void OnNewDrawableHitObject(DrawableHitObject drawable)
        {
            ((DrawableOsuHitObject)drawable).CheckHittable = hitPolicy.CheckHittable;

            Debug.Assert(!drawable.IsLoaded, $"Already loaded {nameof(DrawableHitObject)} is added to {nameof(OsuPlayfield)}");
            drawable.OnLoadComplete += onDrawableHitObjectLoaded;
        }

        private void onDrawableHitObjectLoaded(Drawable drawable)
        {
            // note: `Slider`'s `ProxiedLayer` is added when its nested `DrawableHitCircle` is loaded.
            switch (drawable)
            {
                case DrawableSpinner:
                    spinnerProxies.Add(drawable.CreateProxy());
                    break;

                case DrawableHitCircle hitCircle:
                    approachCircles.Add(hitCircle.ProxiedLayer.CreateProxy());
                    break;
            }
        }

        private void onJudgementLoaded(DrawableOsuJudgement judgement)
        {
            judgementAboveHitObjectLayer.Add(judgement.ProxiedAboveHitObjectsContent);
        }

        [BackgroundDependencyLoader]
        private void load(OsuRulesetConfigManager? config, IBeatmap? beatmap, Player? player, IReadOnlyList<Mod>? mods)
        {
            config?.BindWith(OsuRulesetSetting.PlayfieldBorderStyle, playfieldBorder.PlayfieldBorderStyle);

            var osuBeatmap = (OsuBeatmap?)beatmap;

            // Keep normal pool registrations and limits; only avoid prefill of object families
            // that a verified stock solo Standard chart cannot request.
            bool prefillSliders = true;
            bool prefillSpinners = true;
            if (OperatingSystem.IsBrowser()
                && GetType() == typeof(OsuPlayfield)
                && player?.GetType() == typeof(SoloPlayer)
                && osuBeatmap != null
                && osuBeatmap.GetType() == typeof(OsuBeatmap)
                && osuBeatmap.HitObjects.Count > 0
                && mods != null
                && (mods.Count == 0 || (mods.Count == 1 && mods[0].GetType() == typeof(OsuModNoFail))))
            {
                prefillSliders = false;
                prefillSpinners = false;
                foreach (var hitObject in osuBeatmap.HitObjects)
                {
                    Type type = hitObject.GetType();
                    if (type == typeof(Slider))
                        prefillSliders = true;
                    else if (type == typeof(Spinner))
                        prefillSpinners = true;
                    else if (type != typeof(HitCircle))
                    {
                        prefillSliders = prefillSpinners = true;
                        break;
                    }
                }
            }

            BrowserSubtreeLoadPhase?.Invoke("before-standard-hitobject-pools");
            RegisterBrowserDeferredPool<HitCircle, DrawableHitCircle>(20, 100);
            BrowserSubtreeLoadPhase?.Invoke("load-hitcircle-pool-20");

            // handle edge cases where a beatmap has a slider with many repeats.
            int maxRepeatsOnOneSlider = 0;
            int maxTicksOnOneSlider = 0;

            if (osuBeatmap != null)
            {
                foreach (var slider in osuBeatmap.HitObjects.OfType<Slider>())
                {
                    maxRepeatsOnOneSlider = Math.Max(maxRepeatsOnOneSlider, slider.RepeatCount);
                    maxTicksOnOneSlider = Math.Max(maxTicksOnOneSlider, slider.NestedHitObjects.OfType<SliderTick>().Count());
                }
            }

            BrowserSubtreeLoadPhase?.Invoke("scan-slider-nested-counts");
            int sliderInitialSize = prefillSliders ? 20 : 0;
            int sliderTickInitialSize = prefillSliders ? Math.Max(maxTicksOnOneSlider, 20) : 0;
            int sliderRepeatInitialSize = prefillSliders ? Math.Max(maxRepeatsOnOneSlider, 20) : 0;
            RegisterBrowserDeferredPool<Slider, DrawableSlider>(sliderInitialSize, 100, includeInSliderTrial: true);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-slider-pool-{sliderInitialSize}");
            RegisterBrowserDeferredPool<SliderHeadCircle, DrawableSliderHead>(sliderInitialSize, 100);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-slider-head-pool-{sliderInitialSize}");
            RegisterBrowserDeferredPool<SliderTailCircle, DrawableSliderTail>(sliderInitialSize, 100);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-slider-tail-pool-{sliderInitialSize}");
            RegisterBrowserDeferredPool<SliderTick, DrawableSliderTick>(sliderTickInitialSize, Math.Max(maxTicksOnOneSlider, 200));
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-slider-tick-pool-{sliderTickInitialSize}");
            RegisterBrowserDeferredPool<SliderRepeat, DrawableSliderRepeat>(sliderRepeatInitialSize, Math.Max(maxRepeatsOnOneSlider, 200), includeInSliderTrial: true);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-slider-repeat-pool-{sliderRepeatInitialSize}");

            int spinnerInitialSize = prefillSpinners ? 2 : 0;
            int spinnerTickInitialSize = prefillSpinners ? 10 : 0;
            RegisterBrowserDeferredPool<Spinner, DrawableSpinner>(spinnerInitialSize, 20);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-spinner-pool-{spinnerInitialSize}");
            RegisterBrowserDeferredPool<SpinnerTick, DrawableSpinnerTick>(spinnerTickInitialSize, 200);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-spinner-tick-pool-{spinnerTickInitialSize}");
            RegisterBrowserDeferredPool<SpinnerBonusTick, DrawableSpinnerBonusTick>(spinnerTickInitialSize, 200);
            if (BrowserSubtreeLoadPhase != null)
                BrowserSubtreeLoadPhase($"load-spinner-bonus-pool-{spinnerTickInitialSize}");

            if (beatmap != null)
                ApplyCircleSizeToPlayfieldBorder(beatmap);
        }

        protected void ApplyCircleSizeToPlayfieldBorder(IBeatmap beatmap)
        {
            borderContainer.Padding = new MarginPadding(OsuHitObject.OBJECT_RADIUS * -LegacyRulesetExtensions.CalculateScaleFromCircleSize(beatmap.Difficulty.CircleSize, true));
        }

        protected override HitObjectLifetimeEntry CreateLifetimeEntry(HitObject hitObject) => new OsuHitObjectLifetimeEntry(hitObject);

        protected override void OnHitObjectAdded(HitObject hitObject)
        {
            base.OnHitObjectAdded(hitObject);
            FollowPoints.AddFollowPoints((OsuHitObject)hitObject);
        }

        protected override void OnHitObjectRemoved(HitObject hitObject)
        {
            base.OnHitObjectRemoved(hitObject);
            FollowPoints.RemoveFollowPoints((OsuHitObject)hitObject);
        }

        private void onNewResult(DrawableHitObject judgedObject, JudgementResult result)
        {
            // Hitobjects that block future hits should miss previous hitobjects if they're hit out-of-order.
            hitPolicy.HandleHit(judgedObject);

            if (!judgedObject.DisplayResult || !DisplayJudgements.Value)
                return;

            var explosion = judgementPooler.Get(result.Type, doj => doj.Apply(result, judgedObject));

            if (explosion == null)
                return;

            judgementLayer.Add(explosion);

            // the proxied content is added to judgementAboveHitObjectLayer once, on first load, and never removed from it.
            // ensure that ordering is consistent with expectations (latest judgement should be front-most).
            judgementAboveHitObjectLayer.ChangeChildDepth(explosion.ProxiedAboveHitObjectsContent, (float)-result.TimeAbsolute);
        }

        public override bool ReceivePositionalInputAt(Vector2 screenSpacePos) => HitObjectContainer.ReceivePositionalInputAt(screenSpacePos);

        private OsuResumeOverlay.OsuResumeOverlayInputBlocker? resumeInputBlocker;

        public void AttachResumeOverlayInputBlocker(OsuResumeOverlay.OsuResumeOverlayInputBlocker resumeInputBlocker)
        {
            Debug.Assert(this.resumeInputBlocker == null);
            this.resumeInputBlocker = resumeInputBlocker;
            AddInternal(resumeInputBlocker);
        }

        private partial class ProxyContainer : LifetimeManagementContainer
        {
            public void Add(Drawable proxy) => AddInternal(proxy);
        }

        private class OsuHitObjectLifetimeEntry : HitObjectLifetimeEntry
        {
            public OsuHitObjectLifetimeEntry(HitObject hitObject)
                : base(hitObject)
            {
                // Prevent past objects in idles states from remaining alive as their end times are skipped in non-frame-stable contexts.
                LifetimeEnd = HitObject.GetEndTime() + HitObject.HitWindows.WindowFor(HitResult.Miss);
            }

            protected override double InitialLifetimeOffset => ((OsuHitObject)HitObject).TimePreempt;
        }
    }
}
