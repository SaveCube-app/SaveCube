// SaveCube app shell (Electron main process). Loads the built page (..\savecube-live-pc.html) and exposes the
// bridge in preload.js (window.savecubeApp): backups, restore, move, scan and similar file operations.
// Only existing directories are opened (never files), the page cannot navigate away,
// and only https links leave the app (in the default browser).
const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const devices = require('./devices');   // saves on other devices, view-only

const { buildPage } = require('./build-page');
const WIN = process.platform === 'win32';
// The page build and the art fetch have a PowerShell and a JS version; Windows uses PowerShell unless told otherwise.
const JS_TOOLS = !WIN || process.env.SAVECUBE_JSTOOLS === '1';

// Find the SaveCube folder (page, scripts, data-pc). Unpacked it is one level above app\.
// Packaged, the code is inside app.asar, so walk up from the exe to a folder holding the page or the viewer source.
const isRoot = d => fs.existsSync(path.join(d, 'savecube-live-pc.html')) || fs.existsSync(path.join(d, 'savecube-mockup.html'));
function findRoot() {
  if (process.env.SAVECUBE_ROOT) return path.resolve(process.env.SAVECUBE_ROOT);
  if (!app.isPackaged) return path.resolve(__dirname, '..');
  let d = path.dirname(process.execPath);
  for (let i = 0; i < 4; i++) { if (isRoot(d)) return d; d = path.dirname(d); }
  if (process.resourcesPath && isRoot(process.resourcesPath)) return process.resourcesPath;
  return path.resolve(path.dirname(process.execPath), '..', '..');
}
const ROOT = findRoot();
// A source checkout keeps the page and data-pc beside the scripts; a release copy keeps both under
// the app's user-data folder (%APPDATA%\SaveCube\library, ~/.config/SaveCube/library), created on first run.
const USER_LIB = path.join(app.getPath('userData'), 'library');
const PAGE = process.env.SAVECUBE_PAGE || (fs.existsSync(path.join(ROOT, 'savecube-live-pc.html')) || fs.existsSync(path.join(ROOT, 'data-pc'))
  ? path.join(ROOT, 'savecube-live-pc.html') : path.join(USER_LIB, 'savecube.html'));
const HIDDEN = process.env.SAVECUBE_HIDDEN === '1';      // tests: never show the window
const OPENLOG = process.env.SAVECUBE_OPENLOG || '';       // tests: log folders instead of opening Explorer
const PICK = process.env.SAVECUBE_PICK;                   // tests: what the folder picker returns

if (!app.requestSingleInstanceLock()) { app.quit(); }
if (WIN) app.setAppUserModelId('SaveCube');   // so the taskbar shows the SaveCube icon

let win = null;
function isDir(p) {
  if (typeof p !== 'string' || p.length > 1024 || !path.isAbsolute(p)) return false;
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}
// Map a file:///C:/... (or file:///home/...) link to a folder path; anything else gives null.
function fileUrlToDir(url) {
  try { const u = new URL(url); if (u.protocol !== 'file:') return null;
        let p = decodeURIComponent(u.pathname);
        if (WIN) p = p.replace(/^\/([A-Za-z]:)/, '$1').replace(/\//g, '\\');
        return isDir(p) ? p : null; } catch (e) { return null; }
}

function create() {
  win = new BrowserWindow({
    width: 1600, height: 900, minWidth: 900, minHeight: 560,
    show: false, backgroundColor: '#0d0b1e', title: 'SaveCube', autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),                  // icon.ico is for the shortcut
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      autoplayPolicy: 'no-user-gesture-required',             // let the menu music start without a click
      backgroundThrottling: false,
      offscreen: HIDDEN,                                      // tests: render offscreen
    },
  });
  if (HIDDEN) win.webContents.setFrameRate(60);
  win.setMenu(null);
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return;            // location.reload()
    e.preventDefault();
    const d = fileUrlToDir(url); if (d) shell.openPath(d);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    const d = fileUrlToDir(url);
    if (d) shell.openPath(d);
    else if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('before-input-event', (e, input) => {   // F11 toggles fullscreen
    if (input.type === 'keyDown' && input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
  });
  win.once('ready-to-show', () => { if (!HIDDEN) win.show(); });
  if (fs.existsSync(PAGE) && !viewerChanged()) { win.loadFile(PAGE); return; }
  if (!fs.existsSync(path.join(ROOT, 'savecube-mockup.html'))) {   // a moved exe can't find its folder: say so rather than show a blank window
    dialog.showErrorBox('SaveCube', `Can't find the SaveCube files.\nLooked in: ${ROOT}\n\nKeep SaveCube in the folder it came in, next to its resources folder.`);
    app.quit(); return;
  }
  firstPage();
}
// A release copy's page is built from the viewer that came with the app. After an update the viewer differs, so the
// page is built again (from the same library); a small stamp beside the page says which viewer made it.
const STAMP = PAGE + '.viewer';
const viewerStamp = () => { try { const t = fs.statSync(path.join(ROOT, 'savecube-mockup.html')); return `${t.size}-${Math.round(t.mtimeMs)}`; } catch (e) { return ''; } };
function viewerChanged() {
  if (!PAGE.startsWith(USER_LIB) || !viewerStamp()) return false;
  try { return fs.readFileSync(STAMP, 'utf8').trim() !== viewerStamp(); } catch (e) { return true; }
}
const stampPage = () => { if (PAGE.startsWith(USER_LIB)) fsp.writeFile(STAMP, viewerStamp()).catch(() => {}); };
// First run (no page yet) or first run after an update: build one (from the existing library, else an empty one) and load it.
// The page starts a scan itself when its library is empty.
async function firstPage() {
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="margin:0;background:#0d0b1e;color:#b9b4e0;font:20px Bahnschrift,sans-serif;display:grid;place-items:center;height:100vh">Getting SaveCube ready…</body>'));
  let data = DATA_DIR, tmp = null;
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true }); await fsp.mkdir(path.dirname(PAGE), { recursive: true });
    if (!fs.existsSync(path.join(DATA_DIR, 'library.json'))) {
      tmp = path.join(os.tmpdir(), 'savecube-empty-' + Date.now()); data = tmp;
      await fsp.mkdir(tmp, { recursive: true });
      await fsp.writeFile(path.join(tmp, 'library.json'), JSON.stringify({ scanned: null, games: [] }));
    }
    backupBusy = true;
    const r = await runBuild(data, PAGE + '.new', null);
    if (r.code !== 0 || !fs.existsSync(PAGE + '.new')) throw new Error((r.tail || []).slice(-3).join(' / ') || 'build failed');
    await fsp.rename(PAGE + '.new', PAGE); stampPage();
  } catch (e) {
    dialog.showErrorBox('SaveCube', `Could not build the SaveCube page.\n${e.message || e}`); app.quit(); return;
  } finally { backupBusy = false; rescanChild = null; if (tmp) fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
  win.loadFile(PAGE);
}

ipcMain.handle('open-folder', async (_e, p) => {
  if (!isDir(p)) return { ok: false, error: 'not found' };
  if (OPENLOG) { fs.appendFileSync(OPENLOG, path.normalize(p) + '\n'); return { ok: true }; }
  const err = await shell.openPath(path.normalize(p));
  return err ? { ok: false, error: err } : { ok: true };
});
ipcMain.handle('pick-folder', async (_e, title) => {
  if (PICK !== undefined) return PICK || null;
  const r = await dialog.showOpenDialog(win, { title: typeof title === 'string' ? title.slice(0, 120) : 'Pick a folder',
                                               properties: ['openDirectory'] });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});

/* ---------------- backups ----------------
   A backup is a plain copy: <root>\<game>\<YYYY-MM-DD HH.MM.SS>\<n kind>\... plus savecube-backup.json
   (where each folder came from). The source is never changed. Locked files are skipped and listed,
   links/junctions are not followed, and the backup root is never copied into itself. One backup runs at a time. */
const BACKUP_DEFAULT = process.env.SAVECUBE_BACKUPDIR || path.join(os.homedir(), 'SaveCube Backups');
const safeName = s => (String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'game').slice(0, 80);
const stamp = d => { const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}.${z(d.getMinutes())}.${z(d.getSeconds())}`; };
// File names differ by case on Linux and not on Windows.
const nameKey = s => WIN ? String(s).toLowerCase() : String(s);
const inside = (child, parent) => { const c = nameKey(path.resolve(child)), p = nameKey(path.resolve(parent)).replace(/[\\/]$/, '');
  return c === p || c.startsWith(p + path.sep); };
let backupBusy = false;
// Emulator saves share a folder with other games, so such a save lists its own files in `only` (names inside `path`).
// Backup / restore / delete then touch just those files, never the folder; Move refuses them.
const cleanOnly = o => Array.isArray(o) ? o.filter(n => typeof n === 'string' && n && n.length < 260 && /^[^\\/:*?"<>|\x00-\x1f]+$/.test(n) && n !== '.' && n !== '..').slice(0, 200) : null;
const saveKey = sv => sv.only ? `${sv.path}|${sv.only.join('|')}` : sv.path;   // the page drops deleted saves by this

async function copyTree(src, dst, st, root, tick) {
  await fsp.mkdir(dst, { recursive: true });
  let ents;
  try { ents = await fsp.readdir(src, { withFileTypes: true }); } catch (e) { st.errors.push(`${src}: ${e.code || e.message}`); return; }
  for (const e of ents) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isSymbolicLink() || inside(s, root)) continue;
    if (e.isDirectory()) { await copyTree(s, d, st, root, tick); continue; }
    if (!e.isFile()) continue;
    try {
      await fsp.copyFile(s, d);
      const t = await fsp.stat(s); await fsp.utimes(d, t.atime, t.mtime).catch(() => {});
      st.files++; st.bytes += t.size; tick();
    } catch (err) { st.errors.push(`${s}: ${err.code || err.message}`); }
  }
}

// Copy just the named files of one folder (an emulator save); missing files are skipped.
async function copyFiles(src, names, dst, st, tick) {
  await fsp.mkdir(dst, { recursive: true });
  for (const n of names) {
    const s = path.join(src, n);
    let t; try { t = await fsp.lstat(s); } catch (e) { continue; }
    if (!t.isFile()) continue;
    try { await fsp.copyFile(s, path.join(dst, n)); await fsp.utimes(path.join(dst, n), t.atime, t.mtime).catch(() => {});
          st.files++; st.bytes += t.size; tick(); }
    catch (err) { st.errors.push(`${s}: ${err.code || err.message}`); }
  }
}
ipcMain.handle('backup-default', () => BACKUP_DEFAULT);
ipcMain.handle('backup-run', async (ev, root, jobs, expectBytes) => {
  if (backupBusy) return { ok: false, error: 'A backup is already running.' };
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: 'The backup folder must be a full path.' };
  if (!Array.isArray(jobs) || !jobs.length || jobs.length > 500) return { ok: false, error: 'Nothing to back up.' };
  root = path.resolve(root);
  backupBusy = true;                                           // set before any await so a second call can't slip in
  try { await fsp.mkdir(root, { recursive: true }); }
  catch (e) { backupBusy = false; return { ok: false, error: `Can't make ${root} (${e.code})` }; }
  try {                                                         // check free space, with a little to spare
    const f = await fsp.statfs(root), free = f.bavail * f.bsize;
    if (+expectBytes > 0 && free < +expectBytes * 1.05 + 50e6) { backupBusy = false;
      return { ok: false, error: `Not enough free space on the backup drive (${(free / 1e9).toFixed(1)} GB free).` }; }
  } catch (e) {}
  let last = 0; const tot = { files: 0, bytes: 0 };
  const tick = () => { const n = Date.now(); if (n - last > 120) { last = n; ev.sender.send('backup-progress', { files: tot.files, bytes: tot.bytes }); } };
  let results;
  try { results = await runJobs(root, jobs, '', tot, tick); } finally { backupBusy = false; }
  ev.sender.send('backup-progress', { files: tot.files, bytes: tot.bytes });
  return { ok: true, root, results };
});
// Copy each job's saves into a new backup folder; shared by Backup and Restore's safety copy.
async function runJobs(root, jobs, reason, tot, tick) {
  const made = new Date(), results = [];
  for (const j of jobs) {
    const name = String(j && j.name || '').slice(0, 200), saves = Array.isArray(j && j.saves) ? j.saves.slice(0, 50) : [];
    let dir = path.join(root, safeName(name), stamp(made));
    for (let k = 2; fs.existsSync(dir); k++) dir = path.join(root, safeName(name), `${stamp(made)} ${k}`);   // two backups in the same second
    const man = { app: 'SaveCube', format: 1, game: name, source: String(j.source || ''), made: made.toISOString(), saves: [], errors: [] };
    if (reason) man.reason = reason;
    const res = { name, dir, files: 0, bytes: 0, errors: 0, missing: 0, errorList: [] };
    for (let i = 0; i < saves.length; i++) {
      const from = saves[i] && saves[i].path, kind = safeName(saves[i] && saves[i].kind || 'save').replace(/\//g, '-');
      if (!isDir(from)) { man.errors.push(`${from}: missing`); res.missing++; continue; }
      if (inside(root, from)) { man.errors.push(`${from}: holds the backup folder, skipped`); res.errors++; continue; }
      const to = `${i + 1} ${kind}`, st = { files: 0, bytes: 0, errors: [] }, before = { f: tot.files, b: tot.bytes };
      const t2 = () => { tot.files = before.f + st.files; tot.bytes = before.b + st.bytes; tick(); };
      const only = cleanOnly(saves[i].only);
      if (only) await copyFiles(path.resolve(from), only, path.join(dir, to), st, t2);
      else await copyTree(path.resolve(from), path.join(dir, to), st, root, t2);
      t2();
      const ms = { from: path.resolve(from), to, kind: saves[i].kind || '', files: st.files, bytes: st.bytes };
      if (only) ms.only = only;
      man.saves.push(ms);
      man.errors.push(...st.errors.slice(0, 200));
      res.files += st.files; res.bytes += st.bytes; res.errors += st.errors.length; res.errorList.push(...st.errors.slice(0, 20));
    }
    if (man.saves.length) {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, 'savecube-backup.json'), JSON.stringify(man, null, 2));
    } else res.dir = '';
    results.push(res);
  }
  return results;
}
const SNAP_RX = /^\d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d( \d+)?$/;
const snapSort = (a, b) => a.slice(0, 19).localeCompare(b.slice(0, 19)) || (+a.slice(20) || 1) - (+b.slice(20) || 1);
// Per game in the backup folder: newest backup and how many there are.
ipcMain.handle('backup-list', async (_e, root) => {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !isDir(root)) return [];
  const out = [];
  for (const g of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!g.isDirectory()) continue;
    const gdir = path.join(root, g.name);
    const snaps = (await fsp.readdir(gdir, { withFileTypes: true }).catch(() => []))
      .filter(x => x.isDirectory() && SNAP_RX.test(x.name)).map(x => x.name).sort(snapSort);
    if (!snaps.length) continue;
    let name = g.name;
    try { name = JSON.parse(await fsp.readFile(path.join(gdir, snaps.at(-1), 'savecube-backup.json'), 'utf8')).game || name; } catch (e) {}
    const [d, t] = snaps.at(-1).split(' ');   // "2026-01-31 11.42.07[ 2]"
    out.push({ name, folder: g.name, dir: gdir, count: snaps.length, last: new Date(`${d}T${t.replace(/\./g, ':')}`).toISOString() });
  }
  return out;
});

/* ---------------- restore ----------------
   Puts one backup back: each saved folder is made to match the backup exactly (extra files are removed).
   The current saves are backed up first (reason "before restore"); if that copy hits an unreadable file
   (the game is probably running), nothing is restored. Targets come from savecube-backup.json and are refused
   when they are a drive root, too shallow, a user / AppData / Documents folder (or above one), or hold the backup folder. */
const HOME = os.homedir();
const PROTECTED = (WIN
  ? [HOME, process.env.APPDATA, process.env.LOCALAPPDATA, app.getPath('documents'),
     path.join(HOME, 'AppData', 'LocalLow'), path.join(HOME, 'Saved Games'),
     process.env.SystemRoot || 'C:\\Windows', process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
  : [HOME, app.getPath('documents'), path.join(HOME, '.local', 'share'), path.join(HOME, '.config'), path.join(HOME, '.var', 'app'),
     path.join(HOME, '.steam'), path.join(HOME, '.local', 'share', 'Steam', 'steamapps', 'common'),
     path.join(HOME, '.local', 'share', 'Steam', 'steamapps', 'compatdata'), path.join(HOME, '.local', 'share', 'Steam', 'userdata'),
     path.join(HOME, 'Emulation'), '/usr', '/etc', '/var', '/opt', '/boot', '/run/media']).filter(Boolean);
// Folders every Windows game shares inside a Proton / Wine prefix: the prefix itself down to AppData, Documents and so on.
const PREFIX_SHARED = /[\\/](pfx|drive_c)([\\/]users([\\/][^\\/]+([\\/](AppData([\\/](Roaming|Local|LocalLow))?|Documents([\\/]My Games)?|Saved Games))?)?)?$/i;
const STEAM_SHARED = /[\\/]steamapps([\\/](common|compatdata([\\/]\d+)?))?$|[\\/]userdata([\\/]\d+([\\/]\d+)?)?$/i;
function restoreTargetOk(p, root) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return 'not a full path';
  const r = path.resolve(p);
  if (path.parse(r).root.toLowerCase() === r.toLowerCase() || r.split(/[\\/]/).filter(Boolean).length < 3) return 'too close to the drive root';
  if (PROTECTED.some(x => inside(x, r))) return 'a system or user folder';
  if (!WIN && (PREFIX_SHARED.test(r) || STEAM_SHARED.test(r))) return 'a folder other games share';
  if (inside(root, r) || inside(r, root)) return 'overlaps the backup folder';
  return '';
}
async function readSnap(root, dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !inside(dir, root) || !SNAP_RX.test(path.basename(dir))) return null;
  try {
    const m = JSON.parse(await fsp.readFile(path.join(dir, 'savecube-backup.json'), 'utf8'));
    if (m.app !== 'SaveCube' || !Array.isArray(m.saves)) return null;
    m.saves = m.saves.filter(x => x && typeof x.to === 'string' && /^[^\\/:]+$/.test(x.to) && x.to !== '..' && typeof x.from === 'string');
    for (const x of m.saves) { if (x.only !== undefined) x.only = cleanOnly(x.only) || []; }
    return m;
  } catch (e) { return null; }
}
async function mirror(src, dst, st, root) {          // make dst match src exactly
  await fsp.mkdir(dst, { recursive: true });
  let want;
  try { want = new Map((await fsp.readdir(src, { withFileTypes: true })).filter(e => !e.isSymbolicLink()).map(e => [nameKey(e.name), e])); }
  catch (e) { st.errors.push(`${src}: ${e.code}`); return; }
  for (const e of await fsp.readdir(dst, { withFileTypes: true }).catch(() => [])) {
    const d = path.join(dst, e.name), w = want.get(nameKey(e.name));
    if (e.isSymbolicLink() || inside(d, root)) continue;
    if (!w || w.isDirectory() !== e.isDirectory()) {
      try { await fsp.rm(d, { recursive: true, force: true }); st.removed++; } catch (err) { st.errors.push(`${d}: ${err.code}`); }
    }
  }
  for (const e of want.values()) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) { await mirror(s, d, st, root); continue; }
    if (!e.isFile()) continue;
    try { await fsp.copyFile(s, d); const t = await fsp.stat(s); await fsp.utimes(d, t.atime, t.mtime).catch(() => {}); st.files++; st.bytes += t.size; }
    catch (err) { st.errors.push(`${d}: ${err.code}`); }
  }
}
// Restore just the listed files: copied if the backup has them, removed if not; the rest of the folder is untouched.
async function mirrorFiles(src, names, dst, st) {
  await fsp.mkdir(dst, { recursive: true });
  for (const n of names) {
    const s = path.join(src, n), d = path.join(dst, n);
    let t = null; try { t = await fsp.lstat(s); } catch (e) {}
    if (t && t.isFile()) {
      try { await fsp.copyFile(s, d); await fsp.utimes(d, t.atime, t.mtime).catch(() => {}); st.files++; st.bytes += t.size; }
      catch (err) { st.errors.push(`${d}: ${err.code}`); }
    } else if (fs.existsSync(d)) {
      try { const dt = await fsp.lstat(d); if (dt.isFile()) { await fsp.rm(d, { force: true }); st.removed++; } } catch (err) { st.errors.push(`${d}: ${err.code}`); }
    }
  }
}
// All backups of one game, newest first.
ipcMain.handle('restore-list', async (_e, root, name) => {
  if (typeof root !== 'string' || !path.isAbsolute(root) || typeof name !== 'string') return [];
  root = path.resolve(root);
  const gdir = path.join(root, safeName(name)), out = [];
  const snaps = (await fsp.readdir(gdir, { withFileTypes: true }).catch(() => [])).filter(x => x.isDirectory() && SNAP_RX.test(x.name)).map(x => x.name).sort(snapSort).reverse();
  for (const sn of snaps.slice(0, 200)) {
    const dir = path.join(gdir, sn), m = await readSnap(root, dir);
    if (!m) continue;
    out.push({ dir, stamp: sn, made: m.made, reason: m.reason || '', files: m.saves.reduce((a, x) => a + (x.files || 0), 0),
               bytes: m.saves.reduce((a, x) => a + (x.bytes || 0), 0), folders: m.saves.map(x => x.from), errors: (m.errors || []).length });
  }
  return out;
});
ipcMain.handle('restore-run', async (_e, root, dir) => {
  if (backupBusy) return { ok: false, error: 'A backup or restore is already running.' };
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: 'The backup folder must be a full path.' };
  root = path.resolve(root);
  backupBusy = true;
  try {
    const m = await readSnap(root, dir);
    if (!m || !m.saves.length) return { ok: false, error: "That backup can't be read." };
    for (const x of m.saves) {
      const why = restoreTargetOk(x.from, root);
      if (why) return { ok: false, error: `Won't restore into ${x.from}: ${why}.` };
      if (!isDir(path.join(dir, x.to))) return { ok: false, error: `The backup is missing its folder "${x.to}".` };
    }
    // safety copy of the current saves
    const tot = { files: 0, bytes: 0 };
    const [safe] = await runJobs(root, [{ name: m.game, source: m.source, saves: m.saves.map(x => ({ path: x.from, kind: x.kind, only: x.only })) }], 'before restore', tot, () => {});
    if (safe.errors) return { ok: false, error: `Nothing was restored: ${safe.errors} file(s) couldn't be read for the safety copy. Close the game and try again.`,
                              detail: safe.errorList.slice(0, 5), safety: safe.dir };
    // put the backup back
    const st = { files: 0, bytes: 0, removed: 0, errors: [] };
    for (const x of m.saves) {
      if (x.only) await mirrorFiles(path.join(dir, x.to), x.only, path.resolve(x.from), st);   // emulator save: only its files
      else await mirror(path.join(dir, x.to), path.resolve(x.from), st, root);
    }
    return { ok: true, game: m.game, folders: m.saves.length, files: st.files, bytes: st.bytes, removed: st.removed,
             errors: st.errors.length, detail: st.errors.slice(0, 5), safety: safe.dir };
  } finally { backupBusy = false; }
});

/* ---------------- delete ----------------
   Each folder gets the same guards as a restore target, then everything is backed up first
   (reason "before delete"; any unreadable file stops it all), then each folder goes to the Recycle Bin
   (not a hard delete), so it can be undone from there or by restoring the backup. */
ipcMain.handle('delete-run', async (_e, root, jobs) => {
  if (backupBusy) return { ok: false, error: 'A backup or restore is already running.' };
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: 'The backup folder must be a full path.' };
  if (!Array.isArray(jobs) || !jobs.length || jobs.length > 500) return { ok: false, error: 'Nothing to delete.' };
  root = path.resolve(root);
  backupBusy = true;
  try {
    const clean = [], missing = [];
    for (const j of jobs) {
      const saves = [];
      for (const sv of (Array.isArray(j && j.saves) ? j.saves.slice(0, 50) : [])) {
        const p = sv && sv.path;
        const why = restoreTargetOk(p, root);
        if (why) return { ok: false, error: `Won't delete ${p}: ${why}.` };
        const only = cleanOnly(sv.only);
        if (only) {                                              // emulator save: its files, not the folder
          const have = isDir(p) ? only.filter(n => { try { return fs.lstatSync(path.join(p, n)).isFile(); } catch (e) { return false; } }) : [];
          if (!have.length) { missing.push(saveKey({ path: p, only })); continue; }
          saves.push({ path: path.resolve(p), kind: sv.kind || '', only: have, key: saveKey({ path: p, only }) });
          continue;
        }
        if (!isDir(p)) { missing.push(p); continue; }
        saves.push({ path: path.resolve(p), kind: sv.kind || '' });
      }
      if (saves.length) clean.push({ name: String(j.name || '').slice(0, 200), source: String(j.source || ''), saves });
    }
    if (!clean.length) return { ok: true, deleted: [], failed: [], missing, backups: [] };
    await fsp.mkdir(root, { recursive: true });
    const tot = { files: 0, bytes: 0 };
    const safe = await runJobs(root, clean, 'before delete', tot, () => {});
    const errs = safe.reduce((a, r) => a + r.errors, 0);
    if (errs) return { ok: false, error: `Nothing was deleted: ${errs} file(s) couldn't be read for the backup. Close the game and try again.`,
                       detail: safe.flatMap(r => r.errorList).slice(0, 5) };
    const deleted = [], failed = [];
    for (const j of clean) for (const sv of j.saves) {
      if (sv.only) {
        const bad = [];
        for (const n of sv.only) { try { await shell.trashItem(path.join(sv.path, n)); } catch (e) { bad.push(`${n}: ${e.message || e}`); } }
        if (bad.length) failed.push({ path: sv.key, error: bad.join('; ') }); else deleted.push(sv.key);
        continue;
      }
      const tgt = linkTarget(sv.path);                           // a moved save: trash the link and the folder it points to
      if (tgt && restoreTargetOk(tgt, root)) { failed.push({ path: sv.path, error: `its moved copy is in ${restoreTargetOk(tgt, root)}` }); continue; }
      try { await shell.trashItem(sv.path); if (tgt && isDir(tgt)) await shell.trashItem(tgt); deleted.push(sv.path); }
      catch (e) { failed.push({ path: sv.path, error: String(e.message || e) }); }
    }
    return { ok: true, deleted, failed, missing, backups: safe.map(r => r.dir).filter(Boolean), files: tot.files, bytes: tot.bytes };
  } finally { backupBusy = false; }
});
// Which of these folders still exist.
ipcMain.handle('paths-exist', (_e, paths) => Array.isArray(paths) ? paths.slice(0, 5000).map(isDir) : []);

/* ---------------- view ----------------
   Read-only file list of one save folder: relative path, size, modified. */
ipcMain.handle('list-files', async (_e, dir, only) => {
  if (!isDir(dir)) return { ok: false, error: 'That folder is gone.' };
  only = cleanOnly(only);
  if (only) {                                                    // emulator save: just its files
    const files = [];
    for (const n of only) { try { const t = await fsp.stat(path.join(dir, n)); if (t.isFile()) files.push({ rel: n, bytes: t.size, mtime: t.mtime.toISOString() }); } catch (e) {} }
    return { ok: true, files, more: false };
  }
  const out = []; let more = false;
  async function walk(d, rel, depth) {
    let ents; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (out.length >= 3000) { more = true; return; }
      const p = path.join(d, e.name), r = rel ? rel + path.sep + e.name : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { out.push({ rel: r, dir: true }); if (depth < 8) await walk(p, r, depth + 1); continue; }
      if (!e.isFile()) continue;
      try { const t = await fsp.stat(p); out.push({ rel: r, bytes: t.size, mtime: t.mtime.toISOString() }); } catch (err) {}
    }
  }
  await walk(path.resolve(dir), '', 0);
  return { ok: true, files: out, more };
});
// Size and newest mtime of a folder tree (for saves added by hand); walk is capped.
async function treeStats(dir) {
  const st = { files: 0, bytes: 0, modified: 0 };
  async function walk(d, depth) {
    let ents; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (st.files > 20000) return;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (depth < 12) await walk(p, depth + 1); continue; }
      try { const t = await fsp.stat(p); st.files++; st.bytes += t.size; st.modified = Math.max(st.modified, +t.mtime); } catch (err) {}
    }
  }
  await walk(dir, 0);
  return { files: st.files, bytes: st.bytes, modified: st.modified ? new Date(st.modified).toISOString().slice(0, 19) : null };
}
ipcMain.handle('folder-stats', async (_e, paths) => {
  if (!Array.isArray(paths)) return [];
  const out = [];
  for (const p of paths.slice(0, 200)) out.push(isDir(p) ? await treeStats(path.resolve(p)) : null);
  return out;
});

/* ---------------- move / cloud ----------------
   Moves save folders elsewhere (another drive, or a synced folder) and leaves a directory junction at the old
   place. Per folder: guards, a backup of everything ("before move"; any unreadable file stops it all),
   copy and verify, rename the old folder aside, make the junction, trash the old folder.
   Any failure puts the old folder back and removes the partial copy. "Move back" reverses it. */
function linkTarget(p) {
  try { if (!fs.lstatSync(p).isSymbolicLink()) return ''; return path.resolve(path.dirname(p), fs.readlinkSync(p)); } catch (e) { return ''; }
}
ipcMain.handle('link-info', (_e, paths) => Array.isArray(paths) ? paths.slice(0, 5000).map(p => typeof p === 'string' && path.isAbsolute(p) ? linkTarget(p) : '') : []);
// Cloud-sync folders found on this PC (OneDrive, Dropbox, Google Drive, iCloud).
ipcMain.handle('sync-roots', () => {
  const h = os.homedir(), out = [];
  const add = (name, p) => { if (p && isDir(p) && !out.some(x => x.path.toLowerCase() === path.resolve(p).toLowerCase())) out.push({ name, path: path.resolve(p) }); };
  add('OneDrive', process.env.OneDriveConsumer); add('OneDrive', process.env.OneDrive); add('OneDrive (work)', process.env.OneDriveCommercial);
  for (const f of ['info.json']) for (const base of [process.env.LOCALAPPDATA, process.env.APPDATA]) {
    try { const j = JSON.parse(fs.readFileSync(path.join(base, 'Dropbox', f), 'utf8'));
          for (const k of Object.keys(j)) add(k === 'personal' ? 'Dropbox' : 'Dropbox (' + k + ')', j[k] && j[k].path); } catch (e) {}
  }
  try { const j = JSON.parse(fs.readFileSync(path.join(h, '.dropbox', 'info.json'), 'utf8'));
        for (const k of Object.keys(j)) add(k === 'personal' ? 'Dropbox' : 'Dropbox (' + k + ')', j[k] && j[k].path); } catch (e) {}
  add('Dropbox', path.join(h, 'Dropbox'));
  add('Nextcloud', path.join(h, 'Nextcloud'));
  add('Google Drive', path.join(h, 'Google Drive'));
  for (const L of 'GHIJKLMNOPQRSTUVWXYZ') add('Google Drive', `${L}:\\My Drive`);
  add('iCloud Drive', path.join(h, 'iCloudDrive'));
  return out;
});
let rescanChild = null;
const busyMsg = () => rescanChild ? 'A rescan is running.' : 'A backup, restore or move is already running.';
async function moveTree(src, dst, root) {          // copy, then verify file count and total size
  const st = { files: 0, bytes: 0, errors: [] };
  await copyTree(src, dst, st, root, () => {});
  if (st.errors.length) return { ok: false, error: st.errors[0] };
  const a = await treeStats(src), b = await treeStats(dst);
  if (a.files !== b.files || a.bytes !== b.bytes) return { ok: false, error: `copy check failed (${b.files}/${a.files} files)` };
  return { ok: true, files: st.files, bytes: st.bytes };
}
async function swapForJunction(src, dst) {         // old folder aside, junction in its place, old folder to the Recycle Bin
  const aside = src + '.savecube-old';
  if (fs.existsSync(aside)) return `${aside} is in the way`;
  try { await fsp.rename(src, aside); } catch (e) { return `the folder is in use (${e.code}): close the game`; }
  try { await fsp.symlink(dst, src, 'junction'); }
  catch (e) { await fsp.rename(aside, src).catch(() => {}); return `couldn't make the link (${e.code})`; }
  try { await shell.trashItem(aside); } catch (e) { /* the old copy stays beside the link; harmless */ }
  return '';
}
ipcMain.handle('move-run', async (_e, root, jobs, destBase) => {
  if (backupBusy) return { ok: false, error: busyMsg() };
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: 'The backup folder must be a full path.' };
  if (!Array.isArray(jobs) || !jobs.length || jobs.length > 200) return { ok: false, error: 'Nothing to move.' };
  if (typeof destBase !== 'string' || !path.isAbsolute(destBase)) return { ok: false, error: 'The destination must be a full path.' };
  destBase = path.resolve(destBase);
  if (!isDir(destBase)) {                                       // create "<OneDrive>\SaveCube Saves" on first use
    if (!isDir(path.dirname(destBase))) return { ok: false, error: "The destination folder doesn't exist." };
    try { await fsp.mkdir(destBase); } catch (e) { return { ok: false, error: `Can't make ${destBase} (${e.code})` }; }
  }
  root = path.resolve(root);
  if (inside(destBase, root) || inside(root, destBase)) return { ok: false, error: "The destination can't be inside the backup folder." };
  backupBusy = true;
  try {
    const clean = [];
    for (const j of jobs) {
      const saves = [];
      for (const sv of (Array.isArray(j && j.saves) ? j.saves.slice(0, 50) : [])) {
        const p = sv && sv.path, why = restoreTargetOk(p, root);
        if (cleanOnly(sv && sv.only)) return { ok: false, error: "Emulator saves share their folder with other games' saves, so they can't be moved yet." };
        if (why) return { ok: false, error: `Won't move ${p}: ${why}.` };
        if (linkTarget(p)) continue;                          // already moved
        if (!isDir(p)) continue;
        if (inside(destBase, p)) return { ok: false, error: `The destination is inside ${p}.` };
        saves.push({ path: path.resolve(p), kind: sv.kind || '' });
      }
      if (saves.length) clean.push({ name: String(j.name || '').slice(0, 200), source: String(j.source || ''), saves });
    }
    if (!clean.length) return { ok: false, error: 'Nothing to move: those saves are already moved or gone.' };
    try { const f = await fsp.statfs(destBase), need = (await Promise.all(clean.flatMap(j => j.saves.map(s => treeStats(s.path))))).reduce((a, x) => a + x.bytes, 0);
          if (f.bavail * f.bsize < need * 1.05 + 50e6) return { ok: false, error: 'Not enough free space at the destination.' }; } catch (e) {}
    await fsp.mkdir(root, { recursive: true });
    const safe = await runJobs(root, clean, 'before move', { files: 0, bytes: 0 }, () => {});
    const errs = safe.reduce((a, r) => a + r.errors, 0);
    if (errs) return { ok: false, error: `Nothing was moved: ${errs} file(s) couldn't be read for the backup. Close the game and try again.`,
                       detail: safe.flatMap(r => r.errorList).slice(0, 5) };
    const moved = [], failed = [];
    for (const j of clean) {
      const gdir = path.join(destBase, safeName(j.name));
      for (const sv of j.saves) {
        let dst = path.join(gdir, safeName(path.basename(sv.path)));
        for (let k = 2; fs.existsSync(dst); k++) dst = path.join(gdir, `${safeName(path.basename(sv.path))} ${k}`);
        const c = await moveTree(sv.path, dst, root);
        if (!c.ok) { await fsp.rm(dst, { recursive: true, force: true }).catch(() => {}); failed.push({ path: sv.path, error: c.error }); continue; }
        const why = await swapForJunction(sv.path, dst);
        if (why) { await fsp.rm(dst, { recursive: true, force: true }).catch(() => {}); failed.push({ path: sv.path, error: why }); continue; }
        moved.push({ from: sv.path, to: dst, files: c.files, bytes: c.bytes });
      }
      const mv = moved.filter(m => inside(m.to, gdir));
      if (mv.length) {
        const f = path.join(gdir, 'savecube-moved.json'); let old = [];
        try { old = JSON.parse(await fsp.readFile(f, 'utf8')).moved || []; } catch (e) {}
        await fsp.writeFile(f, JSON.stringify({ app: 'SaveCube', game: j.name, moved: [...old, ...mv.map(m => ({ from: m.from, to: m.to, at: new Date().toISOString() }))] }, null, 2)).catch(() => {});
      }
    }
    return { ok: true, moved, failed, backups: safe.map(r => r.dir).filter(Boolean) };
  } finally { backupBusy = false; }
});
ipcMain.handle('unmove-run', async (_e, root, paths) => {
  if (backupBusy) return { ok: false, error: busyMsg() };
  if (typeof root !== 'string' || !path.isAbsolute(root) || !Array.isArray(paths) || !paths.length) return { ok: false, error: 'Nothing to move back.' };
  root = path.resolve(root);
  backupBusy = true;
  try {
    const back = [], failed = [];
    for (const p of paths.slice(0, 100)) {
      const why = restoreTargetOk(p, root);
      if (why) { failed.push({ path: p, error: why }); continue; }
      const tgt = linkTarget(p);
      if (!tgt) { failed.push({ path: p, error: 'not a moved folder' }); continue; }
      if (!isDir(tgt)) { failed.push({ path: p, error: `the moved copy at ${tgt} is gone` }); continue; }
      const why2 = restoreTargetOk(tgt, root);
      if (why2) { failed.push({ path: p, error: `the moved copy is in ${why2}` }); continue; }
      const tmp = p + '.savecube-new';
      if (fs.existsSync(tmp)) { failed.push({ path: p, error: `${tmp} is in the way` }); continue; }
      const c = await moveTree(tgt, tmp, root);
      if (!c.ok) { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); failed.push({ path: p, error: c.error }); continue; }
      try { if (WIN) await fsp.rmdir(p); else await fsp.unlink(p); } catch (e) { await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {}); failed.push({ path: p, error: `couldn't remove the link (${e.code})` }); continue; }
      try { await fsp.rename(tmp, p); }
      catch (e) { await fsp.symlink(tgt, p, 'junction').catch(() => {}); await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
                  failed.push({ path: p, error: `the folder is in use (${e.code})` }); continue; }
      try { await shell.trashItem(tgt); } catch (e) {}
      back.push({ path: p, from: tgt, files: c.files, bytes: c.bytes });
    }
    return { ok: true, back, failed };
  } finally { backupBusy = false; }
});

/* ---------------- old backups ----------------
   Keep the newest N backups per game (plain and safety copies counted separately); older ones go to the Recycle Bin. */
ipcMain.handle('backup-prune', async (_e, root, keep) => {
  keep = Math.floor(+keep);
  if (backupBusy) return { ok: false, error: busyMsg() };
  if (typeof root !== 'string' || !path.isAbsolute(root) || !isDir(root) || !(keep >= 1)) return { ok: true, removed: 0 };
  root = path.resolve(root);
  backupBusy = true;
  let removed = 0;
  try {
    for (const g of await fsp.readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (!g.isDirectory()) continue;
      const gdir = path.join(root, g.name);
      const snaps = (await fsp.readdir(gdir, { withFileTypes: true }).catch(() => [])).filter(x => x.isDirectory() && SNAP_RX.test(x.name)).map(x => x.name).sort(snapSort).reverse();
      const plain = [], safety = [];
      for (const sn of snaps) { const m = await readSnap(root, path.join(gdir, sn)); if (m) (m.reason ? safety : plain).push(sn); }
      for (const sn of [...plain.slice(keep), ...safety.slice(keep)]) {
        try { await shell.trashItem(path.join(gdir, sn)); removed++; } catch (e) {}
      }
    }
    return { ok: true, removed };
  } finally { backupBusy = false; }
});

/* ---------------- rescan ----------------
   Runs scan-games.ps1 hidden into a temp folder, merges the fresh save info into the data folder
   (keeping the SteamGridDB art), adds newly installed games with their icons, then rebuilds the page with
   build-inline.ps1. Script and data paths are fixed here, never taken from the page. */
const DATA_DIR = process.env.SAVECUBE_DATA || (fs.existsSync(path.join(ROOT, 'data-pc')) ? path.join(ROOT, 'data-pc') : path.join(USER_LIB, 'data'));
const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const { spawn } = require('child_process');
const runPs = (args, onLine, extraEnv) => runChild(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], onLine, extraEnv);
// A script run by the app's own Node (no separate install needed).
const runNode = (args, onLine, extraEnv) => runChild(process.execPath, args, onLine, Object.assign({ ELECTRON_RUN_AS_NODE: '1' }, extraEnv || {}));
// The Ludusavi manifest is downloaded on the first scan; a packaged copy can't write beside its scripts.
const MANIFEST = () => process.env.SAVECUBE_MANIFEST || path.join(app.getPath('userData'), 'ludusavi-manifest.yaml');
const runScan = (out, onLine) => WIN ? runPs(['-File', path.join(ROOT, 'scan-games.ps1'), '-Out', out, '-Stream'], onLine)
  : runNode([path.join(ROOT, 'scan-linux.js'), '--out', out, '--stream', '--manifest', MANIFEST()], onLine);
function runArt(o, onLine, env) {                 // square box art; o: { retryMisses, ids }
  if (JS_TOOLS) return runNode([path.join(ROOT, 'scrape-art.js'), '--data', DATA_DIR, '--stream',
    ...(o.retryMisses ? ['--retry-misses'] : []), ...(o.ids ? ['--ids', o.ids.join(',')] : [])], onLine, env);
  return runPs(['-File', path.join(ROOT, 'scrape-art.ps1'), '-Square', '-Stream', '-Data', DATA_DIR,
    ...(o.retryMisses ? ['-RetryMisses'] : []), ...(o.ids ? ['-Ids', o.ids.join(',')] : [])], onLine, env);
}
async function runBuild(data, out, onLine) {      // -> { code, tail, killed } like a child process
  if (!JS_TOOLS) return runPs(['-File', path.join(ROOT, 'build-inline.ps1'), '-Data', data, '-Out', out], onLine);
  const job = { js: true, killedByUs: false }; rescanChild = job;
  try {
    const r = await buildPage({ root: ROOT, data, out, imgUri, keyFile: KEY_FILE(), onLine, cancelled: () => job.killedByUs });
    return { code: r.ok ? 0 : 1, tail: [], killed: !!r.cancelled };
  } catch (e) { return { code: 1, tail: [String(e.message || e)], killed: false }; }
  finally { if (rescanChild === job) rescanChild = null; imgCache.clear(); }
}
function runChild(cmd, args, onLine, extraEnv) {
  return new Promise(resolve => {
    const ch = spawn(cmd, args, { windowsHide: true, cwd: ROOT, env: Object.assign({}, process.env, extraEnv || {}) });
    rescanChild = ch; let buf = '', tail = [];
    const eat = d => { buf += d.toString(); const L = buf.split(/\r?\n/); buf = L.pop();
                       for (const l of L) { const t = l.trim(); if (t) { tail.push(t); if (tail.length > 30) tail.shift(); onLine && onLine(t); } } };
    ch.stdout.on('data', eat);
    ch.stderr.on('data', d => { for (const l of d.toString().split(/\r?\n/)) if (l.trim()) { tail.push(l.trim()); if (tail.length > 30) tail.shift(); } });
    ch.on('error', e => resolve({ code: -1, tail: [String(e.message)] }));
    ch.on('close', code => { rescanChild = null; resolve({ code, tail, killed: ch.killedByUs }); });
  });
}
const readJson = async f => JSON.parse((await fsp.readFile(f, 'utf8')).replace(/^\uFEFF/, ''));
/* Live loading: the open page is never reloaded. scan-games.ps1 -Stream prints `SAVECUBE-GAME <base64 json>` per
   game; each is merged into a working copy of the library and sent to the page ('library-update').
   Art goes to the page as data: URIs (a file page can't read icons\), shrunk to 256 px.
   The page file is rebuilt in the background afterwards. */
const imgCache = new Map();
function imgUri(file) {                           // -> data: URI (256 px max) or null
  if (!file) return null;
  if (imgCache.has(file)) return imgCache.get(file);
  let uri = null;
  try {
    let im = nativeImage.createFromPath(file);
    if (!im.isEmpty()) {
      const { width, height } = im.getSize(), k = 256 / Math.max(width, height);
      if (k < 1) im = im.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'best' });
      uri = /\.png$/i.test(file) ? im.toDataURL() : 'data:image/jpeg;base64,' + im.toJPEG(84).toString('base64');
    }
  } catch (e) {}
  if (imgCache.size > 2000) imgCache.clear();
  imgCache.set(file, uri); return uri;
}
const relOk = r => typeof r === 'string' && /^icons\/[^\\/]+$/.test(r);
// A library game as sent to the page: art inlined from artDir when given (new games), else omitted.
function pageGame(g, artDir) {
  const o = Object.assign({}, g);
  o.icon = artDir && relOk(g.icon) ? imgUri(path.join(artDir, g.icon)) : null;
  o.square = artDir && relOk(g.square) ? imgUri(path.join(artDir, g.square)) : null;
  return o;
}
function liveSender(sender) {                     // batch updates: one IPC message per ~120 ms
  let q = { games: [], art: [] }, t = null;
  const flush = () => { t = null; if (!q.games.length && !q.art.length && !q.final) return;
                        const m = q; q = { games: [], art: [] }; try { sender.send('library-update', m); } catch (e) {} };
  return {
    game(g) { q.games.push(g); if (!t) t = setTimeout(flush, 120); },
    art(a) { q.art.push(a); if (!t) t = setTimeout(flush, 120); },
    final(games, scanned) { q.games = games; q.replace = true; q.scanned = scanned; q.final = true; flush(); },
    flush() { clearTimeout(t); flush(); }
  };
}
const decodeLine = l => { try { return JSON.parse(Buffer.from(l.slice(14).trim(), 'base64').toString('utf8')); } catch (e) { return null; } };
function mergeLibrary(cur, scan) {
  // Match on source + install folder first (stable), then id: ids can change, two installs of one game
  // share an id, and two different games can collide on one.
  const key = g => g.installDir ? `${g.source}|${String(g.installDir).toLowerCase()}` : `id|${g.id}`;
  const byKey = new Map(scan.games.map(g => [key(g), g])), byId = new Map();
  for (const g of scan.games) if (!byId.has(g.id)) byId.set(g.id, g);
  const curKeys = new Set(cur.games.map(key)), seen = new Set(), stats = { updated: 0, added: [], changed: 0, touched: [] };
  for (const g of cur.games) {
    let s = byKey.get(key(g));
    if (!s) { s = byId.get(g.id); if (s && (seen.has(key(s)) || curKeys.has(key(s)))) s = null; }
    if (!s) continue; seen.add(key(s));
    if (s.id !== g.id) g.id = s.id;
    const before = JSON.stringify([g.saves || [], g.modified || null]);
    g.saves = Array.isArray(s.saves) ? s.saves : (s.saves ? [s.saves] : []);
    g.saveBytes = s.saveBytes || 0; g.saveFiles = s.saveFiles || 0; g.modified = s.modified || null;
    if (s.installBytes) g.installBytes = s.installBytes;
    stats.updated++; stats.touched.push(g); if (JSON.stringify([g.saves, g.modified]) !== before) stats.changed++;
  }
  for (const s of scan.games) if (!seen.has(key(s)) && !curKeys.has(key(s))) { cur.games.push(s); stats.added.push(s); stats.touched.push(s); curKeys.add(key(s)); }
  cur.scanned = scan.scanned || new Date().toISOString().slice(0, 19);
  return stats;
}
// Hand-added saves live in <DATA_DIR>\manual.json.
const MANUAL_FILE = () => path.join(DATA_DIR, 'manual.json');
const cleanManual = list => (Array.isArray(list) ? list : []).slice(0, 500)
  .filter(m => m && typeof m.name === 'string' && typeof m.path === 'string' && m.name.trim() && m.path.trim())
  .map(m => ({ name: m.name.trim().slice(0, 200), path: m.path.trim().slice(0, 1000) }));
ipcMain.on('manual-get', ev => {
  try { ev.returnValue = fs.existsSync(MANUAL_FILE()) ? cleanManual(JSON.parse(fs.readFileSync(MANUAL_FILE(), 'utf8').replace(/^\uFEFF/, ''))) : null; }
  catch (e) { ev.returnValue = null; }
});
ipcMain.handle('manual-set', (_e, list) => {   // sync write so a reload right after reads the new list
  try { const L = cleanManual(list), f = MANUAL_FILE(), t = f + '.tmp';
        fs.writeFileSync(t, JSON.stringify(L, null, 2), 'utf8'); fs.renameSync(t, f); return { ok: true, count: L.length }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
});
// Rebuild the page into <PAGE>.new and swap it in only if the build succeeded.
async function rebuildPage(send) {
  send('build', 'Rebuilding the page…');
  const next = PAGE + '.new';
  const r = await runBuild(DATA_DIR, next, l => send('build', l));
  if (r.killed) { await fsp.rm(next, { force: true }).catch(() => {});
                  return { ok: false, cancelled: true, error: 'Rebuild cancelled: the library was updated; the page rebuilds next time.' }; }
  if (r.code !== 0 || !fs.existsSync(next) || fs.statSync(next).size < 100000) {
    await fsp.rm(next, { force: true }).catch(() => {});
    return { ok: false, error: 'The rebuild failed; the old page is kept.', detail: r.tail.slice(-5) };
  }
  await fsp.rename(next, PAGE); stampPage();
  return { ok: true };
}
// Square box art from SteamGridDB, then rebuild. A pasted key is tried first (passed by env, never on the
// command line) and saved to sgdb.key only if SteamGridDB accepts it. The key itself never leaves main.js.
const KEY_FILE = () => process.env.SAVECUBE_KEYFILE || path.join(WIN ? ROOT : app.getPath('userData'), 'sgdb.key');   // tests: use a scratch key file
const readKey = () => { try { const k = fs.readFileSync(KEY_FILE(), 'ascii').trim(); return /^[0-9a-f]{32}$/i.test(k) ? k : ''; } catch (e) { return ''; } };
ipcMain.on('art-key-state', ev => { ev.returnValue = { saved: !!readKey() }; });
ipcMain.handle('art-key-forget', async () => {
  try { await fsp.rm(KEY_FILE(), { force: true }); return { ok: true }; } catch (e) { return { ok: false, error: String(e.message || e) }; }
});
ipcMain.handle('art-run', async (ev, key, opts) => {
  if (backupBusy) return { ok: false, error: busyMsg() };
  const keyFile = KEY_FILE();
  opts = opts && typeof opts === 'object' ? opts : {};
  key = typeof key === 'string' ? key.trim() : '';
  const pasted = !!key;
  if (key && !/^[0-9a-f]{32}$/i.test(key)) return { ok: false, error: "That doesn't look like a SteamGridDB key (32 letters and digits)." };
  if (!key && !fs.existsSync(keyFile)) return { ok: false, error: 'Paste a SteamGridDB key first: none is saved yet.' };
  if (!fs.existsSync(path.join(DATA_DIR, 'library.json'))) return { ok: false, error: `No library.json in ${DATA_DIR}.` };
  backupBusy = true;
  const send = (phase, line) => { try { ev.sender.send('rescan-progress', { phase, line }); } catch (e) {} };
  const squares = async () => (await readJson(path.join(DATA_DIR, 'library.json'))).games.filter(g => g.square).length;
  try {
    const before = await squares();
    send('art', 'Fetching square box art…');
    const env = { SAVECUBE_SGDB_KEY: key || fs.readFileSync(keyFile, 'ascii').trim() };
    const live = liveSender(ev.sender);
    const r = await runArt({ retryMisses: !!opts.retryMisses }, l => { if (!artLine(l, live)) send('art', l); }, env);
    live.flush();
    if (r.killed) return { ok: false, cancelled: true, error: 'Cancelled. Art fetched so far is kept; the page rebuilds next time.' };
    if (r.tail.some(l => /refused the key/i.test(l))) return { ok: false, error: 'SteamGridDB refused that key. Nothing was saved.' };
    // scrape-art exits 3 on a rate-limit / block page instead of logging every game as a miss
    const blocked = r.code === 3 || r.tail.some(l => /SGDB-BLOCKED/.test(l));
    if (r.code !== 0 && !blocked) return { ok: false, error: 'Fetching art failed.', detail: r.tail.slice(-5) };
    const after = await squares();
    if (pasted && (!blocked || after > before)) fs.writeFileSync(keyFile, key, 'ascii');
    if (blocked && after <= before)
      return { ok: false, blocked: true, error: 'SteamGridDB is limiting requests right now (it answered with a block page), so the run stopped. Nothing new was fetched; try again later.' };
    if (after > before) artRebuildSoon(ev.sender);     // the open page already shows the new art; rebuild for next launch
    return { ok: true, added: after - before, total: after, keySaved: pasted && (!blocked || after > before), blocked };
  } catch (e) {
    return { ok: false, error: 'Fetching art failed: ' + (e.message || e) };
  } finally { backupBusy = false; rescanChild = null; }
});
// Per-game art picker. SteamGridDB calls run here so the key never reaches the page. The page shows the
// returned thumbnails (public URLs, no key); art-pick then downloads the full image into icons\<id>_sq.<ext>,
// sets the game's `square` in library.json/.js and rebuilds the page in the background.
const SGDB_API = () => process.env.SAVECUBE_SGDB_API || 'https://www.steamgriddb.com/api/v2';   // tests: point at a local fake server
const SGDB_IMG = /^https:\/\/([a-z0-9-]+\.)*steamgriddb\.com\//i;
const sgdbOkUrl = u => typeof u === 'string' && (SGDB_IMG.test(u) || (!!process.env.SAVECUBE_SGDB_API && /^http:\/\/127\.0\.0\.1:\d+\//.test(u)));
async function sgdb(p, key) {
  let res;
  try { res = await fetch(SGDB_API() + '/' + p, { headers: { Authorization: 'Bearer ' + key, 'User-Agent': 'SaveCube/0.1 (local library tool)' }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { return { state: 'error' }; }
  if (res.status === 401 || res.status === 403) return { state: 'key' };
  if (res.status === 429 || res.status === 503) return { state: 'blocked' };
  if (!/json/i.test(res.headers.get('content-type') || '')) return { state: 'blocked' };
  let j; try { j = await res.json(); } catch (e) { return { state: 'blocked' }; }
  if (!j || !j.success) return { state: 'notfound' };
  return { state: 'ok', data: j.data };
}
const sgdbErr = st => st === 'key' ? 'SteamGridDB refused the saved key. Paste a new one in Options > Box art.'
  : st === 'blocked' ? 'SteamGridDB is limiting requests right now. Try again in a while.'
  : 'Could not reach SteamGridDB.';
const libGame = async id => { const L = await readJson(path.join(DATA_DIR, 'library.json')); return { L, g: L.games.find(x => x.id === id) }; };
ipcMain.handle('art-choices', async (_e, req) => {
  req = req && typeof req === 'object' ? req : {};
  const key = readKey();
  if (!key) return { ok: false, nokey: true, error: 'No SteamGridDB key is saved yet: paste one in Options > Box art.' };
  const id = String(req.id || ''), query = typeof req.query === 'string' ? req.query.trim().slice(0, 120) : '';
  let { g } = await libGame(id).catch(() => ({}));
  if (!g) return { ok: false, error: 'That game is not in the library file.' };
  if (g.device) return { ok: false, error: 'Steam Deck boxes borrow their art from this PC\'s copy of the game.' };
  let alts = [], gid = Number.isInteger(req.gid) ? req.gid : null, gname = gid && typeof req.name === 'string' ? req.name.slice(0, 200) : '';
  if (!gid && query) {
    const s = await sgdb('search/autocomplete/' + encodeURIComponent(query), key);
    if (s.state !== 'ok' && s.state !== 'notfound') return { ok: false, error: sgdbErr(s.state) };
    alts = (s.data || []).slice(0, 10).map(x => ({ gid: x.id, name: String(x.name || ''), year: x.release_date ? new Date(x.release_date * 1000).getFullYear() : null }));
    if (!alts.length) return { ok: true, alts, grids: [], game: null, query };
    gid = alts[0].gid; gname = alts[0].name;
  }
  if (!gid && g.appid) {
    const s = await sgdb('games/steam/' + encodeURIComponent(g.appid), key);
    if (s.state === 'ok' && s.data) { gid = s.data.id; gname = s.data.name || ''; }
    else if (s.state !== 'notfound') return { ok: false, error: sgdbErr(s.state) };
  }
  if (!gid) {                                    // no app id, or SteamGridDB doesn't know it: search by title
    const s = await sgdb('search/autocomplete/' + encodeURIComponent(g.name), key);
    if (s.state !== 'ok' && s.state !== 'notfound') return { ok: false, error: sgdbErr(s.state) };
    alts = (s.data || []).slice(0, 10).map(x => ({ gid: x.id, name: String(x.name || ''), year: x.release_date ? new Date(x.release_date * 1000).getFullYear() : null }));
    if (alts.length) { gid = alts[0].gid; gname = alts[0].name; }
  }
  if (!gid) return { ok: true, alts, grids: [], game: null };
  if (!gname) { const a = alts.find(x => x.gid === gid); if (a) gname = a.name; }
  const s = await sgdb(`grids/game/${gid}?dimensions=1024x1024,512x512&types=static&mimes=image/png,image/jpeg&nsfw=false&humor=false`, key);
  if (s.state !== 'ok' && s.state !== 'notfound') return { ok: false, error: sgdbErr(s.state) };
  const grids = (s.data || []).filter(x => sgdbOkUrl(x.url)).slice(0, 24)
    .map(x => ({ url: x.url, thumb: sgdbOkUrl(x.thumb) ? x.thumb : x.url, w: x.width || 0, h: x.height || 0, style: x.style || '', score: x.score || 0 }));
  return { ok: true, alts, grids, game: { gid, name: gname } };
});
let artBuildTimer = null, artBuildPending = false;
function artRebuildSoon(sender) {                // coalesce several picks into one rebuild, and never run alongside another job
  artBuildPending = true; clearTimeout(artBuildTimer);
  artBuildTimer = setTimeout(async () => {
    if (backupBusy) { artRebuildSoon(sender); return; }
    artBuildPending = false; backupBusy = true;
    let rb; try { rb = await rebuildPage(() => {}); } catch (e) { rb = { ok: false }; } finally { backupBusy = false; rescanChild = null; }
    try { sender.send('art-built', { ok: !!rb.ok }); } catch (e) {}
  }, process.env.SAVECUBE_ARTBUILD_MS ? +process.env.SAVECUBE_ARTBUILD_MS : 4000);
}
ipcMain.handle('art-pick', async (ev, req) => {
  req = req && typeof req === 'object' ? req : {};
  const id = String(req.id || ''), url = req.url;
  if (!/^[a-z0-9_]+$/i.test(id)) return { ok: false, error: 'Bad game id.' };
  if (!sgdbOkUrl(url)) return { ok: false, error: 'That image is not from SteamGridDB.' };
  let res;
  try { res = await fetch(url, { headers: { 'User-Agent': 'SaveCube/0.1 (local library tool)' }, signal: AbortSignal.timeout(30000) }); }
  catch (e) { return { ok: false, error: 'Could not download that image.' }; }
  const ct = res.headers.get('content-type') || '';
  if (!res.ok || !/^image\/(png|jpe?g)/i.test(ct)) return { ok: false, error: 'Could not download that image.' };
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 2048 || buf.length > 15 * 1024 * 1024) return { ok: false, error: 'That image looks broken.' };
  const ext = /png/i.test(ct) ? 'png' : 'jpg', rel = `icons/${id}_sq.${ext}`;
  try {
    const { L, g } = await libGame(id);
    if (!g) return { ok: false, error: 'That game is not in the library file.' };
    if (g.device) return { ok: false, error: 'Steam Deck boxes borrow their art from this PC\'s copy of the game.' };
    await fsp.mkdir(path.join(DATA_DIR, 'icons'), { recursive: true });
    const dst = path.join(DATA_DIR, rel), t = dst + '.tmp';
    await fsp.writeFile(t, buf); await fsp.rename(t, dst);
    const other = path.join(DATA_DIR, `icons/${id}_sq.${ext === 'png' ? 'jpg' : 'png'}`);
    await fsp.rm(other, { force: true }).catch(() => {});
    for (const x of L.games) if (x.id === id) { x.square = rel; delete x.squareMiss; }
    const text = JSON.stringify(L, null, 2);
    await fsp.writeFile(path.join(DATA_DIR, 'library.json'), text);
    await fsp.writeFile(path.join(DATA_DIR, 'library.js'), `window.SAVECUBE_LIBRARY = ${text};\n`);
  } catch (e) { return { ok: false, error: 'Saving the art failed: ' + (e.message || e) }; }
  artRebuildSoon(ev.sender);
  return { ok: true, square: `data:${ext === 'png' ? 'image/png' : 'image/jpeg'};base64,` + buf.toString('base64') };
});
// Hidden games (<DATA_DIR>\hidden.json): [{key, name}], key = "<store>|<name>" lower-case.
const HIDDEN_FILE = () => path.join(DATA_DIR, 'hidden.json');
const cleanHidden = list => (Array.isArray(list) ? list : []).slice(0, 5000)
  .filter(h => h && typeof h.key === 'string' && h.key.trim())
  .map(h => ({ key: h.key.trim().toLowerCase().slice(0, 300), name: String(h.name || '').slice(0, 200) }));
/* ---------------- RomM ----------------
   A RomM server keeps emulator saves per ROM. Sign-in, the token and every request stay here (app\romm.js); the page
   only gets the address, the user name and results. Getting a save backs up the one here first ("before RomM"). */
const { safeStorage } = require('electron');
const { makeClient, SAVE_EXT, STATE_EXT } = require('./romm');
const ROMM_FILE = () => process.env.SAVECUBE_ROMMFILE || path.join(app.getPath('userData'), 'romm.json');   // tests: a scratch file
let rommClient = null;
const romm = () => rommClient || (rommClient = makeClient(ROMM_FILE(), {
  enc: s => safeStorage.isEncryptionAvailable() ? 'e:' + safeStorage.encryptString(s).toString('base64') : 'p:' + Buffer.from(s).toString('base64'),
  dec: s => { try { return s.startsWith('e:') ? safeStorage.decryptString(Buffer.from(s.slice(2), 'base64')) : Buffer.from(String(s).slice(2), 'base64').toString(); } catch (e) { return ''; } },
}));
let rommBusy = false;
// The page's description of one emulator game, checked: only RetroArch save / state folders it knows, only plain file names.
const KINDS = { save: { kind: 'retroarch-save', rx: SAVE_EXT, dir: 'saves' }, state: { kind: 'retroarch-state', rx: STATE_EXT, dir: 'states' } };
const kindOf = k => k === 'state' ? 'state' : 'save';
function rommReq(req) {
  if (!req || typeof req !== 'object') return null;
  const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
  const out = { name: str(req.name, 200), system: str(req.system, 40).toLowerCase(), romFile: str(req.romFile, 260), rom: str(req.rom, 1000), saves: [] };
  for (const sv of Array.isArray(req.saves) ? req.saves.slice(0, 10) : []) {
    if (!sv || !isDir(sv.path)) continue;
    const k = sv.kind === 'retroarch-state' ? 'state' : 'save';
    out.saves.push({ path: path.resolve(sv.path), kind: KINDS[k].kind, k, only: (cleanOnly(sv.only) || []).filter(n => KINDS[k].rx.test(n)) });
  }
  return out;
}
// Where a downloaded save (or state) goes: the folder it is in now, else EmuDeck's RetroArch folder beside roms\<system>.
function rommTarget(r, k = 'save') {
  const have = r.saves.find(x => x.k === k); if (have) return have.path;
  if (!r.rom || !path.isAbsolute(r.rom)) return '';
  const sysDir = path.dirname(path.resolve(r.rom)), romsDir = path.dirname(sysDir);
  if (path.basename(romsDir).toLowerCase() !== 'roms') return '';
  const d = path.join(path.dirname(romsDir), 'saves', 'retroarch', KINDS[k].dir);
  return isDir(d) ? d : '';
}
function rommLocal(r, k) {
  const out = [];
  for (const sv of r.saves) for (const n of sv.only) {
    if (k && sv.k !== k) continue;
    try { const t = fs.statSync(path.join(sv.path, n)); if (t.isFile()) out.push({ file: n, path: path.join(sv.path, n), bytes: t.size, modified: t.mtime.toISOString(), kind: sv.k }); } catch (e) {}
  }
  return out;
}
ipcMain.on('romm-state', ev => { try { ev.returnValue = romm().state(); } catch (e) { ev.returnValue = { url: '', user: '', signedIn: false }; } });
ipcMain.handle('romm-login', async (_e, url, user, pass) => {
  if (typeof url !== 'string' || typeof user !== 'string' || typeof pass !== 'string' || !user || !pass || url.length > 300) return { ok: false, error: 'Type the address, user name and password.' };
  try { return await romm().login(url, user, pass); } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('romm-forget', () => { romm().forget(); return true; });
// Pairing (RomM 5.4+): start -> the page shows the code and opens RomM's approval page -> wait resolves once approved.
ipcMain.handle('romm-pair-start', async (_e, url) => {
  if (typeof url !== 'string' || url.length > 300) return { ok: false, error: 'Type the server address.' };
  try { return await romm().pairStart(url, { name: `SaveCube on ${WIN ? 'Windows' : process.env.SteamDeck === '1' ? 'Steam Deck' : 'Linux'}`,
                                              platform: WIN ? 'windows' : 'linux', version: app.getVersion() }); }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('romm-pair-wait', async () => { try { return await romm().pairWait(); } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('romm-pair-cancel', () => { romm().pairCancel(); return true; });
// Opens only the approval page of the server being paired with (it may be plain http on a home network).
ipcMain.handle('romm-pair-open', (_e, link) => {
  const base = romm().pairLink();
  if (!base || typeof link !== 'string' || !link.startsWith(base + '/')) return false;
  if (OPENLOG) fs.appendFileSync(OPENLOG, 'romm ' + link + '\n'); else shell.openExternal(link);
  return true;
});
ipcMain.handle('romm-status', async (_e, req) => {
  const r = rommReq(req); if (!r) return { ok: false, error: 'Nothing selected.' };
  try {
    const f = await romm().findRom(r);
    const base = { ok: true, local: rommLocal(r), remote: [], target: rommTarget(r, 'save'), stateTarget: rommTarget(r, 'state') };
    if (f.noPlatform) return { ...base, rom: null, platform: '', error: `No ${f.noPlatform} platform on the server.` };
    if (!f.rom) return { ...base, rom: null, platform: f.platform };
    const [sv, st] = await Promise.all([romm().saves(f.rom.id), romm().states(f.rom.id).catch(() => [])]);   // states: newer servers
    return { ...base, rom: f.rom, platform: f.platform, remote: [...sv.map(x => ({ ...x, kind: 'save' })), ...st.map(x => ({ ...x, kind: 'state' }))] };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('romm-upload', async (_e, req, romId, kind) => {
  const r = rommReq(req), k = kindOf(kind); if (!r || !(+romId > 0)) return { ok: false, error: 'Nothing to send.' };
  if (rommBusy) return { ok: false, error: 'RomM is busy with another save.' };
  const files = rommLocal(r, k); if (!files.length) return { ok: false, error: `There is no ${k} here to send.` };
  rommBusy = true;
  try { for (const f of files) await romm().upload(+romId, f.path, f.file, k); return { ok: true, files: files.length }; }
  catch (e) { return { ok: false, error: e.message }; }
  finally { rommBusy = false; }
});
ipcMain.handle('romm-download', async (_e, req, romId, saveId, root, kind) => {
  const r = rommReq(req), k = kindOf(kind), K = KINDS[k]; if (!r || !(+romId > 0) || !(+saveId > 0)) return { ok: false, error: 'Nothing to get.' };
  if (typeof root !== 'string' || !path.isAbsolute(root)) return { ok: false, error: 'The backup folder must be a full path.' };
  if (rommBusy || backupBusy) return { ok: false, error: 'Another copy is running; try again in a moment.' };
  const target = rommTarget(r, k);
  if (!target) return { ok: false, error: `No ${k} folder is known for this ROM yet. Play it once so the emulator makes one, then rescan.` };
  const why = restoreTargetOk(target, path.resolve(root)); if (why) return { ok: false, error: `Won't write into ${target}: ${why}.` };
  rommBusy = backupBusy = true;
  try {
    const sv = (await (k === 'state' ? romm().states(+romId) : romm().saves(+romId))).find(x => +x.id === +saveId);
    if (!sv) return { ok: false, error: `That ${k} is no longer on the server.` };
    const ext = (String(sv.file).match(K.rx) || [''])[0].toLowerCase();
    if (!ext) return { ok: false, error: k === 'state' ? `${sv.file} isn't a RetroArch save state (.state, .state1, ...).` : `${sv.file} isn't a RetroArch save file (.srm / .sav / .rtc).` };
    if (!r.romFile || /[\\/:*?"<>|\x00-\x1f]/.test(r.romFile)) return { ok: false, error: "Can't tell this ROM's file name." };
    const name = r.romFile + ext;                              // RetroArch finds the save by the ROM's file name
    const data = await romm().download(sv);
    let safety = '';
    if (fs.existsSync(path.join(target, name))) {             // back up what's here first; stop if it can't be read
      const [safe] = await runJobs(path.resolve(root), [{ name: r.name, source: 'emu', saves: [{ path: target, kind: K.kind, only: [name] }] }], 'before RomM', { files: 0, bytes: 0 }, () => {});
      if (safe.errors) return { ok: false, error: 'Nothing was changed: the save here could not be read for the safety copy. Close the emulator and try again.' };
      safety = safe.dir;
    }
    const tmp = path.join(target, name + '.savecube-tmp');
    await fsp.writeFile(tmp, data); await fsp.rename(tmp, path.join(target, name));
    const t = new Date(sv.updated); if (!isNaN(t)) await fsp.utimes(path.join(target, name), t, t).catch(() => {});
    return { ok: true, file: name, bytes: data.length, target, safety };
  } catch (e) { return { ok: false, error: e.message }; }
  finally { rommBusy = backupBusy = false; }
});

ipcMain.on('hidden-get', ev => {
  try { ev.returnValue = fs.existsSync(HIDDEN_FILE()) ? cleanHidden(JSON.parse(fs.readFileSync(HIDDEN_FILE(), 'utf8').replace(/^\uFEFF/, ''))) : null; }
  catch (e) { ev.returnValue = null; }
});
ipcMain.handle('hidden-set', (_e, list) => {
  try { const L = cleanHidden(list), f = HIDDEN_FILE(), t = f + '.tmp';
        fs.writeFileSync(t, JSON.stringify(L, null, 2), 'utf8'); fs.renameSync(t, f); return { ok: true, count: L.length }; }
  catch (e) { return { ok: false, error: String(e.message || e) }; }
});
ipcMain.handle('rescan-info', () => ({ data: DATA_DIR, page: PAGE }));
ipcMain.handle('rescan-cancel', () => {
  if (!rescanChild) return false;
  rescanChild.killedByUs = true;
  if (rescanChild.js) return true;                 // an in-process page build stops at its next step
  try { if (WIN) spawn('taskkill', ['/PID', String(rescanChild.pid), '/T', '/F'], { windowsHide: true }); else rescanChild.kill('SIGTERM'); } catch (e) {}
  return true;
});
// Handle a "SAVECUBE-ART <id> <icons/file>" line from scrape-art -Stream; the page redraws that box.
function artLine(l, live) {
  const m = /^SAVECUBE-ART ([a-z0-9_]+) (icons\/[^\\/\s]+)$/i.exec(l); if (!m) return false;
  imgCache.delete(path.join(DATA_DIR, m[2]));
  const uri = imgUri(path.join(DATA_DIR, m[2])); if (uri) live.art({ id: m[1], square: uri });
  return true;
}
ipcMain.handle('rescan-run', async ev => {
  if (backupBusy) return { ok: false, error: busyMsg() };
  const first = !fs.existsSync(path.join(DATA_DIR, 'library.json'));      // first run: no library yet, start empty
  backupBusy = true;
  const send = (phase, line) => { try { ev.sender.send('rescan-progress', { phase, line }); } catch (e) {} };
  const live = liveSender(ev.sender);
  const tmp = path.join(os.tmpdir(), 'savecube-rescan-' + Date.now());
  const save = async cur => {
    await fsp.mkdir(path.join(DATA_DIR, 'icons'), { recursive: true });
    const text = JSON.stringify(cur, null, 2);
    if (!first) await fsp.copyFile(path.join(DATA_DIR, 'library.json'), path.join(DATA_DIR, 'library.before-rescan.json')).catch(() => {});
    await fsp.writeFile(path.join(DATA_DIR, 'library.json'), text);
    await fsp.writeFile(path.join(DATA_DIR, 'library.js'), `window.SAVECUBE_LIBRARY = ${text};\n`);
  };
  const copyIcons = async games => { await fsp.mkdir(path.join(DATA_DIR, 'icons'), { recursive: true }); for (const g of games) for (const f of [g.icon, g.square]) if (relOk(f)) {
    const s = path.join(tmp, f), d = path.join(DATA_DIR, f);
    if (fs.existsSync(s) && !fs.existsSync(d)) await fsp.copyFile(s, d).catch(() => {}); } };
  try {
    const cur = first ? { scanned: null, games: [] } : await readJson(path.join(DATA_DIR, 'library.json'));
    const work = JSON.parse(JSON.stringify(cur)), curIds = new Set(cur.games.map(g => g.id)), streamed = [];
    // scan; each game is merged and shown as it arrives
    send('scan', 'Looking for games and saves…');
    let r = await runScan(tmp, l => {
      if (!l.startsWith('SAVECUBE-GAME ')) { send('scan', l); return; }
      const g = decodeLine(l); if (!g || !g.name) return;
      streamed.push(g);
      const st = mergeLibrary(work, { games: [g], scanned: cur.scanned });
      for (const t of st.touched) live.game(pageGame(t, st.added.includes(t) ? tmp : null));
    });
    live.flush();
    let scan = null;
    if (fs.existsSync(path.join(tmp, 'library.json'))) scan = await readJson(path.join(tmp, 'library.json')).catch(() => null);
    if (r.killed || !scan) {
      // stopped or failed part way: keep the games found so far (merging only adds and updates, so this is safe)
      if (!streamed.length) return { ok: false, cancelled: !!r.killed, error: r.killed ? 'Rescan stopped. Nothing changed.' : 'The scan failed. Nothing changed.', detail: r.tail.slice(-5) };
      send('merge', 'Keeping what was found…');
      const st = mergeLibrary(cur, { games: streamed, scanned: cur.scanned });
      try { devices.mergeDevices(DATA_DIR, cur); } catch (e) {}
      await copyIcons(st.added); await save(cur);
      live.final(cur.games.map(g => pageGame(g, st.added.includes(g) ? DATA_DIR : null)), cur.scanned);
      artRebuildSoon(ev.sender);
      return { ok: false, kept: true, cancelled: !!r.killed, error: `${r.killed ? 'Stopped' : 'The scan failed'} part way: kept the ${streamed.length} game${streamed.length === 1 ? '' : 's'} it got to.` };
    }
    // authoritative merge of the whole scan
    send('merge', 'Merging…');
    if (!Array.isArray(scan.games) || !scan.games.length) return { ok: false, error: 'The scan found no games. Nothing changed.' };
    const stats = mergeLibrary(cur, scan);
    try { devices.mergeDevices(DATA_DIR, cur); } catch (e) {}      // re-fold devices\*.json
    await copyIcons(stats.added); await save(cur);
    live.final(cur.games.map(g => pageGame(g, stats.added.includes(g) && !curIds.has(g.id) ? DATA_DIR : null)), cur.scanned);
    // box art for newly added games (only when sgdb.key exists; never fatal); boxes redraw as art arrives
    const newIds = [...new Set(stats.added.map(g => g.id).filter(id => /^[a-z0-9_]+$/.test(id)))];
    let artNote = '';
    if (newIds.length && fs.existsSync(KEY_FILE()) && !process.env.SAVECUBE_NOART) {
      send('art', `Fetching box art for ${newIds.length} new game${newIds.length > 1 ? 's' : ''}…`);
      const env = { SAVECUBE_SGDB_KEY: fs.readFileSync(KEY_FILE(), 'ascii').trim() };
      r = await runArt({ ids: newIds }, l => { if (!artLine(l, live)) send('art', l); }, env);
      live.flush();
      if (r.killed) artNote = ' · box art stopped part way';
    }
    // rebuild the page file for the next launch, in the background
    artRebuildSoon(ev.sender);
    const withSaves = cur.games.filter(g => (g.saves || []).length).length;
    return { ok: true, first, games: cur.games.length, withSaves, changed: stats.changed, added: stats.added.map(g => g.name), note: artNote };
  } catch (e) {
    return { ok: false, error: 'Rescan failed: ' + (e.message || e) };
  } finally {
    backupBusy = false; rescanChild = null;
    fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
});

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.whenReady().then(create);
app.on('window-all-closed', () => app.quit());
