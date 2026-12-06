// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Linq;
using osu.Game.Beatmaps;
using osu.Game.Rulesets.Difficulty;
using osu.Game.Rulesets.Difficulty.Preprocessing;
using osu.Game.Rulesets.Difficulty.Skills;
using osu.Game.Rulesets.Difficulty.Utils;
using osu.Game.Rulesets.Mods;
using osu.Game.Rulesets.Objects;
using osu.Game.Rulesets.Scoring;
using osu.Game.Rulesets.Scoring.Legacy;
using osu.Game.Rulesets.Osu.Difficulty.Preprocessing;
using osu.Game.Rulesets.Osu.Difficulty.Skills;
using osu.Game.Rulesets.Osu.Difficulty.Utils;
using osu.Game.Rulesets.Osu.Mods;
using osu.Game.Rulesets.Osu.Objects;
using osu.Game.Utils;

namespace osu.Game.Rulesets.Osu.Difficulty
{
    public class OsuDifficultyCalculator : DifficultyCalculator
    {
        public override int Version => 20260706;

        public static bool ProfileTimedCalculation { get; set; }

        public static bool BrowserAimStableMerge { get; set; }
        public static bool BrowserProgressiveCalculationEnabled { get; set; }
        public static bool VerifyBrowserTimedAttributes { get; set; }
        private readonly bool useProgressiveCalculation;
        private readonly bool useStablePeakMerge;
        private Dictionary<string, double>? timedProfile;
        private MemoryStream? timedAttributeBytes;
        private BinaryWriter? timedAttributeWriter;
        private ProgressiveBeatmapStatistics? progressiveStatistics;

        private void recordTimedAttributeDigest(IBeatmap beatmap, OsuDifficultyAttributes attributes)
        {
            if (!VerifyBrowserTimedAttributes || ReferenceEquals(beatmap, Beatmap))
                return;

            if (timedAttributeBytes == null)
            {
                timedAttributeBytes = new MemoryStream();
                timedAttributeWriter = new BinaryWriter(timedAttributeBytes);
            }

            timedAttributeWriter!.Write(beatmap.HitObjects.Count);
            foreach (var attribute in attributes.ToDatabaseAttributes())
            {
                timedAttributeWriter.Write(attribute.attributeId);
                timedAttributeWriter.Write(Convert.ToDouble(attribute.value));
            }
            timedAttributeWriter.Write(attributes.HitCircleCount);
            timedAttributeWriter.Write(attributes.SliderCount);
            timedAttributeWriter.Write(attributes.SpinnerCount);
            timedAttributeWriter.Write(attributes.FlashlightDifficulty);

            if (beatmap.HitObjects.Count == Beatmap.HitObjects.Count)
            {
                string hash = Convert.ToHexString(SHA256.HashData(timedAttributeBytes.GetBuffer().AsSpan(0, (int)timedAttributeBytes.Length)));
                Console.WriteLine($"Timed difficulty prefix digest: progressive={useProgressiveCalculation};count={beatmap.HitObjects.Count};sha256={hash}");
                timedAttributeWriter.Dispose();
                timedAttributeWriter = null;
                timedAttributeBytes = null;
            }
        }

        private void recordTimedProfile(string phase, ref long begin)
        {
            if (begin == 0)
                return;

            long end = Stopwatch.GetTimestamp();
            timedProfile ??= new Dictionary<string, double>();
            timedProfile.TryGetValue(phase, out double elapsed);
            timedProfile[phase] = elapsed + Stopwatch.GetElapsedTime(begin, end).TotalMilliseconds;
            begin = end;
        }

        public OsuDifficultyCalculator(IRulesetInfo ruleset, IWorkingBeatmap beatmap)
            : this(ruleset, beatmap, OperatingSystem.IsBrowser() && BrowserProgressiveCalculationEnabled)
        {
        }

        public OsuDifficultyCalculator(IRulesetInfo ruleset, IWorkingBeatmap beatmap, bool useProgressiveCalculation)
            : this(ruleset, beatmap, useProgressiveCalculation, OperatingSystem.IsBrowser() && BrowserAimStableMerge)
        {
        }

        public OsuDifficultyCalculator(IRulesetInfo ruleset, IWorkingBeatmap beatmap, bool useProgressiveCalculation, bool useStablePeakMerge)
            : base(ruleset, beatmap)
        {
            this.useProgressiveCalculation = useProgressiveCalculation;
            this.useStablePeakMerge = useStablePeakMerge;
        }

        protected override DifficultyAttributes CreateDifficultyAttributes(IBeatmap beatmap, Mod[] mods, Skill[] skills)
        {
            if (beatmap.HitObjects.Count == 0)
                return new OsuDifficultyAttributes { Mods = mods };

            long profileBegin = ProfileTimedCalculation ? Stopwatch.GetTimestamp() : 0;

            var aim = skills.OfType<Aim>().Single(a => a.IncludeSliders);
            var aimWithoutSliders = skills.OfType<Aim>().Single(a => !a.IncludeSliders);
            var speed = skills.OfType<Speed>().Single();
            var flashlight = skills.OfType<Flashlight>().SingleOrDefault();
            var reading = skills.OfType<Reading>().Single();

            double aimDifficultyValue = aim.DifficultyValue();
            double aimNoSlidersDifficultyValue = aimWithoutSliders.DifficultyValue();
            recordTimedProfile("aim-values", ref profileBegin);
            double speedDifficultyValue = speed.DifficultyValue();
            double readingDifficultyValue = reading.DifficultyValue();
            recordTimedProfile("harmonic-values", ref profileBegin);

            double aimDifficultStrainCount = aim.CountTopWeightedStrains(aimDifficultyValue);
            double speedDifficultStrainCount = speed.CountTopWeightedObjectDifficulties(speedDifficultyValue);
            double readingDifficultNoteCount = reading.CountTopWeightedObjectDifficulties(readingDifficultyValue);

            double speedNotes = speed.RelevantObjectCount();

            double aimNoSlidersTopWeightedSliderCount = aimWithoutSliders.CountTopWeightedSliders(aimNoSlidersDifficultyValue);
            double aimNoSlidersDifficultStrainCount = aimWithoutSliders.CountTopWeightedStrains(aimNoSlidersDifficultyValue);

            double aimTopWeightedSliderFactor = aimNoSlidersTopWeightedSliderCount / Math.Max(1, aimNoSlidersDifficultStrainCount - aimNoSlidersTopWeightedSliderCount);

            double speedTopWeightedSliderCount = speed.CountTopWeightedSliders(speedDifficultyValue);
            double speedTopWeightedSliderFactor = speedTopWeightedSliderCount / Math.Max(1, speedDifficultStrainCount - speedTopWeightedSliderCount);

            double difficultSliders = aim.GetDifficultSliders();
            recordTimedProfile("weighted-object-counts", ref profileBegin);

            ProgressiveBeatmapStatistics? statistics = null;
            if (useProgressiveCalculation && !ReferenceEquals(beatmap, Beatmap))
            {
                if (progressiveStatistics == null || !ReferenceEquals(progressiveStatistics.Source, beatmap))
                    progressiveStatistics = new ProgressiveBeatmapStatistics(WorkingBeatmap, beatmap);
                statistics = progressiveStatistics;
                statistics.Extend();
            }

            int hitCircleCount = statistics?.HitCircleCount ?? beatmap.HitObjects.Count(h => h is HitCircle);
            int sliderCount = statistics?.SliderCount ?? beatmap.HitObjects.Count(h => h is Slider);
            int spinnerCount = statistics?.SpinnerCount ?? beatmap.HitObjects.Count(h => h is Spinner);

            int totalHits = beatmap.HitObjects.Count;

            double aimRating = calculateAimDifficultyRating(aimDifficultyValue);
            double aimNoSlidersRating = calculateAimDifficultyRating(aimNoSlidersDifficultyValue);

            double sliderFactor = aimDifficultyValue > 0
                ? aimNoSlidersRating / aimRating
                : 1;

            double speedRating = calculateDifficultyRating(speedDifficultyValue);
            double readingRating = calculateDifficultyRating(readingDifficultyValue);

            double flashlightRating = 0.0;

            if (flashlight is not null)
                flashlightRating = calculateDifficultyRating(flashlight.DifficultyValue());

            double sliderNestedScorePerObject = statistics?.NestedScorePerObject ?? LegacyScoreUtils.CalculateNestedScorePerObject(beatmap, totalHits);
            double legacyScoreBaseMultiplier = statistics?.LegacyScoreBaseMultiplier ?? LegacyScoreUtils.CalculateDifficultyPeppyStars(WorkingBeatmap.Beatmap);

            var scoreAttributes = statistics?.LegacyScore ?? new OsuLegacyScoreSimulator().Simulate(WorkingBeatmap, beatmap);
            recordTimedProfile("legacy-and-object-counts", ref profileBegin);

            double baseAimPerformance = OsuPerformanceCalculator.DifficultyToPerformance(aimRating);
            double baseSpeedPerformance = HarmonicSkill.DifficultyToPerformance(speedRating);
            double baseReadingPerformance = HarmonicSkill.DifficultyToPerformance(readingRating);
            double baseFlashlightPerformance = Flashlight.DifficultyToPerformance(flashlightRating);
            double baseCognitionPerformance = SumCognitionDifficulty(baseReadingPerformance, baseFlashlightPerformance);

            double basePerformance = DiffUtils.Norm(OsuPerformanceCalculator.PERFORMANCE_NORM_EXPONENT, baseAimPerformance, baseSpeedPerformance, baseCognitionPerformance);

            double starRating = calculateStarRating(basePerformance);

            OsuDifficultyAttributes attributes = new OsuDifficultyAttributes
            {
                StarRating = starRating,
                Mods = mods,
                AimDifficulty = aimRating,
                AimDifficultSliderCount = difficultSliders,
                SpeedDifficulty = speedRating,
                SpeedNoteCount = speedNotes,
                FlashlightDifficulty = flashlightRating,
                ReadingDifficulty = readingRating,
                SliderFactor = sliderFactor,
                AimDifficultStrainCount = aimDifficultStrainCount,
                SpeedDifficultStrainCount = speedDifficultStrainCount,
                ReadingDifficultNoteCount = readingDifficultNoteCount,
                AimTopWeightedSliderFactor = aimTopWeightedSliderFactor,
                SpeedTopWeightedSliderFactor = speedTopWeightedSliderFactor,
                MaxCombo = statistics?.MaxCombo ?? beatmap.GetMaxCombo(),
                HitCircleCount = hitCircleCount,
                SliderCount = sliderCount,
                SpinnerCount = spinnerCount,
                NestedScorePerObject = sliderNestedScorePerObject,
                LegacyScoreBaseMultiplier = legacyScoreBaseMultiplier,
                MaximumLegacyComboScore = scoreAttributes.ComboScore
            };

            recordTimedProfile("final-attributes", ref profileBegin);
            recordTimedAttributeDigest(beatmap, attributes);
            if (ProfileTimedCalculation && beatmap.HitObjects.Count == Beatmap.HitObjects.Count)
                Console.WriteLine("Timed difficulty breakdown: " + System.Text.Json.JsonSerializer.Serialize(timedProfile));
            return attributes;
        }

        // CalculateTimed grows this private beatmap by appending fully prepared hit objects.
        // Keep the original iteration and arithmetic order while avoiding replaying every earlier prefix.
        private sealed class ProgressiveBeatmapStatistics
        {
            public readonly IBeatmap Source;
            public readonly double LegacyScoreBaseMultiplier;
            public int HitCircleCount { get; private set; }
            public int SliderCount { get; private set; }
            public int SpinnerCount { get; private set; }
            public int MaxCombo;
            public LegacyScoreAttributes LegacyScore { get; private set; }
            public double NestedScorePerObject => (bigTicks * 30.0 + smallTicks * 10.0 + spinnerScore) / processed;

            private readonly OsuLegacyScoreSimulator simulator;
            private int processed;
            private int bigTicks;
            private int smallTicks;
            private double spinnerScore;

            public ProgressiveBeatmapStatistics(IWorkingBeatmap working, IBeatmap source)
            {
                Source = source;
                LegacyScoreBaseMultiplier = LegacyScoreUtils.CalculateDifficultyPeppyStars(working.Beatmap);
                simulator = new OsuLegacyScoreSimulator(working);
            }

            public void Extend()
            {
                for (; processed < Source.HitObjects.Count; processed++)
                {
                    var hitObject = Source.HitObjects[processed];
                    switch (hitObject)
                    {
                        case HitCircle:
                            HitCircleCount++;
                            break;

                        case Slider slider:
                            SliderCount++;
                            bigTicks += 2 + slider.RepeatCount;
                            smallTicks += slider.NestedHitObjects.Count(n => n is SliderTick);
                            break;

                        case Spinner spinner:
                            SpinnerCount++;
                            spinnerScore += LegacyScoreUtils.CalculateSpinnerScore(spinner);
                            break;
                    }

                    addCombo(hitObject, ref MaxCombo);
                    LegacyScore = simulator.SimulateNext(hitObject);
                }
            }

            private static void addCombo(HitObject hitObject, ref int combo)
            {
                if (hitObject.Judgement.MaxResult.AffectsCombo())
                    combo++;
                foreach (var nested in hitObject.NestedHitObjects)
                    addCombo(nested, ref combo);
            }
        }

        public static double SumCognitionDifficulty(double reading, double flashlight)
        {
            if (reading <= 0)
                return flashlight;

            if (flashlight <= 0)
                return reading;

            // Nerf flashlight value in cognition sum when reading is greater than flashlight
            return DiffUtils.Norm(OsuPerformanceCalculator.PERFORMANCE_NORM_EXPONENT, reading, flashlight * Math.Clamp(flashlight / reading, 0.25, 1.0));
        }

        private double calculateAimDifficultyRating(double difficultyValue) => DiffUtils.Pow(difficultyValue, 0.63) * 0.02275;

        private double calculateDifficultyRating(double difficultyValue) => Math.Sqrt(difficultyValue) * 0.0675;

        private double calculateStarRating(double basePerformance)
        {
            return Math.Cbrt(basePerformance * OsuPerformanceCalculator.PERFORMANCE_BASE_MULTIPLIER);
        }

        protected override IEnumerable<DifficultyHitObject> CreateDifficultyHitObjects(IBeatmap beatmap, Mod[] mods)
        {
            List<DifficultyHitObject> objects = new List<DifficultyHitObject>(beatmap.HitObjects.Count);

            double clockRate = ModUtils.CalculateRateWithMods(mods);

            // The first jump is formed by the first two hitobjects of the map.
            // If the map has less than two OsuHitObjects, the enumerator will not return anything.
            for (int i = 1; i < beatmap.HitObjects.Count; i++)
            {
                objects.Add(new OsuDifficultyHitObject(beatmap.HitObjects[i], beatmap.HitObjects[i - 1], clockRate, objects, objects.Count));
            }

            return objects;
        }

        protected override Skill[] CreateSkills(IBeatmap beatmap, Mod[] mods)
        {
            var skills = new List<Skill>
            {
                new Aim(mods, true, useStablePeakMerge),
                new Aim(mods, false, useStablePeakMerge),
                new Speed(mods, useProgressiveCalculation),
                new Reading(mods, useProgressiveCalculation)
            };

            if (mods.Any(h => h is OsuModFlashlight))
                skills.Add(new Flashlight(mods, beatmap.HitObjects.Count));

            return skills.ToArray();
        }

        protected override Mod[] DifficultyAdjustmentMods => new Mod[]
        {
            new OsuModTouchDevice(),
            new OsuModDoubleTime(),
            new OsuModHalfTime(),
            new OsuModEasy(),
            new OsuModHardRock(),
            new OsuModFlashlight(),
            new OsuModHidden(),
        };
    }
}
