"""Add one Pokemon to the companion library on demand: fetch its original Mystery Dungeon sprites and
portraits from PMDCollab/SpriteCollab, build the lossless WebP clips, merge into library.json.

    python add_pokemon.py list            # refresh/print the dex (number, name) -> mascot/library/dex.json
    python add_pokemon.py add 25          # or: add pikachu
"""
import concurrent.futures
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

import build_pixel_sprites as builder

ROOT = Path(__file__).resolve().parent
LIB = builder.OUTPUT
DEX = LIB / 'dex.json'
RAW = 'https://raw.githubusercontent.com/PMDCollab/SpriteCollab/master/'
API = 'https://api.github.com/repos/PMDCollab/SpriteCollab/contents/'


def get(url, binary=False):
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'grove-companion'}), timeout=60) as r:
                data = r.read()
            return data if binary else json.loads(data)
        except urllib.error.HTTPError as exc:
            if exc.code not in (403, 429, 500, 502, 503) or attempt == 5:
                raise                       # 404 means "not published": no retry
            time.sleep(2 ** attempt)        # too many requests: wait and try again


def slug(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def dex(refresh=False):
    if DEX.exists() and not refresh:
        return json.loads(DEX.read_text(encoding='utf-8'))
    tracker = get(RAW + 'tracker.json')
    rows = []
    for number, v in tracker.items():
        if number == '0000' or not v.get('name') or not v.get('sprite_complete'):
            continue
        rows.append({'number': number, 'name': v['name'], 'id': slug(v['name'])})
    DEX.parent.mkdir(parents=True, exist_ok=True)
    DEX.write_text(json.dumps(rows), encoding='utf-8')
    return rows


def find(query):
    rows = dex()
    q = str(query).strip().lower()
    for r in rows:
        if q in (r['id'], r['name'].lower(), r['number'], r['number'].lstrip('0')):
            return r
    raise SystemExit(f'No Pokemon matches "{query}"')


def listing(path):
    return [x for x in get(API + path) if x['type'] == 'file']


_TRACKER = None


def tracker():
    global _TRACKER
    if _TRACKER is None:
        _TRACKER = get(RAW + 'tracker.json')
    return _TRACKER


def _save(url, dest):
    try:
        dest.write_bytes(get(url, True))
        return True
    except Exception:
        return False   # an unpublished file (404) is simply absent


_FACES = None


def faces():
    """Every portrait name any species uses (Normal, Happy, ...), from the tracker."""
    global _FACES
    if _FACES is None:
        _FACES = sorted({k for e in tracker().values() for k in (e.get('portrait_files') or {})})
    return _FACES


def fetch(row):
    """Download sprites and portraits. The tracker lists which files exist, so this needs no GitHub API calls."""
    base = builder.SOURCE / row['id']
    (base / 'sprite').mkdir(parents=True, exist_ok=True)
    (base / 'portrait').mkdir(parents=True, exist_ok=True)
    q = urllib.parse.quote
    # The tracker's file flags are incomplete for many species, so read the list from the animation data itself.
    if not _save(RAW + f"sprite/{row['number']}/AnimData.xml", base / 'sprite' / 'AnimData.xml'):
        raise ValueError(f"{row['name']} has no AnimData.xml published")
    _save(RAW + f"sprite/{row['number']}/credits.txt", base / 'sprite' / 'credits.txt')
    _save(RAW + f"portrait/{row['number']}/credits.txt", base / 'portrait' / 'credits.txt')
    sheets = [a.findtext('Name') for a in ET.parse(base / 'sprite' / 'AnimData.xml').getroot().find('Anims') if not a.findtext('CopyOf')]
    for k in sheets:
        _save(RAW + f"sprite/{row['number']}/{q(k)}-Anim.png", base / 'sprite' / f'{k}-Anim.png')
    for k in faces():
        _save(RAW + f"portrait/{row['number']}/{q(k)}.png", base / 'portrait' / f'{k}.png')
    # Drop animations whose sheet was not published, so the builder only sees what exists.
    tree = ET.parse(base / 'sprite' / 'AnimData.xml')
    anims = tree.getroot().find('Anims')
    for a in list(anims):
        if not a.findtext('CopyOf') and not (base / 'sprite' / f"{a.findtext('Name')}-Anim.png").exists():
            anims.remove(a)
    tree.write(base / 'sprite' / 'AnimData.xml')
    if not any((base / 'portrait').glob('*.png')):
        raise ValueError(f"{row['name']} has no portraits published")


# Storage: mascot/library/<id>/entry.json is one downloaded species (kept forever, never loaded by the app).
# mascot/library/library.json lists only the ACTIVE species (the ones the app loads), so it stays small
# no matter how many Pokemon are downloaded.
def entry_path(sid):
    return LIB / sid / 'entry.json'


def downloaded():
    """Ids with a built entry. Also upgrades older libraries, where every species lived inside library.json."""
    path = LIB / 'library.json'
    if path.exists():
        for sp in json.loads(path.read_text(encoding='utf-8')).get('species', []):
            if not entry_path(sp['id']).exists():
                entry_path(sp['id']).write_text(json.dumps(sp), encoding='utf-8')
    return {p.parent.name for p in LIB.glob('*/entry.json')}


class _lock:
    def __enter__(self):
        self.path = LIB / '.lock'
        for _ in range(300):
            try:
                self.fd = os.open(self.path, os.O_CREAT | os.O_EXCL)
                return self
            except FileExistsError:
                if time.time() - self.path.stat().st_mtime > 60:
                    self.path.unlink(missing_ok=True)
                time.sleep(0.1)
        raise RuntimeError('The Pokemon library is busy')

    def __exit__(self, *exc):
        os.close(self.fd)
        self.path.unlink(missing_ok=True)


def build(row):
    entry, count = builder.build_species(row['id'], row['number'])
    entry['name'] = row['name']
    entry_path(row['id']).write_text(json.dumps({**entry, '_clips': count}), encoding='utf-8')
    shutil.rmtree(builder.SOURCE / row['id'], ignore_errors=True)   # the raw sheets can be re-fetched; save the disk
    return entry


def activate(sid):
    """Make a downloaded species visible to the app (adds it to library.json)."""
    entry = json.loads(entry_path(sid).read_text(encoding='utf-8'))
    clips = entry.pop('_clips', 0)
    with _lock():
        path = LIB / 'library.json'
        library = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {'source': 'https://github.com/PMDCollab/SpriteCollab', 'species': [], 'directionClips': 0}
        if not any(s['id'] == sid for s in library['species']):
            library['directionClips'] = library.get('directionClips', 0) + clips
        library['species'] = [s for s in library['species'] if s['id'] != sid] + [entry]
        path.write_text(json.dumps(library, indent=2) + '\n', encoding='utf-8')
    return entry


def add(query):
    row = find(query)
    downloaded()
    if not entry_path(row['id']).exists():
        fetch(row)
        build(row)
    entry = activate(row['id'])
    return {'id': entry['id'], 'name': entry['name'], 'moves': len(entry['animations']), 'portraits': len(entry['portraits'])}


def bulk(workers=6, chunk=24):
    """Download and build every species. Resumable: finished ones are skipped. Does not touch library.json."""
    have = downloaded()
    rows = [r for r in dex() if r['id'] not in have]
    tracker()
    errors = json.loads((LIB / 'bulk-errors.json').read_text(encoding='utf-8')) if (LIB / 'bulk-errors.json').exists() else {}
    done = len(have)
    for i in range(0, len(rows), chunk):
        part = rows[i:i + chunk]

        def get_one(r):
            try:
                fetch(r)
            except BaseException as exc:
                return str(exc) or type(exc).__name__
        with concurrent.futures.ThreadPoolExecutor(workers) as pool:
            fetched = list(pool.map(get_one, part))
        for r, err in zip(part, fetched):
            if not err:
                try:
                    build(r)
                except BaseException as exc:
                    err = str(exc) or type(exc).__name__
            if err:
                errors[r['id']] = err
                shutil.rmtree(builder.SOURCE / r['id'], ignore_errors=True)
            else:
                errors.pop(r['id'], None)
                done += 1
        (LIB / 'bulk-errors.json').write_text(json.dumps(errors, indent=1), encoding='utf-8')
        print(f"{done} built, {len(errors)} unavailable, {len(rows) - i - len(part)} to go", flush=True)
    return {'built': done, 'unavailable': errors}


UI_FILES = ['Item/Apple_Gold.None.png', 'Item/Apple_Red.None.png', 'Item/Berry_Lum.None.png', 'Item/Berry_Oran.None.png', 'Item/Berry_Sitrus.None.png', 'Item/Box_Blue.None.png', 'Item/Box_Brown.None.png', 'Item/Box_DarkBlue.None.png', 'Item/Box_Green.None.png', 'Item/Box_LightBlue.None.png', 'Item/Box_LightPurple.None.png', 'Item/Box_Pink.None.png', 'Item/Box_Purple.None.png', 'Item/Box_Red.None.png', 'Item/Box_Tan.None.png', 'Item/Box_White.None.png', 'Item/Box_Yellow.None.png', 'Item/Chest_Blue.None.png', 'Item/Chest_Gold.None.png', 'Item/Chest_Red.None.png', 'Item/Crystal_Blue.None.png', 'Item/Crystal_Red.None.png', 'Item/Crystal_Yellow.None.png', 'Item/Egg.None.png', 'Item/Egg_Sea.None.png', 'Item/Flame_Orb.None.png', 'Item/Gummi_Black.None.png', 'Item/Gummi_Blue.None.png', 'Item/Gummi_Brown.None.png', 'Item/Gummi_Clear.None.png', 'Item/Gummi_Gold.None.png', 'Item/Gummi_Gold_2.None.png', 'Item/Gummi_Grass.None.png', 'Item/Gummi_Gray.None.png', 'Item/Gummi_Green.None.png', 'Item/Gummi_Magenta.None.png', 'Item/Gummi_Orange.None.png', 'Item/Gummi_Pink.None.png', 'Item/Gummi_Purple.None.png', 'Item/Gummi_Red.None.png', 'Item/Gummi_Royal.None.png', 'Item/Gummi_Silver.None.png', 'Item/Gummi_Sky.None.png', 'Item/Gummi_White.None.png', 'Item/Gummi_Yellow.None.png', 'Item/Heart_Pink.None.png', 'Item/Herb_Blue.None.png', 'Item/Herb_Green.None.png', 'Item/Herb_Red.None.png', 'Item/Herb_White.None.png', 'Item/Herb_Yellow.None.png', 'Item/Key_Brown.None.png', 'Item/Key_White.None.png', 'Item/Life_Orb.None.png', 'Item/Medicine_Green.None.png', 'Item/Medicine_Orange.None.png', 'Item/Medicine_Purple.None.png', 'Item/Medicine_Red.None.png', 'Item/Medicine_Yellow.None.png', 'Item/Orb_Blue.None.png', 'Item/Orb_Brown.None.png', 'Item/Orb_DarkBlue.None.png', 'Item/Orb_Green.None.png', 'Item/Orb_LightBlue.None.png', 'Item/Orb_Pink.None.png', 'Item/Orb_Purple.None.png', 'Item/Orb_Red.None.png', 'Item/Orb_Tan.None.png', 'Item/Orb_White.None.png', 'Item/Orb_Yellow.None.png', 'Item/Pearl.None.png', 'Item/Seed_Blue.None.png', 'Item/Seed_Brown.None.png', 'Item/Seed_DarkBlue.None.png', 'Item/Seed_Green.None.png', 'Item/Seed_Red.None.png', 'Item/Seed_White.None.png', 'Item/Seed_Yellow.None.png', 'Item/Wand_Blue.None.png', 'Item/Wand_Green.None.png', 'Item/Wand_Orange.None.png', 'Item/Wand_Pink.None.png', 'Item/Wand_Purple.None.png', 'Item/Wand_Red.None.png', 'Item/Wand_White.None.png', 'Icon/Arrow_Down_Blue.None.png', 'Icon/Arrow_Down_Brown.None.png', 'Icon/Arrow_Down_DarkBlue.None.png', 'Icon/Arrow_Down_Green.None.png', 'Icon/Arrow_Down_Pink.None.png', 'Icon/Arrow_Down_Purple.None.png', 'Icon/Arrow_Down_Red.None.png', 'Icon/Arrow_Down_Tan.None.png', 'Icon/Arrow_Down_White.None.png', 'Icon/Arrow_Down_Yellow.None.png', 'Icon/Arrow_Up_Blue.None.png', 'Icon/Arrow_Up_Brown.None.png', 'Icon/Arrow_Up_DarkBlue.None.png', 'Icon/Arrow_Up_Green.None.png', 'Icon/Arrow_Up_Pink.None.png', 'Icon/Arrow_Up_Purple.None.png', 'Icon/Arrow_Up_Red.None.png', 'Icon/Arrow_Up_Tan.None.png', 'Icon/Arrow_Up_White.None.png', 'Icon/Arrow_Up_Yellow.None.png', 'Icon/Burn.None.png', 'Icon/Confuse.None.png', 'Icon/Cycle_Blue.None.png', 'Icon/Cycle_DarkBlue.None.png', 'Icon/Cycle_Green.None.png', 'Icon/Cycle_Pink.None.png', 'Icon/Cycle_Purple.None.png', 'Icon/Cycle_Red.None.png', 'Icon/Cycle_White.None.png', 'Icon/Cycle_Yellow.None.png', 'Icon/Exclaim_Blue.None.png', 'Icon/Exclaim_DarkBlue.None.png', 'Icon/Exclaim_Green.None.png', 'Icon/Exclaim_Pink.None.png', 'Icon/Exclaim_Purple.None.png', 'Icon/Exclaim_Red.None.png', 'Icon/Exclaim_White.None.png', 'Icon/Exclaim_Yellow.None.png', 'Icon/Fist_DarkBlue.None.png', 'Icon/Fist_Red.None.png', 'Icon/Fist_Yellow.None.png', 'Icon/Freeze.None.png', 'Icon/Question_Blue.None.png', 'Icon/Question_DarkBlue.None.png', 'Icon/Question_Green.None.png', 'Icon/Question_Pink.None.png', 'Icon/Question_Purple.None.png', 'Icon/Question_Red.None.png', 'Icon/Question_White.None.png', 'Icon/Question_Yellow.None.png', 'Icon/Shield_Blue.None.png', 'Icon/Shield_Brown.None.png', 'Icon/Shield_DarkBlue.None.png', 'Icon/Shield_Green.None.png', 'Icon/Shield_Pink.None.png', 'Icon/Shield_Purple.None.png', 'Icon/Shield_Red.None.png', 'Icon/Shield_Tan.None.png', 'Icon/Shield_White.None.png', 'Icon/Shield_Yellow.None.png', 'Icon/Sight_Blue.None.png', 'Icon/Sight_DarkBlue.None.png', 'Icon/Sight_Red.None.png', 'Icon/Sight_Yellow.None.png', 'Icon/Skull_Blue.None.png', 'Icon/Skull_Brown.None.png', 'Icon/Skull_DarkBlue.None.png', 'Icon/Skull_Green.None.png', 'Icon/Skull_Pink.None.png', 'Icon/Skull_Purple.None.png', 'Icon/Skull_Red.None.png', 'Icon/Skull_Tan.None.png', 'Icon/Skull_White.None.png', 'Icon/Skull_Yellow.None.png', 'Object/Campfire.Flip.png', 'Object/Chest.None.png', 'Object/Chest_Open.None.png', 'Object/Evolution.None.png', 'Object/Locked_Stairs.None.png', 'Object/Mission_Board.None.png', 'Object/Portal.6.png', 'Object/Portal_Small.None.png', 'Object/Sea_Cradle.None.png', 'Object/Sign.None.png', 'Object/Sign_Crossroads.Flip.png', 'Object/Stairs_Down.None.png', 'Object/Stairs_Up.None.png', 'Object/Tent.Flip.png', 'Object/Tent_Plain.Flip.png', 'Object/Tile_Compass.None.png', 'Object/Tile_Rescue.None.png', 'Object/Tile_Reset.None.png', 'Object/Tile_Shop.None.png', 'Object/Tile_Signal.None.png', 'Object/Tile_Switch.None.png', 'Object/Tile_Wonder.None.png', 'Object/Trap_Warp.None.png', 'Object/Updraft.None.png', 'BG/Clouds_Overhead.1.png', 'BG/Cloudy_Sky.1.png', 'BG/Dawn.1.png', 'BG/Fog.1.png', 'BG/Fog_2.1.png', 'BG/Leaf_Storm.1.png', 'BG/Petal_Blizzard.1.png', 'BG/Sky.1.png']


def fetch_ui():
    """Download the small set of original item/object art the sidebar uses (not bundled with the repo)."""
    raw = 'https://raw.githubusercontent.com/PMDCollab/RawAsset/master/'
    for rel in UI_FILES:
        dest = ROOT / 'mascot' / 'ui' / rel
        if dest.exists():
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            dest.write_bytes(get(raw + rel, True))
        except Exception as exc:
            print('skipped', rel, exc)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'list'
    if cmd == 'list':
        print(len(dex(refresh=True)), 'Pokemon with sprites')
    elif cmd == 'ui':
        fetch_ui()
    elif cmd == 'all':
        print(json.dumps(bulk(), indent=1))
    elif cmd == 'add':
        print(json.dumps(add(sys.argv[2])))
    else:
        raise SystemExit(__doc__)
