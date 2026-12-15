# SaveCube

A memory-card style browser for the game saves on a Windows PC or a Steam Deck (Linux).

![SaveCube showing a library: 357 games, with the selected game's details and actions along the bottom](savecube.png)

Every game with a save shows up as a little 3D box on a grid, with its box art on the front. Pick one to see
where its saves live, how big they are and when they were last written, then open, back up, restore, move or
delete them. Works with a keyboard, a mouse or a gamepad.

## AI Disclosure
This bad boy was fully slopped up in Claude Code. Do with that what you will.

## What it does

- On Windows it finds games from Steam, Epic, GOG, Xbox / Microsoft Store, EA, Ubisoft and standalone installs, with
  their saves. Save locations come from the community
  [Ludusavi manifest](https://github.com/mtkennerly/ludusavi-manifest) first, then from a scored search of the
  usual save folders.
- On Linux and the Steam Deck it finds Steam games (native and Proton, SD card libraries included) and games
  installed through Heroic (Epic, GOG). Saves of Windows games are looked up inside each game's Proton prefix.
- Finds emulator ROMs in an EmuDeck-style `Emulation/roms/<system>` folder and matches them to their RetroArch
  saves and states.
- Sends emulator saves and states to a [RomM](https://github.com/rommapp/romm) server and gets them back (see below).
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

If you run a [RomM](https://github.com/rommapp/romm) server, sign in under Options > RomM. On RomM 5.4 or newer you
just approve SaveCube in RomM's own page; older servers take your password once. Then press C on an emulator game
to send its saves and save states to the server or get them back. SaveCube backs up what's on your machine before
replacing anything. The ROM needs to be in RomM already.

## Download

Grab the file for your system from [Releases](../../releases). Nothing to install.

- Windows: unzip `SaveCube-<version>-windows-x64.zip` and run `SaveCube.exe`.
- Steam Deck / Linux: extract `SaveCube-<version>-linux-x64.tar.gz` and run `savecube`. For Gaming Mode, add
  `savecube` to Steam as a Non-Steam Game.

The first start scans for games and saves, which takes about a minute. The Linux build is new, so if it misses
a game, please open an issue.

## Run it from source

You need [Node.js](https://nodejs.org) 20 or newer.

```powershell
cd app
npm install
npm start
```

`npm run dist` builds `SaveCube.exe`; on Linux, `npm run dist:linux` builds the tar.gz. The viewer also opens in a
plain browser, read-only: run `.\scan-games.ps1` then `.\build-inline.ps1` and open the page it makes.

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

Button pictures follow your pad. Steam Input makes every pad look like an Xbox one, so you can pick the right set
under Options > Controller buttons.

## Notes

- Nothing leaves your machine except the save-location list from GitHub on the first scan, SteamGridDB art if
  you add a key, and your own RomM server if you use one.
- The exe isn't code-signed, so Windows SmartScreen warns the first time.

## License

MIT, see [LICENSE](LICENSE). The libraries and data this uses are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
