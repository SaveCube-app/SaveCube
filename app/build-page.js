// Builds the single self-contained page: the viewer with the library, its art (as data: URIs), three.js,
// the music and the cursor sounds inlined. Same result as build-inline.ps1, for systems without PowerShell.
// `imgUri(file)` shrinks one image and returns a data: URI (or null); main.js supplies it.
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const pause = () => new Promise(r => setImmediate(r));
const inlineJs = s => s.replace(/<\/script/gi, '<\\/script');
async function buildPage({ root, data, out, imgUri, keyFile, onLine, cancelled }) {
  const say = onLine || (() => {});
  const viewer = path.join(root, 'savecube-mockup.html');
  const lib = JSON.parse((await fsp.readFile(path.join(data, 'library.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const relOk = r => typeof r === 'string' && /^icons\/[^\\/]+$/.test(r);
  let done = 0, failed = 0, sq = 0, n = 0;
  for (const g of lib.games) {
    if (cancelled && cancelled()) return { ok: false, cancelled: true };
    if (g.icon) { const uri = relOk(g.icon) ? imgUri(path.join(data, g.icon)) : null; g.icon = uri; if (uri) done++; else failed++; }
    if (g.square) { const uri = relOk(g.square) ? imgUri(path.join(data, g.square)) : null; g.square = uri; if (uri) sq++; }
    if (++n % 8 === 0) await pause();                     // keep the window responsive
  }
  let html = await fsp.readFile(viewer, 'utf8');
  const swap = (tag, text) => { if (!html.includes(tag)) return false; html = html.split(tag).join(text); return true; };
  const libTag = '<script src="data/library.js" onerror="window.SAVECUBE_LIBRARY=null"></script>';
  if (!html.includes(libTag)) throw new Error('the viewer has no library tag');
  html = html.split(libTag).join('\u0000LIB\u0000');   // placeholder; the payload goes in last (it is large)
  const musicTag = `<script src="data/music.js" onerror="window.SAVECUBE_MUSIC='music.ogg'"></script>`;
  const music = path.join(root, 'music.ogg');
  if (fs.existsSync(music)) swap(musicTag, `<script>window.SAVECUBE_MUSIC='data:audio/ogg;base64,${(await fsp.readFile(music)).toString('base64')}';</script>`);
  else swap(musicTag, '<script>window.SAVECUBE_MUSIC=null;</script>');
  const three = path.join(root, 'three.min.js');
  if (fs.existsSync(three)) swap('<script src="three.min.js"></script>', `<script>${inlineJs(await fsp.readFile(three, 'utf8'))}</script>`);
  const sfx = path.join(root, 'sfx'), shots = path.join(sfx, 'savecube_shots.js');
  if (fs.existsSync(shots) && html.includes('<script src="sfx/savecube_shots.js"></script>')) {
    swap('<script src="sfx/savecube_shots.js"></script>', `<script>${inlineJs(await fsp.readFile(shots, 'utf8'))}</script>`);
    const parts = [];
    for (const f of (await fsp.readdir(sfx)).filter(f => /\.ogg$/i.test(f)).sort())
      parts.push(`'${f.replace(/\.ogg$/i, '')}':'data:audio/ogg;base64,${(await fsp.readFile(path.join(sfx, f))).toString('base64')}'`);
    swap(`<script>window.SAVECUBE_SFX='sfx/';</script>`, `<script>window.SAVECUBE_SFX={${parts.join(',')}};</script>`);
  }
  // whether a SteamGridDB key is saved (never the key itself) and where things are
  const env = { sgdbKey: !!(keyFile && fs.existsSync(keyFile)), root, data, out };
  swap('<script>window.SAVECUBE_ENV=null;</script>', `<script>window.SAVECUBE_ENV=${JSON.stringify(env).replace(/</g, '\\u003c')};</script>`);
  const payload = JSON.stringify(lib).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  html = html.split('\u0000LIB\u0000').join(`<script>window.SAVECUBE_LIBRARY = ${payload};</script>`);
  await fsp.writeFile(out, html, 'utf8');
  say(`icons inlined ${done} (skipped ${failed}), square art ${sq}`);
  return { ok: true, icons: done, square: sq };
}
module.exports = { buildPage };
