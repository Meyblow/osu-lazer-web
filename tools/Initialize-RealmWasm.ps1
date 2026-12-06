[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$dotnet=Join-Path $root 'tools/vendor/realm-dotnet'
$core=Join-Path $dotnet 'wrappers/realm-core'

function Set-PinnedCheckout($path,$url,$commit) {
    if (!(Test-Path -LiteralPath (Join-Path $path '.git'))) {
        if ((Test-Path -LiteralPath $path) -and (Get-ChildItem -LiteralPath $path -Force | Select-Object -First 1)) {
            throw "Refusing to overwrite an existing non-Git directory: $path"
        }
        New-Item -ItemType Directory -Force -Path $path | Out-Null
        git -C $path init -q
        if ($LASTEXITCODE) { throw 'git init failed' }
    }

    $head=git --no-optional-locks -C $path rev-parse --verify HEAD 2>$null
    if ($LASTEXITCODE) {
        git -C $path fetch --depth=1 $url $commit
        if ($LASTEXITCODE) { throw "Cannot fetch $commit from $url" }
        git -C $path checkout --detach FETCH_HEAD
        if ($LASTEXITCODE) { throw "Cannot check out $commit" }
    }
    elseif ($head.Trim() -ne $commit) {
        throw "Unexpected checkout at $path. Expected $commit; will not overwrite local changes."
    }
}

Set-PinnedCheckout $dotnet 'https://github.com/realm/realm-dotnet.git' '370ce596a0cf5e992b717bb199d70e55391ff2b9'
Set-PinnedCheckout $core 'https://github.com/realm/realm-core.git' '3aba889bd9c93c91ea7906b9ec4b60a5c5dcab45'
git -C $core submodule update --init --depth 1 -- src/external/sha-1 src/external/sha-2
if ($LASTEXITCODE) { throw 'Cannot restore the pinned SHA helper submodules' }

$file=Join-Path $dotnet 'wrappers/src/CMakeLists.txt'
$utf8=[Text.UTF8Encoding]::new($false)
$content=[IO.File]::ReadAllText($file)
$shared='add_library(realm-wrappers SHARED ${SOURCES} ${HEADERS})'
$static='add_library(realm-wrappers STATIC ${SOURCES} ${HEADERS})'
if (!$content.Contains($static)) {
    if (!$content.Contains($shared)) { throw 'Realm wrapper build anchor missing' }
    $content=$content.Replace($shared,(@(
        'if(EMSCRIPTEN)',
        "    $static",
        '    set_target_properties(realm-wrappers PROPERTIES PREFIX "")',
        'else()',
        "    $shared",
        'endif()'
    ) -join "`n"))
    [IO.File]::WriteAllText($file,$content,$utf8)
}

& (Join-Path $PSScriptRoot 'Patch-RealmWasmNotifications.ps1') -Core $core
& (Join-Path $PSScriptRoot 'Patch-RealmWasmSnapshotReader.ps1') -Core $core
& (Join-Path $PSScriptRoot 'Patch-RealmWasmSnapshotSeed.ps1') -Core $core
Write-Output 'Pinned Realm sources and browser-only wrapper build are ready.'
