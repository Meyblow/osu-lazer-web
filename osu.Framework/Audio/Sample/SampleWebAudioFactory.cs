// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System.Collections.Generic;
using osu.Framework.Bindables;

namespace osu.Framework.Audio.Sample
{
    /// <summary>
    /// Owns a decoded browser clip shared by independently disposable sample consumers.
    /// </summary>
    internal sealed class SampleWebAudioFactory : AudioCollectionManager<SampleWebAudio>
    {
        internal readonly IBrowserAudio Audio;
        internal readonly int Clip;
        internal readonly Dictionary<SampleChannel, byte> Playing = new Dictionary<SampleChannel, byte>();
        internal readonly Bindable<int> PlaybackConcurrency = new Bindable<int>(Sample.DEFAULT_CONCURRENCY);

        private readonly string name;
        private bool retired;

        public SampleWebAudioFactory(IBrowserAudio audio, byte[] bytes, string name)
        {
            Audio = audio;
            Clip = audio.Decode(bytes);
            this.name = name;
        }

        public Sample CreateSample()
        {
            var sample = new SampleWebAudio(this, name);
            AddItem(sample);
            return sample;
        }

        // Existing consumers may still use the old clip after the store is invalidated.
        public void Retire() => EnqueueAction(() => retired = true);

        protected override void UpdateChildren()
        {
            base.UpdateChildren();

            if (retired && Items.Count == 0 && !IsDisposed)
                Dispose();
        }

        protected override void Dispose(bool disposing)
        {
            if (IsDisposed)
                return;

            base.Dispose(disposing);
            Audio.FreeClip(Clip);
        }
    }
}
