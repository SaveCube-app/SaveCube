#!/usr/bin/env python3
"""SaveCube emulator scan for another device (Python 3.6+, standard library only).
Finds ROMs (EmuDeck layout: <Emulation>/roms/<system>/<rom>) and RetroArch saves and
states matched by ROM file stem. Same rules as the emulator part of scan-games.ps1.
Read-only except for the one JSON file it is told to write.

  python3 scan-emu.py --out /path/to/scan.json [--device deck] [--root /some/Emulation] [--saves DIR] [--states DIR]

Output: {"app": "SaveCube", "format": 1, "device": ..., "machine": ..., "scanned": ..., "roots": [...], "games": [...]},
each game shaped like a library.json entry.
"""
import argparse, glob, json, os, re, socket, sys, time
from datetime import datetime

EMU_SYS = dict(nes='NES', famicom='Famicom', fds='Famicom Disk System', snes='SNES', sfc='Super Famicom', n64='Nintendo 64',
  gb='Game Boy', gbc='Game Boy Color', gba='Game Boy Advance', nds='Nintendo DS', n3ds='Nintendo 3DS', virtualboy='Virtual Boy',
  gc='GameCube', wii='Wii', wiiu='Wii U', switch='Switch', genesis='Genesis', megadrive='Mega Drive', mastersystem='Master System',
  gamegear='Game Gear', segacd='Sega CD', megacd='Mega CD', sega32x='32X', saturn='Saturn', dreamcast='Dreamcast',
  psx='PlayStation', ps2='PlayStation 2', ps3='PlayStation 3', psp='PSP', psvita='PS Vita', pcengine='PC Engine', tg16='TurboGrafx-16',
  atari2600='Atari 2600', atari7800='Atari 7800', atarilynx='Atari Lynx', neogeo='Neo Geo', ngp='Neo Geo Pocket', ngpc='Neo Geo Pocket Color',
  wonderswan='WonderSwan', wonderswancolor='WonderSwan Color', arcade='Arcade', mame='MAME', fbneo='FinalBurn Neo', xbox='Xbox', xbox360='Xbox 360')
EMU_CORE = {'mgba': ['gba', 'gb', 'gbc'], 'vba-m': ['gba', 'gb', 'gbc'], 'gpsp': ['gba'], 'gambatte': ['gb', 'gbc'], 'sameboy': ['gb', 'gbc'],
  'gearboy': ['gb', 'gbc'], 'mesen': ['nes', 'famicom', 'fds'], 'nestopia': ['nes', 'famicom', 'fds'], 'fceumm': ['nes', 'famicom', 'fds'],
  'quicknes': ['nes', 'famicom'], 'snes9x': ['snes', 'sfc'], 'bsnes': ['snes', 'sfc'], 'mesen-s': ['snes', 'sfc', 'gb', 'gbc'],
  'mupen64plus-next': ['n64'], 'parallel n64': ['n64'],
  'genesis plus gx': ['genesis', 'megadrive', 'mastersystem', 'gamegear', 'segacd', 'megacd'],
  'picodrive': ['genesis', 'megadrive', 'sega32x', 'segacd', 'megacd', 'mastersystem'], 'beetle psx hw': ['psx'], 'beetle psx': ['psx'],
  'swanstation': ['psx'], 'pcsx_rearmed': ['psx'], 'melonds': ['nds'], 'desmume': ['nds'], 'beetle pce fast': ['pcengine', 'tg16'],
  'beetle pce': ['pcengine', 'tg16'], 'beetle saturn': ['saturn'], 'flycast': ['dreamcast'], 'ppsspp': ['psp']}
ROM_SKIP = re.compile(r'^\.(txt|xml|cfg|ini|png|jpe?g|gif|webp|mp4|pdf|db|dat|nfo|srm|sav|state\d*|auto|bak|lnk|url|sh|exe|bat|cmd|ps1|dll|so|lua|conf|json|ya?ml|log|pat|ps|nvm|mec|erom|rom1|rom2|sub|ecm|keys|md|html?)$', re.I)
SKIP_SYS = set('bios emulators cloud remoteplay desktop epic kodi lutris steam ports windows'.split())   # folders of launchers, BIOS files and tools, not games
DISC_TRACK = re.compile(r'^\.(bin|img|raw)$', re.I)   # disc tracks; the .cue/.gdi/.ccd sheet is the game
SAVE_RX = re.compile(r'^(.+)\.(srm|sav|rtc)$', re.I)
STATE_RX = re.compile(r'^(.+)\.state(\d+|\.auto)?(\.png)?$', re.I)

def normalize(s): return re.sub(r'[^a-zA-Z0-9]', '', s.replace('&', 'and')).lower()
def title(stem):
    t = re.sub(r'\s*[\(\[][^\)\]]*[\)\]]', '', stem).strip()
    t = re.sub(r'^(.+?), (The|A|An)( - |$)', r'\2 \1\3', t)
    return t or stem
def empty(f):
    try:
        with open(f, 'rb') as h: b = h.read()
    except OSError: return False
    return not b or (b[0] in (0, 255) and b.count(b[0:1]) == len(b))
def iso(t): return datetime.fromtimestamp(t).strftime('%Y-%m-%dT%H:%M:%S')
def files_in(d):
    try: return sorted((e for e in os.scandir(d) if e.is_file(follow_symlinks=True)), key=lambda e: e.name)
    except OSError: return []
def dirs_in(d):
    try: return sorted((e for e in os.scandir(d) if e.is_dir(follow_symlinks=True)), key=lambda e: e.name)
    except OSError: return []

def find_roots(extra):
    home = os.path.expanduser('~')
    cand = list(extra or [])
    for sf in (os.path.join(home, 'emudeck', 'settings.sh'), os.path.join(os.environ.get('APPDATA', ''), 'EmuDeck', 'settings.ps1')):
        try:
            for line in open(sf, encoding='utf-8', errors='replace'):       # parse one setting; never run the file
                m = re.match(r'^\$?emulationPath\s*=\s*"?([^"\r\n]+)"?', line.strip())
                if m: cand.append(m.group(1).strip())
        except OSError: pass
    cand += [os.path.join(home, 'Emulation')] + glob.glob('/run/media/*/Emulation') + glob.glob('/run/media/*/*/Emulation')
    if os.name == 'nt': cand += [f'{d}:\\Emulation' for d in 'CDEFGHIJ']
    out = []
    for c in cand:
        if c and (os.path.isdir(os.path.join(c, 'roms')) or os.path.isdir(os.path.join(c, 'saves'))):
            r = os.path.realpath(c)
            if r not in out: out.append(r)
    return out

def retroarch_cfg_dirs():
    """Save and state folders set in RetroArch's own config (flatpak or native)."""
    home = os.path.expanduser('~'); out = {'saves': [], 'states': []}
    for cfg in (os.path.join(home, '.var/app/org.libretro.RetroArch/config/retroarch/retroarch.cfg'),
                os.path.join(home, '.config/retroarch/retroarch.cfg')):
        try: text = open(cfg, encoding='utf-8', errors='replace').read()
        except OSError: continue
        base = os.path.dirname(cfg)
        for key, part in (('savefile_directory', 'saves'), ('savestate_directory', 'states')):
            m = re.search(r'^\s*' + key + r'\s*=\s*"([^"]*)"', text, re.M)
            v = m.group(1) if m else ''
            if not v or v == 'default': v = os.path.join(base, part)
            elif v.startswith(':'): v = os.path.join(base, v[1:].lstrip('/\\'))
            v = os.path.expanduser(v)
            if os.path.isdir(v): out[part].append(os.path.realpath(v))
    return out

def scan(roots, extra_saves, extra_states):
    games, seen_dirs = [], set()
    by_stem = {}
    def add_dir(base, kind):
        base = os.path.realpath(base)
        if base in seen_dirs or not os.path.isdir(base): return
        seen_dirs.add(base)
        for d in [base] + [e.path for e in dirs_in(base)]:
            for f in files_in(d):
                n = f.name
                if kind == 'retroarch-save':
                    m = SAVE_RX.match(n)
                    if not m or (m.group(2).lower() != 'rtc' and empty(f.path)): continue
                else:
                    m = STATE_RX.match(n)
                    if not m: continue
                st = f.stat()
                by_stem.setdefault(m.group(1).lower(), {'stem': m.group(1), 'files': []})['files'].append(
                    dict(dir=d, name=n, kind=kind, bytes=st.st_size, mtime=st.st_mtime, sub=(d != base)))
    roms = []
    for root in roots:
        for sd in dirs_in(os.path.join(root, 'roms')):
            if sd.name.lower() in SKIP_SYS: continue
            fl = files_in(sd.path)
            sheets = any(os.path.splitext(f.name)[1].lower() in ('.cue', '.gdi', '.ccd') for f in fl)
            for f in fl:
                stem, ext = os.path.splitext(f.name)
                if ROM_SKIP.match(ext) or f.name.lower() in ('systeminfo.txt', 'metadata.txt'): continue
                if sheets and DISC_TRACK.match(ext): continue
                roms.append(dict(system=sd.name.lower(), stem=stem, path=f.path, bytes=f.stat().st_size, mtime=f.stat().st_mtime))
        add_dir(os.path.join(root, 'saves', 'retroarch', 'saves'), 'retroarch-save')
        add_dir(os.path.join(root, 'saves', 'retroarch', 'states'), 'retroarch-state')
    for d in extra_saves: add_dir(d, 'retroarch-save')
    for d in extra_states: add_dir(d, 'retroarch-state')

    rom_sys = {(r['system'], r['stem'].lower()) for r in roms}
    claimed, used = set(), set()
    def make(stem, system, rom):
        files = list(by_stem.get(stem.lower(), {}).get('files', []))
        if files: used.add(stem.lower())
        if system:
            def ok(x):
                leaf = os.path.basename(x['dir']).lower(); cs = EMU_CORE.get(leaf)
                if not x['sub'] or leaf == system: return True
                if cs: return next((s for s in cs if (s, stem.lower()) in rom_sys), None) == system
                return leaf not in EMU_SYS
            files = [x for x in files if ok(x)]
        keep = []
        for x in files:
            k = os.path.join(x['dir'], x['name']).lower()
            if k not in claimed: claimed.add(k); keep.append(x)
        groups = {}
        for x in keep: groups.setdefault((x['dir'], x['kind']), []).append(x)
        saves = [dict(path=d, kind=k, only=sorted(x['name'] for x in fs), files=len(fs), bytes=sum(x['bytes'] for x in fs),
                      modified=iso(max(x['mtime'] for x in fs))) for (d, k), fs in groups.items()]
        saves.sort(key=lambda s: s['kind'])
        sk = system or 'nosystem'
        mod = max((s['modified'] for s in saves), default=iso(rom['mtime']) if rom else '')
        return dict(id=f'emu_{sk}_{normalize(stem)}'[:60], name=title(stem), source='emu', appid=None,
                    installDir=rom['path'] if rom else None, exe=None, system=system,
                    systemName=EMU_SYS.get(system, system) if system else '', emulator='RetroArch',
                    rom=rom['path'] if rom else None, romFile=stem, icon=None, art='none',
                    installBytes=rom['bytes'] if rom else 0, saves=saves,
                    saveBytes=sum(s['bytes'] for s in saves), saveFiles=sum(s['files'] for s in saves), modified=mod)
    for r in roms: games.append(make(r['stem'], r['system'], r))
    for k, v in by_stem.items():
        if k in used: continue
        g = make(v['stem'], '', None)
        if g['saves']: games.append(g)
    return games, sorted(seen_dirs)

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--out', required=True); ap.add_argument('--device', default='deck')
    ap.add_argument('--root', action='append', default=[]); ap.add_argument('--saves', action='append', default=[])
    ap.add_argument('--states', action='append', default=[]); ap.add_argument('--no-retroarch-cfg', action='store_true')
    a = ap.parse_args()
    roots = find_roots(a.root)
    ra = {'saves': [], 'states': []} if a.no_retroarch_cfg else retroarch_cfg_dirs()
    games, save_dirs = scan(roots, a.saves + ra['saves'], a.states + ra['states'])
    out = dict(app='SaveCube', format=1, device=a.device, machine=socket.gethostname(), scanned=iso(time.time()),
               roots=roots, saveDirs=save_dirs, games=games)
    tmp = a.out + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as h: json.dump(out, h, indent=1, ensure_ascii=False)
    os.replace(tmp, a.out)
    ws = sum(1 for g in games if g['saves'])
    print(f'roots: {roots}\nsave folders: {save_dirs}\n{len(games)} entries, {ws} with saves -> {a.out}')

if __name__ == '__main__': main()
