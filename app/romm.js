// RomM client: a self-hosted ROM library that keeps saves per ROM (https://github.com/rommapp/romm).
// Only main.js uses this. The server address, user name and token stay in the main process; the page never sees the token.
// Sign-in: RomM 5.4+ pairs by approval in RomM's own page (no password here); older servers take the password, which
// is traded for a long-lived client token where the server has them (4.8+), else keeps a refresh token.
// The password itself is never stored.
const fs = require('fs');
const path = require('path');

const SCOPES = ['roms.read', 'platforms.read', 'assets.read', 'assets.write'];
const UA = 'SaveCube/1.0 (save manager)';
// Emulation folder names (ES-DE / EmuDeck) whose RomM platform slug differs; equal names need no entry.
const ALIAS = { megadrive: ['genesis'], genesis: ['genesis'], sfc: ['sfam', 'snes'], n3ds: ['3ds'], gc: ['ngc'], mastersystem: ['sms'],
  sega32x: ['sega32'], dreamcast: ['dc'], atarilynx: ['lynx'], neogeo: ['neogeoaes', 'neogeomvs'], ngp: ['neo-geo-pocket'],
  ngpc: ['neo-geo-pocket-color'], wonderswancolor: ['wonderswan-color'], pcengine: ['tg16'], tg16: ['tg16'], psx: ['psx', 'ps'],
  megacd: ['segacd'], famicom: ['famicom', 'nes'], mame: ['mame', 'arcade'], fbneo: ['fbneo', 'arcade'] };
const SAVE_EXT = /\.(srm|sav|rtc)$/i;
const STATE_EXT = /\.state(\d+|\.auto)?$/i;   // RetroArch: <rom>.state, .state1..9, .state.auto

function makeClient(file, crypt) {
  let cfg = load();
  let access = null, accessUntil = 0;           // short-lived token when the server has no client tokens
  const cache = new Map();                       // platform id -> {t, roms}

  function load() {
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (c && c.secret) c.token = crypt.dec(c.secret);
      return c && typeof c.url === 'string' ? c : {};
    } catch (e) { return {}; }
  }
  function save() {
    const out = { url: cfg.url, user: cfg.user, mode: cfg.mode, version: cfg.version, device: cfg.device };
    if (cfg.token) out.secret = crypt.enc(cfg.token);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 1));
  }
  const state = () => ({ url: cfg.url || '', user: cfg.user || '', signedIn: !!(cfg.url && cfg.token) });

  async function call(base, p, opt = {}) {
    let res;
    try { res = await fetch(base + p, { ...opt, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opt.headers || {}) }, signal: AbortSignal.timeout(opt.timeout || 30000) }); }
    catch (e) { const err = new Error(e.name === 'TimeoutError' ? 'The server did not answer in time.' : `Can't reach the server (${e.cause && e.cause.code || e.message}).`); err.net = true; throw err; }
    return res;
  }
  const detail = async res => { try { const j = await res.json(); return typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail || j).slice(0, 200); } catch (e) { return res.statusText; } };

  async function tokenGrant(base, form) {
    const res = await call(base, '/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
    if (!res.ok) { const e = new Error(await detail(res)); e.status = res.status; throw e; }
    return res.json();
  }

  async function login(url, user, pass) {
    url = String(url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/i.test(url)) return { ok: false, error: 'The server address starts with http:// or https://' };
    let version = '';
    try {
      const hb = await call(url, '/api/heartbeat', { timeout: 15000 });
      if (!hb.ok) return { ok: false, error: `That address answered ${hb.status}; is it a RomM server?` };
      const j = await hb.json().catch(() => null);
      if (!j || !j.SYSTEM) return { ok: false, error: "That address doesn't look like a RomM server." };
      version = String(j.SYSTEM.VERSION || '');
    } catch (e) { return { ok: false, error: e.message }; }
    // Ask for me.write too so a client token can be made; a user without it signs in with the plain scopes.
    let t;
    try { t = await tokenGrant(url, { grant_type: 'password', username: user, password: pass, scope: [...SCOPES, 'me.write'].join(' ') }); }
    catch (e) {
      if (e.status === 401 || e.status === 400 && /password|credential|not valid/i.test(e.message)) return { ok: false, error: 'Wrong user name or password.' };
      if (e.status !== 403) return { ok: false, error: e.message };
      try { t = await tokenGrant(url, { grant_type: 'password', username: user, password: pass, scope: SCOPES.join(' ') }); }
      catch (e2) { return { ok: false, error: e2.status === 403 ? "This RomM user isn't allowed to read and write saves." : e2.message }; }
    }
    // Long-lived client token (4.8+); older servers: keep the refresh token.
    let mode = 'refresh', token = t.refresh_token;
    try {
      const res = await call(url, '/api/client-tokens', { method: 'POST', headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'SaveCube', scopes: SCOPES, expires_in: 'never' }) });
      if (res.ok) { const j = await res.json(); if (j.raw_token) { mode = 'client'; token = j.raw_token; } }
    } catch (e) {}
    cfg = { url, user: String(user), mode, version, token };
    access = mode === 'refresh' ? t.access_token : null; accessUntil = Date.now() + (t.expires || 1800) * 900;
    cache.clear(); save();
    return { ok: true, version, mode };
  }

  // Pairing (RomM 5.4+): the server gives a short code; the user approves it in RomM's web page; we poll for the token.
  let pair = null;
  const verNum = v => { const m = String(v || '').match(/^(\d+)\.(\d+)/); return m ? +m[1] * 1000 + +m[2] : 0; };
  async function pairStart(url, info) {
    url = String(url || '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/i.test(url)) return { ok: false, error: 'The server address starts with http:// or https://' };
    let version = '';
    try {
      const hb = await call(url, '/api/heartbeat', { timeout: 15000 });
      const j = hb.ok ? await hb.json().catch(() => null) : null;
      if (!j || !j.SYSTEM) return { ok: false, error: "That address doesn't look like a RomM server." };
      version = String(j.SYSTEM.VERSION || '');
    } catch (e) { return { ok: false, error: e.message }; }
    if (verNum(version) && verNum(version) < 5004) return { ok: false, old: true, version, error: `RomM ${version} can't approve apps yet (5.4 can). Sign in with your password instead.` };
    if (!cfg.device) { cfg.device = require('crypto').randomUUID(); }
    let res;
    try { res = await call(url, '/api/auth/device/init', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_device_identifier: cfg.device, name: info.name, client: 'savecube', platform: info.platform, client_version: info.version, requested_scopes: SCOPES }) }); }
    catch (e) { return { ok: false, error: e.message }; }
    if (res.status === 404 || res.status === 405) return { ok: false, old: true, version, error: "This RomM can't approve apps yet. Sign in with your password instead." };
    if (res.status === 429) return { ok: false, error: 'RomM says too many tries; wait a minute.' };
    if (!res.ok) return { ok: false, error: `RomM answered ${res.status}: ${await detail(res)}` };
    const j = await res.json();
    pair = { url, version, code: j.device_code, until: Date.now() + (j.expires_in || 600) * 1000, every: Math.max(2, j.interval || 5) * 1000, stop: false };
    return { ok: true, version, userCode: j.user_code, link: url + (j.verification_path_complete || '/pair/device?user_code=' + encodeURIComponent(j.user_code)), expiresIn: j.expires_in || 600 };
  }
  async function pairWait() {
    const p = pair; if (!p) return { ok: false, error: 'No sign-in is waiting.' };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    while (!p.stop && Date.now() < p.until) {
      await sleep(p.every);
      if (p.stop) break;
      let res;
      try { res = await call(p.url, '/api/auth/device/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_code: p.code }) }); }
      catch (e) { continue; }                      // a dropped request: try again on the next tick
      if (res.ok) {
        const j = await res.json();
        if (!j.access_token) return { ok: false, error: 'RomM approved, but sent no token.' };
        cfg = { url: p.url, user: '', mode: 'client', version: p.version, device: cfg.device, token: j.access_token };
        access = null; cache.clear(); save(); pair = null;
        return { ok: true, version: p.version };
      }
      const d = await detail(res);
      if (d === 'slow_down') { p.every += 5000; continue; }
      if (d === 'authorization_pending' || res.status === 429) continue;
      pair = null;
      if (d === 'access_denied') return { ok: false, error: 'The sign-in was turned down in RomM.' };
      return { ok: false, error: 'The code ran out. Start the sign-in again.' };
    }
    if (pair === p) pair = null;
    return { ok: false, error: p.stop ? 'Cancelled.' : 'The code ran out. Start the sign-in again.', cancelled: p.stop };
  }
  function pairCancel() { if (pair) pair.stop = true; }
  const pairLink = () => pair ? pair.url : '';

  function forget() {
    cfg = { url: cfg.url, user: cfg.user, device: cfg.device }; access = null; cache.clear();
    try { save(); } catch (e) {}
  }

  async function auth(force) {
    if (!cfg.token) throw new Error('Not signed in to RomM.');
    if (cfg.mode === 'client') return cfg.token;
    if (access && !force && Date.now() < accessUntil) return access;
    let t;
    try { t = await tokenGrant(cfg.url, { grant_type: 'refresh_token', refresh_token: cfg.token }); }
    catch (e) { if (e.net) throw e; forget(); throw new Error('The RomM sign-in ran out. Sign in again in Options.'); }
    access = t.access_token; accessUntil = Date.now() + (t.expires || 1800) * 900;
    if (t.refresh_token) { cfg.token = t.refresh_token; save(); }
    return access;
  }
  async function api(p, opt = {}) {
    for (let k = 0; k < 2; k++) {
      const res = await call(cfg.url, p, { ...opt, headers: { ...(opt.headers || {}), Authorization: 'Bearer ' + await auth(k > 0) } });
      if (res.status === 401 && k === 0 && cfg.mode !== 'client') continue;
      if (res.status === 401) { forget(); throw new Error('RomM no longer accepts the sign-in. Sign in again in Options.'); }
      if (res.status === 403) throw new Error("RomM says this user isn't allowed to do that.");
      if (!res.ok) throw new Error(`RomM answered ${res.status}: ${await detail(res)}`);
      return res;
    }
  }
  const json = async (p, opt) => (await api(p, opt)).json();

  async function platformRoms(pid) {
    const c = cache.get(pid); if (c && Date.now() - c.t < 5 * 60e3) return c.roms;
    const roms = [];
    for (let off = 0; off < 20000; off += 1000) {
      const j = await json(`/api/roms?platform_id=${pid}&platform_ids=${pid}&limit=1000&offset=${off}&with_provider_metadata=false`);
      const items = Array.isArray(j) ? j : j.items || [];
      roms.push(...items);
      if (items.length < 1000 || Array.isArray(j)) break;
    }
    cache.set(pid, { t: Date.now(), roms });
    return roms;
  }

  // An emulator game here -> its ROM on the server. Platform by folder name (or its alias), ROM by file name, else by title.
  async function findRom(req) {
    const sys = String(req.system || '').toLowerCase(), stem = String(req.romFile || '');
    if (!sys || !stem) return { rom: null, platform: '' };
    const want = new Set([sys, ...(ALIAS[sys] || [])]);
    const plats = (await json('/api/platforms')).filter(p => want.has(String(p.fs_slug || '').toLowerCase()) || want.has(String(p.slug || '').toLowerCase()));
    if (!plats.length) return { rom: null, platform: '', noPlatform: sys };
    const low = stem.toLowerCase(), base = path.basename(String(req.rom || '').replace(/\\/g, '/')).toLowerCase();
    const norm = s => String(s || '').replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]/gi, '').toLowerCase();
    const tries = [r => String(r.fs_name || '').toLowerCase() === base, r => String(r.fs_name_no_ext || '').toLowerCase() === low,
                   r => norm(r.fs_name_no_tags || r.fs_name_no_ext) === norm(stem), r => norm(r.name) === norm(stem)];
    for (const test of tries) for (const p of plats) {
      const r = (await platformRoms(p.id)).find(test);
      if (r) return { rom: { id: r.id, name: r.name || r.fs_name_no_ext || stem, platform: p.display_name || p.custom_name || p.name || p.slug }, platform: p.name || p.slug };
    }
    return { rom: null, platform: plats.map(p => p.display_name || p.name || p.slug).join(', ') };
  }

  const saves = async romId => (await json(`/api/saves?rom_id=${+romId}`)).filter(s => s && +s.rom_id === +romId)
    .map(s => ({ id: s.id, file: s.file_name, bytes: s.file_size_bytes || 0, updated: s.updated_at || s.created_at, emulator: s.emulator || '', download: s.download_path || '', hash: s.content_hash || '' }));

  const states = async romId => (await json(`/api/states?rom_id=${+romId}`)).filter(s => s && +s.rom_id === +romId)
    .map(s => ({ id: s.id, file: s.file_name, bytes: s.file_size_bytes || 0, updated: s.updated_at || s.created_at, emulator: s.emulator || '', download: s.download_path || '', state: true }));
  // kind 'state' goes to /api/states (field stateFile), anything else to /api/saves (field saveFile)
  async function upload(romId, filePath, name, kind) {
    const st = kind === 'state', fd = new FormData();
    fd.append(st ? 'stateFile' : 'saveFile', new Blob([await fs.promises.readFile(filePath)]), name);
    return json(`/api/${st ? 'states' : 'saves'}?rom_id=${+romId}&emulator=retroarch`, { method: 'POST', body: fd, timeout: 120000 });
  }
  async function download(save) {
    const p = save.download && save.download.startsWith('/') ? save.download : `/api/${save.state ? 'states' : 'saves'}/${+save.id}/content`;
    return Buffer.from(await (await api(p, { timeout: 120000 })).arrayBuffer());
  }

  return { state, login, forget, findRom, saves, states, upload, download, pairStart, pairWait, pairCancel, pairLink };
}

module.exports = { makeClient, SAVE_EXT, STATE_EXT };
