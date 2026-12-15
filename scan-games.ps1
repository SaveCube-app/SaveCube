# SaveCube library + save scanner.
# Finds installed games, picks an icon for each (Steam cover art if cached, else the
# game's .exe icon), locates save folders, and writes library.json, library.js and icons\*.png.
#
#   .\scan-games.ps1 [-Out <dir>] [-MaxGames <n>] [-NoSaves] [-UpdateManifest] [-NoManifest]
#                    [-EmuRoot <dir>[,<dir>]] [-NoEmu] [-EmuOnly] [-Stream]
#
# Save folders come first from Ludusavi's community manifest
# (github.com/mtkennerly/ludusavi-manifest), cached beside this script as
# ludusavi-manifest.yaml. Fuzzy folder-name matching is the fallback.

param(
  [string]$Out = (Join-Path $PSScriptRoot 'data'),
  [int]$MaxGames = 0,
  [switch]$NoSaves,
  [switch]$UpdateManifest,   # re-download the Ludusavi manifest (otherwise the cached copy is used)
  [switch]$NoManifest,       # fuzzy folder matching only
  [string[]]$EmuRoot,        # extra emulation folders (EmuDeck layout: roms\<system>, saves\retroarch\...)
  [switch]$NoEmu,            # skip emulator ROMs and saves
  [switch]$EmuOnly,          # only the emulator part; skip PC games
  [switch]$Stream            # print one SAVECUBE-GAME line per game as it is found
)

$ErrorActionPreference = 'Continue'
$iconDir = Join-Path $Out 'icons'
New-Item -ItemType Directory -Force $iconDir | Out-Null

# ---- icon extraction
Add-Type -AssemblyName System.Drawing
if (-not ('SaveCube.IconX' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace SaveCube {
  public static class IconX {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SHFILEINFO {
      public IntPtr hIcon; public int iIcon; public uint dwAttributes;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szDisplayName;
      [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]  public string szTypeName;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr SHGetFileInfo(string path, uint attrs, ref SHFILEINFO psfi, uint cb, uint flags);
    [DllImport("shell32.dll", EntryPoint = "#727")]
    static extern int SHGetImageList(int iImageList, ref Guid riid, out IntPtr ppv);
    [DllImport("comctl32.dll")]
    static extern IntPtr ImageList_GetIcon(IntPtr himl, int i, int flags);
    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr hIcon);

    const uint SHGFI_SYSICONINDEX = 0x4000;
    static Guid IID_IImageList = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");

    // Shell icon at the given image-list size, minus the transparent margin Windows
    // leaves when the exe has no icon that big.
    static Bitmap Grab(string path, int shil) {
      SHFILEINFO fi = new SHFILEINFO();
      if (SHGetFileInfo(path, 0, ref fi, (uint)Marshal.SizeOf(fi), SHGFI_SYSICONINDEX) == IntPtr.Zero)
        return null;
      IntPtr himl;
      if (SHGetImageList(shil, ref IID_IImageList, out himl) != 0 || himl == IntPtr.Zero) return null;
      IntPtr hIcon = ImageList_GetIcon(himl, fi.iIcon, 1 /*ILD_TRANSPARENT*/);
      if (hIcon == IntPtr.Zero) return null;
      try {
        using (Icon ic = Icon.FromHandle(hIcon)) {
          Bitmap raw = ic.ToBitmap();
          Bitmap trimmed = Trim(raw);
          if (!object.ReferenceEquals(raw, trimmed)) raw.Dispose();
          return trimmed;
        }
      } finally { DestroyIcon(hIcon); }
    }

    static Bitmap Trim(Bitmap b) {
      int x0 = b.Width, y0 = b.Height, x1 = -1, y1 = -1;
      BitmapData d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height),
                                ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      try {
        int stride = d.Stride;
        byte[] buf = new byte[stride * b.Height];
        Marshal.Copy(d.Scan0, buf, 0, buf.Length);
        for (int y = 0; y < b.Height; y++)
          for (int x = 0; x < b.Width; x++)
            if (buf[y * stride + x * 4 + 3] > 8) {
              if (x < x0) x0 = x; if (x > x1) x1 = x;
              if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
      } finally { b.UnlockBits(d); }
      if (x1 < 0) return b;
      int w = x1 - x0 + 1, h = y1 - y0 + 1;
      if (w == b.Width && h == b.Height) return b;
      Bitmap outb = new Bitmap(w, h, PixelFormat.Format32bppArgb);
      using (Graphics g = Graphics.FromImage(outb))
        g.DrawImage(b, new Rectangle(0, 0, w, h), new Rectangle(x0, y0, w, h), GraphicsUnit.Pixel);
      return outb;
    }

    /// <summary>Best available icon for an exe, saved as PNG. Returns edge size, or 0.</summary>
    public static int Save(string exe, string dest) {
      Bitmap best = null;
      foreach (int shil in new int[] { 4 /*JUMBO 256*/, 2 /*EXTRALARGE 48*/, 0 /*LARGE 32*/ }) {
        Bitmap b = null;
        try { b = Grab(exe, shil); } catch { }
        if (b == null) continue;
        if (best == null || b.Width > best.Width) { if (best != null) best.Dispose(); best = b; }
        else b.Dispose();
        if (best.Width >= 128) break;          // big enough, stop
      }
      if (best == null) {
        try { using (Icon ic = Icon.ExtractAssociatedIcon(exe)) { if (ic != null) best = ic.ToBitmap(); } }
        catch { }
      }
      if (best == null) return 0;
      try { best.Save(dest, ImageFormat.Png); return best.Width; }
      finally { best.Dispose(); }
    }
  }
}
'@
}

function Get-ExeIcon([string]$exe, [string]$dest) {
  try { return [SaveCube.IconX]::Save($exe, $dest) } catch { return 0 }
}

# ---- helpers
# With -Stream, print each game as a base64 UTF-8 JSON line so any title survives the console code page.
function Emit-Game($e) {
  if (-not $Stream) { return }
  $j = $e | ConvertTo-Json -Depth 6 -Compress
  [Console]::Out.WriteLine('SAVECUBE-GAME ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))
  [Console]::Out.Flush()
}
$BAD_EXE = '(?i)(unins|uninstall|crashhandler|crashreport|crashpad|vcredist|directx|dxsetup|dotnet|oalinst|' +
           'setup|helper|service|updater|redist|benchmark|^config|eac|battleye|anticheat|touchup|' +
           'notification_helper|cefprocess|subprocess|dxwebsetup|vc_redist|UnityCrashHandler)'

function Normalize([string]$s) { (($s -replace '&', 'and') -replace '[^a-zA-Z0-9]', '').ToLower() }   # '&' counts as 'and', so "I & II" is not "III"

# Drop characters that are legal in a title but not in a path (":", "?", "|" ...).
function Sanitize([string]$s) {
  if (-not $s) { return $null }
  $bad = [IO.Path]::GetInvalidFileNameChars()
  ($s.ToCharArray() | Where-Object { $bad -notcontains $_ }) -join '' -replace '\s+$', ''
}

# Index candidate save folders once (two levels under the usual user-data roots); games are fuzzy-matched against it.
# Saves often sit under a publisher, engine or abbreviated name rather than the game's own.
$script:SaveIndex = @()
function Build-SaveIndex {
  $roots = @(
    @{ p = (Join-Path $docs 'My Games');            kind = 'my-games';    depth = 2 }
    @{ p = $docs;                                   kind = 'documents';   depth = 2 }
    @{ p = $savedGames;                             kind = 'saved-games'; depth = 2 }
    @{ p = $env:APPDATA;                            kind = 'roaming';     depth = 2 }
    @{ p = $env:LOCALAPPDATA;                       kind = 'local';       depth = 2 }
    @{ p = (Join-Path $env:USERPROFILE 'AppData\LocalLow'); kind = 'locallow'; depth = 2 }
  )
  $skip = '(?i)^(Microsoft|Google|Packages|Temp|CrashDumps|NVIDIA|Adobe|Mozilla|ConnectedDevicesPlatform|' +
          'PlaceholderTileLogoFolder|Comms|D3DSCache|IconCache|History|INetCache|Programs|Downloaded.*|' +
          'VirtualStore|ElevatedDiagnostics|Publishers|Apple|Intel|AMD|Razer|Logitech|Discord|Steam|' +
          'EpicGamesLauncher|GOG\.com|OneDrive|Zoom|Slack|Spotify|Code|npm|pip|\.?cache)$'
  $list = New-Object System.Collections.ArrayList
  foreach ($r in $roots) {
    if (-not $r.p -or -not (Test-Path -LiteralPath $r.p)) { continue }
    $lvl1 = Get-ChildItem -LiteralPath $r.p -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notmatch $skip }
    foreach ($d1 in $lvl1) {
      [void]$list.Add([pscustomobject]@{ path = $d1.FullName; name = $d1.Name
                                         norm = Normalize $d1.Name; kind = $r.kind })
      if ($r.depth -ge 2) {
        foreach ($d2 in (Get-ChildItem -LiteralPath $d1.FullName -Directory -ErrorAction SilentlyContinue)) {
          [void]$list.Add([pscustomobject]@{ path = $d2.FullName; name = $d2.Name
                                             norm = Normalize $d2.Name; kind = "$($r.kind)/nested" })
        }
      }
    }
  }
  $script:SaveIndex = @($list | Where-Object { $_.norm.Length -ge 3 })
  Write-Host "  save index: $($script:SaveIndex.Count) candidate folders" -ForegroundColor DarkGray
}

# Words too generic to match a game on their own.
$GENERIC = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($w in ('advance','default','library','origin','origins','ultimate','edition','remaster','remastered','collection',
                'deluxe','classic','classics','complete','definitive','enhanced','anniversary','games','saves','savedata',
                'system','settings','config','profile','profiles','online','legacy','legend','legends','chronicles',
                'remake','reloaded','director','directors','trilogy','arcade','plugins','update','updates','launcher',
                'gamesave','gamesaves','savegame','savegames','saved','savedgames')) { [void]$GENERIC.Add($w) }
# Every run of consecutive title words, joined -> number of words it spans.
function Title-Runs([string]$name) {
  $w = @(($name.ToLower() -split '[^a-z0-9]+') | Where-Object { $_ })
  $runs = @{}
  for ($i = 0; $i -lt $w.Count; $i++) { $j = ''; for ($k = $i; $k -lt $w.Count; $k++) { $j += $w[$k]; $runs[$j] = $k - $i + 1 } }
  $runs
}
# Score how well folder name $c fits a game (0 = no match): exact, then subtitle-less exact, then
# containment (closer lengths score higher).
function Score-SaveMatch([string]$c, [string]$n, [string]$short, $runs) {
  if ($c -eq $n) { return 1000 }
  if ($short.Length -ge 6 -and $c -eq $short) { return 900 }
  if ($n.Length -ge 6 -and $c.Contains($n)) { return 500 + [int](100 * $n.Length / $c.Length) }
  # A folder name inside the title must be whole title words, and a lone word must not be a generic one.
  if ($c.Length -ge 6 -and $n.Contains($c) -and $runs.ContainsKey($c) -and
      ($runs[$c] -ge 2 -or -not $GENERIC.Contains($c))) { return 300 + [int](100 * $c.Length / $n.Length) }
  if ($short.Length -ge 6 -and $c.Contains($short)) { return 200 + [int](100 * $short.Length / $c.Length) }
  return 0
}
# Indexed folders that plausibly belong to this game, best six, with scores.
function Match-SaveIndex([string]$name) {
  $n = Normalize $name
  if ($n.Length -lt 4) { return @() }
  if ($GENERIC.Contains($n)) { return @() }   # a game called just "Saves" would claim every save folder
  # Also try the title without its subtitle: "Game: The Thing" -> "game".
  $short = Normalize (($name -split '[:\-–—]')[0])
  $runs = Title-Runs $name
  $script:SaveIndex | ForEach-Object {
    $sc = Score-SaveMatch $_.norm $n $short $runs
    if ($sc -gt 0) { [pscustomobject]@{ path = $_.path; kind = $_.kind; score = $sc } }
  } | Sort-Object score -Descending | Select-Object -First 6
}
# Record the best score each folder gets across all games, so a folder goes only to the game it fits best.
$script:BestScore = @{}
function Build-SaveOwners($games) {
  foreach ($g in $games) {
    foreach ($h in (Match-SaveIndex $g.name)) {
      if (-not $script:BestScore.ContainsKey($h.path) -or $script:BestScore[$h.path] -lt $h.score) { $script:BestScore[$h.path] = $h.score }
    }
  }
}

# Main exe of an install: name matches the game, else the shallowest then largest.
function Find-GameExe([string]$dir, [string]$name) {
  if (-not (Test-Path -LiteralPath $dir)) { return $null }
  $exes = Get-ChildItem -LiteralPath $dir -Filter *.exe -Recurse -Depth 2 -File -ErrorAction SilentlyContinue |
          Where-Object { $_.Name -notmatch $BAD_EXE }
  if (-not $exes) { return $null }
  $target = Normalize $name
  $hit = $exes | Where-Object { $n = Normalize $_.BaseName; $n -eq $target -or $target.StartsWith($n) -and $n.Length -ge 4 } |
         Sort-Object Length -Descending | Select-Object -First 1
  if ($hit) { return $hit.FullName }
  ($exes | Sort-Object @{e={($_.FullName.Split('\')).Count}}, @{e={$_.Length}; d=$true} | Select-Object -First 1).FullName
}

# File count, total bytes and newest write time of a folder; $null if it holds no files.
function Folder-Stats([string]$p) {
  try {
    $f = Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue
    if (-not $f) { return $null }
    [pscustomobject]@{
      path     = $p
      files    = $f.Count
      bytes    = ($f | Measure-Object Length -Sum).Sum
      modified = ($f | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
    }
  } catch { $null }
}

# ---- Ludusavi manifest
# The manifest is YAML with a fixed indentation shape (game at col 0, sections at 2, entries at 4,
# tags/when at 6, items at 8, continuations at 10), so a small line reader avoids needing a YAML module.
if (-not ('SaveCube.Ludu' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace SaveCube {
  public class LuduWhen { public string Os; public string Store; }
  public class LuduFile { public string Path; public List<string> Tags = new List<string>(); public List<LuduWhen> When = new List<LuduWhen>(); }
  public class LuduGame {
    public string Name; public string Alias;
    public List<string> SteamIds = new List<string>();
    public List<string> InstallDirs = new List<string>();
    public List<LuduFile> Files = new List<LuduFile>();
  }
  public static class Ludu {
    static string Unq(string s) {
      s = s.Trim();
      if (s.Length >= 2 && s[0] == '"' && s[s.Length - 1] == '"') {
        var b = new StringBuilder();
        for (int i = 1; i < s.Length - 1; i++) {
          char c = s[i];
          if (c == '\\' && i + 1 < s.Length - 1) {
            char n = s[++i];
            if (n == 'n') b.Append('\n'); else if (n == 't') b.Append('\t'); else b.Append(n);
          } else b.Append(c);
        }
        return b.ToString();
      }
      if (s.Length >= 2 && s[0] == '\'' && s[s.Length - 1] == '\'') return s.Substring(1, s.Length - 2).Replace("''", "'");
      return s;
    }
    // Split "key: value", "key:" or "key: {}" into key and value ("" when none); handles quoted keys containing ':'.
    static void KV(string t, out string k, out string v) {
      int end;
      if (t.Length > 0 && (t[0] == '"' || t[0] == '\'')) {
        char q = t[0]; end = 1;
        while (end < t.Length) {
          if (q == '"' && t[end] == '\\') { end += 2; continue; }
          if (t[end] == q) { if (q == '\'' && end + 1 < t.Length && t[end + 1] == '\'') { end += 2; continue; } break; }
          end++;
        }
        end++;
        k = Unq(t.Substring(0, Math.Min(end, t.Length)));
        string rest = end < t.Length ? t.Substring(end) : "";
        int c = rest.IndexOf(':');
        v = c >= 0 ? rest.Substring(c + 1).Trim() : "";
      } else {
        int c = t.IndexOf(": ");
        if (c < 0) { k = t.TrimEnd(':'); v = ""; }
        else { k = t.Substring(0, c); v = t.Substring(c + 2).Trim(); }
      }
      if (v == "{}") v = "";
      v = Unq(v);
    }
    public static List<LuduGame> Parse(string path) {
      var games = new List<LuduGame>();
      LuduGame g = null; LuduFile f = null; LuduWhen w = null;
      string sec = "", sub = "", sub6 = "";
      foreach (string raw in File.ReadLines(path, Encoding.UTF8)) {
        if (raw.Length == 0 || raw == "---" || raw[0] == '#') continue;
        int ind = 0; while (ind < raw.Length && raw[ind] == ' ') ind++;
        string t = raw.Substring(ind);
        string k, v;
        if (ind == 0) { KV(t, out k, out v); g = new LuduGame(); g.Name = k; games.Add(g); sec = ""; f = null; continue; }
        if (g == null) continue;
        if (ind == 2) {
          KV(t, out k, out v); sec = k; sub = ""; f = null;
          if (k == "alias") g.Alias = v;
          continue;
        }
        if (ind == 4) {
          KV(t, out k, out v); sub = k; sub6 = ""; w = null;
          if (sec == "files") { f = new LuduFile(); f.Path = k; g.Files.Add(f); }
          else if (sec == "installDir") g.InstallDirs.Add(k);
          else if (sec == "steam" && k == "id" && v != "") g.SteamIds.Add(v);
          continue;
        }
        if (ind == 6) {
          if (sec == "files") { KV(t, out k, out v); sub6 = k; w = null; }
          else if (sec == "id" && sub == "steamExtra" && t.StartsWith("- ")) g.SteamIds.Add(t.Substring(2).Trim());
          continue;
        }
        if (sec != "files" || f == null) continue;
        if (ind == 8 && t.StartsWith("- ")) {
          string item = t.Substring(2);
          if (sub6 == "tags") { f.Tags.Add(Unq(item)); continue; }
          if (sub6 == "when") { w = new LuduWhen(); f.When.Add(w); KV(item, out k, out v); Set(w, k, v); }
          continue;
        }
        if (ind == 10 && sub6 == "when" && w != null) { KV(t, out k, out v); Set(w, k, v); }
      }
      return games;
    }
    static void Set(LuduWhen w, string k, string v) { if (k == "os") w.Os = v; else if (k == "store") w.Store = v; }
  }
}
'@
}

$script:ManBySteam = @{}; $script:ManByName = @{}; $script:ManByDir = @{}
function Load-Manifest {
  $mf = Join-Path $PSScriptRoot 'ludusavi-manifest.yaml'
  if ($UpdateManifest -or -not (Test-Path -LiteralPath $mf)) {
    Write-Host "  downloading Ludusavi manifest..." -ForegroundColor DarkGray
    $tmp = "$mf.download"
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -UseBasicParsing -Uri 'https://raw.githubusercontent.com/mtkennerly/ludusavi-manifest/master/data/manifest.yaml' -OutFile $tmp -ErrorAction Stop
      Move-Item -LiteralPath $tmp -Destination $mf -Force
    } catch {
      Write-Host "  manifest download failed ($($_.Exception.Message)); using the cached copy if any" -ForegroundColor Yellow
      Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
  }
  if (-not (Test-Path -LiteralPath $mf)) { return }
  $list = [SaveCube.Ludu]::Parse($mf)
  $byName = @{}
  foreach ($m in $list) { $byName[$m.Name] = $m }
  foreach ($m in $list) {
    $real = $m
    if ($m.Alias -and $byName.ContainsKey($m.Alias)) { $real = $byName[$m.Alias] }
    $n = Normalize $m.Name
    if ($n.Length -ge 3 -and -not $script:ManByName.ContainsKey($n)) { $script:ManByName[$n] = $real }
    if ($m.Alias) { continue }
    foreach ($s in $m.SteamIds) { if (-not $script:ManBySteam.ContainsKey($s)) { $script:ManBySteam[$s] = $m } }
    foreach ($d in $m.InstallDirs) {
      $dn = Normalize $d
      if ($dn.Length -ge 4 -and -not $script:ManByDir.ContainsKey($dn)) { $script:ManByDir[$dn] = $m }
    }
  }
  Write-Host "  manifest: $($list.Count) titles" -ForegroundColor DarkGray
}

# Manifest entry for a scanned game: by Steam app id, then title, then install folder name.
function Find-ManifestGame($g) {
  if ($g.source -eq 'steam' -and $g.appid -and $script:ManBySteam.ContainsKey([string]$g.appid)) { return $script:ManBySteam[[string]$g.appid] }
  $n = Normalize $g.name
  if ($script:ManByName.ContainsKey($n)) { return $script:ManByName[$n] }
  if ($g.dir) { $dn = Normalize (Split-Path $g.dir -Leaf); if ($script:ManByDir.ContainsKey($dn)) { return $script:ManByDir[$dn] } }
  $null
}

# True for broad folders (profile, AppData, Documents, install root...) that must never count as a save folder.
function Test-GenericFolder([string]$p, $g) {
  $p = $p.TrimEnd('\')
  $gen = @($env:USERPROFILE, $env:APPDATA, $env:LOCALAPPDATA, (Join-Path $env:USERPROFILE 'AppData\LocalLow'),
           (Join-Path $env:USERPROFILE 'AppData'), $docs, (Join-Path $docs 'My Games'), $savedGames, $env:PUBLIC,
           $env:ProgramData, $env:WINDIR, $g.dir, $g.lib, $steamRoot)
  foreach ($x in $gen) { if ($x -and $p -ieq $x.TrimEnd('\')) { return $true } }
  $false
}

# Expand a path with * ? and ** segments into the existing folders and files it matches.
function Expand-Glob([string]$path) {
  $segs = $path -split '[\\/]+'
  $cur = @($segs[0] + '\')
  for ($i = 1; $i -lt $segs.Count; $i++) {
    $s = $segs[$i]; if (-not $s) { continue }
    $last = ($i -eq $segs.Count - 1)
    $next = New-Object System.Collections.ArrayList
    foreach ($c in $cur) {
      if (-not (Test-Path -LiteralPath $c -PathType Container)) { continue }
      if ($s -eq '**') {
        [void]$next.Add($c)
        foreach ($d in (Get-ChildItem -LiteralPath $c -Directory -Recurse -Depth 3 -ErrorAction SilentlyContinue)) { [void]$next.Add($d.FullName) }
      } elseif ($s -match '[\*\?\[]') {
        $items = if ($last) { Get-ChildItem -LiteralPath $c -Filter $s -ErrorAction SilentlyContinue }
                 else { Get-ChildItem -LiteralPath $c -Filter $s -Directory -ErrorAction SilentlyContinue }
        foreach ($d in $items) { [void]$next.Add($d.FullName) }
        if ($next.Count -gt 200) { break }
      } else {
        $p = Join-Path $c $s
        if (Test-Path -LiteralPath $p) { [void]$next.Add($p) }
      }
    }
    $cur = @($next | Select-Object -Unique)
    if (-not $cur) { return @() }
  }
  $cur
}

# Existing save folders the manifest lists for this game. Windows entries only, tagged "save" or
# untagged, matching the game's store; registry entries are ignored.
function Get-ManifestSaves($g, $m) {
  $store = switch ($g.source) { 'steam' { 'steam' } 'epic' { 'epic' } 'gog' { 'gog' } 'xbox' { 'microsoft' } default { '' } }
  $out = New-Object System.Collections.ArrayList
  foreach ($f in $m.Files) {
    # Config-only entries are settings, but manifest tags are sometimes wrong, so a path containing "save" always counts.
    if ($f.Tags.Count -gt 0 -and -not $f.Tags.Contains('save') -and $f.Path -notmatch '(?i)save') { continue }
    if ($f.When.Count -gt 0) {
      $ok = $false
      foreach ($w in $f.When) {
        if ($w.Os -and $w.Os -ne 'windows') { continue }
        if ($w.Store -and $store -and $w.Store -ne $store) { continue }
        $ok = $true; break
      }
      if (-not $ok) { continue }
    }
    $p = $f.Path
    if ($p -match '<(xdg|osUserName)') { continue }
    if ($p -match '^<home>/(Library|\.)') { continue }   # macOS / Linux dot-folders
    if ($p -match '<base>' -and -not $g.dir) { continue }
    $roots = @()
    if ($p -match '<root>') {
      if ($g.source -eq 'steam') { $roots = @($steamRoot, $g.lib) | Where-Object { $_ } | Select-Object -Unique }
      else { continue }
    } else { $roots = @('') }
    foreach ($rt in $roots) {
      $q = $p.Replace('<root>', $rt).Replace('<base>', $g.dir).Replace('<home>', $env:USERPROFILE)
      $q = $q.Replace('<winAppData>', $env:APPDATA).Replace('<winLocalAppData>', $env:LOCALAPPDATA)
      $q = $q.Replace('<winLocalAppDataLow>', (Join-Path $env:USERPROFILE 'AppData\LocalLow'))
      $q = $q.Replace('<winDocuments>', $docs).Replace('<winPublic>', $env:PUBLIC).Replace('<winProgramData>', $env:ProgramData)
      $q = $q.Replace('<winDir>', $env:WINDIR).Replace('<storeUserId>', '*').Replace('<storeGameId>', [string]$g.appid)
      $q = $q.Replace('<game>', [string](Split-Path $g.dir -Leaf))
      if ($q -match '<[a-zA-Z]+>' -or $q -notmatch '^[A-Za-z]:') { continue }
      # We work in folders: "save/**/*.dat" becomes "save"; entries naming files give the folder holding the matches.
      $segs = @($q -split '[\\/]+')
      $fromFiles = $false
      if ($segs.Count -gt 3 -and $segs[-2] -eq '**') { $segs = $segs[0..($segs.Count - 3)] }
      while ($segs.Count -gt 2 -and $segs[-1] -eq '**') { $segs = $segs[0..($segs.Count - 2)] }
      foreach ($hit in (Expand-Glob ($segs -join '\'))) {
        $fromFiles = $false
        if (Test-Path -LiteralPath $hit -PathType Container) { $dir = $hit } else { $dir = Split-Path $hit -Parent; $fromFiles = $true }
        if (-not $dir -or (Test-GenericFolder $dir $g)) { continue }
        # Never take a folder inside the install that merely holds a save file: it is usually game data,
        # and whole save folders get backed up, moved and deleted.
        if ($fromFiles -and $g.dir -and ($dir.TrimEnd('\') + '\').StartsWith($g.dir.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
        [void]$out.Add($dir.TrimEnd('\'))
      }
    }
  }
  @($out | Select-Object -Unique)
}

# ---- steam
Write-Host "Scanning Steam..." -ForegroundColor Cyan
$steamRoot = $null
foreach ($k in 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam', 'HKLM:\SOFTWARE\Valve\Steam') {
  try { $steamRoot = (Get-ItemProperty $k -ErrorAction Stop).InstallPath; if ($steamRoot) { break } } catch {}
}
$libs = @()
if ($steamRoot) {
  $libs += $steamRoot
  $vdf = Join-Path $steamRoot 'steamapps\libraryfolders.vdf'
  if (Test-Path $vdf) {
    foreach ($m in [regex]::Matches((Get-Content $vdf -Raw), '"path"\s+"([^"]+)"')) {
      $libs += ($m.Groups[1].Value -replace '\\\\', '\')
    }
  }
}
$libs = $libs | Select-Object -Unique
$steamUsers = @()
if ($steamRoot -and (Test-Path (Join-Path $steamRoot 'userdata'))) {
  $steamUsers = Get-ChildItem (Join-Path $steamRoot 'userdata') -Directory | Select-Object -Expand Name
}
$artCache = if ($steamRoot) { Join-Path $steamRoot 'appcache\librarycache' } else { $null }

$games = @()
foreach ($lib in $libs) {
  if (-not $lib -or -not (Test-Path -LiteralPath ($lib.Substring(0, [Math]::Min(3, $lib.Length))))) { continue }   # library drive no longer present
  $sa = Join-Path $lib 'steamapps'
  if (-not (Test-Path $sa)) { continue }
  foreach ($acf in Get-ChildItem $sa -Filter 'appmanifest_*.acf' -File) {
    $t = Get-Content $acf.FullName -Raw -Encoding UTF8
    $get = { param($k) $m = [regex]::Match($t, '"' + $k + '"\s+"([^"]*)"'); if ($m.Success) { $m.Groups[1].Value } }
    $appid = & $get 'appid'; $name = & $get 'name'; $idir = & $get 'installdir'
    if (-not $name -or $name -match '^(Steamworks|Proton|Steam Linux)') { continue }
    $games += [pscustomobject]@{
      source = 'steam'; appid = $appid; name = $name
      dir    = Join-Path $sa "common\$idir"
      bytes  = [int64](& $get 'SizeOnDisk')
      updated= [int64](& $get 'LastUpdated')
      lib    = $lib
    }
  }
}

# ---- epic / gog / xbox / standalone
Write-Host "Scanning Epic / GOG / standalone..." -ForegroundColor Cyan
$epicManifests = 'C:\ProgramData\Epic\EpicGamesLauncher\Data\Manifests'
if (Test-Path $epicManifests) {
  foreach ($f in Get-ChildItem $epicManifests -Filter *.item -File) {
    try {
      $j = Get-Content $f.FullName -Raw | ConvertFrom-Json
      if ($j.InstallLocation -and (Test-Path -LiteralPath $j.InstallLocation)) {
        $games += [pscustomobject]@{ source='epic'; appid=$j.AppName; name=$j.DisplayName
                                     dir=$j.InstallLocation; bytes=[int64]$j.InstallSize; updated=0; lib='' }
      }
    } catch {}
  }
}
# Epic installs on disk that have no launcher manifest.
foreach ($root in 'C:\Program Files\Epic Games', 'D:\Epic Games') {
  if (-not (Test-Path $root)) { continue }
  foreach ($d in Get-ChildItem $root -Directory) {
    if ($d.Name -match '(?i)^(Launcher|DirectXRedist|GameInputRedist|.*Redist)$') { continue }
    if ($games | Where-Object { $_.dir -eq $d.FullName }) { continue }
    $games += [pscustomobject]@{ source='epic'; appid=''; name=$d.Name; dir=$d.FullName
                                 bytes=0; updated=0; lib=$root }
  }
}
foreach ($root in 'C:\Program Files (x86)\GOG Galaxy\Games', 'D:\GOG Games', "$env:USERPROFILE\Documents\GOG Games") {
  if (-not (Test-Path $root)) { continue }
  foreach ($d in Get-ChildItem $root -Directory) {
    $games += [pscustomobject]@{ source='gog'; appid=''; name=$d.Name; dir=$d.FullName; bytes=0; updated=0; lib=$root }
  }
}
foreach ($root in 'C:\XboxGames', 'D:\XboxGames') {
  if (-not (Test-Path $root)) { continue }
  foreach ($d in Get-ChildItem $root -Directory) {
    # GameSave is the Xbox app's own save-sync store, not a game. A real install has Content\ or MicrosoftGame.config.
    if ($d.Name -eq 'GameSave') { continue }
    if (-not ((Test-Path -LiteralPath (Join-Path $d.FullName 'Content')) -or
              (Test-Path -LiteralPath (Join-Path $d.FullName 'MicrosoftGame.config')))) { continue }
    $games += [pscustomobject]@{ source='xbox'; appid=''; name=$d.Name; dir=$d.FullName; bytes=0; updated=0; lib=$root }
  }
}
foreach ($root in 'D:\Games', 'C:\Games', 'E:\Games', "$env:USERPROFILE\Games") {
  if (-not (Test-Path $root)) { continue }
  foreach ($d in Get-ChildItem $root -Directory) {
    $games += [pscustomobject]@{ source='standalone'; appid=''; name=$d.Name; dir=$d.FullName; bytes=0; updated=0; lib=$root }
  }
}

if ($MaxGames -gt 0) { $games = $games | Select-Object -First $MaxGames }
Write-Host "  $($games.Count) games found" -ForegroundColor Green

# ---- build entries
$docs = [Environment]::GetFolderPath('MyDocuments')
$savedGames = Join-Path $env:USERPROFILE 'Saved Games'
$manOwned = New-Object System.Collections.ArrayList   # folders the manifest assigned to a game
$manGames = 0
if (-not $NoSaves) {
  if (-not $NoManifest) {
    Write-Host "Reading Ludusavi manifest..." -ForegroundColor Cyan
    Load-Manifest
    foreach ($g in $games) {
      $m = Find-ManifestGame $g
      $ms = if ($m) { @(Get-ManifestSaves $g $m) } else { @() }
      $g | Add-Member -NotePropertyName manSaves -NotePropertyValue $ms -Force
      $g | Add-Member -NotePropertyName manName -NotePropertyValue $(if ($m) { $m.Name } else { $null }) -Force
      if ($ms.Count) { $manGames++ }
      # A manifest folder belongs to this game; fuzzy matches for other games cannot take it.
      foreach ($p in $ms) { $script:BestScore[$p] = 2000; [void]$manOwned.Add($p.TrimEnd('\') + '\') }
    }
    Write-Host "  manifest saves found for $manGames games" -ForegroundColor DarkGray
  }
  Write-Host "Indexing save folders..." -ForegroundColor Cyan; Build-SaveIndex; Build-SaveOwners $games
}
$entries = New-Object System.Collections.ArrayList
if ($EmuOnly) { $games = @() }
$i = 0
foreach ($g in $games) {
  $i++
  Write-Progress -Activity 'SaveCube scan' -Status "$($g.name)" -PercentComplete ($i * 100 / [Math]::Max(1,$games.Count))
  $id = ('{0}_{1}' -f $g.source, (Normalize $g.name))
  if ($id.Length -gt 60) { $id = $id.Substring(0, 60) }

  # ---- artwork: Steam's cached cover first, else the exe's own icon
  $art = 'none'; $iconFile = $null; $exe = $null
  if ($g.source -eq 'steam' -and $artCache -and $g.appid) {
    # Older Steam keeps art flat in librarycache\<appid>\; newer Steam nests it in hashed subfolders. Check both.
    $appArt = Join-Path $artCache $g.appid
    $files = @()
    if (Test-Path -LiteralPath $appArt) {
      $files = @(Get-ChildItem -LiteralPath $appArt -File -Recurse -Depth 1 -ErrorAction SilentlyContinue)
    }
    foreach ($cand in 'library_600x900.jpg', 'library_capsule.jpg', 'library_header.jpg', 'header.jpg', 'logo.png') {
      $f = $files | Where-Object { $_.Name -eq $cand } | Sort-Object Length -Descending | Select-Object -First 1
      if ($f) {
        $ext = [IO.Path]::GetExtension($f.Name)
        Copy-Item -LiteralPath $f.FullName -Destination (Join-Path $iconDir "$id$ext") -Force
        $iconFile = "icons/$id$ext"
        $art = if ($cand -match '^library_(600x900|capsule)') { 'cover' } else { 'header' }
        break
      }
    }
  }
  $exe = Find-GameExe $g.dir $g.name
  if (-not $iconFile -and $exe) {
    $dest = Join-Path $iconDir "$id.png"
    $px = Get-ExeIcon $exe $dest
    if ($px -gt 0) { $iconFile = "icons/$id.png"; $art = "exe:${px}px" }
  }

  # ---- save locations
  $saves = @()
  if (-not $NoSaves) {
    $cands = New-Object System.Collections.ArrayList
    $safe = Sanitize $g.name
    foreach ($u in $steamUsers) {
      if ($g.source -eq 'steam' -and $g.appid) {
        [void]$cands.Add(@{ p = Join-Path $steamRoot "userdata\$u\$($g.appid)\remote"; kind = 'steam-cloud' })
      }
    }
    if ($safe) {
      foreach ($base in @($docs, $savedGames, $env:APPDATA, $env:LOCALAPPDATA)) {
        if ($base) { [void]$cands.Add(@{ p = Join-Path $base $safe; kind = 'user-folder' }) }
      }
      [void]$cands.Add(@{ p = Join-Path $docs "My Games\$safe"; kind = 'my-games' })
      [void]$cands.Add(@{ p = Join-Path $env:LOCALAPPDATA "$($safe -replace ' ','')\Saved\SaveGames"; kind = 'unreal' })
    }
    foreach ($sub in 'save', 'saves', 'savegame', 'savegames', 'SaveData', 'profile', 'Saved') {
      [void]$cands.Add(@{ p = Join-Path $g.dir $sub; kind = 'portable' })
    }
    # Manifest folders first; empty ones don't count, so the fuzzy match still runs.
    $mine = @($g.manSaves | Where-Object { $_ -and (Get-ChildItem -LiteralPath $_ -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1) })
    foreach ($p in $mine) { [void]$cands.Add(@{ p = $p; kind = 'manifest' }) }
    # Fuzzy: indexed folders whose name looks like this game. When the manifest already found saves, keep only
    # strong matches (score 500+, folder named for the whole title); partial-title matches give false positives.
    $minScore = if ($mine.Count) { 500 } else { 0 }
    if ($true) {
      foreach ($hit in (Match-SaveIndex $g.name)) {
        if ($hit.score -lt $minScore) { continue }
        if ($hit.score -lt $script:BestScore[$hit.path]) { continue }   # a better-fitting game owns this folder
        $hp = $hit.path.TrimEnd('\') + '\'
        if ($manOwned | Where-Object { $hp.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }) { continue }   # inside a manifest folder
        [void]$cands.Add(@{ p = $hit.path; kind = $hit.kind })
      }
    }

    $seen = @{}
    foreach ($c in $cands) {
      if (-not $c.p -or $seen[$c.p]) { continue }
      $seen[$c.p] = $true
      try { if (-not (Test-Path -LiteralPath $c.p -PathType Container)) { continue } } catch { continue }
      $st = Folder-Stats $c.p
      # A folder holding only Steam cloud bookkeeping files is not a save.
      if ($st -and $st.files -le 2 -and -not (Get-ChildItem -LiteralPath $c.p -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -notmatch '^(steam_autocloud|remotecache)\.vdf$' })) { continue }
      if ($st -and $st.files -gt 0) {
        $saves += [pscustomobject]@{ path = $st.path; kind = $c.kind; files = $st.files
                                     bytes = [int64]$st.bytes; modified = $st.modified.ToString('s') }
      }
    }
    # Keep only the outer folder when one of this game's folders is inside another (files would count twice).
    if ($saves.Count -gt 1) {
      $saves = @($saves | Where-Object { $me = $_.path.TrimEnd('\') + '\'
        -not ($saves | Where-Object { $o = $_.path.TrimEnd('\') + '\'; $o -ne $me -and $me.StartsWith($o, [StringComparison]::OrdinalIgnoreCase) }) })
    }
  }

  $modified = if ($saves) { ($saves | Sort-Object modified -Descending)[0].modified }
              elseif ($g.updated -gt 0) { ([DateTimeOffset]::FromUnixTimeSeconds($g.updated).LocalDateTime).ToString('s') }
              else { '' }

  $entry = [ordered]@{
    id = $id; name = $g.name; source = $g.source; appid = $g.appid
    installDir = $g.dir; exe = $exe
    manifest = $g.manName
    icon = $iconFile; art = $art
    installBytes = $g.bytes
    saves = @($saves)
    saveBytes = [int64](($saves | Measure-Object bytes -Sum).Sum)
    saveFiles = [int](($saves | Measure-Object files -Sum).Sum)
    modified = $modified
  }
  [void]$entries.Add($entry); Emit-Game $entry
}
Write-Progress -Activity 'SaveCube scan' -Completed

# ---- emulator ROMs + saves
# EmuDeck layout: <root>\roms\<system>\<rom> (ES-DE system names) and <root>\saves\<emulator>\...
# RetroArch saves are named after the ROM file: saves\<stem>.srm and states\<stem>.state[N|.auto].
# Many games share one folder, so each save lists its own files in `only` (never the whole folder).
# One entry per ROM (source 'emu'), plus one per save whose ROM is missing, with system ''.
$EMU_SYS = @{ nes='NES'; famicom='Famicom'; fds='Famicom Disk System'; snes='SNES'; sfc='Super Famicom'; n64='Nintendo 64'
  gb='Game Boy'; gbc='Game Boy Color'; gba='Game Boy Advance'; nds='Nintendo DS'; n3ds='Nintendo 3DS'; virtualboy='Virtual Boy'
  gc='GameCube'; wii='Wii'; wiiu='Wii U'; switch='Switch'; genesis='Genesis'; megadrive='Mega Drive'; mastersystem='Master System'
  gamegear='Game Gear'; segacd='Sega CD'; megacd='Mega CD'; sega32x='32X'; saturn='Saturn'; dreamcast='Dreamcast'
  psx='PlayStation'; ps2='PlayStation 2'; ps3='PlayStation 3'; psp='PSP'; psvita='PS Vita'; pcengine='PC Engine'; tg16='TurboGrafx-16'
  atari2600='Atari 2600'; atari7800='Atari 7800'; atarilynx='Atari Lynx'; neogeo='Neo Geo'; ngp='Neo Geo Pocket'; ngpc='Neo Geo Pocket Color'
  wonderswan='WonderSwan'; wonderswancolor='WonderSwan Color'; arcade='Arcade'; mame='MAME'; fbneo='FinalBurn Neo'; xbox='Xbox'; xbox360='Xbox 360' }
# RetroArch "sort saves by core" subfolders: core name -> systems it plays.
$EMU_CORE = @{ mgba=@('gba','gb','gbc'); 'vba-m'=@('gba','gb','gbc'); gpsp=@('gba'); gambatte=@('gb','gbc'); sameboy=@('gb','gbc'); gearboy=@('gb','gbc')
  mesen=@('nes','famicom','fds'); nestopia=@('nes','famicom','fds'); fceumm=@('nes','famicom','fds'); quicknes=@('nes','famicom')
  'snes9x'=@('snes','sfc'); bsnes=@('snes','sfc'); 'mesen-s'=@('snes','sfc','gb','gbc'); 'mupen64plus-next'=@('n64'); 'parallel n64'=@('n64')
  'genesis plus gx'=@('genesis','megadrive','mastersystem','gamegear','segacd','megacd'); picodrive=@('genesis','megadrive','sega32x','segacd','megacd','mastersystem')
  'beetle psx hw'=@('psx'); 'beetle psx'=@('psx'); swanstation=@('psx'); pcsx_rearmed=@('psx'); melonds=@('nds'); desmume=@('nds')
  'beetle pce fast'=@('pcengine','tg16'); 'beetle pce'=@('pcengine','tg16'); 'beetle saturn'=@('saturn'); flycast=@('dreamcast'); ppsspp=@('psp') }
$ROM_SKIP = '^\.(txt|xml|cfg|ini|png|jpe?g|gif|webp|mp4|pdf|db|dat|nfo|srm|sav|state\d*|auto|bak|lnk|url|sh|exe|bat|cmd|ps1|dll|so|lua|conf|json|ya?ml|log|pat|ps|nvm|mec|erom|rom1|rom2|sub|ecm|keys|md|html?)$'
$SKIP_SYS = @('bios','emulators','cloud','remoteplay','desktop','epic','kodi','lutris','steam','ports','windows')   # ES-DE folders holding launchers, BIOS files or tools, not games
$DISC_TRACK = '^\.(bin|img|raw)$'                 # tracks of a .cue / .gdi / .ccd disc: the sheet is the game

function Emu-Title([string]$stem) {
  $t = ($stem -replace '\s*[\(\[][^\)\]]*[\)\]]', '').Trim()               # "(USA, Australia)" "[!]"
  $t = $t -replace '^(.+?), (The|A|An)( - |$)', '$2 $1$3'                   # "Legend of Zelda, The - X" -> "The Legend of Zelda - X"
  if ($t) { $t } else { $stem }
}
function Emu-Empty([string]$f) {                                            # a battery file never written (all 00 or all FF)
  try { $b = [IO.File]::ReadAllBytes($f) } catch { return $false }
  if (-not $b.Length) { return $true }
  $x = $b[0]; if ($x -ne 0 -and $x -ne 255) { return $false }
  foreach ($y in $b) { if ($y -ne $x) { return $false } }
  $true
}
function Find-EmuRoots {
  $r = New-Object System.Collections.ArrayList
  foreach ($p in @($EmuRoot)) { if ($p) { [void]$r.Add($p) } }
  $set = Join-Path $env:APPDATA 'EmuDeck\settings.ps1'                       # read the one line; don't run it
  if (Test-Path -LiteralPath $set) {
    $m = Select-String -LiteralPath $set -Pattern '^\$emulationPath\s*=\s*"([^"]+)"' | Select-Object -First 1
    if ($m) { [void]$r.Add($m.Matches[0].Groups[1].Value) }
  }
  foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.DriveType -eq 'Fixed') { [void]$r.Add((Join-Path $d.RootDirectory.FullName 'Emulation')) } }
  @($r | Where-Object { (Test-Path -LiteralPath (Join-Path $_ 'roms')) -or (Test-Path -LiteralPath (Join-Path $_ 'saves')) } |
     ForEach-Object { (Resolve-Path -LiteralPath $_).Path.TrimEnd('\') } | Sort-Object -Unique)
}

if (-not $NoSaves -and -not $NoEmu) {
  foreach ($root in (Find-EmuRoots)) {
    Write-Host "  emulation  $root"
    # ROMs
    $roms = @()
    $romDir = Join-Path $root 'roms'
    foreach ($sd in (Get-ChildItem -LiteralPath $romDir -Directory -ErrorAction SilentlyContinue)) {
      if ($SKIP_SYS -contains $sd.Name.ToLower()) { continue }
      $fl = @(Get-ChildItem -LiteralPath $sd.FullName -File -ErrorAction SilentlyContinue)
      $sheets = [bool]($fl | Where-Object { $_.Extension -match '^\.(cue|gdi|ccd)$' })
      foreach ($f in $fl) {
        if ($f.Extension -match $ROM_SKIP -or $f.Name -match '^(systeminfo|metadata)\.txt$') { continue }
        if ($sheets -and $f.Extension -match $DISC_TRACK) { continue }
        $roms += [pscustomobject]@{ system = $sd.Name.ToLower(); stem = $f.BaseName; path = $f.FullName; bytes = $f.Length }
      }
    }
    # RetroArch save files by ROM stem (saves\ and states\, plus one level of per-core / per-system subfolders)
    $byStem = @{}
    $ra = Join-Path $root 'saves\retroarch'
    foreach ($part in @(@{ d = 'saves'; kind = 'retroarch-save' }, @{ d = 'states'; kind = 'retroarch-state' })) {
      $base = Join-Path $ra $part.d
      if (-not (Test-Path -LiteralPath $base)) { continue }
      $dirs = @((Get-Item -LiteralPath $base)) + @(Get-ChildItem -LiteralPath $base -Directory -ErrorAction SilentlyContinue)
      foreach ($dir in $dirs) {
        foreach ($f in (Get-ChildItem -LiteralPath $dir.FullName -File -ErrorAction SilentlyContinue)) {
          $n = $f.Name
          if ($part.d -eq 'saves') {
            if ($n -notmatch '^(.+)\.(srm|sav|rtc)$') { continue }
            if ($Matches[2] -ne 'rtc' -and (Emu-Empty $f.FullName)) { continue }
          } else {
            if ($n -notmatch '^(.+)\.state(\d+|\.auto)?(\.png)?$') { continue }
          }
          $stem = $Matches[1]; $k = $stem.ToLower()
          if (-not $byStem[$k]) { $byStem[$k] = @{ stem = $stem; files = New-Object System.Collections.ArrayList } }
          [void]$byStem[$k].files.Add([pscustomobject]@{ dir = $dir.FullName; name = $n; kind = $part.kind; bytes = $f.Length
                                                         mtime = $f.LastWriteTime; sub = ($dir.FullName -ne $base) })
        }
      }
    }
    $used = @{}
    $claimed = @{}
    $romSys = @{}; foreach ($r0 in $roms) { $romSys["$($r0.system)|$($r0.stem.ToLower())"] = $true }   # lets core folders resolve to their main system
    $mk = {
      param($stem, $system, $rom)
      $files = @(); if ($byStem[$stem.ToLower()]) { $files = @($byStem[$stem.ToLower()].files); $used[$stem.ToLower()] = $true }
      # A subfolder named for another system or core belongs to that system's ROM of the same name.
      if ($system) { $files = @($files | Where-Object { $leaf = (Split-Path $_.dir -Leaf).ToLower()
                                                         $cs = $EMU_CORE[$leaf]
                                                         (-not $_.sub) -or ($leaf -eq $system) -or ($cs -and (@($cs | Where-Object { $romSys["$_|$($stem.ToLower())"] })[0] -eq $system)) -or
                                                         (-not $EMU_SYS.ContainsKey($leaf) -and -not $cs) }) }
      # A file belongs to one entry only, so deleting one ROM's save never takes another's.
      $files = @($files | Where-Object { $fk = "$($_.dir)\$($_.name)".ToLower(); if ($claimed[$fk]) { $false } else { $claimed[$fk] = $true; $true } })
      $saves = @()
      foreach ($grp in ($files | Group-Object dir, kind)) {
        $fs = @($grp.Group)
        $saves += [pscustomobject]@{ path = $fs[0].dir; kind = $fs[0].kind; only = @($fs | ForEach-Object name | Sort-Object)
                                     files = $fs.Count; bytes = [int64](($fs | Measure-Object bytes -Sum).Sum)
                                     modified = ($fs | Sort-Object mtime -Descending)[0].mtime.ToString('s') }
      }
      $saves = @($saves | Sort-Object kind)
      $sysKey = if ($system) { $system } else { 'nosystem' }
      $id = "emu_${sysKey}_$(Normalize $stem)"; if ($id.Length -gt 60) { $id = $id.Substring(0, 60) }
      $modified = if ($saves) { ($saves | Sort-Object modified -Descending)[0].modified } elseif ($rom) { (Get-Item -LiteralPath $rom.path).LastWriteTime.ToString('s') } else { '' }
      [ordered]@{
        id = $id; name = (Emu-Title $stem); source = 'emu'; appid = $null
        installDir = if ($rom) { $rom.path } else { $null }; exe = $null
        system = $system; systemName = if ($system -and $EMU_SYS[$system]) { $EMU_SYS[$system] } else { $system }
        emulator = 'RetroArch'; rom = if ($rom) { $rom.path } else { $null }; romFile = $stem
        icon = $null; art = 'none'
        installBytes = if ($rom) { [int64]$rom.bytes } else { 0 }
        saves = @($saves)
        saveBytes = [int64](($saves | Measure-Object bytes -Sum).Sum)
        saveFiles = [int](($saves | Measure-Object files -Sum).Sum)
        modified = $modified
      }
    }
    $nr = 0; $ns = 0; $no = 0
    foreach ($rom in $roms) {
      $e = & $mk $rom.stem $rom.system $rom
      [void]$entries.Add($e); Emit-Game $e; $nr++; if ($e.saves.Count) { $ns++ }
    }
    foreach ($k in $byStem.Keys) {                                          # saves whose ROM isn't present
      if ($used[$k]) { continue }
      $e = & $mk $byStem[$k].stem '' $null
      if ($e.saves.Count) { [void]$entries.Add($e); Emit-Game $e; $no++ }
    }
    Write-Host "  roms       $nr ($ns with saves), $no saves without their ROM"
  }
}

$payload = [ordered]@{
  scanned   = (Get-Date).ToString('s')
  machine   = $env:COMPUTERNAME
  libraries = $libs
  games     = @($entries)
}
$jsonText = $payload | ConvertTo-Json -Depth 8
$json = Join-Path $Out 'library.json'
$jsonText | Set-Content -Path $json -Encoding utf8
# Same payload as a plain script so the viewer works from file:// (fetch() is blocked there; <script src> is not).
"window.SAVECUBE_LIBRARY = $jsonText;" | Set-Content -Path (Join-Path $Out 'library.js') -Encoding utf8

$withArt  = ($entries | Where-Object { $_.icon }).Count
$withSave = ($entries | Where-Object { $_.saves.Count -gt 0 }).Count
Write-Host ""
Write-Host "  games      $($entries.Count)"      -ForegroundColor Green
Write-Host "  with art   $withArt"           -ForegroundColor Green
Write-Host "  with saves $withSave"          -ForegroundColor Green
Write-Host "  -> $json"                      -ForegroundColor Green

