#!/usr/bin/env node
// SaveCube - square box art from SteamGridDB, for systems without PowerShell (Node 18+, no modules to install).
// Same rules and output as `scrape-art.ps1 -Square`.
//
//   SAVECUBE_SGDB_KEY=<key> node scrape-art.js --data DIR [--ids a,b] [--retry-misses] [--refresh] [--stream]
//
// Square art goes to icons/<id>_sq.jpg and the game's "square" field. Steam games are looked up by app id;
// others send their title to SteamGridDB. Games it has nothing for get squareMiss and are skipped next time.
// A block or rate-limit answer stops the run (SGDB-BLOCKED, exit 3) and is not a miss.
'use strict';
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const flag = n => args.includes('--' + n);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const DATA = path.resolve(opt('data', path.join(__dirname, 'data')));
const KEY = (process.env.SAVECUBE_SGDB_KEY || '').trim();
const API = process.env.SAVECUBE_SGDB_API || 'https://www.steamgriddb.com/api/v2';   // override the API base URL
const UA = 'SaveCube/0.1 (local library tool)';                                       // generic: no user or machine identity
const DELAY = +opt('delay', 250);
const sleep = ms => new Promise(r => setTimeout(r, ms));

let state = 'ok';          // ok | empty | notfound | blocked | error, for the last call
async function sgdb(p) {
  state = 'error';
  let res;
  try { res = await fetch(`${API}/${p}`, { headers: { Authorization: 'Bearer ' + KEY, 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }); }
  catch (e) { return null; }                               // network trouble: not a miss, not a block
  if (res.status === 401 || res.status === 403) { const e = new Error(`SteamGridDB refused the key (${res.status}).`); e.key = true; throw e; }
  if (res.status === 429 || res.status === 503) { state = 'blocked'; return null; }
  if (res.status === 404) { state = 'notfound'; return null; }
  if (!res.ok) return null;
  if (!/json/i.test(res.headers.get('content-type') || '')) { state = 'blocked'; return null; }   // e.g. a text/html challenge page
  let j; try { j = await res.json(); } catch (e) { state = 'blocked'; return null; }
  if (!j || !j.success) { state = 'notfound'; return null; }
  if (!j.data || (Array.isArray(j.data) && !j.data.length)) { state = 'empty'; return null; }
  state = 'ok'; return j.data;
}
async function download(url, dest) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length <= 2048) return false;
    fs.writeFileSync(dest + '.tmp', buf); fs.renameSync(dest + '.tmp', dest); return true;
  } catch (e) { return false; }
}

async function main() {
  const libPath = path.join(DATA, 'library.json');
  if (!fs.existsSync(libPath)) throw new Error(`No library.json at ${libPath} - run a scan first.`);
  if (!KEY) throw new Error('Square art needs a SteamGridDB key in SAVECUBE_SGDB_KEY.');
  const lib = JSON.parse(fs.readFileSync(libPath, 'utf8').replace(/^\uFEFF/, ''));
  const save = () => { const t = JSON.stringify(lib, null, 2);
    fs.writeFileSync(libPath, t, 'utf8'); fs.writeFileSync(path.join(DATA, 'library.js'), `window.SAVECUBE_LIBRARY = ${t};`, 'utf8'); };
  fs.mkdirSync(path.join(DATA, 'icons'), { recursive: true });
  const refresh = flag('refresh'), retry = flag('retry-misses');
  let todo = lib.games.filter(g => !g.device && (refresh || !g.square));
  if (opt('ids')) { const want = new Set(opt('ids').split(',').map(s => s.trim()).filter(Boolean)); todo = todo.filter(g => want.has(g.id)); }
  let skipped = todo.filter(g => g.squareMiss).length;
  if (!(refresh || retry)) todo = todo.filter(g => !g.squareMiss); else skipped = 0;
  console.log(`${todo.length} of ${lib.games.length} games to look up for square art`);
  if (skipped) console.log(`  skipping ${skipped} that SteamGridDB had nothing for before`);
  let ok = 0, miss = 0, n = 0, blocked = false; const today = new Date().toISOString().slice(0, 10);
  for (const g of todo) {
    n++;
    const byApp = g.appid && /^\d+$/.test(String(g.appid)), how = byApp ? `steam app ${g.appid}` : 'title search';
    let gid = null, sure = false;                         // sure: SteamGridDB really answered, so a miss is recorded
    if (byApp) { const gm = await sgdb(`games/steam/${g.appid}`); if (gm) gid = gm.id; else if (state === 'notfound' || state === 'empty') sure = true; }
    else { const s = await sgdb('search/autocomplete/' + encodeURIComponent(g.name)); if (s) gid = s[0].id; else if (state === 'notfound' || state === 'empty') sure = true; }
    if (state === 'blocked') { blocked = true; break; }
    let got = false;
    if (gid) {
      // square, still, safe-for-work grids; best-voted first
      const grids = await sgdb(`grids/game/${gid}?dimensions=1024x1024,512x512&types=static&mimes=image/png,image/jpeg&nsfw=false&humor=false`);
      if (state === 'blocked') { blocked = true; break; }
      if (!grids && (state === 'notfound' || state === 'empty')) sure = true;
      for (const gr of (grids || []).slice(0, 3)) {
        const ext = /\.png($|\?)/.test(gr.url) ? 'png' : 'jpg', rel = `icons/${g.id}_sq.${ext}`;
        if (await download(gr.url, path.join(DATA, rel))) { g.square = rel; got = true; break; }
      }
    }
    if (got) { ok++; delete g.squareMiss; console.log(`  + ${g.name.padEnd(45)} ${how}`); if (flag('stream')) console.log(`SAVECUBE-ART ${g.id} ${g.square}`); }
    else { miss++; if (sure) g.squareMiss = today; console.log(`  - ${g.name.padEnd(45)} none${sure ? '' : ', not recorded'} (keeps the cover)`); }
    if ((ok + miss) % 25 === 0) save();                   // long runs keep what they have so far
    await sleep(DELAY);
  }
  save();
  if (blocked) {
    console.log(`\n  SGDB-BLOCKED: SteamGridDB stopped answering normally (rate limit or block page) after ${n - 1} lookups.`);
    console.log(`  Stopped. Square art for ${ok} kept; try again later.`);
    process.exitCode = 3; return;
  }
  console.log(`\n  square art for ${ok}, none for ${miss} (those keep their cover)`);
}
main().catch(e => { console.error(e.key ? `SteamGridDB refused the key. ${e.message}` : String(e.message || e)); process.exit(1); });
