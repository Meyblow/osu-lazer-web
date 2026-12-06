// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Threading.Tasks;
using osu.Framework.Audio.Mixing;

namespace osu.Framework.Audio.Track
{
    internal sealed class TrackWebAudio : Track
    {
        private readonly IBrowserAudio audio;
        private readonly int clip;
        private int voice;
        private double position;
        private bool startRequested;
        private bool decoded;
        private bool failed;

        public TrackWebAudio(IBrowserAudio audio, byte[] bytes, string name)
            : base(name)
        {
            this.audio = audio;
            clip = audio.Decode(bytes);
        }

        protected override AudioMixer? Mixer
        {
            get => base.Mixer;
            set
            {
                base.Mixer = value;
                if (voice != 0) audio.Route(voice, currentBus);
            }
        }

        private int currentBus => (Mixer as BrowserAudioMixer)?.Bus ?? 0;

        public override bool IsDummyDevice => false;
        public override double CurrentTime => voice != 0 ? audio.Position(voice) : position;
        public override bool IsRunning => voice != 0 && audio.Playing(voice);
        public override bool IsLoaded => decoded;

        public override void Start()
        {
            ObjectDisposedException.ThrowIf(IsDisposed, this);
            startRequested = true;
            tryStart();
        }

        public override Task StartAsync()
        {
            Start();
            return Task.CompletedTask;
        }

        public override void Stop()
        {
            startRequested = false;
            if (voice == 0) return;
            position = audio.Position(voice);
            audio.Stop(voice);
            voice = 0;
        }

        public override Task StopAsync()
        {
            Stop();
            return Task.CompletedTask;
        }

        public override bool Seek(double seek)
        {
            if (!double.IsFinite(seek)) return false;
            bool resume = startRequested || IsRunning;
            Stop();
            position = decoded ? Math.Clamp(seek, 0, Length) : Math.Max(0, seek);
            if (resume) Start();
            return seek == position;
        }

        public override Task<bool> SeekAsync(double seek) => Task.FromResult(Seek(seek));

        private void tryStart()
        {
            if (!decoded || !startRequested || voice != 0 || position >= Length) return;
            voice = audio.Start(clip, position, AggregateVolume.Value, AggregateBalance.Value, Rate, false, currentBus);
        }

        protected override void UpdateState()
        {
            if (!decoded && !failed)
            {
                double duration = audio.Duration(clip);
                if (duration >= 0)
                {
                    Length = duration;
                    decoded = true;
                    position = Math.Clamp(position, 0, Length);
                }
                else if (duration == -2)
                {
                    failed = true;
                    RaiseFailed();
                }
            }

            tryStart();

            if (voice != 0 && !audio.Playing(voice))
            {
                Stop();
                if (!Looping) RaiseCompleted();
            }

            base.UpdateState();
        }

        internal override void OnStateChanged()
        {
            if (voice != 0)
                audio.Adjust(voice, AggregateVolume.Value, AggregateBalance.Value, Rate, false);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !IsDisposed)
            {
                Stop();
                (Mixer as BrowserAudioMixer)?.Forget(this);
                audio.FreeClip(clip);
            }

            base.Dispose(disposing);
        }
    }
}
