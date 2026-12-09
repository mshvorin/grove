"""Build the original Mystery Dungeon companion library and native patrol clips."""
from pathlib import Path
import json
import math
import shutil
import xml.etree.ElementTree as ET
from PIL import Image, ImageChops

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / 'mascot' / 'md-source'
OUTPUT = ROOT / 'mascot' / 'library'
SCALE, LANE = 2, 240


def encode(path, frames, durations):
    path.parent.mkdir(parents=True, exist_ok=True)
    frames[0].save(path, format='WEBP', save_all=True, append_images=frames[1:],
                   duration=durations, loop=0, lossless=True, exact=True, method=3)
    expected = []
    for frame, duration in zip(frames, durations):
        if expected and expected[-1][0].tobytes() == frame.tobytes():
            expected[-1][1] += duration
        else:
            expected.append([frame, duration])
    with Image.open(path) as decoded:
        assert decoded.n_frames == len(expected), (path, decoded.n_frames, len(expected))
        for n, (wanted, _) in enumerate(expected):
            decoded.seek(n)
            actual = decoded.convert('RGBA')
            assert actual.getchannel('A').tobytes() == wanted.getchannel('A').tobytes(), path
            diff = ImageChops.difference(actual.convert('RGB'), wanted.convert('RGB'))
            assert not ImageChops.multiply(diff, wanted.getchannel('A').convert('RGB')).getbbox(), path
    return {'width': frames[0].width, 'height': frames[0].height,
            'frames': len(expected), 'durationMs': sum(durations)}


def path_for(path):
    return 'mods/grove/companions/' + path.relative_to(OUTPUT).as_posix()


class Sprites:
    def __init__(self, name):
        self.folder = SOURCE / name / 'sprite'
        self.animations = {a.findtext('Name'): a for a in ET.parse(self.folder / 'AnimData.xml').findall('./Anims/Anim')}
        self.cache = {}

    def resolve(self, name):
        seen = set()
        while self.animations[name].findtext('CopyOf'):
            assert name not in seen, 'Animation alias cycle'
            seen.add(name)
            name = self.animations[name].findtext('CopyOf')
        return name

    def directions(self, name):
        name = self.resolve(name)
        a = self.animations[name]
        with Image.open(self.folder / f'{name}-Anim.png') as sheet:
            return sheet.height // int(a.findtext('FrameHeight'))

    def frames(self, name, direction=0):
        name = self.resolve(name)
        key = name, direction
        if key in self.cache:
            return self.cache[key]
        a = self.animations[name]
        w, h = (int(a.findtext(k)) for k in ('FrameWidth', 'FrameHeight'))
        ds = [max(10, round(int(d.text) / 60 * 100) * 10) for d in a.findall('./Durations/Duration')]
        with Image.open(self.folder / f'{name}-Anim.png') as source:
            sheet = source.convert('RGBA')
        assert sheet.width == w * len(ds) and sheet.height % h == 0
        assert 0 <= direction < sheet.height // h
        cells = [sheet.crop((n*w, direction*h, (n+1)*w, (direction+1)*h)) for n in range(len(ds))]
        bs = [f.getbbox() for f in cells if f.getbbox()]
        assert bs, name
        box = min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs)
        frames = [f.crop(box).resize(((box[2]-box[0])*SCALE, (box[3]-box[1])*SCALE), Image.Resampling.NEAREST) for f in cells]
        self.cache[key] = frames, ds
        return frames, ds


def frame_at(frames, durations, elapsed):
    t = elapsed % sum(durations)
    for frame, duration in zip(frames, durations):
        if t < duration:
            return frame
        t -= duration
    return frames[-1]


def scene_frame(frame, x, height):
    out = Image.new('RGBA', (LANE, height))
    left, top = round(x - frame.width / 2), height - frame.height
    assert 0 <= left and left + frame.width <= LANE and top >= 0
    out.alpha_composite(frame, (left, top))
    return out


def rotate(frames, durations, offset):
    """The same loop starting `offset` ms later (a frame is split at the cut)."""
    offset %= sum(durations)
    acc = 0
    for i, d in enumerate(durations):
        if acc + d > offset:
            break
        acc += d
    cut = offset - acc
    pairs = [(frames[i], durations[i] - cut)] + list(zip(frames[i + 1:], durations[i + 1:])) + list(zip(frames[:i], durations[:i]))
    if cut:
        pairs.append((frames[i], cut))
    return [f for f, _ in pairs], [d for _, d in pairs]


def patrol(sprites, dest):
    clips = {(name, d): sprites.frames(name, d) for name, ds in (('Walk', [2, 6]), ('Idle', [0, 1, 2, 6, 7])) for d in ds}
    widest = max(f.width for fs, _ in clips.values() for f in fs)
    if widest > 120:   # very wide Pokemon would leave no room to crawl in the strip: shrink the patrol clip only
        k = 120 / widest
        clips = {key: ([f.resize((max(1, round(f.width * k)), max(1, round(f.height * k))), Image.NEAREST) for f in fs], ds) for key, (fs, ds) in clips.items()}
    height = max(f.height for fs, _ in clips.values() for f in fs)
    half = max(f.width for fs, _ in clips.values() for f in fs) / 2
    left, right = math.ceil(half + 4), math.floor(LANE - half - 4)
    steps = max(1, math.ceil((right - left) / 5))
    frames, durations, segments, centers = [], [], [], []

    def add(frame, x, ms):
        frames.append(scene_frame(frame, x, height)); durations.append(ms); centers.append(x)

    def segment(label, action):
        start = sum(durations)
        action()
        segments.append({'name': label, 'startMs': start, 'endMs': sum(durations)})

    def travel(direction, start, end):
        fs, ds = clips['Walk', direction]
        for n in range(steps + 1):
            add(frame_at(fs, ds, n * 100), start + (end - start) * n / steps, 100)

    def hold(direction, x):
        add(clips['Idle', direction][0][0], x, 900)

    def turn(directions, x):
        for d in directions:
            add(clips['Idle', d][0][0], x, 100)

    segment('crawl-right', lambda: travel(2, left, right))
    segment('pause-right', lambda: hold(2, right))
    segment('turn-left', lambda: turn([1, 0, 7], right))
    segment('crawl-left', lambda: travel(6, right, left))
    segment('pause-left', lambda: hold(6, left))
    segment('turn-right', lambda: turn([7, 0, 1], left))
    assert max(centers) > min(centers) + 100
    info = encode(dest, frames, durations)
    phases, step = 20, round(sum(durations) / 20 / 100) * 100
    for k in range(1, phases):  # same loop from other starting points, so a paused pet can resume where it stood
        rf, rd = rotate(frames, durations, k * step)
        encode(dest.with_name(f'patrol-p{k}.webp'), rf, rd)
    return {**info, 'file': path_for(dest), 'segments': segments,
            'leftCenter': left, 'rightCenter': right, 'phases': phases, 'phaseMs': step}


def reaction(sprites, name, dest):
    fs, ds = sprites.frames(name)
    h = max(f.height for f in fs)
    return {**encode(dest, [scene_frame(f, LANE/2, h) for f in fs], ds), 'file': path_for(dest)}


def build_species(name, number):
    """Build one species (clips, portraits, patrol) from md-source/<name>; returns (entry, directional clip count)."""
    count_files = 0
    sprites = Sprites(name); dest = OUTPUT / name; exported = {}; animations = []
    for label in sprites.animations:
        actual = sprites.resolve(label); count = sprites.directions(actual)
        for d in range(count):
            key = actual, d
            if key not in exported:
                fs, ds = sprites.frames(actual, d); path = dest / 'moves' / f'{actual}-d{d}.webp'
                exported[key] = {**encode(path, fs, ds), 'file': path_for(path)}
                count_files += 1
        animations.append({'name': label, **exported[actual, 0], 'directions': count,
                           'directionSizes': [{k: exported[actual, d][k] for k in ('width', 'height')} for d in range(count)],
                           'pathPattern': path_for(dest / 'moves' / f'{actual}-d{{direction}}.webp')})
    portraits = []
    for source in sorted((SOURCE / name / 'portrait').glob('*.png')):
        path = dest / 'portraits' / source.name; path.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(source) as portrait:
            portrait.resize((portrait.width*SCALE, portrait.height*SCALE), Image.Resampling.NEAREST).save(path)
        portraits.append({'name': source.stem, 'file': path_for(path)})
    for kind in ('sprite', 'portrait'):
        credits = SOURCE / name / kind / 'credits.txt'
        if credits.exists():
            shutil.copy2(credits, dest / f'{kind}-credits.txt')
    greeting = 'Pose' if 'Pose' in sprites.animations else 'Hop' if 'Hop' in sprites.animations else 'Idle'
    attention = 'Hurt' if 'Hurt' in sprites.animations else 'Idle'
    entry = {'id': name, 'name': name.title(), 'number': number,
             'patrol': patrol(sprites, dest / 'patrol.webp'),
             'greeting': reaction(sprites, greeting, dest / 'greeting.webp'),
             'attention': reaction(sprites, attention, dest / 'attention.webp'),
             'animations': animations, 'portraits': portraits}
    return entry, count_files


def main():
    library = {'source': 'https://github.com/PMDCollab/SpriteCollab', 'species': []}
    total = 0
    for name, number in (('treecko', '0252'), ('grovyle', '0253'), ('sceptile', '0254')):
        entry, count = build_species(name, number)
        library['species'].append(entry); total += count
        print(name, len(entry['animations']), 'named moves;', len(entry['portraits']), 'portraits', flush=True)
    library['directionClips'] = total
    (OUTPUT / 'library.json').write_text(json.dumps(library, indent=2) + "\n", encoding='utf-8')
    print('Built and pixel-verified', total, 'directional clips and three crawl/pause/turn patrols.', flush=True)


if __name__ == '__main__':
    main()
