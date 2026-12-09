"""Add one Pokemon to the companion library on demand: fetch its original Mystery Dungeon sprites and
portraits from PMDCollab/SpriteCollab, build the lossless WebP clips, merge into library.json.

    python add_pokemon.py list            # refresh/print the dex (number, name) -> mascot/library/dex.json
    python add_pokemon.py add 25          # or: add pikachu
"""
import json
import re
import sys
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
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'grove-companion'}), timeout=60) as r:
        data = r.read()
    return data if binary else json.loads(data)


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


def fetch(row):
    base = builder.SOURCE / row['id']
    (base / 'sprite').mkdir(parents=True, exist_ok=True)
    (base / 'portrait').mkdir(parents=True, exist_ok=True)
    for x in listing(f"sprite/{row['number']}"):
        n = x['name']
        if n == 'AnimData.xml' or n == 'credits.txt' or n.endswith('-Anim.png'):
            (base / 'sprite' / n).write_bytes(get(x['download_url'], True))
    for x in listing(f"portrait/{row['number']}"):
        n = x['name']
        if n.endswith('.png') or n == 'credits.txt':
            (base / 'portrait' / n).write_bytes(get(x['download_url'], True))
    # Drop animations whose sheet was not published, so the builder only sees what exists.
    tree = ET.parse(base / 'sprite' / 'AnimData.xml')
    anims = tree.getroot().find('Anims')
    for a in list(anims):
        if not a.findtext('CopyOf') and not (base / 'sprite' / f"{a.findtext('Name')}-Anim.png").exists():
            anims.remove(a)
    tree.write(base / 'sprite' / 'AnimData.xml')
    if not any((base / 'portrait').glob('*.png')):
        raise SystemExit(f"{row['name']} has no portraits published")


def add(query):
    row = find(query)
    fetch(row)
    entry, count = builder.build_species(row['id'], row['number'])
    entry['name'] = row['name']
    path = LIB / 'library.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    library = json.loads(path.read_text(encoding='utf-8')) if path.exists() else {'source': 'https://github.com/PMDCollab/SpriteCollab', 'species': [], 'directionClips': 0}
    library['species'] = [s for s in library['species'] if s['id'] != entry['id']] + [entry]
    library['directionClips'] = library.get('directionClips', 0) + count
    path.write_text(json.dumps(library, indent=2) + '\n', encoding='utf-8')
    return {'id': entry['id'], 'name': entry['name'], 'moves': len(entry['animations']), 'portraits': len(entry['portraits'])}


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
    elif cmd == 'add':
        print(json.dumps(add(sys.argv[2])))
    else:
        raise SystemExit(__doc__)
