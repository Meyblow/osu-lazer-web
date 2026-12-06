// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using osu.Framework.Audio.Mixing;

namespace osu.Framework.Audio.Sample
{
    internal sealed class SampleWebAudio : Sample
    {
        private readonly IBrowserAudio audio;
        private readonly int clip;
        private readonly Dictionary<SampleChannel, byte> playing;


        public SampleWebAudio(SampleWebAudioFactory factory, string name)
            : base(name)
        {
            audio = factory.Audio;
            clip = factory.Clip;
            playing = factory.Playing;
            PlaybackConcurrency.BindTo(factory.PlaybackConcurrency);
        }

        public override double Length => Math.Max(0, audio.Duration(clip));
        public override bool IsAlive => !IsDisposed;
        protected override SampleChannel CreateChannel() => new Channel(this);



        protected override void ItemRemoved(SampleChannel item)
        {
            playing.Remove(item);
            base.ItemRemoved(item);
        }

        private sealed class Channel : SampleChannel
        {
            private readonly SampleWebAudio sample;
            private int voice;
            private bool requested;
            private bool looping;

            public Channel(SampleWebAudio sample)
                : base(sample.Name)
            {
                this.sample = sample;
            }

            protected override AudioMixer? Mixer
            {
                get => base.Mixer;
                set
                {
                    base.Mixer = value;
                    if (voice != 0) sample.audio.Route(voice, currentBus);
                }
            }

            private int currentBus => (Mixer as BrowserAudioMixer)?.Bus ?? 0;

            public override bool Playing => requested && (voice == 0 || sample.audio.Playing(voice));

            public override bool Looping
            {
                get => looping;
                set
                {
                    looping = value;
                    OnStateChanged();
                }
            }

            public override void Play()
            {
                if (Playing) return;
                Stop();
                requested = true;
                base.Play();
            }

            public override void Stop()
            {
                requested = false;
                sample.playing.Remove(this);
                if (voice == 0) return;
                sample.audio.Stop(voice);
                voice = 0;
            }

            protected override void UpdateState()
            {
                base.UpdateState();
                if (!requested || voice != 0) return;
                double duration = sample.audio.Duration(sample.clip);
                if (duration == -1) return;
                if (duration <= 0 || sample.PlaybackConcurrency.Value <= 0)
                {
                    Stop();
                    return;
                }

                while (sample.playing.Count >= sample.PlaybackConcurrency.Value)
                {
                    using var oldest = sample.playing.Keys.GetEnumerator();
                    oldest.MoveNext();
                    oldest.Current.Stop();
                }

                voice = sample.audio.Start(sample.clip, 0, AggregateVolume.Value, AggregateBalance.Value,
                                           AggregateFrequency.Value * AggregateTempo.Value, Looping, currentBus);
                if (voice != 0) sample.playing[this] = 0;
                else Stop();
            }

            protected override void Dispose(bool disposing)
            {
                if (disposing && !IsDisposed)
                    (Mixer as BrowserAudioMixer)?.Forget(this);

                base.Dispose(disposing);
            }

            internal override void OnStateChanged()
            {
                if (voice != 0)
                    sample.audio.Adjust(voice, AggregateVolume.Value, AggregateBalance.Value, AggregateFrequency.Value * AggregateTempo.Value, Looping);
            }
        }
    }
}
