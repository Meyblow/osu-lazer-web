[CmdletBinding()]
param(
    [string]$Destination=(Join-Path $PSScriptRoot 'artifacts/lazer-browser-fixture.osz'),
    [switch]$Dense,
    [switch]$Sliders,
    [switch]$Spinners,
    [ValidateRange(0,10000)][int]$ObjectCount=0,
    [ValidateRange(0,1200)][int]$AudioDurationSeconds=0,
    [ValidateRange(-1,1199000)][int]$KiaiTimeMilliseconds=-1
)

$ErrorActionPreference = 'Stop'
if (@($Dense,$Sliders,$Spinners).Where({ $_ }).Count -gt 1) { throw 'Choose one fixture variant.' }
$noteCount = if ($ObjectCount) { $ObjectCount } elseif ($Dense) { 320 } elseif ($Sliders) { 132 } elseif ($Spinners) { 20 } else { 7 }
$interval = if ($Dense) { 95 } elseif ($Sliders) { 235 } else { 500 }
$duration = if ($AudioDurationSeconds) { $AudioDurationSeconds } elseif ($Dense -or $Sliders) { 34 } elseif ($Spinners) { 13 } else { 5 }
if (($ObjectCount -or $AudioDurationSeconds) -and $duration * 1000 -lt 1000 + $interval * ($noteCount - 1) + 2000) {
    throw 'Audio must cover all generated objects and the gameplay tail.'
}
if ($KiaiTimeMilliseconds -ge 0 -and $KiaiTimeMilliseconds + 4000 -ge $duration * 1000) {
    throw 'Kiai must finish before the generated audio ends.'
}
if ($Spinners -and !$PSBoundParameters.ContainsKey('Destination')) {
    $Destination = Join-Path $PSScriptRoot 'artifacts/lazer-browser-spinner-fixture.osz'
}
# Synthetic local-only set with no production IDs, third-party maps, or music.
$utf8 = [Text.UTF8Encoding]::new($false)
$zipPath = [IO.Path]::GetFullPath($Destination)
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($zipPath)) | Out-Null
if (Test-Path -LiteralPath $zipPath) { throw "Fixture already exists: $zipPath" }
$zip = [IO.Compression.ZipFile]::Open($zipPath, [IO.Compression.ZipArchiveMode]::Create)
try {
    $chart = @'
osu file format v14

[General]
AudioFilename: clicks.wav
AudioLeadIn: 0
PreviewTime: 1000
SampleSet: Normal
Mode: {0}

[Metadata]
Title: Local Browser Timing Fixture
Artist: Synthetic Sine Clicks
Creator: Browser Test
Version: {1}
BeatmapID: 0
BeatmapSetID: -1

[Difficulty]
HPDrainRate:3
CircleSize:4
OverallDifficulty:3
ApproachRate:5
SliderMultiplier:1.4
SliderTickRate:1

[TimingPoints]
0,500,4,1,0,70,1,0

[HitObjects]
{2}
'@
    $modes = @('Standard', 'Taiko', 'Catch', 'Mania')
    if ($KiaiTimeMilliseconds -ge 0) {
        $chart = $chart.Replace('0,500,4,1,0,70,1,0', "0,500,4,1,0,70,1,0`n$KiaiTimeMilliseconds,-100,4,1,0,70,0,1`n$($KiaiTimeMilliseconds + 4000),-100,4,1,0,70,0,0")
    }
    if ($Dense -or $Sliders -or $Spinners) { $chart=$chart.Replace('HPDrainRate:3','HPDrainRate:0') }
    for ($mode = 0; $mode -lt $modes.Count; $mode++) {
        $objects = @()
        for ($note = 0; $note -lt $noteCount; $note++) {
            $x = if ($mode -eq 3) { 64 + 128 * ($note % 4) } elseif ($mode -eq 2) { 256 } else { 128 + (64 * ($note % 5)) }
            $time = 1000 + $interval * $note
            $y = if (($Dense -or $Sliders) -and $mode -eq 0) { 80 + 48 * (($note * 3) % 6) } else { 192 }
            $sound = if ($mode -eq 1 -and $note % 2 -eq 1) { 8 } else { 0 }
            if ($Spinners -and $mode -eq 0) {
                # Leave the two following slots empty so no circles overlap either spinner.
                if ($note -in 4,5,11,12) { continue }
                if ($note -in 3,10) {
                    $endTime = $time + 1200
                    $objects += "256,192,$time,8,0,$endTime,0:0:0:0:"
                    continue
                }
            }
            if ($Sliders -and $mode -eq 0) {
                # Interleave eight ordinary circles with overlapping visible curved sliders,
                # without requiring two simultaneous hits during any slider's 600 ms duration.
                $slot = $note % 14
                if ($slot -in 1,2,4,5) { continue }
                if ($slot -in 0,3) {
                    $dx = if ($x -le 256) { 1 } else { -1 }
                    $dy = if ($y -le 192) { 1 } else { -1 }
                    $controlX = $x + 96 * $dx
                    $controlY = $y + 96 * $dy
                    $endX = $x + 176 * $dx
                    $objects += "$x,$y,$time,2,0,B|${controlX}:$controlY|${endX}:$y,1,168"
                    continue
                }
            }
            $objects += "$x,$y,$time,1,$($sound),0:0:0:0:"
        }
        $entry = $zip.CreateEntry("$($modes[$mode]).osu")
        $writer = [IO.StreamWriter]::new($entry.Open(), $utf8)
        try { $writer.Write(($chart -f $mode, $modes[$mode], ($objects -join [Environment]::NewLine))) }
        finally { $writer.Dispose() }
    }

    $entry = $zip.CreateEntry('clicks.wav')
    $wav = [IO.BinaryWriter]::new($entry.Open(), $utf8)
    try {
        $sampleRate = 22050
        $samples = $duration * $sampleRate
        $wav.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
        $wav.Write([int](36 + 2 * $samples))
        $wav.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
        $wav.Write([int]16)
        $wav.Write([int16]1)
        $wav.Write([int16]1)
        $wav.Write([int]$sampleRate)
        $wav.Write([int](2 * $sampleRate))
        $wav.Write([int16]2)
        $wav.Write([int16]16)
        $wav.Write([Text.Encoding]::ASCII.GetBytes('data'))
        $wav.Write([int](2 * $samples))
        # A custom long fixture repeats a half-second click period without millions of PowerShell writes.
        $periodSamples = if ($AudioDurationSeconds) { [int]($sampleRate / 2) } else { $samples }
        $period = [byte[]]::new(2 * $periodSamples)
        for ($i = 0; $i -lt $periodSamples; $i++) {
            $phase = $i % ($sampleRate / 2)
            $envelope = [Math]::Max(0, 1 - $phase / 660)
            $value = [int16](10000 * $envelope * [Math]::Sin(2 * [Math]::PI * 660 * $i / $sampleRate))
            $bytes = [BitConverter]::GetBytes($value)
            $period[2 * $i] = $bytes[0]
            $period[2 * $i + 1] = $bytes[1]
        }
        for ($offset = 0; $offset -lt $samples; $offset += $periodSamples) {
            $wav.Write($period, 0, 2 * [Math]::Min($periodSamples, $samples - $offset))
        }
    }
    finally { $wav.Dispose() }
}
finally { $zip.Dispose() }
Get-Item -LiteralPath $zipPath
