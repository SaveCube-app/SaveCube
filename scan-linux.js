#!/usr/bin/env node
// SaveCube - scan for games and saves on Linux (Steam Deck included). Node 18+, no modules to install.
// The Linux counterpart of scan-games.ps1: same library.json shape, same stream lines.
//
//   node scan-linux.js --out DIR [--stream] [--no-manifest] [--update-manifest] [--manifest FILE] [--home DIR]
//
// Finds Steam games in every Steam library, games installed through Heroic (Epic, GOG), and emulator ROMs
// (through scan-emu.py). Saves come from the Ludusavi manifest first: Windows paths are looked up inside the
// game's Proton prefix, Linux paths in the real home folder. A Proton game the manifest does not know still gets
// the folders the game itself created in its prefix, because a prefix belongs to one game only.
// Read-only apart from the output folder and the manifest file beside this script.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const OUT = path.resolve(opt('out', path.join(__dirname, 'data')));
const STREAM = flag('stream');
const HOME = path.resolve(opt('home', os.homedir()));
const USER = process.env.USER || path.basename(HOME);
const say = s => { if (!STREAM) console.log(s); else console.log('  ' + s); };

// ---------- small helpers
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
const isLink = p => { try { return fs.lstatSync(p).isSymbolicLink(); } catch (e) { return false; } };
const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; } };
const real = p => { try { return fs.realpathSync(p); } catch (e) { return p; } };
const list = d => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return []; } };
const read = f => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch (e) { return ''; } };
const json = f => { try { return JSON.parse(read(f)); } catch (e) { return null; } };
const normalize = s => String(s).replace(/&/g, 'and').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
const iso = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
const uniq = a => [...new Set(a)];
const inside = (child, parent) => { const c = child.replace(/[\\/]+$/, '') + path.sep, p = parent.replace(/[\\/]+$/, '') + path.sep; return c.startsWith(p); };

// Files under a folder (links are not followed): count, bytes, newest change.
function folderStats(p) {
  let files = 0, bytes = 0, newest = 0, guard = 0;
  const walk = d => {
    for (const e of list(d)) {
      if (++guard > 200000) return;
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(f);
      else if (e.isFile()) { try { const s = fs.statSync(f); files++; bytes += s.size; if (s.mtimeMs > newest) newest = s.mtimeMs; } catch (err) {} }
    }
  };
  walk(p);
  return files ? { path: p, files, bytes, modified: iso(newest) } : null;
}

// ---------- Ludusavi manifest
// YAML with a fixed indentation shape (game at col 0, sections at 2, entries at 4, tags/when at 6, items at 8,
// continuations at 10), so a small line reader does the job.
function unq(s) {
  s = s.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    let b = '';
    for (let i = 1; i < s.length - 1; i++) {
      const c = s[i];
      if (c === '\\' && i + 1 < s.length - 1) { const n = s[++i]; b += n === 'n' ? '\n' : n === 't' ? '\t' : n; } else b += c;
    }
    return b;
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") return s.slice(1, -1).replace(/''/g, "'");
  return s;
}
function kv(t) {
  let k, v;
  if (t.length && (t[0] === '"' || t[0] === "'")) {
    const q = t[0]; let end = 1;
    while (end < t.length) {
      if (q === '"' && t[end] === '\\') { end += 2; continue; }
      if (t[end] === q) { if (q === "'" && t[end + 1] === "'") { end += 2; continue; } break; }
      end++;
    }
    end++;
    k = unq(t.slice(0, Math.min(end, t.length)));
    const rest = end < t.length ? t.slice(end) : '', c = rest.indexOf(':');
    v = c >= 0 ? rest.slice(c + 1).trim() : '';
  } else {
    const c = t.indexOf(': ');
    if (c < 0) { k = t.replace(/:+$/, ''); v = ''; } else { k = t.slice(0, c); v = t.slice(c + 2).trim(); }
  }
  if (v === '{}') v = '';
  return [k, unq(v)];
}
function parseManifest(text) {
  const games = []; let g = null, f = null, w = null, sec = '', sub = '', sub6 = '';
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.length || raw === '---' || raw[0] === '#') continue;
    let ind = 0; while (ind < raw.length && raw[ind] === ' ') ind++;
    const t = raw.slice(ind);
    if (ind === 0) { g = { name: kv(t)[0], alias: '', steamIds: [], gogIds: [], installDirs: [], files: [] }; games.push(g); sec = ''; f = null; continue; }
    if (!g) continue;
    if (ind === 2) { const [k, v] = kv(t); sec = k; sub = ''; f = null; if (k === 'alias') g.alias = v; continue; }
    if (ind === 4) {
      const [k, v] = kv(t); sub = k; sub6 = ''; w = null;
      if (sec === 'files') { f = { path: k, tags: [], when: [] }; g.files.push(f); }
      else if (sec === 'installDir') g.installDirs.push(k);
      else if (sec === 'steam' && k === 'id' && v !== '') g.steamIds.push(v);
      else if (sec === 'gog' && k === 'id' && v !== '') g.gogIds.push(v);
      continue;
    }
    if (ind === 6) {
      if (sec === 'files') { sub6 = kv(t)[0]; w = null; }
      else if (sec === 'id' && sub === 'steamExtra' && t.startsWith('- ')) g.steamIds.push(t.slice(2).trim());
      continue;
    }
    if (sec !== 'files' || !f) continue;
    if (ind === 8 && t.startsWith('- ')) {
      const item = t.slice(2);
      if (sub6 === 'tags') { f.tags.push(unq(item)); continue; }
      if (sub6 === 'when') { w = {}; f.when.push(w); const [k, v] = kv(item); if (k === 'os' || k === 'store') w[k] = v; }
      continue;
    }
    if (ind === 10 && sub6 === 'when' && w) { const [k, v] = kv(t); if (k === 'os' || k === 'store') w[k] = v; }
  }
  return games;
}
const man = { bySteam: new Map(), byGog: new Map(), byName: new Map(), byDir: new Map(), count: 0 };
async function loadManifest() {
  if (flag('no-manifest')) return;
  const mf = opt('manifest') || path.join(__dirname, 'ludusavi-manifest.yaml');
  if (flag('update-manifest') || !fs.existsSync(mf)) {
    say('downloading Ludusavi manifest...');
    try {
      const r = await fetch('https://raw.githubusercontent.com/mtkennerly/ludusavi-manifest/master/data/manifest.yaml');
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const body = Buffer.from(await r.arrayBuffer());
      fs.writeFileSync(mf + '.download', body); fs.renameSync(mf + '.download', mf);
    } catch (e) { say(`manifest download failed (${e.message}); using the cached copy if any`); try { fs.rmSync(mf + '.download', { force: true }); } catch (err) {} }
  }
  if (!fs.existsSync(mf)) return;
  const games = parseManifest(read(mf)), byName = new Map(games.map(m => [m.name, m]));
  for (const m of games) {
    const realOne = m.alias && byName.has(m.alias) ? byName.get(m.alias) : m, n = normalize(m.name);
    if (n.length >= 3 && !man.byName.has(n)) man.byName.set(n, realOne);
    if (m.alias) continue;
    for (const s of m.steamIds) if (!man.bySteam.has(s)) man.bySteam.set(s, m);
    for (const s of m.gogIds) if (!man.byGog.has(s)) man.byGog.set(s, m);
    for (const d of m.installDirs) { const dn = normalize(d); if (dn.length >= 4 && !man.byDir.has(dn)) man.byDir.set(dn, m); }
  }
  man.count = games.length; say(`manifest: ${games.length} titles`);
}
function findManifestGame(g) {
  if (g.source === 'steam' && g.appid && man.bySteam.has(String(g.appid))) return man.bySteam.get(String(g.appid));
  if (g.source === 'gog' && g.appid && man.byGog.has(String(g.appid))) return man.byGog.get(String(g.appid));
  const n = normalize(g.name);
  if (man.byName.has(n)) return man.byName.get(n);
  if (g.dir) { const dn = normalize(path.basename(g.dir)); if (man.byDir.has(dn)) return man.byDir.get(dn); }
  return null;
}

// Expand a path with * ? and ** segments into what exists. Names are matched without regard to case: a Proton
// prefix sits on a case-sensitive disk, but the game inside it (and the manifest) does not care about case.
function globRx(seg) { return new RegExp('^' + seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.').replace(/\[!/g, '[^') + '$', 'i'); }
function expandGlob(p) {
  const segs = p.split(/[\\/]+/).filter((s, i) => s || i === 0);
  let cur = [segs[0] === '' ? path.sep : segs[0] + path.sep];
  for (let i = 1; i < segs.length; i++) {
    const s = segs[i], last = i === segs.length - 1, next = [];
    for (const c of cur) {
      if (!isDir(c)) continue;
      if (s === '**') {
        next.push(c);
        const deep = (d, n) => { if (n > 3) return; for (const e of list(d)) if (e.isDirectory()) { const f = path.join(d, e.name); next.push(f); deep(f, n + 1); } };
        deep(c, 1);
      } else {
        const rx = globRx(s);
        for (const e of list(c)) {
          if (!rx.test(e.name)) continue;
          const f = path.join(c, e.name);
          if (last || e.isDirectory() || (e.isSymbolicLink() && isDir(f))) next.push(f);
        }
        if (next.length > 200) break;
      }
    }
    cur = uniq(next);
    if (!cur.length) return [];
  }
  return cur;
}

// Where a Windows path lands inside a Proton / Wine prefix, and where a Linux path lands in the home folder.
function winVars(pfx) {
  const u = path.join(pfx, 'drive_c', 'users', 'steamuser');
  return { '<home>': u, '<winAppData>': path.join(u, 'AppData', 'Roaming'), '<winLocalAppData>': path.join(u, 'AppData', 'Local'),
    '<winLocalAppDataLow>': path.join(u, 'AppData', 'LocalLow'), '<winDocuments>': path.join(u, 'Documents'),
    '<winPublic>': path.join(pfx, 'drive_c', 'users', 'Public'), '<winProgramData>': path.join(pfx, 'drive_c', 'ProgramData'),
    '<winDir>': path.join(pfx, 'drive_c', 'windows'), '<osUserName>': 'steamuser' };
}
function nixVars() {
  return { '<home>': HOME, '<xdgData>': process.env.XDG_DATA_HOME && !opt('home') ? process.env.XDG_DATA_HOME : path.join(HOME, '.local', 'share'),
    '<xdgConfig>': process.env.XDG_CONFIG_HOME && !opt('home') ? process.env.XDG_CONFIG_HOME : path.join(HOME, '.config'), '<osUserName>': USER };
}
// Broad folders that must never count as one game's save folder.
function generic(p, g, vars) {
  const x = p.replace(/[\\/]+$/, '').toLowerCase();
  const gen = [HOME, path.join(HOME, '.local'), path.join(HOME, '.local', 'share'), path.join(HOME, '.config'), path.join(HOME, 'Documents'),
    path.join(HOME, '.var'), path.join(HOME, '.var', 'app'), g.dir, g.lib, g.steamRoot, g.pfx, ...Object.values(vars || {}).filter(v => path.isAbsolute(v)),
    vars && vars['<winDocuments>'] ? path.join(vars['<winDocuments>'], 'My Games') : '', vars && vars['<home>'] ? path.join(vars['<home>'], 'Saved Games') : '',
    vars && vars['<home>'] ? path.join(vars['<home>'], 'AppData') : '', g.pfx ? path.join(g.pfx, 'drive_c') : ''];
  return gen.some(v => v && x === v.replace(/[\\/]+$/, '').toLowerCase());
}
// Existing save folders the manifest lists for this game, for one way of running it ('windows' in a prefix, 'linux' natively).
function manifestSaves(g, m, mode) {
  const store = { steam: 'steam', epic: 'epic', gog: 'gog' }[g.source] || '';
  const vars = mode === 'windows' ? winVars(g.pfx) : nixVars(), out = [];
  for (const f of m.files) {
    // Config-only entries are settings, but tags are sometimes wrong, so a path containing "save" always counts.
    if (f.tags.length && !f.tags.includes('save') && !/save/i.test(f.path)) continue;
    if (f.when.length && !f.when.some(w => (!w.os || w.os === mode) && (!w.store || !store || w.store === store))) continue;
    let p = f.path;
    if (mode === 'linux' && /<win[A-Za-z]+>/.test(p)) continue;
    if (mode === 'windows' && /<xdg/.test(p)) continue;
    if (/<base>/.test(p) && !g.dir) continue;
    let roots = [''];
    if (/<root>/.test(p)) { if (g.source !== 'steam') continue; roots = uniq([g.steamRoot, g.lib].filter(Boolean)); }
    for (const rt of roots) {
      let q = p.split('<root>').join(rt).split('<base>').join(g.dir || '');
      for (const [k, v] of Object.entries(vars)) q = q.split(k).join(v);
      q = q.split('<storeUserId>').join('*').split('<storeGameId>').join(String(g.appid || '')).split('<game>').join(g.dir ? path.basename(g.dir) : '');
      if (/<[a-zA-Z]+>/.test(q) || !path.isAbsolute(q)) continue;
      // We work in folders: "save/**/*.dat" becomes "save"; an entry naming files gives the folder holding the matches.
      let segs = q.split(/[\\/]+/);
      if (segs.length > 3 && segs[segs.length - 2] === '**') segs = segs.slice(0, -2);
      while (segs.length > 2 && segs[segs.length - 1] === '**') segs = segs.slice(0, -1);
      for (const hit of expandGlob(segs.join(path.sep))) {
        const fromFiles = !isDir(hit), dir = fromFiles ? path.dirname(hit) : hit;
        if (!dir || generic(dir, g, vars)) continue;
        // Never take a folder inside the install that merely holds a save file: it is usually game data,
        // and whole save folders get backed up, moved and deleted.
        if (fromFiles && g.dir && inside(dir, g.dir)) continue;
        out.push(dir.replace(/[\\/]+$/, ''));
      }
    }
  }
  return uniq(out);
}
// A Proton prefix belongs to one game, so whatever the game created in its user folders is that game's own data.
// These names come with every fresh prefix or hold caches and crash dumps, never saves.
const PFX_SKIP = /^(microsoft|temp|cache|caches|crashdumps|crashreportclient|d3dscache|nvidia|nvidia corporation|amd|intel|wine|wine_gecko|unrealengine|unrealengine_common|unity|unitycrashhandler|nwjs|dxvk|vkd3d|vkd3d-proton|gpucache|pipelinecaches|shadercache|crashpad|squirreltemp|cef|steam|packages|programs|publishers|connecteddevicesplatform|comms|history|temporary internet files|application data|start menu|desktop|downloads|music|pictures|videos|templates|favorites|links|contacts|searches|my music|my pictures|my videos)$/i;
function prefixFolders(g) {
  const v = winVars(g.pfx), out = [];
  const spots = [[v['<winAppData>'], 'roaming'], [v['<winLocalAppData>'], 'local'], [v['<winLocalAppDataLow>'], 'locallow'],
    [path.join(v['<winDocuments>'], 'My Games'), 'my-games'], [path.join(v['<home>'], 'Saved Games'), 'saved-games'], [v['<winDocuments>'], 'documents']];
  for (const [base, kind] of spots) {
    if (isLink(base)) continue;                                 // plain Wine links Documents to the real home folder
    for (const e of list(base)) {
      if (!e.isDirectory() || PFX_SKIP.test(e.name) || (kind === 'documents' && /^my games$/i.test(e.name))) continue;
      out.push({ p: path.join(base, e.name), kind });
    }
  }
  return out;
}

// ---------- Steam
function steamRoots() {
  const cand = [path.join(HOME, '.local', 'share', 'Steam'), path.join(HOME, '.steam', 'steam'), path.join(HOME, '.steam', 'root'),
    path.join(HOME, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam'), path.join(HOME, '.var', 'app', 'com.valvesoftware.Steam', 'data', 'Steam')];
  return uniq(cand.filter(c => isDir(path.join(c, 'steamapps'))).map(real));
}
function steamGames() {
  const games = [], seen = new Set();
  for (const root of steamRoots()) {
    const libs = [root];
    for (const m of read(path.join(root, 'steamapps', 'libraryfolders.vdf')).matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].replace(/\\\\/g, '\\'));
    const users = list(path.join(root, 'userdata')).filter(e => e.isDirectory() && /^\d+$/.test(e.name) && e.name !== '0').map(e => e.name);
    const allLibs = uniq(libs.filter(l => isDir(path.join(l, 'steamapps'))).map(real));
    for (const lib of allLibs) {
      const sa = path.join(lib, 'steamapps');
      for (const e of list(sa)) {
        if (!/^appmanifest_\d+\.acf$/.test(e.name)) continue;
        const t = read(path.join(sa, e.name)), get = k => { const m = t.match(new RegExp('"' + k + '"\\s+"([^"]*)"')); return m ? m[1] : ''; };
        const appid = get('appid'), name = get('name'), idir = get('installdir');
        if (!name || !appid || /^(Steamworks|Proton|Steam Linux|Steam Runtime)/i.test(name) || seen.has(appid)) continue;
        seen.add(appid);
        // the prefix can sit in a different library than the game; with a stale second one, the last one used wins
        const pfx = allLibs.map(l => path.join(l, 'steamapps', 'compatdata', appid, 'pfx')).filter(isDir)
          .map(d => [d, mtime(path.join(d, 'user.reg')) || mtime(d)]).sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || '';
        games.push({ source: 'steam', appid, name, dir: path.join(sa, 'common', idir), bytes: +get('SizeOnDisk') || 0, updated: +get('LastUpdated') || 0,
          lib, steamRoot: root, users, pfx, artCache: path.join(root, 'appcache', 'librarycache') });
      }
    }
  }
  return games;
}
// Steam's own cached library art for an app: [file, kind].
function steamArt(g) {
  const names = [['library_600x900.jpg', 'cover'], ['library_capsule.jpg', 'cover'], ['library_header.jpg', 'header'], ['header.jpg', 'header']];
  const flat = names.map(([n, k]) => [path.join(g.artCache, `${g.appid}_${n}`), k]);
  const dir = path.join(g.artCache, String(g.appid)), nested = [];
  for (const [n, k] of names) {
    nested.push([path.join(dir, n), k]);
    for (const e of list(dir)) if (e.isDirectory()) nested.push([path.join(dir, e.name, n), k]);   // newer clients keep each image in a hashed folder
  }
  for (const k of ['cover', 'header']) { const hit = [...nested, ...flat].find(([f, kind]) => kind === k && isFile(f)); if (hit) return hit; }
  return null;
}

// ---------- Heroic (Epic through Legendary, GOG): installs and the Wine prefix each game was given
function heroicGames() {
  const games = [];
  for (const cfg of [path.join(HOME, '.config', 'heroic'), path.join(HOME, '.var', 'app', 'com.heroicgameslauncher.hgl', 'config', 'heroic')]) {
    if (!isDir(cfg)) continue;
    const prefixOf = app => { const j = json(path.join(cfg, 'GamesConfig', app + '.json')), c = j && j[app]; const p = c && c.winePrefix;
      if (!p || !isDir(p)) return ''; return isDir(path.join(p, 'pfx', 'drive_c')) ? path.join(p, 'pfx') : isDir(path.join(p, 'drive_c')) ? p : ''; };
    const epic = json(path.join(cfg, 'legendaryConfig', 'legendary', 'installed.json')) || {};
    for (const [app, v] of Object.entries(epic)) {
      if (!v || !v.install_path || !isDir(v.install_path)) continue;
      games.push({ source: 'epic', appid: app, name: v.title || app, dir: v.install_path, bytes: +v.install_size || 0, updated: 0, lib: '', steamRoot: '', users: [], pfx: prefixOf(app) });
    }
    const titles = new Map();
    for (const f of ['gog_library.json', 'library.json']) {
      const lib = json(path.join(cfg, 'store_cache', f)) || json(path.join(cfg, 'gog_store', f));
      for (const x of (lib && (lib.games || lib.library)) || []) if (x && x.app_name) titles.set(String(x.app_name), x.title);
    }
    const gog = json(path.join(cfg, 'gog_store', 'installed.json'));
    for (const v of (gog && gog.installed) || []) {
      if (!v || !v.install_path || !isDir(v.install_path)) continue;
      const app = String(v.appName || '');
      games.push({ source: 'gog', appid: app, name: titles.get(app) || path.basename(v.install_path), dir: v.install_path, bytes: 0, updated: 0, lib: '', steamRoot: '', users: [], pfx: prefixOf(app) });
    }
  }
  return games;
}

// ---------- emulators: the standalone Python scan, run here for this device
function emuGames() {
  const script = path.join(__dirname, 'scan-emu.py'); if (!fs.existsSync(script)) return [];
  const tmp = path.join(os.tmpdir(), `savecube-emu-${process.pid}.json`);
  try {
    for (const py of ['python3', 'python']) {
      const r = spawnSync(py, [script, '--out', tmp, '--device', 'local'], { encoding: 'utf8', timeout: 180000, env: Object.assign({}, process.env, opt('home') ? { HOME } : {}) });
      if (r.error || r.status !== 0) continue;
      const j = json(tmp); return j && Array.isArray(j.games) ? j.games : [];
    }
  } finally { try { fs.rmSync(tmp, { force: true }); } catch (e) {} }
  return [];
}

// ---------- one library entry per game
function entryFor(g) {
  let id = `${g.source}_${normalize(g.name)}`.slice(0, 60);
  let icon = null, art = 'none';
  if (g.source === 'steam') {
    const a = steamArt(g);
    if (a) { try { const f = `icons/${id}${path.extname(a[0]) || '.jpg'}`; fs.copyFileSync(a[0], path.join(OUT, f)); icon = f; art = a[1]; } catch (e) {} }
  }
  const cands = [];
  for (const u of g.users || []) cands.push({ p: path.join(g.steamRoot, 'userdata', u, String(g.appid), 'remote'), kind: 'steam-cloud' });
  const m = findManifestGame(g);
  let fromManifest = 0;
  if (m) {
    const found = uniq([...(g.pfx ? manifestSaves(g, m, 'windows') : []), ...manifestSaves(g, m, 'linux')]);
    fromManifest = found.length;
    for (const p of found) cands.push({ p, kind: 'manifest' });
  }
  if (g.pfx && !fromManifest) cands.push(...prefixFolders(g));
  let saves = [], seen = new Set();
  for (const c of cands) {
    const k = real(c.p).toLowerCase(); if (seen.has(k) || !isDir(c.p)) continue; seen.add(k);
    const st = folderStats(c.p); if (st) saves.push(Object.assign(st, { kind: c.kind }));
  }
  // keep only the outer folder when one of this game's folders is inside another (files would count twice)
  if (saves.length > 1) saves = saves.filter(a => !saves.some(b => b !== a && inside(a.path, b.path) && a.path !== b.path));
  const modified = saves.length ? saves.map(s => s.modified).sort().pop() : g.updated > 0 ? iso(g.updated * 1000) : '';
  return { id, name: g.name, source: g.source, appid: g.appid || null, installDir: g.dir || null, exe: null,
    manifest: m ? m.name : null, proton: !!g.pfx, icon, art, installBytes: g.bytes || 0, saves,
    saveBytes: saves.reduce((a, s) => a + s.bytes, 0), saveFiles: saves.reduce((a, s) => a + s.files, 0), modified };
}

async function main() {
  fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
  await loadManifest();
  const emit = e => { if (STREAM) console.log('SAVECUBE-GAME ' + Buffer.from(JSON.stringify(e), 'utf8').toString('base64')); };
  const found = [...steamGames(), ...heroicGames()];
  say(`found ${found.length} installed games`);
  const entries = [];
  for (const g of found.sort((a, b) => a.name.localeCompare(b.name))) {
    let e; try { e = entryFor(g); } catch (err) { say(`skipped ${g.name}: ${err.message}`); continue; }
    entries.push(e); emit(e);
  }
  for (const e of emuGames()) { entries.push(e); emit(e); }
  const payload = { scanned: iso(Date.now()), machine: os.hostname(), os: 'linux', games: entries };
  const text = JSON.stringify(payload, null, 1);
  fs.writeFileSync(path.join(OUT, 'library.json'), text, 'utf8');
  fs.writeFileSync(path.join(OUT, 'library.js'), `window.SAVECUBE_LIBRARY = ${text};`, 'utf8');
  const withSaves = entries.filter(e => e.saves.length).length;
  console.log(`  ${entries.length} games, ${withSaves} with saves -> ${path.join(OUT, 'library.json')}`);
}
main().catch(e => { console.error(String(e && e.stack || e)); process.exit(1); });
