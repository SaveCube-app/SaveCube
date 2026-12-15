# SaveCube - optional cover-art scraper
# Fills in artwork for games whose local scan found no good image.
# Privacy: Steam's app list is one public bulk download and names are matched
# locally. SteamGridDB (-GridKey) sends one game title per request to a third
# party, so it is opt-in.
#
#   .\scrape-art.ps1 -WhatIf          # show what it would fetch, download nothing
#   .\scrape-art.ps1                  # fill gaps from Steam's public CDN
#   .\scrape-art.ps1 -All             # re-fetch covers even where an exe icon exists
#   .\scrape-art.ps1 -GridKey <key>   # also try SteamGridDB for whatever is left
#
# Square box art (SteamGridDB; needs a free API key from
# https://www.steamgriddb.com/profile/preferences/api):
#   .\scrape-art.ps1 -Square -GridKey <key> -SaveKey   # fetch square art, remember the key
#   .\scrape-art.ps1 -Square                           # later runs: uses the saved key
#   .\scrape-art.ps1 -Square -WhatIf                   # list what it would fetch
#   .\scrape-art.ps1 -Square -Refresh                  # re-fetch games that already have one
#   .\scrape-art.ps1 -Square -RetryMisses              # look again at games it found nothing for before
# Square art goes to icons\<id>_sq.jpg and the game's "square" field.
# Steam games are looked up by app id; others send their title to SteamGridDB.
# The key is saved in plain text in sgdb.key (or set SAVECUBE_SGDB_KEY).

[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [string]$Data   = (Join-Path $PSScriptRoot 'data'),
  [switch]$All,                       # replace exe icons with real covers too
  [string]$GridKey,                   # SteamGridDB API key (optional, third party)
  [int]$DelayMs   = 250,              # be polite to the CDN
  [int]$Limit     = 0,
  [switch]$Square,                    # fetch square box art from SteamGridDB (needs a key)
  [switch]$SaveKey,                   # remember -GridKey in sgdb.key for later runs
  [switch]$Refresh,                   # -Square: re-fetch games that already have square art
  [string]$Ids,                       # -Square: only these game ids, comma-separated
  [switch]$RetryMisses,               # -Square: look again at games SteamGridDB had nothing for (squareMiss)
  [switch]$Stream                     # -Square: print 'SAVECUBE-ART <id> <icons/file>' as each image lands
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$UA = 'SaveCube/0.1 (local library tool)'     # generic: no user or machine identity

# SteamGridDB key: -GridKey, else SAVECUBE_SGDB_KEY, else sgdb.key
$keyFile = Join-Path $PSScriptRoot 'sgdb.key'
if ($GridKey -and $SaveKey) {
  Set-Content -Path $keyFile -Value $GridKey.Trim() -Encoding ascii -NoNewline
  Write-Host "  key saved to $keyFile (plain text; delete the file to unlink it)" -ForegroundColor DarkGray
}
if (-not $GridKey -and $env:SAVECUBE_SGDB_KEY) { $GridKey = $env:SAVECUBE_SGDB_KEY }
if (-not $GridKey -and (Test-Path $keyFile)) { $GridKey = (Get-Content $keyFile -Raw).Trim() }

$iconDir = Join-Path $Data 'icons'
$libPath = Join-Path $Data 'library.json'
if (-not (Test-Path $libPath)) { throw "No library.json at $libPath - run scan-games.ps1 first." }
$lib = Get-Content $libPath -Raw -Encoding UTF8 | ConvertFrom-Json

function Try-Download([string]$url, [string]$dest) {
  try {
    Invoke-WebRequest -Uri $url -OutFile $dest -UserAgent $UA -UseBasicParsing -TimeoutSec 20 | Out-Null
    if ((Get-Item $dest).Length -gt 2048) { return $true }
    Remove-Item $dest -Force -ErrorAction SilentlyContinue
  } catch { }
  return $false
}

function Save-Library {
  $jsonText = $lib | ConvertTo-Json -Depth 8
  $jsonText | Set-Content -Path $libPath -Encoding utf8
  "window.SAVECUBE_LIBRARY = $jsonText;" | Set-Content -Path (Join-Path $Data 'library.js') -Encoding utf8
}

# Square box art. Games SteamGridDB has nothing for get squareMiss and are skipped
# next time. A block or rate-limit answer stops the run (SGDB-BLOCKED) and is not a miss.
if ($Square) {
  if (-not $GridKey) { throw "Square art needs a SteamGridDB key: -GridKey <key> -SaveKey (free at https://www.steamgriddb.com/profile/preferences/api)" }
  $h = @{ Authorization = "Bearer $GridKey" }
  $api = 'https://www.steamgriddb.com/api/v2'
  if ($env:SAVECUBE_SGDB_API) { $api = $env:SAVECUBE_SGDB_API }   # override the API base URL
  $script:sgState = 'ok'          # ok | empty | notfound | blocked | error, for the last call
  function Sgdb([string]$path) {
    $script:sgState = 'error'
    try { $resp = Invoke-WebRequest -Uri "$api/$path" -Headers $h -UserAgent $UA -TimeoutSec 20 -UseBasicParsing }
    catch {
      $code = try { [int]$_.Exception.Response.StatusCode } catch { 0 }
      if ($code -eq 401 -or $code -eq 403) { throw "SteamGridDB refused the key ($code). Check it, then run again with -GridKey <key> -SaveKey." }
      if ($code -eq 429 -or $code -eq 503) { $script:sgState = 'blocked'; return $null }
      if ($code -eq 404) { $script:sgState = 'notfound'; return $null }
      return $null                                  # network trouble: not a miss, not a block
    }
    $ct = [string]$resp.Headers['Content-Type']
    if ($ct -notmatch 'json') { $script:sgState = 'blocked'; return $null }   # e.g. a text/html challenge page
    try { $r = $resp.Content | ConvertFrom-Json } catch { $script:sgState = 'blocked'; return $null }
    if (-not $r.success) { $script:sgState = 'notfound'; return $null }
    if (-not $r.data -or @($r.data).Count -eq 0) { $script:sgState = 'empty'; return $null }
    $script:sgState = 'ok'; return $r.data
  }
  $hasSq = { param($g) $g.PSObject.Properties.Name -contains 'square' -and $g.square }
  $isMiss = { param($g) $g.PSObject.Properties.Name -contains 'squareMiss' -and $g.squareMiss }
  $todo = @($lib.games | Where-Object { $Refresh -or -not (& $hasSq $_) })
  if ($Ids) { $want = @($Ids -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }); $todo = @($todo | Where-Object { $want -contains $_.id }) }
  $skipped = @($todo | Where-Object { & $isMiss $_ }).Count
  if (-not ($Refresh -or $RetryMisses)) { $todo = @($todo | Where-Object { -not (& $isMiss $_) }) } else { $skipped = 0 }
  if ($Limit -gt 0) { $todo = $todo | Select-Object -First $Limit }
  Write-Host "$($todo.Count) of $($lib.games.Count) games to look up for square art" -ForegroundColor Cyan
  if ($skipped) { Write-Host "  skipping $skipped that SteamGridDB had nothing for before (-RetryMisses looks again)" -ForegroundColor DarkGray }
  $ok = 0; $miss = 0; $n = 0; $blocked = $false; $today = (Get-Date).ToString('yyyy-MM-dd')
  foreach ($g in $todo) {
    $n++
    Write-Progress -Activity 'Square art (SteamGridDB)' -Status $g.name -PercentComplete ($n * 100 / [Math]::Max(1,$todo.Count))
    $how = if ($g.appid) { "steam app $($g.appid)" } else { 'title search' }
    if (-not $PSCmdlet.ShouldProcess($g.name, "look up square art by $how")) { continue }
    $gid = $null; $sure = $false             # $sure: SteamGridDB really answered, so a miss is recorded
    if ($g.appid) { $gm = Sgdb "games/steam/$($g.appid)"; if ($gm) { $gid = $gm.id } elseif ($script:sgState -in 'notfound','empty') { $sure = $true } }
    else {                                              # only games with no app id send a title
      $s2 = Sgdb ("search/autocomplete/" + [uri]::EscapeDataString($g.name))
      if ($s2) { $gid = @($s2)[0].id } elseif ($script:sgState -in 'notfound','empty') { $sure = $true }
    }
    if ($script:sgState -eq 'blocked') { $blocked = $true; break }
    $got = $false
    if ($gid) {
      # square, still, safe-for-work grids; best-voted first
      $grids = Sgdb "grids/game/$($gid)?dimensions=1024x1024,512x512&types=static&mimes=image/png,image/jpeg&nsfw=false&humor=false"
      if ($script:sgState -eq 'blocked') { $blocked = $true; break }
      if (-not $grids -and $script:sgState -in 'notfound','empty') { $sure = $true }
      foreach ($gr in @($grids | Select-Object -First 3)) {
        $ext  = if ($gr.url -match '\.png($|\?)') { 'png' } else { 'jpg' }
        $dest = Join-Path $iconDir "$($g.id)_sq.$ext"
        if (Try-Download $gr.url $dest) { $g | Add-Member -NotePropertyName square -NotePropertyValue "icons/$($g.id)_sq.$ext" -Force; $got = $true; break }
      }
    }
    if ($got) { $ok++;  $g.PSObject.Properties.Remove('squareMiss'); Write-Host ("  + {0,-45} {1}" -f $g.name, $how) -ForegroundColor Green
                if ($Stream) { [Console]::Out.WriteLine("SAVECUBE-ART $($g.id) $($g.square)"); [Console]::Out.Flush() } }
    else {
      $miss++
      if ($sure) { $g | Add-Member -NotePropertyName squareMiss -NotePropertyValue $today -Force }
      Write-Host ("  - {0,-45} none{1} (keeps the cover)" -f $g.name, $(if ($sure) { '' } else { ', not recorded' })) -ForegroundColor DarkGray
    }
    if (($ok + $miss) % 25 -eq 0) { Save-Library }    # long runs keep what they have so far
    Start-Sleep -Milliseconds $DelayMs
  }
  Write-Progress -Activity 'Square art (SteamGridDB)' -Completed
  if ($WhatIfPreference) { Write-Host "`n  nothing was fetched (-WhatIf)" -ForegroundColor Yellow; return }
  Save-Library
  if ($blocked) {
    Write-Host "`n  SGDB-BLOCKED: SteamGridDB stopped answering normally (rate limit or block page) after $($n - 1) lookups." -ForegroundColor Yellow
    Write-Host "  Stopped. Square art for $ok kept; try again later." -ForegroundColor Yellow
    exit 3
  }
  Write-Host "`n  square art for $ok, none for $miss (those keep their cover)" -ForegroundColor Green
  Write-Host "  re-run build-inline.ps1 to refresh the viewer" -ForegroundColor Green
  return
}

function Normalize([string]$s) {
  ($s -replace '(?i)\b(goty|game of the year|definitive|remastered|deluxe|complete)\b','' `
      -replace '[^a-zA-Z0-9]','').ToLower()
}

# Games that need artwork
$targets = $lib.games | Where-Object {
  if ($All)            { $_.art -ne 'cover' }
  else                 { -not $_.icon -or $_.art -eq 'none' -or $_.art -match '^exe:(\d+)px$' -and [int]$Matches[1] -lt 96 }
}
if ($Limit -gt 0) { $targets = $targets | Select-Object -First $Limit }
Write-Host "$($targets.Count) of $($lib.games.Count) games need artwork" -ForegroundColor Cyan
if (-not $targets) { return }

# Steam app list (public, bulk download), indexed by normalized name
$appIndex = @{}
$needLookup = $targets | Where-Object { -not $_.appid }
if ($needLookup) {
  $cache = Join-Path $Data 'steam-applist.json'
  if (-not (Test-Path $cache) -or (Get-Item $cache).LastWriteTime -lt (Get-Date).AddDays(-14)) {
    if ($PSCmdlet.ShouldProcess('api.steampowered.com', 'download the public Steam app list (~10 MB, no query about you)')) {
      Write-Host "  downloading Steam app list..." -ForegroundColor DarkGray
      try {
        Invoke-WebRequest -Uri 'https://api.steampowered.com/ISteamApps/GetAppList/v2/' `
                          -OutFile $cache -UserAgent $UA -UseBasicParsing
      } catch {
        # GetAppList may 404; games without an appid then go unmatched.
        Write-Host "  steam app list unavailable ($($_.Exception.Message)); name lookup skipped" -ForegroundColor Yellow
        Remove-Item $cache -Force -ErrorAction SilentlyContinue
      }
    }
  }
  if (Test-Path $cache) {
    $all = (Get-Content $cache -Raw -Encoding UTF8 | ConvertFrom-Json).applist.apps
    foreach ($a in $all) { $k = Normalize $a.name; if ($k -and -not $appIndex[$k]) { $appIndex[$k] = $a.appid } }
    Write-Host "  indexed $($appIndex.Count) steam titles locally" -ForegroundColor DarkGray
  }
}


# Fetch covers
$ok = 0; $miss = 0
foreach ($g in $targets) {
  $appid = $g.appid
  if (-not $appid) { $appid = $appIndex[(Normalize $g.name)] }
  $got = $false

  if ($appid) {
    foreach ($variant in 'library_600x900_2x.jpg', 'library_600x900.jpg', 'header.jpg') {
      $url  = "https://cdn.cloudflare.steamstatic.com/steam/apps/$appid/$variant"
      $dest = Join-Path $iconDir "$($g.id).jpg"
      if ($PSCmdlet.ShouldProcess("$($g.name)", "fetch $variant for appid $appid")) {
        if (Try-Download $url $dest) {
          $g.icon = "icons/$($g.id).jpg"
          $g.art  = if ($variant -like 'library*') { 'cover' } else { 'header' }
          $got = $true; break
        }
      } else { $got = $true; break }   # -WhatIf: count it as a hit for the report
      Start-Sleep -Milliseconds $DelayMs
    }
  }

  # Optional third party, only when a key is given
  if (-not $got -and $GridKey) {
    if ($PSCmdlet.ShouldProcess("$($g.name)", 'send this title to SteamGridDB')) {
      try {
        $h = @{ Authorization = "Bearer $GridKey" }
        $s = Invoke-RestMethod -Uri ("https://www.steamgriddb.com/api/v2/search/autocomplete/" +
                                     [uri]::EscapeDataString($g.name)) -Headers $h -UserAgent $UA -TimeoutSec 20
        if ($s.data -and $s.data.Count) {
          $grid = Invoke-RestMethod -Uri "https://www.steamgriddb.com/api/v2/grids/game/$($s.data[0].id)?dimensions=600x900" `
                                    -Headers $h -UserAgent $UA -TimeoutSec 20
          if ($grid.data -and $grid.data.Count) {
            $dest = Join-Path $iconDir "$($g.id).jpg"
            if (Try-Download $grid.data[0].url $dest) {
              $g.icon = "icons/$($g.id).jpg"; $g.art = 'cover:sgdb'; $got = $true
            }
          }
        }
      } catch { Write-Verbose "sgdb failed for $($g.name): $_" }
      Start-Sleep -Milliseconds $DelayMs
    }
  }

  $via = if ($appid) { "steam $appid" } else { 'steamgriddb' }
  if ($got) { $ok++;  Write-Host ("  + {0,-45} {1}" -f $g.name, $via) -ForegroundColor Green }
  else      { $miss++; Write-Host ("  - {0,-45} no match" -f $g.name) -ForegroundColor DarkGray }
}

if ($WhatIfPreference) {
  Write-Host "`n  would fetch $ok, no match for $miss  (nothing was downloaded)" -ForegroundColor Yellow
} else {
  $jsonText = $lib | ConvertTo-Json -Depth 8
  $jsonText | Set-Content -Path $libPath -Encoding utf8
  "window.SAVECUBE_LIBRARY = $jsonText;" | Set-Content -Path (Join-Path $Data 'library.js') -Encoding utf8
  Write-Host "`n  fetched $ok, no match for $miss" -ForegroundColor Green
  Write-Host "  library.json updated - re-run build-inline.ps1 to refresh the viewer" -ForegroundColor Green
}
