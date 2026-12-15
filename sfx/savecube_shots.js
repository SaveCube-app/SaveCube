/* SaveCube cursor sounds: the player for the one-shot OGGs in shots/.

     const shots = SaveCubeShots.create(audioContext, destinationNode, { style: 'wood', volume: 0.2 });
     await shots.load(name => 'shots/' + name + '.ogg');      // or data: URIs; or shots.add(name, audioBuffer)
     shots.move({ dx, dy, index, cols });   // one cursor step, after the selection changes (index = new selection)
     shots.edge();                          // tried to move past the first / last file
     shots.style = 'glass';                 // then load() again for that style's files

   Long runs of moves stay pleasant:
   - at most one sound every 40 ms;
   - the faster the moves, the softer, and from about 7 a second it plays the *_fast files;
   - each play varies slightly in pitch and level and pans a little by column.
   The default volume of 0.2 sits a little under the menu music when that plays at 0.32.
   Files per style: <style>_down / _up / _side, each with a _fast twin, and edge (shared). The steps style
   uses steps_0 .. steps_9 (+ _fast): a pentatonic note picked from the cursor's place (see noteFor). */
(function (root) {
  'use strict';
  const STYLES = ['wood', 'bubble', 'droplet', 'glass', 'felt', 'whisper', 'chip', 'steps'];
  const NAMES = {
    wood: 'Wood tap (soft marimba)', bubble: 'Bubble (rising pop)', droplet: 'Droplet (water plink)',
    glass: 'Glass (tiny bell)', felt: 'Felt (muted low tok)', whisper: 'Whisper (paper flick)',
    chip: 'Chip (soft square)', steps: 'Steps (pentatonic music box)'
  };
  const MIN_GAP = 0.04, DUCK = 0.45, FAST_AT = 0.3;   // FAST_AT: speed (0..1) from which the _fast files play

  function files(style) {
    const out = [];
    if (style === 'steps') for (let n = 0; n < 10; n++) out.push('steps_' + n, 'steps_' + n + '_fast');
    else for (const d of ['down', 'up', 'side']) out.push(style + '_' + d, style + '_' + d + '_fast');
    out.push('edge');
    return out;
  }
  // steps: right / up walk up the scale, left / down walk down; turns around every 9 notes
  function noteFor(row, col) { const z = (((col - row) % 18) + 18) % 18; return z <= 9 ? z : 18 - z; }

  function rng(seed) {
    let s = (seed >>> 0) || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  }

  function create(ctx, dest, opts) {
    opts = opts || {};
    dest = dest || ctx.destination;
    const rand = opts.seed ? rng(opts.seed) : Math.random;
    const bufs = {};
    let last = -1, rate = 0;
    const api = { style: opts.style || 'wood', volume: opts.volume == null ? 0.2 : opts.volume, buffers: bufs };

    api.add = (name, buffer) => { bufs[name] = buffer; };
    api.load = async function (urlFor, styles) {
      for (const st of (styles || [api.style])) for (const n of files(st)) {
        if (bufs[n]) continue;
        const r = await fetch(urlFor(n));
        bufs[n] = await ctx.decodeAudioData(await r.arrayBuffer());
      }
    };

    function fire(name, t, gain, pitch, pan) {
      const b = bufs[name]; if (!b) return false;
      const s = ctx.createBufferSource(); s.buffer = b;
      s.playbackRate.setValueAtTime(pitch, 0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, 0); g.gain.setValueAtTime(gain, t);     // silent before its start (no stray sample)
      s.connect(g);
      let n = g;
      if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.setValueAtTime(pan, 0); g.connect(p); n = p; }
      n.connect(dest);
      s.start(t);
      return true;
    }
    function place(o) {
      const cols = Math.max(1, o.cols || 1), index = o.index || 0;
      return { cols, row: o.row != null ? o.row : Math.floor(index / cols), col: o.col != null ? o.col : index % cols };
    }

    // o.at: a start time on the audio clock (for renders); default now
    api.move = function (o) {
      o = o || {};
      const t = o.at != null ? o.at : ctx.currentTime;
      const dt = last < 0 ? 9 : t - last;
      if (dt < MIN_GAP) return false;
      rate = dt > 0.6 ? 0 : rate * 0.4 + (1 / dt) * 0.6;
      last = t;
      const k = Math.max(0, Math.min(1, (rate - 4) / 10));
      const { cols, row, col } = place(o);
      const dir = o.dy < 0 ? 'up' : o.dy > 0 ? 'down' : 'side';
      const fast = k >= FAST_AT ? '_fast' : '';
      const name = api.style === 'steps' ? 'steps_' + noteFor(row, col) + fast : api.style + '_' + dir + fast;
      const pitch = Math.pow(2, (rand() * 2 - 1) * 10 / 1200);
      const gain = api.volume * (1 - DUCK * k) * (1 + (rand() * 2 - 1) * 0.08);
      const pan = cols > 1 ? ((col / (cols - 1)) * 2 - 1) * 0.3 : 0;
      return fire(name, t, gain, pitch, pan);
    };
    api.edge = function (o) {
      o = o || {};
      const t = o.at != null ? o.at : ctx.currentTime;
      if (last >= 0 && t - last < MIN_GAP) return false;
      last = t; rate = 0;
      return fire('edge', t, api.volume, 1, 0);
    };
    api.reset = () => { last = -1; rate = 0; };
    return api;
  }

  root.SaveCubeShots = { create, files, noteFor, STYLES, NAMES, MIN_GAP, DUCK, FAST_AT };
})(typeof window !== 'undefined' ? window : this);
