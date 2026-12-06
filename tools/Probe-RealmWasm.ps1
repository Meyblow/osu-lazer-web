[CmdletBinding()]
param([switch]$Build)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$packs=Join-Path $env:ProgramFiles 'dotnet/packs'
$prefix='Microsoft.NET.Runtime.Emscripten.3.1.56'
$version='10.0.11'
$sdk=Join-Path $packs "$prefix.Sdk.win-x64/$version/tools"
$python=Join-Path $packs "$prefix.Python.win-x64/$version/tools"
$node=Join-Path $packs "$prefix.Node.win-x64/$version/tools/bin/node.exe"
$cache=Join-Path $packs "$prefix.Cache.win-x64/$version/tools/emscripten/cache"
$em=Join-Path $sdk 'emscripten'
$toolchain=Join-Path $em 'cmake/Modules/Platform/Emscripten.cmake'
$environmentKeys = @('EMSDK_PYTHON','DOTNET_EMSCRIPTEN_LLVM_ROOT','DOTNET_EMSCRIPTEN_BINARYEN_ROOT',
    'DOTNET_EMSCRIPTEN_NODE_JS','EM_CONFIG','EM_CACHE','EM_FROZEN_CACHE',
    'EM_WORKAROUND_PYTHON_BUG_34780','PYTHONUTF8','PYTHONHOME','Path')
$previousEnvironment = @{}
foreach ($key in $environmentKeys) { $previousEnvironment[$key]=[Environment]::GetEnvironmentVariable($key,'Process') }
try {
$env:EMSDK_PYTHON=Join-Path $python 'python.exe'
$env:DOTNET_EMSCRIPTEN_LLVM_ROOT=Join-Path $sdk 'bin'
$env:DOTNET_EMSCRIPTEN_BINARYEN_ROOT=$sdk
$env:DOTNET_EMSCRIPTEN_NODE_JS=$node
$env:EM_CONFIG=Join-Path $em '.emscripten'
$env:EM_CACHE=$cache
$env:EM_FROZEN_CACHE='1'
$env:EM_WORKAROUND_PYTHON_BUG_34780='1'
$env:PYTHONUTF8='1'
$env:PYTHONHOME=''
$env:Path="$python;$(Split-Path $node);$(Join-Path $sdk 'bin');$em;$env:Path"
$source=Join-Path $root 'tools/vendor/realm-dotnet/wrappers'
$output=Join-Path $root 'tools/vendor/realm-wasm-build'
cmake -S $source -B $output -G Ninja "-DCMAKE_TOOLCHAIN_FILE=$toolchain" -DCMAKE_BUILD_TYPE=Release -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY -DREALM_BUILD_LIB_ONLY=ON -DREALM_NO_TESTS=ON -DREALM_ENABLE_ENCRYPTION=OFF -DREALM_ENABLE_SYNC=OFF -DCMAKE_CXX_FLAGS=-fwasm-exceptions
if ($LASTEXITCODE -or !$Build) { exit $LASTEXITCODE }
cmake --build $output --target realm-wrappers --parallel 3
exit $LASTEXITCODE

}
finally {
    foreach ($key in $environmentKeys) {
        if ($null -eq $previousEnvironment[$key]) {
            Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue
        }
        else {
            [Environment]::SetEnvironmentVariable($key,$previousEnvironment[$key],'Process')
        }
    }
}
