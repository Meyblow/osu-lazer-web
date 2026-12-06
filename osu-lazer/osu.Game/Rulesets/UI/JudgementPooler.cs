// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using osu.Framework.Allocation;
using osu.Framework.Graphics.Containers;
using osu.Framework.Graphics.Pooling;
using osu.Game.Rulesets.Judgements;
using osu.Game.Rulesets.Objects;
using osu.Game.Rulesets.Scoring;

namespace osu.Game.Rulesets.UI
{
    /// <summary>
    /// Handles the task of preparing poolable drawable judgements for gameplay usage.
    /// </summary>
    /// <typeparam name="T">The drawable judgement type.</typeparam>
    public partial class JudgementPooler<T> : CompositeComponent
        where T : DrawableJudgement, new()
    {
        private readonly IDictionary<HitResult, DrawablePool<T>> poolDictionary = new Dictionary<HitResult, DrawablePool<T>>();

        private readonly IEnumerable<HitResult> usableHitResults;
        private readonly Action<T>? onJudgementInitialLoad;
        private readonly Func<IReadOnlyDependencyContainer, Predicate<HitResult>?>? selectLazyResults;

        public JudgementPooler(IEnumerable<HitResult> usableHitResults, Action<T>? onJudgementInitialLoad = null)
            : this(usableHitResults, onJudgementInitialLoad, null)
        {
        }

        public JudgementPooler(IEnumerable<HitResult> usableHitResults, Action<T>? onJudgementInitialLoad,
                               Func<IReadOnlyDependencyContainer, Predicate<HitResult>?>? selectLazyResults)
        {
            this.usableHitResults = usableHitResults;
            this.onJudgementInitialLoad = onJudgementInitialLoad;
            this.selectLazyResults = selectLazyResults;
        }

        public T? Get(HitResult result, Action<T>? setupAction)
        {
            if (!poolDictionary.TryGetValue(result, out var pool))
                return null;

            return pool.Get(setupAction);
        }

        [BackgroundDependencyLoader(true)]
        private void load(Playfield? playfield)
        {
            var recordPhase = playfield?.BrowserSubtreeLoadPhase;
            recordPhase?.Invoke("before-judgement-pools");
            var lazyResults = selectLazyResults?.Invoke(Dependencies);
            foreach (HitResult result in usableHitResults)
            {
                int initialCount = lazyResults?.Invoke(result) == true ? 0 : initial_judgement_count;
                bool defer = playfield?.BrowserDeferAllGameplayPoolSeeds == true;
                var pool = new DrawableJudgementPool(result, onJudgementInitialLoad, initialCount, defer);
                poolDictionary.Add(result, pool);
                AddInternal(pool);
                if (defer && initialCount > 0)
                    playfield!.ScheduleBrowserPoolSeed(pool.PrepareNextDeferredDrawable);
                if (recordPhase != null)
                    recordPhase($"load-judgement-pool-{result}-{initialCount}");
            }
        }

        private const int initial_judgement_count = 20;

        private partial class DrawableJudgementPool : DrawablePool<T>
        {
            private readonly HitResult result;
            private readonly Action<T>? onLoaded;

            public DrawableJudgementPool(HitResult result, Action<T>? onLoaded, int initialCount, bool defer)
                : base(initialCount, null, defer)
            {
                this.result = result;
                this.onLoaded = onLoaded;
            }

            protected override T CreateNewDrawable()
            {
                var judgement = base.CreateNewDrawable();

                // just a placeholder to initialise the correct drawable hierarchy for this pool.
                judgement.Apply(new JudgementResult(new HitObject(), new Judgement()) { Type = result }, null);

                onLoaded?.Invoke(judgement);

                return judgement;
            }
        }
    }
}
