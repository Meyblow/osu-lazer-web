// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System.Collections.Generic;
using System;
using System.Linq;
using osu.Game.Rulesets.Difficulty.Preprocessing;
using osu.Game.Rulesets.Difficulty.Utils;
using osu.Game.Rulesets.Mods;

namespace osu.Game.Rulesets.Difficulty.Skills
{
    public abstract class HarmonicSkill : Skill
    {
        /// <summary>
        /// The sum of object weights, calculated during summation.
        /// Required for any calculations which need to normalise difficulty value.
        /// </summary>
        protected double ObjectWeightSum;

        protected readonly bool UseProgressiveCalculation;
        private List<double>? rankWeights;
        private List<double>? orderedDifficulties;
        private List<double>? orderedSource;
        private int orderedSourceCount;
        private double cachedScale;
        private double cachedExponent;

        /// <summary>
        /// Scaling factor applied as HarmonicScale / (1 + index) during weight calculations.
        /// A higher value will increase the influence of the hardest object difficulties during summation.
        /// </summary>
        protected virtual double HarmonicScale => 1.0;

        /// <summary>
        /// Exponent that controls the rate of which decay increases as the index increases.
        /// Values closer to 1 decay faster whilst lower values give more weight to lower object difficulties.
        /// </summary>
        protected virtual double DecayExponent => 0.9;

        protected HarmonicSkill(Mod[] mods)
            : this(mods, false)
        {
        }

        protected HarmonicSkill(Mod[] mods, bool useProgressiveCalculation)
            : base(mods)
        {
            UseProgressiveCalculation = useProgressiveCalculation;
        }

        /// <summary>
        /// Returns the difficulty value of the current <see cref="DifficultyHitObject"/>. This value is calculated with or without respect to previous objects.
        /// </summary>
        protected abstract double ObjectDifficultyOf(DifficultyHitObject current);

        protected sealed override double ProcessInternal(DifficultyHitObject current)
            => ObjectDifficultyOf(current);

        /// <summary>
        /// Transforms the object difficulties specifically for final difficulty summation.
        /// This can be used to decrease weight of certain objects based on a skill-specific criteria.
        /// </summary>
        protected virtual List<double> GetTransformedDifficulties(List<double> difficulties) => difficulties;

        public override double DifficultyValue()
        {
            ObjectWeightSum = 0;

            if (ObjectDifficulties.Count == 0)
                return 0;

            List<double> difficulties = GetTransformedDifficulties(ObjectDifficulties);

            if (UseProgressiveCalculation)
                return progressiveDifficultyValue(difficulties);

            double difficulty = 0;
            int index = 0;

            // Objects with 0 difficulty are excluded to avoid worst-case time complexity of the following sort (e.g. /b/2351871).
            // These objects will not contribute to the difficulty.
            foreach (double obj in difficulties.OrderDescending().Where(v => v > 0))
            {
                // Use a harmonic sum that considers each object of the map according to a predefined weight.
                double weight = (1 + (HarmonicScale / (1 + index))) / (DiffUtils.Pow(index, DecayExponent) + 1 + (HarmonicScale / (1 + index)));

                ObjectWeightSum += weight;

                difficulty += obj * weight;
                index += 1;
            }

            return difficulty;
        }

        // Opt-in callers provide append-only transformed lists, replacing the list when earlier values change.
        private double progressiveDifficultyValue(List<double> difficulties)
        {
            if (!ReferenceEquals(orderedSource, difficulties) || difficulties.Count < orderedSourceCount)
            {
                orderedSource = difficulties;
                orderedSourceCount = difficulties.Count;
                orderedDifficulties = difficulties.Where(v => v > 0).ToList();
                orderedDifficulties.Sort();
            }

            for (; orderedSourceCount < difficulties.Count; orderedSourceCount++)
            {
                double value = difficulties[orderedSourceCount];
                if (!(value > 0))
                    continue;

                int index = orderedDifficulties!.BinarySearch(value);
                orderedDifficulties.Insert(index < 0 ? ~index : index, value);
            }

            double scale = HarmonicScale;
            double exponent = DecayExponent;
            if (rankWeights == null || cachedScale != scale || cachedExponent != exponent)
            {
                rankWeights = new List<double>();
                cachedScale = scale;
                cachedExponent = exponent;
            }

            for (int index = rankWeights.Count; index < orderedDifficulties!.Count; index++)
                rankWeights.Add((1 + (scale / (1 + index))) / (DiffUtils.Pow(index, exponent) + 1 + (scale / (1 + index))));

            double difficulty = 0;
            for (int index = 0; index < orderedDifficulties.Count; index++)
            {
                double weight = rankWeights[index];
                ObjectWeightSum += weight;
                difficulty += orderedDifficulties[orderedDifficulties.Count - 1 - index] * weight;
            }

            return difficulty;
        }

        /// <summary>
        /// Calculates the number of object difficulties weighted against the top object difficulty.
        /// </summary>
        public virtual double CountTopWeightedObjectDifficulties(double difficultyValue)
        {
            if (ObjectDifficulties.Count == 0)
                return 0.0;

            if (ObjectWeightSum == 0)
                return 0.0;

            double consistentTopObject = difficultyValue / ObjectWeightSum; // What would the top difficulty be if all object difficulties were identical

            if (consistentTopObject == 0)
                return 0;

            return BrowserDifficultyMath.IsEnabled
                ? BrowserDifficultyMath.SumLogistic(ObjectDifficulties, consistentTopObject, 0.88, 10, 1.1)
                : ObjectDifficulties.Sum(d => DiffUtils.Logistic(d / consistentTopObject, 0.88, 10, 1.1));
        }

        public static double DifficultyToPerformance(double difficulty) => 4.0 * DiffUtils.Pow(difficulty, 3);
    }
}
