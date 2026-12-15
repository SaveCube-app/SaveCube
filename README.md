# SaveCube

A memory-card style browser for the game saves on a Windows PC.

Every game with a save shows up as a little 3D box on a grid, with its box art on the front. Pick one to see
where its saves live, how big they are and when they were last written, then open, back up, restore, move or
delete them. Works with a keyboard, a mouse or a gamepad.

## What it does

- Finds games from Steam, Epic, GOG, Xbox / Microsoft Store, EA, Ubisoft and standalone installs, along with
  their saves. Save locations come from the community
  [Ludusavi manifest](https://github.com/mtkennerly/ludusavi-manifest) first, then from a scored search of the
  usual save folders.
- Finds emulator ROMs in an EmuDeck-style `Emulation\roms\<system>` folder and matches them to their RetroArch
  saves and states.
- Shows saves that live under OneDrive, Dropbox, Google Drive or iCloud (or any folder you add) in their own
  tab, apart from local ones.
- Backs up and restores. A backup is a plain dated copy of the save folders with a small JSON file saying where
  each came from. Restore first backs up what is there now, so it can be undone.
- Deletes carefully: a delete needs a two-second hold, makes a backup first, and sends files to the Recycle Bin.
- Moves a save folder to another drive or into a synced folder, leaving a link behind so the game still finds
  it. Move back undoes it.
- Shows box art: Steam's own cached covers and the game's exe icon out of the box, optional square art from
  [SteamGridDB](https://www.steamgriddb.com) with your own free API key, and a picker for choosing between
  alternatives.

## Download

Get the zip for Windows from the [Releases](../../releases) page, unzip it anywhere and run `SaveCube.exe`.
Nothing is installed. The first start scans for games and saves, which takes about a minute.

## Requirements

The download needs only Windows 10 or 11. To run from source:

- Windows 10 or 11 (the scanners are Windows PowerShell 5.1 scripts, which ship with Windows)
- [Node.js](https://nodejs.org) 20 or newer, to run or package the app

## Run it from source

```powershell
cd app
npm install
npm start
```

The first start has no library yet, so it scans straight away (about a minute) and the boxes stream in.
The library, the art and the built page are kept under `%APPDATA%\SaveCube\library`.

To make a standalone `SaveCube.exe`:

```powershell
cd app
npm run dist      # -> dist\win-unpacked\SaveCube.exe
```

### Without the app

The viewer is one HTML file and also works in a browser, read-only (it can show everything and copy paths,
but file actions need the app):

```powershell
.\scan-games.ps1                  # -> data\library.json, data\icons\
.\build-inline.ps1                # -> savecube-live.html, self-contained; double-click it
```

Opening `savecube-mockup.html` directly, with no scan, shows generated demo data.

## Controls

| | Keyboard / mouse | Gamepad |
|---|---|---|
| Move | arrow keys, click | d-pad / left stick |
| Open the save folder | Enter, double-click | Y (in the app: the save's file list, then A for Explorer) |
| Action menu | Q, right-click | A (A again does the aimed action; or hold A, flick the stick, let go) |
| Mark several games | Space (hold and move to paint), Ctrl+click, Shift+click, Ctrl+A | X (hold and move) |
| Box size | − / +, Ctrl+wheel | LT / RT |
| Next source tab | Tab / Shift+Tab | LB / RB |
| Search | / or Ctrl+F | |
| Sort | O | |
| Backup, Restore, View, Move, Cloud, Hide, Box art | B, R, V, M, C, H, G | in the action menu (Restore also on Back / View) |
| Delete | Del, then hold D | R3, then hold Y |
| Rescan | F5 | Options |
| Options | Esc | Start |
| Turn the boxes | | right stick |

Button pictures follow the connected pad (Xbox, PlayStation 4, PlayStation 5, Switch, Steam Deck). Steam Input
presents every pad as an Xbox one, so Options > Controller buttons lets you pick a set by hand.

## Files

| | |
|---|---|
| `savecube-mockup.html` | the viewer: all markup, styles and script in one file |
| `scan-games.ps1` | finds games, icons and save folders, writes `library.json` |
| `scrape-art.ps1` | optional art fetchers (Steam covers, SteamGridDB square art) |
| `build-inline.ps1` | packs a scan, the viewer, three.js, music and sounds into one self-contained page |
| `scan-emu.py` | the emulator scan as a standalone Python script, for other devices (e.g. a Steam Deck) |
| `app\` | the Electron shell: window, file actions, rescans, art picker |
| `sfx\`, `music.ogg` | cursor sounds and the menu loop |
| `three.min.js` | three.js r128, for the WebGL grid (the viewer falls back to CSS 3D boxes without it) |

## Notes

- Nothing is uploaded anywhere. The only network calls are the manifest download from GitHub on the first
  scan, and SteamGridDB lookups if you add a key (Steam games are looked up by app id, others by title).
- Your SteamGridDB key is stored in `sgdb.key` beside the scripts and is never put in the page.
- The exe is not code-signed, so Windows SmartScreen will warn the first time it runs.

## License

MIT, see [LICENSE](LICENSE). The libraries and data this uses are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
