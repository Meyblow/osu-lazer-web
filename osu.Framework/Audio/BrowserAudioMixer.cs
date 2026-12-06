// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Linq;
using ManagedBass;
using ManagedBass.Fx;
using osu.Framework.Audio.Mixing;

namespace osu.Framework.Audio
{
    // Web Audio mixes voices in the browser's output graph; native BASS effect parameters are not portable.
    internal sealed class BrowserAudioMixer : AudioMixer
    {
        private readonly IBrowserAudio audio;
        private readonly BrowserAudioMixer? fallback;
        private readonly HashSet<IAudioChannel> channels = new HashSet<IAudioChannel>();
        private readonly int bus;
        private readonly Dictionary<IEffectParameter, int> filters = new Dictionary<IEffectParameter, int>(ReferenceEqualityComparer.Instance);

        public int Bus => IsDisposed ? fallback?.Bus ?? 0 : bus;

        public BrowserAudioMixer(IBrowserAudio audio, AudioMixer? fallback, string identifier)
            : base(fallback, identifier)
        {
            this.audio = audio;
            this.fallback = fallback as BrowserAudioMixer;
            bus = audio.CreateBus(this.fallback?.Bus ?? 0);
        }

        public override void AddEffect(IEffectParameter effect, int priority = 0)
        {
            if (filters.ContainsKey(effect))
                return;
            if (effect is not BQFParameters parameters)
                throw new PlatformNotSupportedException("This mixer effect is not available in Web Audio.");
            string type = parameters.lFilter switch
            {
                BQFType.LowPass => "lowpass",
                BQFType.HighPass => "highpass",
                _ => throw new PlatformNotSupportedException("This biquad filter type is not available in Web Audio."),
            };
            filters.Add(effect, audio.AddBusFilter(bus, type, parameters.fCenter, parameters.fQ, priority));
        }

        public override void RemoveEffect(IEffectParameter effect)
        {
            if (filters.Remove(effect, out int id))
                audio.RemoveBusFilter(bus, id);
        }

        public override void UpdateEffect(IEffectParameter effect)
        {
            if (effect is BQFParameters parameters && filters.TryGetValue(effect, out int id))
                audio.UpdateBusFilter(bus, id, parameters.fCenter, parameters.fQ);
        }
        internal void Forget(IAudioChannel channel) => channels.Remove(channel);

        protected override void AddInternal(IAudioChannel channel) => channels.Add(channel);
        protected override void RemoveInternal(IAudioChannel channel) => channels.Remove(channel);

        protected override void Dispose(bool disposing)
        {
            if (disposing && !IsDisposed)
            {
                foreach (var channel in channels.ToArray())
                    Remove(channel);
                channels.Clear();
                filters.Clear();
                audio.ReleaseBus(bus);
            }

            base.Dispose(disposing);
        }
    }
}
