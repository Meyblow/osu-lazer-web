# osu!lazer web

An unofficial, offline browser port of [osu!lazer](https://github.com/ppy/osu), built with .NET WebAssembly and WebGL 2. Import your own beatmaps and skins. Settings, maps, scores and replays are stored in the browser; this port does not sign in to osu! or submit scores to its servers.

[Play the hosted build](https://meyblow.online/lazer/). For keyboard shortcuts that conflict with browser commands, use the game's **Fullscreen** button instead of F11.

## Build and run locally

The native dependency build below targets **Windows x64**. Use PowerShell 7, Git, the .NET 10 SDK with the `wasm-tools` workload, CMake, Ninja, and Node.js 24+. The Realm build script expects the .NET Emscripten 3.1.56 packs, version 10.0.11, in the standard Windows .NET install.

```powershell
dotnet workload install wasm-tools
.\tools\Initialize-RealmWasm.ps1
.\tools\Probe-RealmWasm.ps1 -Build
.\tools\Build-LazerBrowser.ps1 -RealmWasmArchiveDirectory 'tools/vendor/realm-wasm-build' -PublishOutput 'tools/artifacts/browser-local'
$env:OSU_WEB_PORT = '5188'
node SampleGame.Browser/smoke.mjs --serve tools/artifacts/browser-local/wwwroot
```

Open http://127.0.0.1:5188 in a WebGL 2-capable browser. The development server listens on loopback only. To run the built-in browser smoke test with Chrome installed:

```powershell
npm ci --prefix SampleGame.Browser
node Osu.Lazer.Browser/smoke-lazer.mjs tools/artifacts/browser-local/wwwroot
```

`Osu.Lazer.Browser/` is the game entry point. The vendored game and framework source are in `osu-lazer/` and `osu.Framework/`; this checkout targets the browser project, not the upstream desktop or mobile solutions. Dependencies are restored separately; compiled builds, personal assets, and local data are not tracked.

## Credits and licensing

Based on [osu!](https://github.com/ppy/osu) and [osu!framework](https://github.com/ppy/osu-framework) by ppy and contributors. See the [framework licence](LICENCE) and the [game licence](osu-lazer/LICENCE). Realm and other dependencies keep their respective licences.
