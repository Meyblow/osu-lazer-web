[CmdletBinding()]
param([switch]$NoRestore,[switch]$Trim,[switch]$Compress,[switch]$Smoke,[string]$RealmWasmArchiveDirectory,[string]$PublishOutput,[switch]$TrimDiagnostic,[switch]$SelectiveAot,[switch]$LeanAot,[switch]$LeanCoreAot,[switch]$SymbolMap)

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $restore = @()
    if (@($SelectiveAot,$LeanAot,$LeanCoreAot).Where({$_}).Count -gt 1) { throw 'Choose one diagnostic AOT profile.' }
    $aot = $SelectiveAot -or $LeanAot -or $LeanCoreAot
    if ($aot -and (!$RealmWasmArchiveDirectory -or !$PublishOutput)) {
        throw 'Selective AOT needs a Realm archive and a separate staged -PublishOutput directory.'
    }
    if ($NoRestore) { $restore += '--no-restore' }

    # Resolve assets first: fresh checkouts do not yet have project.assets.json.
    if (!$NoRestore) {
        dotnet restore Osu.Lazer.Browser/Osu.Lazer.Browser.csproj --nologo -p:BrowserLazerBuild=true
        if ($LASTEXITCODE) { exit $LASTEXITCODE }
    }
    $shaderDir = 'tools/artifacts/game-shaders'
    & './tools/Export-LazerBrowserShaders.ps1' -Destination $shaderDir | Out-Null
    dotnet run --project tools/BrowserShaderPrep -c Release --no-launch-profile @restore -- osu.Framework/Resources/Shaders Osu.Lazer.Browser/wwwroot/texture-pair.json $shaderDir
    if ($LASTEXITCODE) { exit $LASTEXITCODE }

    $trimValue = "$($Trim.IsPresent -or $TrimDiagnostic.IsPresent -or $aot)".ToLowerInvariant()
    $compressValue = "$($Compress.IsPresent)".ToLowerInvariant()
    $realm = @()
    if ($RealmWasmArchiveDirectory) {
        $realm += "-p:RealmWasmArchiveDirectory=$((Resolve-Path -LiteralPath $RealmWasmArchiveDirectory).Path)"
    }
    $diagnostic = @()
    if ($SymbolMap) { $diagnostic += "-p:WasmEmitSymbolMap=true" }
    if ($TrimDiagnostic -or $aot) { $diagnostic += @("-p:SuppressTrimAnalysisWarnings=true", "-p:EnableTrimAnalyzer=false") }
    if ($aot) {
        $diagnostic += @('-p:RunAOTCompilation=true','-p:BrowserGameSelectiveAot=true','-p:DisableParallelAot=true',
                         '-p:WasmStripILAfterAOT=false')
        if ($LeanCoreAot) {
            $diagnostic += @('-p:BrowserGameAotLean=true','-p:BrowserGameAotLeanCore=true','-p:WasmDedup=false',
                             '-p:IntermediateOutputPath=obj/BrowserGameLeanCoreAot/')
        } elseif ($LeanAot) {
            $diagnostic += @('-p:BrowserGameAotLean=true','-p:WasmDedup=false','-p:IntermediateOutputPath=obj/BrowserGameLeanAot/')
        } else {
            $diagnostic += '-p:IntermediateOutputPath=obj/BrowserGameSelectiveAot/'
        }
    }
    $output = @()
    if ($PublishOutput) { $output += @('--output', [IO.Path]::GetFullPath($PublishOutput)) }
    dotnet publish Osu.Lazer.Browser/Osu.Lazer.Browser.csproj -c Release @restore @realm @diagnostic @output --nologo -m:1 -nr:false --disable-build-servers -p:BrowserLazerBuild=true "-p:PublishTrimmed=$trimValue" "-p:CompressionEnabled=$compressValue"
    if ($LASTEXITCODE -or !$Smoke) { exit $LASTEXITCODE }

    if ($PublishOutput) { node Osu.Lazer.Browser/smoke-lazer.mjs (Join-Path $PublishOutput 'wwwroot') }
    else { node Osu.Lazer.Browser/smoke-lazer.mjs }
    exit $LASTEXITCODE
}
finally { Pop-Location }
