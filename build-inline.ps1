# SaveCube - build a single self-contained viewer
# Reads data\library.json and data\icons\*, downscales each icon, inlines it as a
# data: URI and writes savecube-live.html (one file, no server, no loose assets).
#
#   .\build-inline.ps1 [-Px 256] [-Quality 84]

param(
  [string]$Data    = (Join-Path $PSScriptRoot 'data'),
  [string]$Viewer  = (Join-Path $PSScriptRoot 'savecube-mockup.html'),
  [string]$Out     = (Join-Path $PSScriptRoot 'savecube-live.html'),
  [int]$Px         = 256,
  [int]$Quality    = 84
)

Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

$jpegCodec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() |
             Where-Object { $_.MimeType -eq 'image/jpeg' }
$encParams = New-Object Drawing.Imaging.EncoderParameters 1
$encParams.Param[0] = New-Object Drawing.Imaging.EncoderParameter(
                        [Drawing.Imaging.Encoder]::Quality, [int64]$Quality)

function To-DataUri([string]$path, [bool]$keepAlpha) {
  try {
    $src = [Drawing.Image]::FromFile($path)
  } catch { return $null }
  try {
    $scale = [Math]::Min(1.0, $Px / [Math]::Max($src.Width, $src.Height))
    $w = [Math]::Max(1, [int]($src.Width  * $scale))
    $h = [Math]::Max(1, [int]($src.Height * $scale))
    $bmp = New-Object Drawing.Bitmap($w, $h, ([Drawing.Imaging.PixelFormat]::Format32bppArgb))
    $g = [Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode  = 'HighQualityBicubic'
    $g.PixelOffsetMode    = 'HighQuality'
    $g.SmoothingMode      = 'HighQuality'
    $g.DrawImage($src, 0, 0, $w, $h)
    $g.Dispose()
    $ms = New-Object IO.MemoryStream
    if ($keepAlpha) {
      # exe icons are transparent; PNG keeps the shape
      $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png); $mime = 'image/png'
    } else {
      $bmp.Save($ms, $jpegCodec, $encParams);             $mime = 'image/jpeg'
    }
    $bytes = $ms.ToArray(); $ms.Dispose(); $bmp.Dispose()
    "data:$mime;base64," + [Convert]::ToBase64String($bytes)
  } finally { $src.Dispose() }
}

$libPath = Join-Path $Data 'library.json'
if (-not (Test-Path $libPath)) { throw "No library.json at $libPath - run scan-games.ps1 first." }
$lib = Get-Content $libPath -Raw -Encoding UTF8 | ConvertFrom-Json

$done = 0; $bytesIn = 0; $failed = 0
foreach ($g in $lib.games) {
  if (-not $g.icon) { continue }
  $p = Join-Path $Data ($g.icon -replace '/', '\')
  if (-not (Test-Path -LiteralPath $p)) { $g.icon = $null; $failed++; continue }
  $alpha = $g.art -like 'exe*'
  $uri = To-DataUri $p $alpha
  if ($uri) { $g.icon = $uri; $done++; $bytesIn += $uri.Length } else { $g.icon = $null; $failed++ }
  Write-Progress -Activity 'Inlining icons' -Status $g.name -PercentComplete ($done * 100 / $lib.games.Count)
}
# Inline optional square box art from scrape-art.ps1 -Square
$sq = 0
foreach ($g in $lib.games) {
  if (-not ($g.PSObject.Properties.Name -contains 'square') -or -not $g.square) { continue }
  $p = Join-Path $Data ($g.square -replace '/', '\')
  $uri = if (Test-Path -LiteralPath $p) { To-DataUri $p $false } else { $null }
  $g.square = $uri; if ($uri) { $sq++; $bytesIn += $uri.Length }
}
Write-Progress -Activity 'Inlining icons' -Completed

$payload = $lib | ConvertTo-Json -Depth 8 -Compress
$html = Get-Content $Viewer -Raw -Encoding UTF8   # explicit encoding: PS 5.1 would read BOM-less UTF-8 as ANSI
$tag  = '<script src="data/library.js" onerror="window.SAVECUBE_LIBRARY=null"></script>'
if ($html -notlike "*$tag*") { throw "Could not find the library <script> tag in $Viewer" }
$html = $html.Replace($tag, "<script>window.SAVECUBE_LIBRARY = $payload;</script>")
# Inline the menu music
$musicTag = '<script src="data/music.js" onerror="window.SAVECUBE_MUSIC=''music.ogg''"></script>'
$musicPath = Join-Path (Split-Path $Viewer) 'music.ogg'
if ($html -like "*$musicTag*") {
  if (Test-Path $musicPath) {
    $mb64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($musicPath))
    $html = $html.Replace($musicTag, "<script>window.SAVECUBE_MUSIC='data:audio/ogg;base64,$mb64';</script>")
    Write-Host ("  music          {0:N2} MB (music.ogg)" -f ((Get-Item $musicPath).Length/1MB)) -ForegroundColor Green
  } else { $html = $html.Replace($musicTag, "<script>window.SAVECUBE_MUSIC=null;</script>"); Write-Warning "music.ogg not found next to the viewer - no menu music" }
}

# Inline three.js so the file stays self-contained
$threeTag  ='<script src="three.min.js"></script>'
$threePath = Join-Path (Split-Path $Viewer) 'three.min.js'
if ($html -like "*$threeTag*") {
  if (Test-Path $threePath) {
    $three = Get-Content $threePath -Raw -Encoding UTF8
    $html = $html.Replace($threeTag, "<script>$three</script>")
  } else { Write-Warning "three.min.js not found next to the viewer - the page will fall back to CSS boxes" }
}
# Inline the cursor-sound player and every sfx\*.ogg as data: URIs
$sfxDir = Join-Path (Split-Path $Viewer) 'sfx'
$shotsTag = '<script src="sfx/savecube_shots.js"></script>'
$sfxTag   = '<script>window.SAVECUBE_SFX=''sfx/'';</script>'
if ((Test-Path (Join-Path $sfxDir 'savecube_shots.js')) -and $html -like "*$shotsTag*") {
  $shotsJs = Get-Content (Join-Path $sfxDir 'savecube_shots.js') -Raw -Encoding UTF8
  $html = $html.Replace($shotsTag, "<script>$shotsJs</script>")
  $oggs = Get-ChildItem $sfxDir -Filter *.ogg
  $parts = foreach ($f in $oggs) { "'$($f.BaseName)':'data:audio/ogg;base64,$([Convert]::ToBase64String([IO.File]::ReadAllBytes($f.FullName)))'" }
  $html = $html.Replace($sfxTag, "<script>window.SAVECUBE_SFX={$($parts -join ',')};</script>")
  Write-Host ("  cursor sounds  {0} files, {1:N2} MB" -f $oggs.Count, (($oggs | Measure-Object Length -Sum).Sum/1MB)) -ForegroundColor Green
} else { Write-Warning "sfx\savecube_shots.js not found - cursor moves use the old blip" }
# Viewer environment: whether sgdb.key exists (never the key itself) and the paths for the art command
$envTag = '<script>window.SAVECUBE_ENV=null;</script>'
if ($html -like "*$envTag*") {
  $root = Split-Path (Resolve-Path $Viewer)
  $envObj = [ordered]@{
    sgdbKey = [bool](Test-Path (Join-Path $root 'sgdb.key'))
    root    = $root
    data    = (Resolve-Path $Data).Path
    out     = [IO.Path]::GetFullPath($Out)
  }
  $html = $html.Replace($envTag, "<script>window.SAVECUBE_ENV=$($envObj | ConvertTo-Json -Compress);</script>")
}
Set-Content -Path $Out -Value $html -Encoding utf8

Write-Host ""
Write-Host "  icons inlined  $done  (skipped $failed)" -ForegroundColor Green
Write-Host "  square art     $sq" -ForegroundColor Green
Write-Host "  payload        $([math]::Round($bytesIn/1MB,2)) MB" -ForegroundColor Green
Write-Host "  -> $Out  ($([math]::Round((Get-Item $Out).Length/1MB,2)) MB, self-contained)" -ForegroundColor Green
