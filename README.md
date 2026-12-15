# SaveCube

A memory-card style browser for the game saves on a Windows PC or a Steam Deck (Linux).

Every game with a save shows up as a little 3D box on a grid, with its box art on the front. Pick one to see
where its saves live, how big they are and when they were last written, then open, back up, restore, move or
delete them. Works with a keyboard, a mouse or a gamepad.

## What it does

- On Windows it finds games from Steam, Epic, GOG, Xbox / Microsoft Store, EA, Ubisoft and standalone installs, with
  their saves. Save locations come from the community
  [Ludusavi manifest](https://github.com/mtkennerly/ludusavi-manifest) first, then from a scored search of the
  usual save folders.
- On Linux and the Steam Deck it finds Steam games (native and Proton, SD card libraries included) and games
  installed through Heroic (Epic, GOG). Saves of Windows games are looked up inside each game's Proton prefix.
- Finds emulator ROMs in an EmuDeck-style `Emulation/roms/<system>` folder and matches them to their RetroArch
  saves and states.
- Sends emulator saves to a [RomM](https://github.com/rommapp/romm) server and gets them back (see below).
- Shows saves that live under OneDrive, Dropbox, Google Drive or iCloud (or any folder you add) in their own
  tab, apart from local ones.
- Backs up and restores. A backup is a plain dated copy of the save folders with a small JSON file saying where
  each came from. Restore first backs up what is there now, so it can be undone.
- Deletes carefully: a delete needs a two-second hold, makes a backup first, and sends files to the Recycle Bin (the Trash on Linux).
- Moves a save folder to another drive or into a synced folder, leaving a link behind so the game still finds
  it. Move back undoes it.
- Shows box art: Steam's own cached covers and the game's exe icon out of the box, optional square art from
  [SteamGridDB](https://www.steamgriddb.com) with your own free API key, and a picker for choosing between
  alternatives.

## RomM

If you run a RomM server, SaveCube can keep your RetroArch saves there, per ROM:

1. Options > RomM: type the server address, your RomM user name and password, and pick Sign in. SaveCube trades
   the password for a long-lived RomM API token (RomM 4.8 or newer; older servers get a refresh token that lasts
   a week) and keeps only that token, encrypted with your system's key store. The password is not stored.
2. On an emulator game, press C (or pick RomM in the radial menu). SaveCube finds the ROM on the server, by
   platform folder name and then by file name, and lists the server's saves for it.
3. Choose *Send the save here to RomM*, or one of the server's saves to get it. Getting a save backs up the one
   on this machine first (tagged "before RomM", so Restore can undo it) and writes the file under the ROM's name,
   where RetroArch looks for it.

The ROM has to be in RomM's library already; SaveCube does not upload ROMs. Save states are not synced yet.

## Download

Get the file for your system from the [Releases](../../releases) page. Nothing is installed. The first start
scans for games and saves, which takes about a minute.

- Windows: `SaveCube-<version>-windows-x64.zip`. Unzip it anywhere and run `SaveCube.exe`.
- Steam Deck / Linux: `SaveCube-<version>-linux-x64.tar.gz`. Extract it anywhere (on the Deck: Desktop Mode,
  right-click the file, Extract) and run `savecube` in the extracted folder.

To use it from the Deck's Gaming Mode, add it to Steam once: in Desktop Mode open Steam, choose
Games > Add a Non-Steam Game > Browse, and pick the `savecube` file. It then shows up in your library under
Non-Steam, and the Deck's buttons work as a gamepad.

The Linux build is new. If it misses a game or a save, please open an issue with the game's name.

## Requirements

The downloads need only Windows 10 or 11, or a 64-bit Linux desktop (SteamOS included). The emulator scan on
Linux uses `python3`, which SteamOS and most distributions already have. To run from source:

- Windows 10 or 11 (its scanners are Windows PowerShell 5.1 scripts, which ship with Windows), or Linux (its
  scanner is `scan-linux.js`, run by the app itself)
- [Node.js](https://nodejs.org) 20 or newer, to run or package the app

## Run it from source

```powershell
cd app
npm install
npm start
```

The first start has no library yet, so it scans straight away (about a minute) and the boxes stream in.
The library, the art and the built page are kept under `%APPDATA%\SaveCube\library` (Linux:
`~/.config/savecube/library`).

To make a standalone `SaveCube.exe`:

```powershell
cd app
npm run dist      # -> dist\win-unpacked\SaveCube.exe
```

On Linux, `npm run dist:linux` makes `dist/SaveCube-<version>-linux-x64.tar.gz`.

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
| `app\` | the Electron shell: window, file actions, rescans, art picker, RomM client (`romm.js`) |
| `sfx\`, `music.ogg` | cursor sounds and the menu loop |
| `three.min.js` | three.js r128, for the WebGL grid (the viewer falls back to CSS 3D boxes without it) |

## Notes

- Nothing is uploaded anywhere unless you ask. The only network calls are the manifest download from GitHub on
  the first scan, SteamGridDB lookups if you add a key (Steam games are looked up by app id, others by title),
  and your own RomM server if you sign in to one.
- Your SteamGridDB key is stored in `sgdb.key` beside the scripts and is never put in the page.
- The exe is not code-signed, so Windows SmartScreen will warn the first time it runs.

## License

MIT, see [LICENSE](LICENSE). The libraries and data this uses are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
