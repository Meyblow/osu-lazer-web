// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;

namespace osu.Framework.Audio
{
    /// <summary>Web Audio bridge. Positions and durations are in milliseconds.</summary>
    public interface IBrowserAudio
    {
        int Decode(ReadOnlySpan<byte> data);

        /// <summary>Returns -1 while decoding, -2 on failure, or the decoded duration.</summary>
        double Duration(int clip);

        void FreeClip(int clip);

        int CreateBus(int fallback);
        void ReleaseBus(int bus);
        int AddBusFilter(int bus, string type, double frequency, double quality, int priority);
        void UpdateBusFilter(int bus, int filter, double frequency, double quality);
        void RemoveBusFilter(int bus, int filter);
        void Route(int voice, int bus);

        int Start(int clip, double position, double volume, double balance, double rate, bool loop, int bus);

        double Position(int voice);

        bool Playing(int voice);

        void Adjust(int voice, double volume, double balance, double rate, bool loop);

        void Stop(int voice);
    }
}
