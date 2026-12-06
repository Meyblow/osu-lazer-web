[CmdletBinding()]
param([string]$Destination = (Join-Path $PSScriptRoot 'artifacts/game-shaders'))

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$assets = Get-Content -Raw -LiteralPath (Join-Path $root 'osu-lazer/osu.Game/obj/project.assets.json') | ConvertFrom-Json -AsHashtable
$package = @($assets.libraries.Keys | Where-Object { $_ -like 'ppy.osu.Game.Resources/*' })
if ($package.Count -ne 1) { throw 'Cannot identify the pinned osu! game resources package.' }
$relative = $assets.libraries[$package[0]].path
$assembly = @($assets.packageFolders.Keys | ForEach-Object {
    $packagePath = Join-Path $_ $relative
    if (Test-Path -LiteralPath $packagePath) {
        Get-ChildItem -LiteralPath $packagePath -Recurse -Filter 'osu.Game.Resources.dll' -File | Select-Object -First 1
    }
} | Select-Object -First 1)
if ($assembly.Count -ne 1) { throw 'Restore the copied game project before extracting shaders.' }

$resources = [Reflection.Assembly]::LoadFile($assembly[0].FullName)
$prefix = 'osu.Game.Resources.Shaders.'
[IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($Destination)) | Out-Null
foreach ($resource in $resources.GetManifestResourceNames()) {
    if (!$resource.StartsWith($prefix, [StringComparison]::Ordinal)) { continue }
    $filename = $resource.Substring($prefix.Length)
    if ($filename -cnotmatch '^sh_[A-Za-z0-9_]+\.(fs|vs|h)$') { continue }
    $inputStream = $resources.GetManifestResourceStream($resource)
    try {
        $path = Join-Path $Destination $filename
        $outputStream = [IO.File]::Create($path)
        try { $inputStream.CopyTo($outputStream) }
        finally { $outputStream.Dispose() }
    }
    finally { $inputStream.Dispose() }
    Get-Item -LiteralPath $path
}
