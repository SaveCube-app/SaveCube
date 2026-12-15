// Preload: exposes window.savecubeApp, the page's only bridge to the main process.
// See main.js for what each call is allowed to do.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('savecubeApp', {
  isDeck: process.env.SteamDeck === '1',                     // set by Steam on a Steam Deck
  platform: process.platform,
  openFolder: p => ipcRenderer.invoke('open-folder', p),     // -> {ok, error}
  pickFolder: title => ipcRenderer.invoke('pick-folder', title), // -> path or null
  backupDefault: () => ipcRenderer.invoke('backup-default'),            // -> default backup folder
  backupRun: (root, jobs, expectBytes) => ipcRenderer.invoke('backup-run', root, jobs, expectBytes), // -> {ok, results}
  restoreList: (root, name) => ipcRenderer.invoke('restore-list', root, name),  // -> backups of one game, newest first
  restoreRun: (root, dir) => ipcRenderer.invoke('restore-run', root, dir),      // -> {ok, files, removed, safety, ...}
  deleteRun: (root, jobs) => ipcRenderer.invoke('delete-run', root, jobs),    // backup, then Recycle Bin
  pathsExist: paths => ipcRenderer.invoke('paths-exist', paths),              // -> [bool]
  backupList: root => ipcRenderer.invoke('backup-list', root),          // -> [{name, last, count, dir}]
  listFiles: (dir, only) => ipcRenderer.invoke('list-files', dir, only),   // read-only file list (only: emulator save files)
  folderStats: paths => ipcRenderer.invoke('folder-stats', paths),          // -> [{files, bytes, modified}|null]
  linkInfo: paths => ipcRenderer.invoke('link-info', paths),                // -> ['' | where a moved folder now lives]
  syncRoots: () => ipcRenderer.invoke('sync-roots'),                        // -> [{name, path}] OneDrive, Dropbox, ...
  moveRun: (root, jobs, dest) => ipcRenderer.invoke('move-run', root, jobs, dest),   // backup, copy, junction
  unmoveRun: (root, paths) => ipcRenderer.invoke('unmove-run', root, paths),         // move back
  backupPrune: (root, keep) => ipcRenderer.invoke('backup-prune', root, keep),       // keep N per game
  manualGet: () => ipcRenderer.sendSync('manual-get'),                    // hand-added saves (manual.json) or null
  manualSet: list => ipcRenderer.invoke('manual-set', list),
  hiddenGet: () => ipcRenderer.sendSync('hidden-get'),                    // hidden games (hidden.json) or null
  hiddenSet: list => ipcRenderer.invoke('hidden-set', list),
  rescanRun: () => ipcRenderer.invoke('rescan-run'),                        // scan + merge + rebuild
  artRun: (key, opts) => ipcRenderer.invoke('art-run', key, opts),        // SteamGridDB square art + rebuild; key optional, opts {retryMisses}
  artKeyState: () => ipcRenderer.sendSync('art-key-state'),               // -> {saved} (never the key)
  artKeyForget: () => ipcRenderer.invoke('art-key-forget'),               // delete the saved key
  artChoices: req => ipcRenderer.invoke('art-choices', req),              // art picker {id, query?, gid?} -> {alts, grids, game}
  artPick: req => ipcRenderer.invoke('art-pick', req),                    // {id, url} -> {ok, square: data URI}
  onArtBuilt: cb => { ipcRenderer.removeAllListeners('art-built'); ipcRenderer.on('art-built', (_e, p) => cb(p)); },
  rescanCancel: () => ipcRenderer.invoke('rescan-cancel'),
  rommState: () => ipcRenderer.sendSync('romm-state'),                    // -> {url, user, signedIn} (never the token)
  rommLogin: (url, user, pass) => ipcRenderer.invoke('romm-login', url, user, pass),   // -> {ok, version, error}
  rommForget: () => ipcRenderer.invoke('romm-forget'),
  rommStatus: req => ipcRenderer.invoke('romm-status', req),              // emulator game -> {ok, rom, platform, remote, local, target}
  rommUpload: (req, romId, kind) => ipcRenderer.invoke('romm-upload', req, romId, kind),   // send the save (or states, kind 'state') here
  rommDownload: (req, romId, id, root, kind) => ipcRenderer.invoke('romm-download', req, romId, id, root, kind),   // backup, then write
  rommPairStart: url => ipcRenderer.invoke('romm-pair-start', url),       // RomM 5.4+: -> {ok, userCode, link} or {old: true}
  rommPairWait: () => ipcRenderer.invoke('romm-pair-wait'),               // resolves once approved in RomM (or denied / expired)
  rommPairCancel: () => ipcRenderer.invoke('romm-pair-cancel'),
  rommPairOpen: link => ipcRenderer.invoke('romm-pair-open', link),       // opens RomM's approval page
  onLibraryUpdate: cb => { ipcRenderer.removeAllListeners('library-update');                 // live loading:
                           ipcRenderer.on('library-update', (_e, u) => cb(u)); },           // {games, replace?, scanned?, art?}
  onRescanProgress: cb => { ipcRenderer.removeAllListeners('rescan-progress');
                            ipcRenderer.on('rescan-progress', (_e, p) => cb(p)); },
  onBackupProgress: cb => { ipcRenderer.removeAllListeners('backup-progress');
                            ipcRenderer.on('backup-progress', (_e, p) => cb(p)); },
});
