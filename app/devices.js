/* Imports saves scanned on other devices (e.g. a Steam Deck) into library.json.
   Each device's scan lives in <DATA_DIR>\devices\<device>.json; its entries are replaced wholesale on every import.
   Paths in those entries belong to the device, so they are view-only and never acted on.
   CLI: node app\devices.js <DATA_DIR> [scan.json]   (a scan.json given is copied in first) */
const fs = require('fs'), path = require('path');
const DEVICE_NAMES = { deck: 'Steam Deck' };
const DEV_RX = /^[a-z][a-z0-9-]{0,23}$/;
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));

function checkScan(s) {
  if (!s || s.app !== 'SaveCube' || !Array.isArray(s.games)) return 'not a SaveCube device scan';
  if (!DEV_RX.test(String(s.device || ''))) return 'the scan has no usable device name';
  return '';
}
// Validate a scan file and copy it to <DATA_DIR>\devices\<device>.json.
function addScan(dataDir, file) {
  let s; try { s = readJson(file); } catch (e) { return { ok: false, error: `Can't read ${file}: ${e.message}` }; }
  const why = checkScan(s); if (why) return { ok: false, error: why };
  const dir = path.join(dataDir, 'devices'); fs.mkdirSync(dir, { recursive: true });
  const to = path.join(dir, s.device + '.json'), tmp = to + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1)); fs.renameSync(tmp, to);
  return { ok: true, device: s.device, file: to };
}
const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : null;
// Sanitize one scanned game; reuses square art from this PC's entry for the same ROM.
function cleanGame(g, dev, local) {
  const tail = String(g.id || '').replace(/^emu_/, '').replace(/[^a-z0-9_]/g, '').slice(0, 56);
  if (!tail || typeof g.name !== 'string') return null;
  const saves = (Array.isArray(g.saves) ? g.saves : []).slice(0, 50).filter(s => s && typeof s.path === 'string').map(s => ({
    path: s.path.slice(0, 1000), kind: str(s.kind, 40) || 'save',
    only: Array.isArray(s.only) ? s.only.filter(n => typeof n === 'string').slice(0, 200).map(n => n.slice(0, 260)) : [],
    files: +s.files || 0, bytes: +s.bytes || 0, modified: str(s.modified, 19) }));
  const e = {
    id: `${dev}_${tail}`, name: g.name.slice(0, 200), source: dev, device: dev, deviceName: DEVICE_NAMES[dev] || dev,
    appid: null, installDir: null, exe: null,
    system: str(g.system, 24) || '', systemName: str(g.systemName, 40) || '', emulator: str(g.emulator, 40) || '',
    rom: str(g.rom, 1000), romFile: str(g.romFile, 260), icon: null, art: 'none', installBytes: +g.installBytes || 0,
    saves, saveBytes: saves.reduce((a, s) => a + s.bytes, 0), saveFiles: saves.reduce((a, s) => a + s.files, 0),
    modified: str(g.modified, 19) || '' };
  const twin = local.get('emu_' + tail);
  if (twin && twin.square) e.square = twin.square;
  return e;
}
// Fold every devices\*.json into the library `cur` in place; returns {device: stats}.
function mergeDevices(dataDir, cur) {
  const dir = path.join(dataDir, 'devices'), stats = {};
  let files = []; try { files = fs.readdirSync(dir).filter(f => /\.json$/i.test(f)); } catch (e) { return stats; }
  const local = new Map(cur.games.filter(g => g.source === 'emu').map(g => [g.id, g]));
  for (const f of files) {
    let s; try { s = readJson(path.join(dir, f)); } catch (e) { continue; }
    if (checkScan(s)) continue;
    const dev = s.device;
    if (['emu', 'steam', 'epic', 'gog', 'xbox', 'ea', 'ubi', 'standalone', 'manual', 'cloud', 'all'].includes(dev)) continue;
    const old = new Map(cur.games.filter(g => g.source === dev).map(g => [g.id, g]));
    cur.games = cur.games.filter(g => g.source !== dev);
    const seen = new Set();
    for (const g of s.games.slice(0, 20000)) {
      const e = cleanGame(g, dev, local); if (!e || seen.has(e.id)) continue;
      seen.add(e.id);
      const o = old.get(e.id); if (o && o.square && !e.square) e.square = o.square;   // keep art fetched earlier
      cur.games.push(e);
    }
    stats[dev] = { entries: seen.size, scanned: s.scanned || '' };
  }
  return stats;
}
function importDevices(dataDir) {
  const lib = path.join(dataDir, 'library.json'), cur = readJson(lib);
  const stats = mergeDevices(dataDir, cur), text = JSON.stringify(cur, null, 2);
  fs.writeFileSync(lib, text); fs.writeFileSync(path.join(dataDir, 'library.js'), `window.SAVECUBE_LIBRARY = ${text};\n`);
  return stats;
}
module.exports = { addScan, mergeDevices, importDevices, DEVICE_NAMES };

if (require.main === module) {
  const [dataDir, scan] = process.argv.slice(2);
  if (!dataDir) { console.log('usage: node devices.js <DATA_DIR> [scan.json]'); process.exit(2); }
  if (scan) { const r = addScan(dataDir, scan); if (!r.ok) { console.error(r.error); process.exit(1); } console.log('added', r.file); }
  const st = importDevices(dataDir);
  for (const [d, x] of Object.entries(st)) console.log(`${d}: ${x.entries} entries (scanned ${x.scanned})`);
  const ids = JSON.parse(fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8')).games
    .filter(g => g.device && !g.square).map(g => g.id);
  if (ids.length) console.log('no art yet: ' + ids.join(','));
}
