using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.JavaScript;
using osu.Framework.Audio;

internal sealed partial class WebAudioInterop : IBrowserAudio
{
    public int Decode(ReadOnlySpan<byte> data) =>
        Decode(MemoryMarshal.CreateSpan(ref MemoryMarshal.GetReference(data), data.Length));

    [JSImport("audio.decode", "web-audio")]
    private static partial int Decode([JSMarshalAs<JSType.MemoryView>] Span<byte> data);
    [JSImport("audio.duration", "web-audio")]
    private static partial double GetDuration(int clip);
    [JSImport("audio.freeClip", "web-audio")]
    private static partial void ReleaseClip(int clip);
    [JSImport("audio.start", "web-audio")]
    private static partial int StartVoice(int clip, double position, double volume, double balance, double rate, bool loop, int bus);
    [JSImport("audio.createBus", "web-audio")]
    private static partial int CreateMixerBus(int fallback);
    [JSImport("audio.releaseBus", "web-audio")]
    private static partial void ReleaseMixerBus(int bus);
    [JSImport("audio.addBusFilter", "web-audio")]
    private static partial int CreateMixerFilter(int bus, string type, double frequency, double quality, int priority);
    [JSImport("audio.updateBusFilter", "web-audio")]
    private static partial void UpdateMixerFilter(int bus, int filter, double frequency, double quality);
    [JSImport("audio.removeBusFilter", "web-audio")]
    private static partial void DeleteMixerFilter(int bus, int filter);
    [JSImport("audio.route", "web-audio")]
    private static partial void RouteVoice(int voice, int bus);
    [JSImport("audio.position", "web-audio")]
    private static partial double GetPosition(int voice);
    [JSImport("audio.playing", "web-audio")]
    private static partial bool IsPlaying(int voice);
    [JSImport("audio.adjust", "web-audio")]
    private static partial void AdjustVoice(int voice, double volume, double balance, double rate, bool loop);
    [JSImport("audio.stop", "web-audio")]
    private static partial void StopVoice(int voice);

    public double Duration(int clip) => GetDuration(clip);
    public void FreeClip(int clip) => ReleaseClip(clip);
    public int CreateBus(int fallback) => CreateMixerBus(fallback);
    public void ReleaseBus(int bus) => ReleaseMixerBus(bus);
    public int AddBusFilter(int bus, string type, double frequency, double quality, int priority)
        => CreateMixerFilter(bus, type, frequency, quality, priority);
    public void UpdateBusFilter(int bus, int filter, double frequency, double quality)
        => UpdateMixerFilter(bus, filter, frequency, quality);
    public void RemoveBusFilter(int bus, int filter) => DeleteMixerFilter(bus, filter);
    public void Route(int voice, int bus) => RouteVoice(voice, bus);
    public int Start(int clip, double position, double volume, double balance, double rate, bool loop, int bus)
        => StartVoice(clip, position, volume, balance, rate, loop, bus);
    public double Position(int voice) => GetPosition(voice);
    public bool Playing(int voice) => IsPlaying(voice);
    public void Adjust(int voice, double volume, double balance, double rate, bool loop)
        => AdjustVoice(voice, volume, balance, rate, loop);
    public void Stop(int voice) => StopVoice(voice);
}
