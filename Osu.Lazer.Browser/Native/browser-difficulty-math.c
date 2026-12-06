// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

#include <math.h>
#include <emscripten/emscripten.h>

#pragma STDC FP_CONTRACT OFF

// The same scalar logistic sum as DiffUtils.Logistic, in the same input order.
// Keep strict double arithmetic; no fast-math, approximations or parallel reduction.
EMSCRIPTEN_KEEPALIVE
double osu_browser_sum_logistic(const double *values, int count, double normalizer,
                               double midpoint, double multiplier, double maximum)
{
    double sum = 0;
    for (int i = 0; i < count; i++)
        sum += maximum / (1 + exp(multiplier * (midpoint - values[i] / normalizer)));
    return sum;
}
