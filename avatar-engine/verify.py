"""Checks of how a face is found in an upload and cut out of it (`finder.py`, `upload.py`), of its painted lids (`lids.py`),
of its moods (`faces.py`, `serve.py`),
of its brows and its head (`upper.py`, `motion.py`, `drawing.py`), of its sharp version (`hd.py`, `hd_live.py`, `sharp.py`),
of what a page on a slow line is sent (`light.py`), of two faces at once (`serve.py`, `card.py`), and of computers that do not keep up
with the voice (`serve.py`).
Prints PASS and FAIL lines.

  verify.py [--root ~/midnight-avatars/avatar-engine] [<picture>... | --face <folder>]

The graphics card is not used, except with `--face`. Without pictures the faces are drawn by this file, and what
needs the card is played; that takes about a minute. With pictures the finder looks at each and says where
the face is and how long it took. With the folder of a face that has a sharp version, it speaks on the card in both sizes, which have to
be the same pictures. Exit code 1 when something failed.
"""
import argparse
import heapq
import os
import random
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True
import cv2  # noqa: E402
import numpy as np  # noqa: E402
import torch  # noqa: E402
from PIL import Image  # noqa: E402
from torch.nn import functional as F  # noqa: E402
from torch.overrides import TorchFunctionMode  # noqa: E402
import faces  # noqa: E402
import hd  # noqa: E402
import hd_live  # noqa: E402
from card import Full, Turns, need_room_beside  # noqa: E402
from finder import EYES, Finder, hidden_eye, parts, plain  # noqa: E402
from lids import make_lids  # noqa: E402
from sharp import MOUTH, NO_WEIGHTS, PART, WHOLE, Brows, Mouth, enlarger, missing_weights  # noqa: E402
from upload import (KEPT, LEAST_KEPT, MAX_PIXELS, NO_FACE, NOT_IN_FRAME, Refused, crop_to_head, describe_still,  # noqa: E402
                    take_image)

failed = 0


def check(what, right, detail=""):
    global failed
    failed += not right
    print(f"{'PASS' if right else 'FAIL'}  {what}{f'  ({detail})' if detail != '' else ''}", flush=True)


def picture(width, height, *faces):
    """A soft background with a plain face for each (middle across, middle down, brows to chin), see `draw_face`."""
    tones = np.random.default_rng(1).uniform(60, 190, (6, 6, 3)).astype(np.float32)
    drawn = cv2.resize(tones, (width, height), interpolation=cv2.INTER_CUBIC).clip(0, 255).astype(np.uint8)
    for across, down, tall in faces:
        draw_face(drawn, (across, down), tall)
    return drawn


def draw_face(drawn, middle, tall, lean=0, shut=False, patch=False):
    """Draw a face with hair, brows, nose and mouth. `tall` is from the brows to the chin, `lean` in degrees."""
    turn = np.deg2rad(lean)
    turned = np.array([[np.cos(turn), -np.sin(turn)], [np.sin(turn), np.cos(turn)]]) * tall

    def area(points, colour, on=drawn):
        cv2.fillPoly(on, [np.rint(16 * (np.array(points) @ turned.T + middle)).astype(int)], colour, cv2.LINE_AA, 4)

    def oval(across, down, wide, high, begin=0, end=360):
        way = np.deg2rad(np.linspace(begin, end, 60))
        return np.stack([across + wide * np.cos(way), down + high * np.sin(way)], 1)

    skin, dark, hair = (224, 178, 150), (160, 125, 105), (70, 45, 35)
    area(oval(0, -0.18, 0.62, 0.78), hair)
    area([(-0.2, 0.55), (0.2, 0.55), (0.24, 1.1), (-0.24, 1.1)], dark)
    area(oval(0, 0, 0.5, 0.66), skin)
    area(np.vstack([oval(0, -0.2, 0.52, 0.5, 180, 360), oval(0, -0.2, 0.52, 0.22, 0, -180)]), hair)
    for side in (-0.21, 0.21):
        area(np.vstack([oval(side, -0.17, 0.12, 0.06, 180, 360), oval(side, -0.17, 0.12, 0.03, 0, -180)]), hair)
        if shut:
            area(np.vstack([oval(side, -0.03, 0.105, 0.03, 180, 0), oval(side, -0.03, 0.105, 0.015, 0, 180)]), hair)
            continue
        opening = np.vstack([oval(side, -0.03, 0.105, 0.08, 180, 360), oval(side, -0.03, 0.105, 0.045, 0, 180)])
        area(np.vstack([oval(side, -0.03, 0.115, 0.1, 180, 360), oval(side, -0.03, 0.115, 0.05, 0, 180)]), hair)
        ball, mask = drawn.copy(), np.zeros(drawn.shape[:2], np.uint8)
        ball[:] = 245, 243, 240
        area(oval(side, -0.045, 0.055, 0.055), (70, 110, 150), ball)
        area(oval(side, -0.045, 0.025, 0.025), (20, 15, 15), ball)
        area(opening, 255, mask)
        drawn[mask > 127] = ball[mask > 127]
    if patch:
        area(oval(0.21, -0.03, 0.17, 0.15), (25, 25, 30))
    area([(0, 0.08), (0.05, 0.2), (0, 0.23), (-0.02, 0.21)], dark)
    area(np.vstack([oval(0, 0.4, 0.14, 0.03, 180, 360), oval(0, 0.4, 0.14, 0.06, 0, 180)]), (190, 95, 90))


def off(points, middle, tall, lean=0):
    """How far the middles of both eyes are from where they were drawn, in shares of the face; 9 when nothing was found."""
    if points is None:
        return 9.0
    turn = np.deg2rad(lean)
    turned = np.array([[np.cos(turn), -np.sin(turn)], [np.sin(turn), np.cos(turn)]]) * tall
    return max(float(np.linalg.norm(points[eye].mean(0) - turned @ (side, -0.045) - middle)) / tall for eye, side in zip(EYES, (-0.21, 0.21)))


def finding(finder):
    """Whether faces are found that were drawn into pictures, and where."""
    for what, wide, high, face in (("a face", 1280, 720, (700, 380, 300)), ("one that fills the picture", 640, 640, (320, 330, 470)),
                                   ("one at the edge", 1280, 720, (120, 400, 300)), ("one in a large picture", 5000, 4000, (2600, 2100, 1700)),
                                   ("one of 84 pixels in a large picture", 5000, 4000, (4100, 700, 84)), ("one in a strip", 6000, 450, (5100, 250, 120))):
        begun = time.monotonic()
        far = off(finder.find(picture(wide, high, face)), face[:2], face[2])
        check(f"{what} is found", far < 0.06, f"{100 * far:.1f} % of its height off, {time.monotonic() - begun:.1f} s")
    small, large = (300, 300, 160), (900, 420, 320)
    two = picture(1400, 800, small, large)
    check("of two the larger one is taken", off(finder.find(two), large[:2], large[2]) < 0.06)
    for lean in (-35, 20, 35):
        drawn = picture(900, 900)
        draw_face(drawn, (450, 470), 330, lean)
        check(f"a head that leans by {lean} degrees is found", off(finder.find(drawn), (450, 470), 330, lean) < 0.06)
    check("the 68 points lie on it as well", np.abs(plain(finder.find(two))[8] - np.array(large[:2]) - (0, 0.66 * large[2])).max() < 0.1 * large[2])

    empty = picture(1280, 960)
    cv2.circle(empty, (600, 500), 200, (220, 180, 150), -1)
    cv2.rectangle(empty, (900, 100), (1200, 500), (40, 60, 160), -1)
    begun = time.monotonic()
    check("where there is none, none is found", finder.find(empty) is None and finder.find(picture(700, 700)) is None, f"{time.monotonic() - begun:.1f} s")

    def framed(across, down, side):
        high, wide = two.shape[:2]
        finder.frame = (across - side / 2) / wide, (down - side / 2) / high, side / wide, side / high
        found, followed = finder.find(two), list(finder.follow([two] * 3))
        finder.frame = None
        return found if len(followed) == 3 else followed[0]

    check("with a frame by hand it is the face in it", off(framed(*small), small[:2], small[2]) < 0.06)
    check("the frame may lie beside it, and be too large", off(framed(small[0] + 40, small[1] - 30, 220), small[:2], small[2]) < 0.06)
    check("in a frame around nothing none is found", framed(560, 620, 120) is None and framed(700, 400, 0) is None)

    pictures = [picture(640, 640, (300 + 4 * at, 330, 280)) for at in range(30)]
    far = max(off(points, (300 + 4 * at, 330), 280) for at, points in enumerate(finder.follow(pictures)))
    check("a face is followed through a clip", far < 0.06, f"{100 * far:.1f} % of its height off at most")
    seen = list(finder.follow(pictures[:9] + [picture(640, 640)] * 20))
    check("and it is said when it is gone", seen[-1] is None and 9 < len(seen) <= 25 and None not in map(type, seen[:-1]), f"after {len(seen) - 9} pictures")

    whole = True
    pick = random.Random(1)
    for _ in range(3000):
        part = pick.randrange(1, 2000)
        length = part + pick.randrange(0, 9000)
        at = parts(length, part)
        whole &= at[0] == 0 and at[-1] == length - part and all(after - before <= 0.75 * part + 1 for before, after in zip(at, at[1:]))
    check("the parts cover a picture, and each lies over the one before by a quarter", whole)


def cutting(finder, folder):
    """How the face is cut out of an upload."""
    # Lines of one pixel, which a detour over a smaller copy would lose.
    fine = picture(4096, 4096, (1500, 1200, 500))
    fine[::2, :, 2] = 200
    Image.fromarray(fine).save(os.path.join(folder, "source.png"), compress_level=1)
    frames = os.path.join(folder, "frames")
    os.mkdir(frames)
    take_image(os.path.join(folder, "source.png"), frames)
    cut = crop_to_head(frames, 768, finder)
    box = [round(cut["x"] * 4096), round(cut["y"] * 4096)]
    box += [box[0] + round(cut["width"] * 4096), box[1] + round(cut["height"] * 4096)]
    straight = np.array(Image.fromarray(fine).crop(box).resize((768, 768), Image.LANCZOS))
    made = os.path.join(frames, "00000000.png")
    with Image.open(made) as opened:
        check("the face is cut out of the picture itself, with everything that is in it", np.array_equal(np.array(opened), straight), f"cut to {box}")
    finder.frame = 1250 / 4096, 950 / 4096, 500 / 4096, 500 / 4096
    finder.within(cut)
    check("a frame by hand goes along with the cut", off(finder.find(straight), (np.array((1500, 1200)) - box[:2]) * 768 / (box[2] - box[0]),
                                                         500 * 768 / (box[2] - box[0])) < 0.06)
    finder.frame = 0.1, 0.8, 0.1, 0.1
    Image.fromarray(fine).save(made, compress_level=1)
    words = [refusal(lambda: crop_to_head(frames, 768, finder))]
    finder.frame = None
    Image.fromarray(picture(900, 900)).save(made, compress_level=1)
    check("without a face it is refused, with words that help", words + [refusal(lambda: crop_to_head(frames, 768, finder))] == [NOT_IN_FRAME, NO_FACE])
    os.remove(made)
    Image.new("RGB", (8000, 5010)).save(os.path.join(folder, "large.png"), compress_level=1)
    words = refusal(lambda: take_image(os.path.join(folder, "large.png"), frames))
    check(f"more than {MAX_PIXELS // 10 ** 6} megapixels are refused", "too large" in str(words))
    shutil.rmtree(frames)


def painted_lids(finder, folder):
    """Which faces of one picture get painted lids, and what these do."""
    path = os.path.join(folder, "lids.png")

    def face(**how):
        drawn = picture(768, 768)
        draw_face(drawn, (384, 400), 330, **how)
        return Image.fromarray(drawn), finder.find(drawn)

    seen, points = face(lean=8)
    lids = make_lids(seen, points, path)
    check("a face gets a strip of closing eyes", lids is not None and Image.open(path).size == (lids["width"], lids["height"] * lids["count"]), lids)
    strip = np.array(Image.open(path)).astype(float)[-lids["height"]:]
    shut = np.array(seen).astype(float)
    place = shut[lids["y"]:lids["y"] + lids["height"], lids["x"]:lids["x"] + lids["width"]]
    white = (np.array(seen) > 225).all(2).sum()
    place += (strip[..., :3] - place) * strip[..., 3:] / 255
    check("on the last picture of it hardly any white is left of them", (shut > 225).all(2).sum() < 0.08 * white, f"{(shut > 225).all(2).sum()} of {white} dots")
    for what, how in {"shut": {"shut": True}, "covered by a patch": {"patch": True}}.items():
        check(f"a face with eyes that are {what} gets none", make_lids(*face(**how), path) is None)
    narrow = points.copy()
    eye = narrow[EYES[1]]
    narrow[EYES[1]] = eye.mean(0) + (eye - eye.mean(0)) * (0.35, 1)
    check("nor does one with an eye that is almost hidden", (hidden_eye(points), hidden_eye(narrow)) == (None, 1) and make_lids(seen, narrow, path) is None)
    check("nor one for which none are asked", "lids" in describe_still(seen, points, folder) and list(describe_still(seen, points, folder, False)) == ["head"])


def soft(width, height, shift=0):
    """A picture with something of every size in it, moved to the right by `shift`."""
    down, across = np.mgrid[0:height, 0:width].astype(np.float32)
    across = across - shift
    light = 120 + 50 * np.sin(across / 23) + 40 * np.cos(down / 31) + 20 * np.sin((across + down) / 7)
    return np.stack([light, light * 0.8 + 20, 200 - light * 0.6], -1).clip(0, 255).astype(np.uint8)


def psnr(one, other):
    return float(cv2.PSNR(np.asarray(one, np.uint8), np.asarray(other, np.uint8)))


def refusal(work):
    """The words a piece of work is refused with, or None."""
    try:
        work()
    except Refused as refused:
        return str(refused)
    return None


def clip_in(folder, count=6, shift=2):
    """A clip in a folder as `prepare.py` leaves one, small in every way."""
    os.makedirs(os.path.join(folder, "baked"))
    files, pictures = [], [soft(640, 640, shift * at) for at in range(count)]
    for at, one in enumerate(pictures):
        files.append(os.path.join(folder, f"{at}.png"))
        Image.fromarray(one).save(files[-1], compress_level=1)
    values = {name: np.ones((count, {"scale": 1, "t": 3, "exp": 63, "kp": 63}.get(name, 66)), np.float32) for name in faces.VALUES}
    face = faces.Face(np.stack(pictures), values, np.stack([np.eye(3)] * count))
    faces.save(face, files, os.path.join(folder, "baked", faces.FILE))
    return pictures


def large_cut(finder, folder):
    """What stays of an uploaded picture for a sharp version."""
    frames = os.path.join(folder, "frames")
    kept = {}
    for name, side, face in (("large", 4096, (1850, 1650, 900)), ("just large enough", 1400, (650, 640, 470)), ("small", 900, (400, 380, 260))):
        os.makedirs(frames)
        whole = picture(side, side, face)
        Image.fromarray(whole).save(os.path.join(frames, "00000000.png"), compress_level=1)
        cut = crop_to_head(frames, 768, finder, keep=folder)
        path, wide, high = os.path.join(folder, KEPT), round(cut["width"] * side), round(cut["height"] * side)
        if os.path.exists(path):
            left, top = round(cut["x"] * side), round(cut["y"] * side)
            kept[name] = wide >= LEAST_KEPT and np.array_equal(np.array(Image.open(path)), whole[top:top + high, left:left + wide])
            os.remove(path)
        else:
            kept[name] = f"not kept, {wide} pixels"
        shutil.rmtree(frames)
    check("the cut of a large picture is kept as it was uploaded, that of a small one is not",
          kept["large"] is True and kept["just large enough"] is True and str(kept["small"]).startswith("not kept"), kept)


def sharp_clip(folder):
    """Making the sharp version of a clip, with something simple in the place of the network."""
    home, work = os.path.join(folder, "face"), os.path.join(folder, "work")
    os.makedirs(work)
    small = clip_in(home)
    asked, told = [], []

    def larger():
        def whole(one):
            asked.append(1)
            return cv2.resize(one.clip(0, 255).round().astype(np.uint8), (hd.LARGE, hd.LARGE), interpolation=cv2.INTER_CUBIC)
        return whole

    check("a clip without a sharp version has none", hd.about(home) is None)
    said = hd.make_clip(home, work, told.append, larger)
    target = os.path.join(home, hd.FOLDER)
    check("the sharp version of a clip is whole", hd.about(home) == said == {"side": 1920, "frames": 6, "clip": os.path.getsize(hd.source(home))}
          and sorted(os.listdir(target)) == sorted([hd.ABOUT, faces.FILE, hd.FILM, hd.PICTURE]), sorted(os.listdir(target)))
    check("it says how far it is, and never goes back", told == sorted(told) and 0 < told[0] and told[-1] < 1, f"{len(told)} times")
    large = hd.Pictures(os.path.join(target, faces.FILE))
    near = [psnr(cv2.resize(large[at], (640, 640), interpolation=cv2.INTER_AREA), small[at]) for at in range(6)]
    check("each large picture is that of the clip, in the same order", len(large) == 6 and large[0].shape == (1920, 1920, 3) and min(near) > 34, f"{min(near):.0f} dB")
    import av
    with av.open(os.path.join(target, hd.FILM)) as film:
        stream = film.streams.video[0]
        about = stream.codec_context
        shown = [frame.to_ndarray(format="rgb24") for frame in film.decode(stream)]
        check("its film plays them forwards and backwards, in the colours of the small one",
              "vp9" in about.name and (len(shown), about.width, about.height, about.colorspace, about.color_range) == (12, 1920, 1920, 6, 1),
              f"{about.name}, {len(shown)} pictures")
    order = [int(np.argmax([psnr(cv2.resize(one, (640, 640), interpolation=cv2.INTER_AREA), other) for other in small])) for one in shown]
    check("in that order", order == [0, 1, 2, 3, 4, 5, 5, 4, 3, 2, 1, 0], order)

    # Ended after its pictures, and before it said that it is whole.
    for name in (hd.ABOUT, hd.FILM):
        os.remove(os.path.join(target, name))
    before, times = len(asked), os.stat(os.path.join(target, faces.FILE)).st_mtime_ns
    check("half of one is none", hd.about(home) is None)
    hd.make_clip(home, work, told.append, larger)
    check("the next try makes only what is missing", len(asked) == before and os.stat(os.path.join(target, faces.FILE)).st_mtime_ns == times and hd.about(home) is not None)
    with open(hd.source(home), "ab") as file:
        file.write(b"x")
    check("of another clip it is none either", hd.about(home) is None)
    hd.make_clip(home, work, told.append, larger)
    check("and is made anew", len(asked) == before + 6 and hd.about(home) is not None)


def sharp_picture(folder):
    """The sharp version of a face that is one picture."""
    home, work = os.path.join(folder, "still"), os.path.join(folder, "still-work")
    os.makedirs(work)
    clip_in(home, 1)
    check("without a large picture there is no sharp version", refusal(lambda: hd.make_still(home, work, None)) == hd.NO_LARGE and hd.about(home) is None)
    fine = soft(2400, 2400)
    fine[::4] = fine[::4] // 2
    Image.fromarray(fine).save(os.path.join(home, KEPT), compress_level=1)
    lids = {"x": 600, "y": 700, "width": 800, "height": 200, "count": 4}

    def describe(seen, into):
        check("the closed eyes are painted for the large picture", seen.size == (1920, 1920))
        Image.new("RGBA", (800, 800)).save(os.path.join(into, hd.LIDS))
        return {"head": {}, "lids": lids}

    said = hd.make_still(home, work, describe)
    straight = np.array(Image.fromarray(fine).resize((1920, 1920), Image.LANCZOS))
    near = [psnr(hd.Pictures(os.path.join(home, hd.FOLDER, faces.FILE))[0], straight), psnr(np.array(Image.open(os.path.join(home, hd.FOLDER, hd.PICTURE))), straight)]
    detour = psnr(cv2.resize(cv2.resize(straight, (768, 768), interpolation=cv2.INTER_AREA), (1920, 1920), interpolation=cv2.INTER_CUBIC), straight)
    check("a single picture is cut straight from the large one", hd.about(home) == said and said["lids"] == lids and min(near) > detour + 6,
          f"{min(near):.0f} dB, and {detour:.0f} from the small one")
    hd.make_still(home, work, lambda seen, into: {"head": {}})
    check("eyes that are not sure enough have no lids, also none from before", "lids" not in hd.about(home) and not os.path.exists(os.path.join(home, hd.FOLDER, hd.LIDS)))


def spoken(first, last):
    """What `Speaker.say` gives for the pictures from `first` to before `last`, played: the movement of each has its own number,
    and brows and head stand as they always do."""
    from upper import HELD
    count = last - first
    return np.arange(first, last, dtype=np.float32)[:, None].repeat(63, 1), np.tile(np.asarray(HELD), (count, 1, 1)), np.zeros((count, 3))


def light_feed():
    """What a page on a slow line is sent of a sentence, with a mouth and a painter that are played."""
    import io
    import serve
    import soundfile
    import light
    from drawing import MIDDLE, REACH
    from motion import SAMPLES
    from wire import read_record

    # A face that turns and moves a little, and whose mouth reaches over the lower edge of the last pictures.
    count = 30
    squares = np.stack([np.eye(3)] * count)
    for at, one in enumerate(squares):
        turn, size = 0.01 * at, 1.1
        one[:2] = [[size * np.cos(turn), -size * np.sin(turn), 20 + at], [size * np.sin(turn), size * np.cos(turn), 5 * at]]
    boxes = light.boxes(squares)
    angles = np.linspace(0, 2 * np.pi, 90)
    # As much of the oval as the page shows, which has a soft edge of its own.
    ring = np.stack([MIDDLE[0] + 0.9 * REACH[0] * np.cos(angles), MIDDLE[1] + 0.9 * REACH[1] * np.sin(angles), np.ones(90)])
    inside = [((left <= x) & (x <= left + width) & (top <= y) & (y <= top + height)).all()
              for (left, top, width, height), (x, y) in zip(boxes, (one[:2] @ ring for one in squares))]
    check("the box of a light picture holds the oval in every picture, and is of one size", all(inside) and len({box[2:] for box in boxes}) == 1, boxes[0])
    check("and may reach over the edge of the picture", boxes[-1][1] + boxes[-1][3] > 640, boxes[-1])

    drawn = []

    class Mouth:
        def say(self, sound, first, most):
            total, begin = -(-len(sound) // SAMPLES), 0
            for size in (first, *[most] * total):
                if begin < total:
                    yield spoken(begin, min(begin + size, total))
                begin += size

    class Painter:
        side = 640

        def draw(self, at, movement, share, looks, brows=None):
            drawn.extend(zip(movement[:, 0].astype(int).tolist(), at, share))
            return np.stack([soft(640, 640, one) for one in at])

    talker = serve.Talker.__new__(serve.Talker)
    talker.first, talker.most, talker.sharp, talker.tools, talker.painter = 5, 40, None, serve.Tools(Mouth(), None), Painter()
    talker.neutral, talker.moods, talker.pictures, talker.count = "neutral", ("neutral",), count, 2 * count
    talker.folders, talker.to_picture, talker.points, talker.mouths = {}, squares, None, light.Mouths(squares)

    def said(total, wanted, base=20):
        """The records of a sentence of so many pictures."""
        drawn[:] = []
        out, wav = io.BytesIO(), io.BytesIO()
        soundfile.write(wav, np.zeros(total * SAMPLES, np.float32), 16000, format="WAV", subtype="PCM_16")
        service = serve.Service(out, talker, 88)
        service.speak(7, wav.getvalue(), base, (None, None), wanted)
        threading.Thread(target=service.draw_for_ever, daemon=True).start()
        records, deadline = [], time.monotonic() + 20
        while not (records and records[-1][0]["type"] == "done") and time.monotonic() < deadline:
            time.sleep(0.05)
            with service.lock:
                stream = io.BytesIO(out.getvalue())
            records = []
            while (record := read_record(stream)) is not None:
                records.append(record)
        return records

    for total in (88, 87, 1):
        records = said(total, True)
        frames = [header for header, _ in records[:-1]]
        numbers = list(range(0, total, 2))
        shown = [talker.due(20 + n) for n in numbers]
        check(f"of a light sentence of {total} every second picture is drawn and sent, each with its place, and then its end",
              [one["n"] for one in frames] == numbers == [n for n, _, _ in drawn] and [at for _, at, _ in drawn] == shown
              and [tuple(one["at"]) for one in frames] == [boxes[at] for at in shown]
              and all((one["type"], one["job"], one["side"], one["base"]) == ("frame", 7, 640, (20 + one["n"]) % 60) for one in frames)
              and (records[-1][0]["type"], records[-1][0]["frames"]) == ("done", total), f"{len(frames)} pictures")
        whole = [min(1, (n + 1) / serve.FADE_IN, (total - n) / serve.FADE_OUT) for n in numbers]
        check("which begins and ends as softly as any other", [share for _, _, share in drawn] == whole)
    records = said(88, True)
    seen = []
    for header, body in records[:-1]:
        left, top, width, height = header["at"]
        mouth = cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR_RGB)
        right, low = min(640, left + width), min(640, top + height)
        part = cv2.resize(mouth, (width, height), interpolation=cv2.INTER_CUBIC)[:low - top, :right - left]
        seen.append(psnr(part, soft(640, 640, talker.due(header["base"]))[top:low, left:right]))
    check("each is the picture itself at its place", min(seen) > 28, f"{min(seen):.0f} dB")
    size = np.mean([len(body) for _, body in records[:-1]])
    check("it has no more pixels than were settled", mouth.shape[0] * mouth.shape[1] <= light.PIXELS * 1.02, f"{mouth.shape[1]} x {mouth.shape[0]}, {size:.0f} bytes")
    records = said(12, False)
    check("any other sentence is what it was: every picture, whole, as JPEG, and nothing more in its header than what is told with each",
          [one["n"] for one, _ in records[:-1]] == list(range(12)) and all(list(one) == ["type", "job", "n", "base", "side", "brow", "pose", "level"] for one, _ in records[:-1])
          and all(body[:2] == b"\xff\xd8" and Image.open(io.BytesIO(body)).size == (640, 640) for _, body in records[:-1]))


def noise():
    """What is done to the small pictures before and after the network."""
    pick = np.random.default_rng(0)
    clean = [soft(160, 160) for _ in range(7)]
    for at, one in enumerate(clean):
        one[60:100, 10 + 12 * at:30 + 12 * at] = 250, 40, 40
    noisy = np.stack([(one + pick.normal(0, 1, one.shape)).clip(0, 255).round().astype(np.uint8) for one in clean])
    calm = hd.calm(noisy, 3)
    still = np.s_[110:150, 10:150]
    before, after = (float(np.abs(one[still] - clean[3][still].astype(np.float32)).mean()) for one in (noisy[3].astype(np.float32), calm))
    check("noise is averaged out where nothing moves", after < 0.6 * before, f"{before:.2f} to {after:.2f} of 255")
    moved = np.s_[60:100, 5:120]
    trace = float(np.abs(calm[moved] - clean[3][moved].astype(np.float32)).max())
    check("and what moves leaves no trace", trace < 12, f"{trace:.0f} of 255 at most")
    small = soft(160, 160).astype(np.float32)
    freckled = small.copy()
    freckled[40:44, 40:44] -= 20
    back = hd.give_back(cv2.resize(small, (480, 480), interpolation=cv2.INTER_CUBIC), freckled).astype(np.float32)
    lost = float((small - cv2.resize(back, (160, 160), interpolation=cv2.INTER_AREA))[40:44, 40:44].mean())
    check("a freckle that the network took for noise is given back", lost > 6, f"{lost:.0f} of 20")


def networks():
    """The two files of weights, on the processor, or what is said without them."""
    small, missing = soft(96, 96), missing_weights()
    for which in (WHOLE, MOUTH):
        if which[0] in missing:
            check(f"without weights/{which[0]} it is said in words for the user that there is no sharp picture", refusal(lambda: enlarger(which, "cpu")) == NO_WEIGHTS)
            continue
        with torch.no_grad():
            large = enlarger(which, "cpu")(torch.from_numpy(small).permute(2, 0, 1)[None].float() / 255)
        large = (large[0].permute(1, 2, 0).numpy().clip(0, 1) * 255).round().astype(np.uint8)
        near = psnr(cv2.resize(large, (96, 96), interpolation=cv2.INTER_AREA), small)
        check(f"{which[0]} makes a picture {which[2]} times as large, and it stays the same picture", large.shape == (96 * which[2],) * 2 + (3,) and near > 32, f"{near:.0f} dB")
    # The first time with another number of pictures takes long, and one is left at the end of many a sentence.
    counts, one = [], Mouth.__new__(Mouth)
    one.box = PART
    one.network = lambda x: counts.append(len(x)) or F.interpolate(x.float(), scale_factor=4)
    one.soft, one.lines = torch.full((3, 1, 5, 5), 1 / 25), torch.zeros(3, 1, 3, 3)
    drawn = torch.rand(3, 3, faces.SQUARE, faces.SQUARE)
    made = [one.sharpened(drawn[:count]) for count in (1, 3)]
    check("the mouth is always calculated for as many pictures at once", counts == [5, 5] and [len(some) for some in made] == [1, 3]
          and torch.equal(made[0][0], made[1][0]), counts)


def pace():
    def slow(*batches):
        """After how many batches it is too slow."""
        one = hd_live.Pace(25)
        for at, (seconds, begins) in enumerate(batches, 1):
            if one.slow(5, seconds, begins):
                return at
        return None

    even = lambda seconds, count: [(seconds, at == 0) for at in range(count)]  # noqa: E731
    check("fast enough for good, it goes on", slow(*even(0.19, 500)) is None)
    check("a little too slow is noticed after a while, much too slow at once", 20 < slow(*even(0.21, 500)) < 90 and slow(*even(0.6, 9)) == 1, f"{slow(*even(0.21, 500))} batches")
    check("one that takes long is borne when it was ahead, and at the beginning of a sentence", slow(*even(0.1, 9), (0.8, False), *even(0.1, 9)) is None and slow((0.45, True), *even(0.1, 9)) is None)
    check("not what was made ahead for the sentence before", slow(*even(0.1, 9), (0.6, True)) == 10)


def wishes():
    """When large pictures are drawn, with a clock and a card that are played."""
    free, made, told, wrong = [8], [], [], [None]

    class PlayedLarge:
        def __init__(self, folders, to_picture, side, points):
            if wrong[0]:
                raise wrong[0]
            made.append(self)

        def warm(self):
            pass

    kept = hd_live.Large, torch.cuda.mem_get_info, hd_live.REST_S
    hd_live.Large, torch.cuda.mem_get_info, hd_live.REST_S = PlayedLarge, lambda: (free[0] << 30, 16 << 30), 0.3
    try:
        def until(*states):
            """Whether exactly this is told next, within a few seconds."""
            end = time.monotonic() + 4
            while len(told) < len(states) and time.monotonic() < end:
                time.sleep(0.01)
            time.sleep(0.05)
            now, told[:] = [state + (f" {why}" if why else "") for state, why, _ in told], []
            return now == list(states) or print("      told", now, "and not", list(states))

        one = hd_live.Sharpness({}, None, 640, None, 25, lambda *said: told.append(said))
        check("nobody asked: nothing is loaded, nothing is told", until() and one.now is None and not made)
        one.want(True)
        check("asked for, they are loaded and drawn in", until("loading", "ready") and one.now is made[0])
        one.want(True)
        check("asked again it says so again", until("ready") and len(made) == 1)
        large = one.now
        one.took(large, False, 5, 0.9, True)
        check("too slow they become small at once, and come back by themselves", one.now is None and until("off slow", "ready") and one.now is made[0] and len(made) == 1)
        one.took(large, True, 5, 0.9, True)
        one.took(large, True, 5, 0.9, True)
        rested = until("off slow")
        one.want(False)
        check("no longer wanted while it rests, they are let go of", rested and until("off") and one.now is None and one.loaded is None)
        one.want(True)
        again = until("loading", "ready")
        one.took(one.now, False, 5, 0.9, True)
        one.want(False)
        time.sleep(1)
        check("no longer wanted the moment they are too slow, it says so and is quiet", again and [state for state, _, _ in told][-1:] == ["off"] and len(told) <= 2, told)
        told[:] = []
        free[0] = 1
        one.want(True)
        check("with too little free on the card they are not loaded", until("loading", "off memory", "loading"))
        free[0] = 8
        check("and are as soon as there is some", comes(one))
        told[:] = []
        free[0] = 0
        one.took(one.now, False, 5, 0.1, True)
        check("when the card gets full they are let go of", one.now is None)
        free[0] = 8
        check("and come back", comes(one))
        told[:] = []
        one.broke(one.now, RuntimeError("x"))
        check("what breaks is not tried again by itself", until("off failed") and not comes(one, 1))
        one.want(False)
        until("off")
        wrong[0] = Refused("This face has no sharp version yet.")
        one.want(True)
        check("a face without a sharp version says so", until("loading", "off none"))
        one.want(True)
        check("each time", until("off none"))
    finally:
        hd_live.Large, torch.cuda.mem_get_info, hd_live.REST_S = kept


class PlayedTalker:
    """A face without a card. Its pictures are noise, which is large as a JPEG."""

    folders, to_picture, points, count, moods, neutral = {}, None, None, 1, ("neutral",), "neutral"

    class painter:
        side = 640

    def __init__(self):
        import serve
        self.tools = serve.Tools(None, None)

    def say(self, sound, base, *how):
        for first in range(0, 100, 5):
            pictures = np.random.default_rng(first).integers(0, 255, (5, 640, 640, 3), np.uint8)
            yield range(first, first + 5), 100, pictures, None, [{}] * 5, None


def played_service():
    """The service on stdin and stdout with a played face, for `endings`."""
    import io
    import serve
    out = io.BufferedWriter(os.fdopen(os.dup(1), "wb", buffering=0), 1 << 20)
    service = serve.Service(out, PlayedTalker(), 88)
    threading.Thread(target=serve.listen, args=(os.fdopen(0, "rb"), lambda: service), daemon=True).start()
    service.send({"type": "ready"})
    service.draw_for_ever()


def endings():
    """That the service ends with its stdin, above all while nobody takes its pictures."""
    import io
    import soundfile
    from wire import read_record, write_record
    wav = io.BytesIO()
    soundfile.write(wav, np.zeros(16000, np.float32), 16000, format="WAV")

    def start():
        one = subprocess.Popen([sys.executable, "-I", "-B", "-c", f"import sys; sys.path.insert(0, {HERE!r}); import verify; verify.played_service()"],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        assert read_record(one.stdout)[0]["type"] == "ready"
        return one

    def ends(one, seconds=5):
        """How long it still ran, or None when it had to be killed. Its stdout stays open and unread."""
        began = time.monotonic()
        one.stdin.close()
        try:
            one.wait(seconds)
            return time.monotonic() - began
        except subprocess.TimeoutExpired:
            one.kill()
            one.wait()
            return None

    one = start()
    write_record(one.stdin, {"type": "speak", "job": 1}, wav.getvalue())
    kinds = [read_record(one.stdout)[0]["type"] for _ in range(20)]
    write_record(one.stdin, {"type": "cancel"})
    while (last := read_record(one.stdout)[0]["type"]) == "frame":
        pass
    check("it speaks, and is quiet once it was told to", set(kinds) == {"frame"} and last == "cancelled")
    write_record(one.stdin, {"type": "speak", "job": 2}, wav.getvalue())
    after = read_record(one.stdout)[0]
    check("and speaks again after that", (after["type"], after["job"], after["n"]) == ("frame", 2, 0), after)
    while read_record(one.stdout)[0]["type"] != "done":
        pass

    def worked():
        """How long its threads have been at work, in seconds."""
        with open(f"/proc/{one.pid}/stat") as file:
            return sum(map(int, file.read().rsplit(")", 1)[1].split()[11:13])) / os.sysconf("SC_CLK_TCK")

    time.sleep(0.5)
    before = worked()
    time.sleep(1.5)
    check("with nothing to say it sleeps", worked() - before < 0.05, f"{(worked() - before) / 1.5:.1%} of a processor")
    write_record(one.stdin, {"type": "speak", "job": 3}, wav.getvalue())
    read_record(one.stdout)
    took = ends(one)
    check("it ends with its stdin in the middle of a sentence", took is not None, f"{took or 0:.1f} s")

    for what, more in ("another sentence", {"type": "speak", "job": 2}), ("a word to be quiet", {"type": "cancel"}):
        one = start()
        write_record(one.stdin, {"type": "speak", "job": 1}, wav.getvalue())
        # The pipe is full long before that, and the service waits for somebody to take the next picture.
        time.sleep(1.5)
        write_record(one.stdin, more, wav.getvalue() if more["type"] == "speak" else b"")
        time.sleep(0.5)
        took = ends(one)
        check(f"it ends when nobody takes its pictures any more and {what} was still to come", took is not None, f"{took or 0:.1f} s")


def moods_of_a_face(folder):
    """How the moods of a face are read, and which are left out."""
    home = os.path.join(folder, "moody")
    small = clip_in(home)
    neutral = faces.load(hd.source(home))
    check("a face is read as it was saved", np.array_equal(neutral.pictures, np.stack(small)) and set(neutral.values) == set(faces.VALUES))
    baked = os.path.join(home, "baked")
    check("a face without moods has none", faces.moods(baked, neutral) == {})
    for mood in faces.MOODS:
        clip_in(os.path.join(home, "of", mood), shift=2 + faces.MOODS.index(mood))
        target = os.path.join(home, "moods", mood)
        os.makedirs(target)
        shutil.copyfile(os.path.join(home, "of", mood, "baked", faces.FILE), os.path.join(target, faces.FILE))
    found = faces.moods(baked, neutral)
    check("all of its moods are read, each with its own pictures", list(found) == list(faces.MOODS) and all(
        np.array_equal(face.pictures[1], soft(640, 640, 2 + at)) for at, face in enumerate(found.values())), list(found))
    clip_in(os.path.join(home, "longer"), count=7)
    shutil.copyfile(os.path.join(home, "longer", "baked", faces.FILE), os.path.join(home, "moods", "thinking", faces.FILE))
    with open(os.path.join(home, "moods", "amused", faces.FILE), "wb") as file:
        file.write(b"not a clip")
    check("one of another clip and one that is broken are left out, and the others stay",
          list(faces.moods(baked, neutral)) == [mood for mood in faces.MOODS if mood not in ("thinking", "amused")])
    # A face that fills most of the picture, and is shifted more than any mood does.
    calm = soft(640, 640, 1)
    far = np.exp(-(np.linspace(-1, 1, 640)[:, None] ** 2 + np.linspace(-1, 1, 640) ** 2) / 0.2).astype(np.float32)
    down, right = np.mgrid[:640, :640].astype(np.float32)
    mood = cv2.remap(calm, right, down + 40 * far, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    off = np.abs(mood.astype(int) - calm).mean()
    check("a mood may move much of the face", faces.lies_on(mood, calm) and faces.lies_on(calm, calm),
          f"{off:.1f} of 255")
    check("but not the edge of the picture, and it is no other picture", not faces.lies_on(np.roll(calm, 12, 0), calm)
          and not faces.lies_on(soft(640, 640, 40), calm))


def passages():
    """How a sentence passes from one mood into another, with a mouth and a painter that are played."""
    import serve
    from motion import SAMPLES
    drawn = []

    class Mouth:
        def say(self, sound, first, most):
            count = -(-len(sound) // SAMPLES)
            for at in range(0, count, most):
                yield spoken(at, min(at + most, count))

    class Painter:
        def draw(self, at, movement, share, looks, brows=None):
            drawn.append((list(movement[:, 0]), share, looks))
            return np.zeros((len(at), 4, 4, 3), np.uint8)

    talker = serve.Talker.__new__(serve.Talker)
    talker.first, talker.most, talker.sharp, talker.tools, talker.painter = 5, 40, None, serve.Tools(Mouth(), None), Painter()
    talker.neutral, talker.moods, talker.pictures, talker.count = "neutral", ("neutral", *faces.MOODS), 100, 200

    def said(count, mood, leaving):
        """The movement of the mouth, how much of it is seen, and how much of `mood`, for each picture of a sentence."""
        drawn[:] = []
        for _ in talker.say(np.zeros(count * SAMPLES, np.float32), 0, mood, leaving):
            pass
        mood = talker.known(mood)
        return [sum((list(part(*batch)) for batch in drawn), []) for part in (
            lambda moved, *_: moved, lambda _, share, __: share,
            lambda moved, _, looks: dict(looks).get(mood, np.zeros(len(moved), np.float32)).tolist())]

    def length(count, mood, leaving):
        arrived = said(count, mood, leaving)[2]
        return arrived.index(1.0) if arrived == sorted(arrived) and arrived[-1] == 1 else None

    took = {(mood, leaving): length(50, mood, leaving) for mood, leaving in (
        ("neutral", "neutral"), ("thinking", None), ("surprised", "concerned"), ("smile", None), (None, "smile"),
        ("amused", "smile"), ("surprised", "amused"))}
    check("a sentence passes into another mood over 8 pictures, and over 16 when a smile comes or goes, but not for surprise",
          list(took.values()) == [0, 8, 8, 16, 16, 16, 8], took)
    check("a short one gets there with its last picture", [length(count, "smile", None) for count in (1, 2, 6, 16, 17, 18)] == [0, 1, 5, 15, 16, 16])
    check("the mouth is not later for it", said(50, "amused", None)[:2] == said(50, None, None)[:2])


def eased_moods():
    """Moods that are not at their full strength at the beginning of a sentence, or do not keep it."""
    from serve import mixture

    def course(count, *how, only=slice(None)):
        looks, level = mixture(range(count)[only], count, *how)
        return {mood: share.tolist() for mood, share in looks}, level

    old = [min(1.0, n / 16) for n in range(100)]
    as_ever, level = course(100, "smile", "neutral", "neutral")
    check("without a strength and nothing to ease to, a sentence is mixed as it always was: two moods, the new one first, to the last bit",
          list(as_ever) == ["smile", "neutral"] and as_ever["smile"] == np.float32(old).tolist() == level.tolist()
          and as_ever["neutral"] == (1 - np.float32(old)).tolist())
    check("and with nothing to mix there is one", list(course(50, "smile", "smile", "neutral")[0]) == ["smile"])

    eased, level = course(150, "smile", "neutral", "neutral", 1.0, 0.35)
    steps = np.diff(level)
    check("a smile that eases rises as ever, stays whole until 1.8 s, and has fallen to what was asked for 1.5 s later",
          level[:46].tolist() == np.float32(old[:46]).tolist() and level[46] < 1 and np.all(steps[45:82] < 0) and np.allclose(level[83:], 0.35), level[[45, 64, 83, 149]].round(2).tolist())
    check("softly, and into the neutral mood", steps.min() > -0.03 and np.allclose(np.add(*eased.values()), 1) and list(eased) == ["smile", "neutral"], round(float(steps.min()), 3))
    check("a sentence that is over before that has it whole to its end", course(40, "smile", "neutral", "neutral", 1.0, 0.35)[1][-1] == 1)

    three, level = course(100, "surprised", "smile", "neutral", 0.35, 0.5)
    total = sum(np.asarray(share) for share in three.values())
    check("from a smile that has eased, the first picture is just as the page left it", {mood: round(share[0], 3) for mood, share in three.items()} == {"surprised": 0, "smile": 0.35, "neutral": 0.65})
    check("on the way there are three moods in it, which come to one, and nobody else", np.allclose(total, 1) and list(three) == ["surprised", "smile", "neutral"])
    counts = [len(course(100, "surprised", "smile", "neutral", 0.35, 0.5, only=slice(at, at + 5))[0]) for at in (0, 10, 60, 90)]
    check("and only as many as there have to be are taken", counts == [3, 1, 2, 2], counts)
    _, again = course(100, "smile", "smile", "neutral", 0.35, 0.35)
    check("the same smile once more rises from what was left of it, as slowly as a new one", round(float(again[0]), 3) == 0.35 and again[15] < 1 and again[16] == 1)
    none, level = course(100, None or "neutral", "smile", "neutral", 0.35, 1.0)
    check("back to the neutral one it says how much of that is there", round(float(level[0]), 3) == 0.65 and level[-1] == 1 and set(none) == {"neutral", "smile"})
    rest, level = course(100, "neutral", "neutral", "neutral", 0.2, 0.2)
    check("a face without that mood has the neutral one all the time", list(rest) == ["neutral"] and np.all(level == 1))


def brows_and_head():
    """What is made of the brows and the head in the sound: numbers only."""
    from motion import degrees
    from networks import MOTION
    from upper import FURTHEST, HELD, LARGER, Upper, raised

    pick, total = np.random.default_rng(4), 120
    # Somebody whose brows go up and down as in a sentence, 5 thousandths at most, and who turns his head by some degrees.
    way = np.convolve(pick.normal(0, 1, total + 20), np.hanning(12), "same")[10:-10]
    way *= 0.005 / np.abs(way).max()
    brows = np.asarray(HELD) + way[:, None, None] * np.float32([[[0, 1, 0]], [[0, -1, 0]]]).reshape(1, 2, 3)
    head = np.cumsum(pick.normal(0.05, 0.5, (total, 3)), 0)

    def said(brows, head, *pieces):
        one, at, out = Upper(len(brows)), 0, []
        for size in pieces:
            out.append(one(brows[at:at + size], head[at:at + size]))
            at += size
        return [np.concatenate(part) for part in zip(*out)]

    lifts, laid, turned = said(brows, head, total)
    up = raised(lifts)
    check("brows and head are at rest in the first picture of a sentence and in the last", not lifts[[0, -1]].any() and not laid[[0, -1]].any() and not turned[[0, -1]].any())
    check("in between the drawn brows are there all the time, so that they are not soft and sharp by turns", laid[8:-10].min() > 0.7 and np.abs(np.diff(laid)).max() < 0.25,
          f"{laid[8:-10].min():.2f} at least, by {np.abs(np.diff(laid)).max():.2f} from one picture to the next")
    calm = Upper(100)(np.tile(np.asarray(HELD), (100, 1, 1)), np.zeros((100, 3)))[1]
    check("and brows that do not move are not drawn at all", not calm.any())
    check("they go there and back without a jump", np.abs(np.diff(up, axis=0)).max() < 0.4 and np.abs(np.diff(turned, axis=0)).max() < 3,
          f"{np.abs(np.diff(up)).max():.2f} of the way, {np.abs(np.diff(turned, axis=0)).max():.1f} degrees")
    whole = way - way.mean()
    inside = slice(10, -12)
    like = np.corrcoef(up[inside], whole[inside])[0, 1]
    size = up[inside].std() * FURTHEST / (whole[inside].std() * LARGER)
    check("in between the brows move as with the average of the whole sentence, which nobody knows before its end", like > 0.95 and 0.8 < size < 1.1, f"{like:.3f}, {size:.2f} as far")
    pieces = said(brows, head, 5, 10, 20, 40, 45)
    check("it does not matter in which pieces a sentence comes", np.allclose(pieces[0], lifts, atol=1e-7) and np.allclose(pieces[1], laid) and np.allclose(pieces[2], turned))
    other = brows.copy()
    other[60:] += 0.01
    check("and nothing is changed by what is yet to come", np.array_equal(said(other, head, total)[0][:60], lifts[:60]))
    wild = said(brows + pick.normal(0, 0.05, brows.shape), head, total)[0]
    check("however they move, they never go further than the limit", np.abs(wild).max() <= FURTHEST and np.abs(raised(wild)).max() <= 1, f"{np.abs(wild).max():.4f} of {FURTHEST}")
    high = brows + np.float32([[[0, 0.006, 0]], [[0, -0.006, 0]]]).reshape(1, 2, 3)
    held = raised(said(np.concatenate([high] * 4), np.zeros((4 * total, 3)), 4 * total)[0])
    check("who holds them high all the time has them where they were filmed by and by", held[:60].mean() > 0.4 and abs(held[-150:-20].mean()) < 0.1, f"{held[:60].mean():.2f}, then {held[-150:-20].mean():.2f}")
    short = [said(brows[:count], head[:count], count) for count in (1, 2, 5)]
    check("a sentence of a single picture has them at rest too", not short[0][0].any() and all(np.isfinite(part).all() for one in short for part in one))

    motion = np.zeros((3, MOTION), np.float32)
    # Ditto's second angle is to the left, and the page's to the right.
    for picture, angles in enumerate(((0, 0, 0), (12, 0, 0), (0, 6, -9))):
        for which, angle in enumerate(angles):
            place = (angle + 97.5) / 3
            low = int(place)
            motion[picture, 1 + 66 * which:67 + 66 * which] = -100
            motion[picture, 1 + 66 * which + low] = np.log(1 - (place - low) + 1e-9)
            motion[picture, 1 + 66 * which + low + 1] = np.log(place - low + 1e-9)
    check("the angles are those the page counts in: down, to the right, and leaning to the right", np.allclose(degrees(motion), [[0, 0, 0], [12, 0, 0], [0, -6, -9]], atol=1e-3), degrees(motion).round(2).tolist())


def told_with_pictures():
    """What the page is told with each picture, and what the painter is given, with a mouth and a painter that are played."""
    import json
    import serve
    from motion import SAMPLES
    from upper import FURTHEST, HELD
    given = []

    class Mouth:
        def say(self, sound, first, most):
            count = -(-len(sound) // SAMPLES)
            for at in range(0, count, most):
                here = np.arange(at, min(at + most, count))
                brows = np.tile(np.asarray(HELD), (len(here), 1, 1))
                brows[:, 0, 1] += 0.004 * np.sin(here / 6)
                brows[:, 1, 1] -= 0.004 * np.sin(here / 6)
                yield np.zeros((len(here), 63), np.float32), brows, np.stack([3 * np.sin(here / 9), here * 0.01, here * -0.001], 1)

    class Painter:
        def draw(self, at, movement, share, looks, brows=None):
            given.append(brows)
            return np.zeros((len(at), 4, 4, 3), np.uint8)

    def said(count, brows=True, every=1, **how):
        talker = serve.Talker.__new__(serve.Talker)
        talker.first, talker.most, talker.sharp, talker.tools, talker.painter = 5, 40, None, serve.Tools(Mouth(), None, brows), Painter()
        talker.neutral, talker.moods, talker.pictures, talker.count = "neutral", ("neutral", "smile"), 100, 200
        given[:] = []
        return sum((told for *_, told, _ in talker.say(np.zeros(count * SAMPLES, np.float32), 0, "smile", None, every, **how)), [])

    whole = said(100, ease=0.35)
    check("with every picture the page is told how far the brows are up, how the head turns, and how much of the mood is in it",
          len(whole) == 100 and all(list(one) == ["brow", "pose", "level"] and len(one["pose"]) == 3 for one in whole)
          and max(one["brow"] for one in whole) > 0.3 and min(one["brow"] for one in whole) < -0.3
          and [whole[at]["level"] for at in (0, 8, 20, 99)] == [0.0, 0.5, 1.0, 0.35], whole[40])
    check("the first and the last picture have both at rest", all(one["brow"] == 0 and one["pose"] == [0, 0, 0] for one in (whole[0], whole[-1])))
    size = max(len(json.dumps(one, separators=(",", ":"))) for one in whole)
    check("in so few letters that a slow line does not feel it", size <= 60 and "-0.0," not in json.dumps(whole), f"{size} at most")
    check("the painter gets the same brows", np.allclose([(one[0, 1] - one[1, 1]) / 2 / FURTHEST for lifts, _ in given for one in lifts], [one["brow"] for one in whole], atol=0.006))
    light = said(100, every=2, ease=0.35)
    check("in a light sentence they are told and not drawn", light == whole[::2] and not any(one is not None for one in given))
    off = said(100, brows=False, ease=0.35)
    check("switched off, the brows are neither drawn nor told of, and the rest is", off == [{name: one[name] for name in ("pose", "level")} for one in whole]
          and not any(one is not None for one in given))


class NoCard(TorchFunctionMode):
    """Whatever asks for the card gets normal memory."""

    def __torch_function__(self, func, types, args=(), kwargs=None):
        kwargs = dict(kwargs or {})
        if func is torch.Tensor.cuda:
            return args[0]
        if str(kwargs.get("device", "")).startswith("cuda"):
            kwargs["device"] = "cpu"
        return func(*args, **kwargs)


def brows_in_pictures(root):
    """Where the drawn brows are laid on, small and sharp, with a face that is painted: skin, a fringe, and two brows."""
    import sharp
    from drawing import ABOVE, CELL, POINTS, Painter, carried, forehead, moving, oval
    from networks import use
    from upper import FURTHEST
    home = os.path.join(root, "ditto")
    if not os.path.isdir(os.path.join(home, "vendor", "ditto")):
        print("      (without an install in --root, the brows in a picture are not checked)")
        return
    use(home)

    def eyes_at(points, lean, middle, half):
        """Put the eyes of a head that leans by so many degrees into its points, and return where a place on it is."""
        turn = np.deg2rad(lean)
        along, up = np.array([np.cos(turn), np.sin(turn)]), np.array([np.sin(turn), -np.cos(turn)])
        for which, way in ((11, -half), (13, -half), (15, half), (16, half)):
            points[..., which, :2] = (way * along + np.subtract(middle, 256)) / 256
        return lambda across, above: np.array(middle) + across * along + above * up

    points = np.zeros((POINTS, 3), np.float32)
    for lean in (0, 20):
        place = eyes_at(points, lean, (276, 226), 50)
        band = forehead(points)
        seen = [float(band[tuple((place(across, above) // CELL).astype(int)[::-1])])
                for across, above in ((0, 0), (0, 60), (-50, 60), (50, 60), (170, 60), (-170, 60), (0, 150))]
        check(f"brows are looked for above the eyes of a head that leans by {lean} degrees, and never in the eyes", seen == [0, 1, 1, 1, 0, 0, 0], np.round(seen, 2).tolist())

    # The same head in two pictures, once upright and once leaning, larger and elsewhere.
    first, later = np.zeros((1, POINTS, 3), np.float32), np.zeros((1, POINTS, 3), np.float32)
    spots = eyes_at(first, 0, (256, 256), 50), eyes_at(later, 15, (270, 240), 55)
    mask = torch.zeros(1, 1, 128, 128)
    x, y = (spots[0](30, 60) // CELL).astype(int)
    mask[0, 0, y - 2:y + 3, x - 2:x + 3] = 1
    asked = torch.from_numpy(np.float32([[spots[1](33, 66), spots[1](-33, 66), spots[1](30, 90)]]))[None]
    found = carried(asked, later, first, mask)[0, 0, 0].tolist()
    check("where they are goes along with the head", found[0] > 0.99 and found[1:] == [0, 0], np.round(found, 2).tolist())

    pick = np.random.default_rng(2)
    skin = cv2.GaussianBlur(pick.normal(0, 60, (512, 512, 3)).astype(np.float32), (0, 0), 6) * 2 + 150
    # The fringe comes down to between the brows, and hangs over the end of one.
    fringe = np.zeros((512, 512, 1), np.float32)
    fringe[:150, 100:412:7] = fringe[:150, 101:412:7] = fringe[:205, 215:300:7] = fringe[:205, 216:300:7] = 1
    REST = 196

    def painted(rise, soft_by):
        face = skin.copy()
        for left in (166, 286):
            cv2.rectangle(face, (left, REST - 4), (left + 60, REST + 4), (40, 30, 30), -1)
        # Moved by parts of a pixel too.
        face = cv2.warpAffine(face, np.float32([[1, 0, 0], [0, 1, -rise]]), (512, 512), borderMode=cv2.BORDER_REPLICATE) if rise else face
        face = np.where(np.abs(np.arange(512) - REST)[:, None, None] < 45, face, skin)
        face = face * (1 - fringe) + 20 * fringe
        return cv2.GaussianBlur(face, (0, 0), soft_by) if soft_by else face

    values = {name: np.zeros((6, {"scale": 1, "t": 3, "exp": 63, "kp": 63}.get(name, 66)), np.float32) for name in faces.VALUES}
    values["scale"][:] = 1
    for name in ("pitch", "yaw", "roll"):
        values[name][:, 32:34] = 100
    eyes_at(values["kp"].reshape(6, POINTS, 3), 0, (256, 256), 60)
    filmed = np.stack([painted(0, 0).clip(0, 255).astype(np.uint8)] * 6)
    face = faces.Face(filmed, values, np.stack([np.eye(3)] * 6))
    egg, FULL = oval(), 10

    class Brush:
        """Draws the painted face anew, a little softer, with the brows as high as their points say, and a mouth."""
        lips, oval, drawn = np.zeros((1, 63), np.float32), torch.from_numpy(egg)[None, None], []

        def extractor(self, squares):
            return torch.zeros(len(squares), 32, 16, 64, 64)

        def stitch(self, _, after):
            return after

        def square(self, _, before, after):
            moved = (after - before).numpy()
            made = np.stack([painted(one, 1) for one in (moved[:, 1, 1] - moved[:, 2, 1]) / 2 / FURTHEST * FULL])
            made[:, 370:390, 210:270] = 200, 40, 40
            self.drawn.append(len(made))
            return torch.from_numpy(made / 255).float().permute(0, 3, 1, 2)

    painter = Painter(Brush(), {"neutral": face, "smile": face}, 1.0)
    painter.find_brows()
    where = painter.looks["neutral"].brows[0, 0].numpy()
    spot = lambda x, y: float(where[y // CELL, x // CELL])  # noqa: E731
    check("where the brows go is seen once for each mood, from drawings of the face itself", Brush.drawn == [4, 4] and where.shape == (128, 128))
    check("that is all of their way, and not the eyes, the forehead above or the hair in between", min(spot(x, y) for x in (180, 210, 300, 330) for y in (188, 196, 204)) > 0.95
          and max(spot(196, 256), spot(316, 256), spot(180, 120), spot(330, 120)) == 0 and spot(256, 160) < 0.15,
          [round(spot(x, y), 2) for x, y in ((180, 188), (330, 204), (196, 256), (330, 120), (256, 160), (256, 196))])
    check("two drawings that differ by a little noise have no brows that move", float(moving(torch.full((3, 512, 512), 0.5), 0.5 + torch.randn(3, 512, 512) * 0.01).max()) == 0)

    heights = np.float32([0, 0.1, 0.4, 1, -1])
    lifts = np.zeros((5, 2, 3), np.float32)
    lifts[:, 0, 1], lifts[:, 1, 1] = heights * FURTHEST, -heights * FURTHEST
    laid = np.float32([0, 1, 1, 1, 1])
    what = [0, 1, 2, 3, 4], np.zeros((5, 63), np.float32), [1.0] * 5, [("neutral", np.ones(5, np.float32))]
    still, moved = painter.draw(*what), painter.draw(*what, (lifts, laid))
    enlarge = sharp.enlarger
    try:
        sharp.enlarger = lambda *_: lambda small: F.interpolate(small.float(), scale_factor=4, mode="bilinear")
        large = hd_live.Large.__new__(hd_live.Large)
        large.pictures = {"neutral": [cv2.resize(one, (1920, 1920), interpolation=cv2.INTER_CUBIC) for one in filmed]}
        large.mouth = Mouth(face.to_picture, 512)
        large.brows = Brows(large.mouth.network, face.to_picture, 512, painter.looks["neutral"].still)
        large.unpacking = ThreadPoolExecutor(5)
        before = large.pictures["neutral"][3].copy()
        # What is unpacked is new each time; these are not, and are drawn into.
        sharps = [one.copy() for one in painter.draw(*what, (lifts, laid), large)]
    finally:
        sharp.enlarger = enlarge

    def high(picture):
        """How far up the end of the right brow is, which no hair hides."""
        side = len(picture) / 512
        rows = picture[int(166 * side):int(226 * side), int(315 * side):int(335 * side)].astype(float).mean((1, 2))
        weight = (rows < 90) * (90 - rows)
        return REST - (weight @ np.arange(len(rows)) / weight.sum() / side + 166)

    outside = egg == 0
    check("without them only the mouth is drawn", np.array_equal(still[0][outside], filmed[0][outside]) and not np.array_equal(still[0], filmed[0]))
    check("and so it is where they are at rest", np.array_equal(moved[0], still[0]))
    found = [high(one) - high(filmed[0]) for one in moved]
    check("the brows are drawn as high as they are raised, also when that is little", np.allclose(found, heights * FULL, atol=0.5), np.round(found, 1).tolist())
    check("the mouth is the one there is without them", np.array_equal(moved[3][300:], still[3][300:]) and not np.array_equal(still[3][300:], filmed[3][300:]))
    lines = [float(np.abs(np.diff(one[186:206, 176:216].astype(float), axis=0)).max()) for one in (filmed[0], cv2.GaussianBlur(filmed[0], (0, 0), 1), moved[1])]
    check("their lines are clearer than Ditto draws them, and no harder than they were filmed", lines[1] * 1.1 < lines[2] <= lines[0], np.round(lines).tolist())
    # They are at row 256. The place of the brows is kept in cells, and so fades out within one.
    eyes = np.s_[256 - ABOVE[0][0] + CELL:300]
    check("the eyes stay as they were filmed", np.array_equal(moved[3][eyes][outside[eyes]], filmed[3][eyes][outside[eyes]]))
    above = np.abs(moved[3][:140].astype(int) - filmed[3][:140]).max((1, 2))
    check("and so does the hair above them, but for a rim that nobody sees", not above[:110].any() and above.max() <= 5, f"{above.max()} of 255 at most")
    found = [high(one) - high(before) for one in sharps]
    check("the sharp pictures have them in the same places", np.allclose(found, heights * FULL, atol=0.5), np.round(found, 1).tolist())
    line = np.s_[int(247 * 3.75):int(275 * 3.75)]
    check("and their eyes as they were filmed too", np.array_equal(sharps[3][line], before[line]))


class Voiced:
    """One of two faces that are played: all its pictures are of one shade, by which they are told apart."""

    folders, to_picture, points, neutral, moods = {}, None, None, "neutral", ("neutral",)

    class painter:
        side = 64

    def __init__(self, shade, count, pause=0.0, turns=None):
        import serve
        self.shade, self.count, self.pause, self.turns, self.strengths = shade, count, pause, turns or Turns(), []
        self.tools = serve.Tools(None, None)

    def say(self, sound, base, mood, leaving, every, strong, ease, *_):
        self.strengths.append((strong, ease))
        total = -(-len(sound) * 25 // 16000)
        for first in range(0, total, 5):
            with self.turns.turn():
                time.sleep(self.pause)
            count = min(5, total - first)
            pictures = np.full((count, 64, 64, 3), self.shade, np.uint8)
            yield range(first, first + count), total, pictures, None, [{"level": 1.0}] * count, None


class Talk:
    """The service on two pipes, with faces that are played. `shades` has that of each by the name of its folder."""

    def __init__(self, shades, pause=0.0, slow=()):
        import serve
        import soundfile
        import io
        self.shades, self.turns, self.loads, self.slow, self.wrong, self.pieces = shades, Turns(), [], set(slow), {}, []
        self.records, self.changed = [], threading.Condition()
        # Bare numbers, which nobody closes: at the end of the first the service ends this process.
        source, self.into = os.pipe()
        out, sink = os.pipe()
        first = next(iter(shades))
        self.service = serve.Service(os.fdopen(sink, "wb", buffering=1 << 20), Voiced(shades[first], 40, pause, self.turns), 88, f"/faces/{first}/", self.load)
        self.pause = pause
        for work in (lambda: serve.listen(os.fdopen(source, "rb"), lambda: self.service), self.service.draw_for_ever, lambda: self.hear(os.fdopen(out, "rb"))):
            threading.Thread(target=work, daemon=True).start()
        self.wav = lambda count: (lambda file: soundfile.write(file, np.zeros(count * 640, np.float32), 16000, format="WAV") or file.getvalue())(io.BytesIO())

    def load(self, folder, go_on):
        name = os.path.basename(folder)
        self.loads.append(name)
        for _ in range(200 if name in self.slow else 3):
            go_on()
            with self.turns.turn():
                self.pieces.append(time.monotonic())
                time.sleep(0.01)
        if name in self.wrong:
            raise self.wrong[name]
        return Voiced(self.shades[name], 60, self.pause, self.turns)

    def hear(self, stream):
        from wire import read_record
        while (record := read_record(stream)) is not None:
            with self.changed:
                self.records.append((*record, time.monotonic()))
                self.changed.notify_all()

    def tell(self, header, body=b""):
        from wire import write_record
        with os.fdopen(os.dup(self.into), "wb") as file:
            write_record(file, header, body)

    def speak(self, job, count=10, **more):
        self.tell({"type": "speak", "job": job, **more}, self.wav(count))

    def ask(self, asked, *names):
        self.tell({"type": "faces", "asked": asked, "faces": [{"id": name.upper(), "baked": f"/faces/{name}"} for name in names]})

    def of(self, kind, job=None):
        with self.changed:
            return [one for one in self.records if one[0]["type"] == kind and job in (None, one[0].get("job"))]

    def until(self, right, seconds=5):
        with self.changed:
            return self.changed.wait_for(right, seconds)

    def done(self, job):
        return self.until(lambda: any(header["type"] in ("done", "error") and header.get("job") == job for header, *_ in self.records))

    def told(self, asked):
        """What "faces" was answered with, by the face."""
        return {header["id"]: header["state"] for header, *_ in self.of("face") if header["asked"] == asked}

    def answered(self, asked, **states):
        return self.until(lambda: self.told(asked) == states)

    def shown(self, job):
        """Whose pictures the job has, and on which picture of the clip it begins and ends."""
        frames = self.of("frame", job)
        shades = {name for name, shade in self.shades.items() for _, body, _ in frames
                  if abs(cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR).mean() - shade) < 8}
        return "".join(sorted(shades)), len(frames), frames[0][0]["base"], frames[-1][0]["base"]


def two_faces():
    """One or two faces in one service: which are up, whose a sentence is, and what one of them never does to the other."""
    import gc
    import weakref
    shades = {"a": 40, "b": 120, "c": 200}
    one = Talk(shades)
    one.speak(1, 12, base=3)
    one.speak(2, 12)
    old = one.done(2) and one.shown(1), one.shown(2)
    check("started for one face and never told of another, it speaks as it always did: the clip goes on, no face is named, and nothing else is said",
          old == (("a", 12, 3, 14), ("a", 12, 15, 26)) and {header["type"] for header, *_ in one.records} == {"frame", "done"}
          and all(list(header) == ["type", "job", "n", "base", "side", "level"] for header, *_ in one.of("frame")) and not one.loads, old)
    first = one.service.seats["/faces/a"].talker
    whole = list(first.strengths)
    one.speak(101, 5, base=27, mood="smile", fromLevel=0.35, ease=0.5)
    one.speak(102, 5, base=22, ease=0)
    one.done(102)
    check("its moods are whole and stay so, unless a sentence says how strong they are", whole == [(1.0, 1.0)] * 2
          and first.strengths[2:] == [(0.35, 0.5), (1.0, 0)], first.strengths)

    one.ask(1, "a", "b")
    check("told of a second one it loads that alone, and says so of each", one.answered(1, A="ready", B="ready") and one.loads == ["b"], one.told(1))
    one.speak(3, 10, face="B", base=50)
    one.speak(4, 10, face="A")
    one.speak(5, 10, face="B")
    one.speak(6, 10)
    said = one.done(6) and [one.shown(job) for job in (3, 4, 5, 6)]
    check("each sentence is said by its own face, in the order they came, and each clip goes on for itself",
          said == [("b", 10, 50, 59), ("a", 10, 27, 36), ("b", 10, 0, 9), ("a", 10, 37, 6)]
          and [header["job"] for header, *_ in one.of("done")][-4:] == [3, 4, 5, 6], said)

    one.ask(2, "b", "a")
    check("changing places loads nothing", one.answered(2, A="ready", B="ready") and one.loads == ["b"])
    one.speak(7, 5)
    check("and the other one is the first then", one.done(7) and one.shown(7)[0] == "b")

    gone = weakref.ref(one.service.seats["/faces/b"].talker)
    one.ask(3, "a", "c")
    one.speak(8, 10, face="A")
    changed = one.answered(3, A="ready", C="ready") and one.done(8)
    check("changing one of them leaves the other as it is, and lets go of what it had", changed and one.loads == ["b", "c"] and one.shown(8) == ("a", 10, 7, 16)
          and (gc.collect() is None or True) and gone() is None, one.loads)
    one.speak(9, 5, face="C")
    one.speak(10, 5, face="B")
    check("the new one speaks, and for one that is gone there is an error with that sentence and nothing else",
          one.done(9) and one.shown(9)[0] == "c" and one.done(10) and one.of("error", 10) != [] and one.of("frame", 10) == [])

    one.wrong["b"] = ValueError("Cannot load file containing pickled data")
    one.ask(4, "a", "b")
    failed = one.answered(4, A="ready", B="failed") and one.of("face")[-1][0]["message"]
    one.speak(11, 5, face="A")
    check("one that cannot be loaded says so in words for the user, and the other speaks on", one.done(11) and one.shown(11)[0] == "a"
          and failed == "This face could not be loaded. Its files may be damaged.", failed)
    for error, start in (Full("The graphics card is too full."), "The graphics card"), (Refused("No."), "No."), (MemoryError(), "There is too little free memory"):
        one.wrong["b"] = error
        one.ask(asked := one.service.asked + 1, "a", "b")
        check(f"so it does when that is a {type(error).__name__}", one.answered(asked, A="ready", B="failed") and one.of("face")[-1][0]["message"].startswith(start))
    del one.wrong["b"]
    one.ask(8, "a", "b")
    check("asked for once more it is tried again", one.answered(8, A="ready", B="ready"))

    # Both change at once, and then one is left.
    one.ask(9, "c")
    one.speak(12, 5)
    left = one.answered(9, C="ready")
    one.speak(13, 5)
    check("with neither of those that were up the service stays, and says a sentence once the new one is there", left and one.done(13) and one.shown(13)[0] == "c")


def two_at_work():
    """That what is loaded beside does not hold up a sentence, and what is dropped of two faces."""
    shades = {"a": 40, "b": 120, "c": 200}
    one = Talk(shades, pause=0.04, slow=("b", "c"))
    one.speak(1, 100)
    one.until(lambda: len(one.of("frame", 1)) >= 10)
    one.ask(1, "a", "b")
    one.done(1)
    times = [at for *_, at in one.of("frame", 1)]
    longest = max(after - before for before, after in zip(times, times[1:]))
    during = sum(times[0] < at < times[-1] for at in one.pieces)
    check("a sentence that is under way while the second face is loaded never waits for more than one piece of that", len(times) == 100 and longest < 0.12 and during > 10,
          f"{longest * 1000:.0f} ms between two pictures at most, {during} pieces meanwhile")
    one.ask(2, "a", "c")
    begun = one.until(lambda: "c" in one.loads, 1)
    check("one that is given up while it loads makes room for the next at once", begun and one.service.wanted == {"A": "/faces/a", "C": "/faces/c"})
    one.slow.clear()
    one.ask(3, "a", "b")
    check("and never says that it is there", one.answered(3, A="ready", B="ready") and not any(
        header["id"] == "C" or header["asked"] < 3 and header["id"] == "B" for header, *_ in one.of("face")), [header for header, *_ in one.of("face")])

    for job, face in (2, "A"), (3, "B"), (4, "A"):
        one.speak(job, 50, face=face)
    one.until(lambda: one.of("frame", 2))
    one.tell({"type": "cancel"})
    one.until(lambda: one.of("cancelled"))
    one.speak(5, 5, face="B")
    kinds = one.done(5) and [header.get("job") for header, *_ in one.records[[header["type"] for header, *_ in one.records].index("cancelled") + 1:]]
    check("being told to be quiet drops the sentences of both", set(kinds) == {5} and one.shown(5)[0] == "b", kinds)

    for job, face in (6, "B"), (7, "A"), (8, "B"), (9, "A"):
        one.speak(job, 40, face=face)
    one.until(lambda: one.of("frame", 6))
    one.ask(4, "a")
    check("a face that is let go of takes its sentences with it, also the one it is at, and those of the other are said", one.done(9)
          and [len(one.of("frame", job)) for job in (7, 8, 9)] == [40, 0, 40] and len(one.of("frame", 6)) < 40 and not one.of("done", 6))

    # Large pictures.
    sharp = one.service.seats["/faces/a"].talker.sharp
    sharp.want = lambda wanted: asked.append(wanted) or setattr(sharp, "wanted", wanted)
    asked = []
    one.tell({"type": "hd", "on": True})
    one.until(lambda: asked == [True])
    one.ask(5, "a", "b")
    one.answered(5, A="ready", B="ready")
    one.tell({"type": "hd", "on": True})
    one.until(lambda: one.of("hd"))
    check("the large pictures of one face are let go of when a second comes, and there are none while both are there",
          asked == [True, False] and [(header["state"], header["why"]) for header, *_ in one.of("hd")] == [("off", "double")], (asked, one.of("hd")))
    one.ask(6, "a")
    one.answered(6, A="ready")
    one.tell({"type": "hd", "on": True})
    check("with one again they can be had again", one.until(lambda: asked == [True, False, True]))


class Clock:
    """A time that goes on only while something takes time, with what is to happen at which moment of it."""

    def __init__(self):
        self.now, self.plans, self.count = 1000.0, [], 0

    def monotonic(self):
        return self.now

    def at(self, when, what):
        self.count += 1
        heapq.heappush(self.plans, (when, self.count, what))

    def take(self, seconds):
        end = self.now + seconds
        while self.plans and self.plans[0][0] <= end:
            when, _, what = heapq.heappop(self.plans)
            self.now = max(self.now, when)
            what()
        self.now = max(self.now, end)


class Conversation:
    """The service at work for a page, both played on a clock of their own: a computer that manages `pace` pictures a second, and
    takes `window` seconds longer for each window of movement. `tells` is whether the page says what is heard. With `more` there are
    large pictures, and a few of them take so many seconds longer."""

    # The longest the page of a slow computer waits for the first picture, and for how many pictures it lets the last one stand.
    CAP, HOLD = 1.2, 8

    def __init__(self, pace, window=0.05, tells=True, faces=1, cap=CAP, hold=HOLD, more=None):
        import serve
        from motion import SAMPLES
        self.pace, self.window, self.tells, self.cap, self.hold, self.clock = pace, window, tells, cap, hold, Clock()
        self.records, self.sounds, self.first, self.brows, self.steps, self.larges = [], {}, {}, [], [], []
        self.serve, self.samples, self.kept = serve, SAMPLES, (serve.time, serve.write_record)
        serve.time, serve.write_record = self.clock, self.sent
        tools = serve.Tools(self, None)
        self.sparing = getattr(tools, "sparing", None)
        self.service = serve.Service(None, self.face(tools), 88, "A")
        for name in "BC"[:faces - 1]:
            self.service.sit(name, self.face(tools))
        self.service.wanted = {name: name for name in "ABC"[:faces]}
        self.more, self.rests, self.free = more, 0, torch.cuda.mem_get_info
        if more is not None:
            torch.cuda.mem_get_info = lambda: (8 << 30, 16 << 30)
            self.sharp = hd_live.Sharpness.__new__(hd_live.Sharpness)
            self.sharp.fps, self.sharp.changed, self.sharp.lately, self.sharp.loaded = 25, threading.Condition(), [0.0, 0.0], object()
            self.sharp.give_up = self.given_up
            self.be_large()
        # What is handed on is done at once, on this thread, so that every run is the same.
        inline = type("Inline", (), {"submit": lambda _, work, *what: work(*what), "map": lambda _, work, *lists: map(work, *lists)})()
        self.service.sender = self.service.encoders = inline

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.serve.time, self.serve.write_record = self.kept
        torch.cuda.mem_get_info = self.free

    def be_large(self):
        """What the thread of the large pictures does when they are loaded, and again after each rest."""
        self.sharp.now, self.sharp.trouble, self.sharp.paces = self.sharp.loaded, None, (hd_live.Pace(25), hd_live.Pace(25))

    def given_up(self, large, *trouble):
        if self.sharp.now is large:
            self.sharp.now, self.sharp.trouble, self.rests = None, trouble, self.rests + 1
            self.clock.at(self.clock.now + hd_live.REST_S * self.rests, self.be_large)

    def try_out(self):
        """What the service does before it says that it is ready."""
        talker = self.service.seats["A"].talker
        for _ in range(2):
            self.serve.try_out(talker, np.ones(60 * 640, np.float32), 88)

    def face(self, tools):
        talker = self.serve.Talker.__new__(self.serve.Talker)
        talker.first, talker.most, talker.sharp, talker.tools, talker.painter = 5, 40, None, tools, self
        talker.neutral, talker.moods, talker.pictures, talker.count = "neutral", ("neutral", "smile"), 100, 200
        talker.folders, talker.to_picture, talker.points = {}, None, None
        return talker

    # The networks of the movement, and what draws.
    side = 8

    class mover:
        size = 1.0

    def say(self, sound, first, most):
        total, said, size = -(-len(sound) // self.samples), 0, first
        while said < total:
            self.clock.take(self.window)
            yield spoken(said, min(said + size, total))
            said, size = said + size, min(2 * size, most)

    def draw(self, at, movement, share, looks, brows=None, large=None):
        self.clock.take(5 / self.pace + (self.more if large else 0))
        self.brows.append(brows is not None)
        self.larges.append(large is not None)
        return np.zeros((len(at), 8, 8, 3), np.uint8)

    # The page.
    def sent(self, _, header, body=b""):
        self.records.append((self.clock.now, dict(header)))
        if header["type"] == "frame" and header["job"] not in self.first:
            self.first[header["job"]] = self.clock.now
            self.begin(header["job"], self.clock.now)
        if self.sparing is not None and (not self.steps or self.steps[-1] != self.sparing.every):
            self.steps.append(self.sparing.every)

    def talk(self, *replies, make=0.4, rest=1.0, wish=None):
        """Replies, each a list of sentences by their seconds. The voice needs `make` seconds for one, and there is a `rest` behind a
        reply. The mouth of the first sentence is waited for, and the others follow without a gap where their sound is there."""
        import io
        import soundfile
        job, self.replies = 0, []
        for at, reply in enumerate(replies):
            self.replies.append([])
            for seconds in reply:
                job += 1
                self.sounds[job] = {"seconds": seconds, "face": "ABC"[at % len(self.service.wanted)], "start": None}
                self.replies[-1].append(job)

        def ask(which):
            for at, job in enumerate(self.replies[which]):
                self.clock.at(self.clock.now + make * (at + 1), lambda job=job: say(job))

        def say(job):
            sound, wav = self.sounds[job], io.BytesIO()
            soundfile.write(wav, np.ones(round(sound["seconds"] * 16000), np.float32) * 0.1, 16000, format="WAV")
            sound["made"] = self.clock.now
            self.service.speak(job, wav.getvalue(), None, ("smile", None), False, sound["face"], *[(1.0, 1.0), wish][:2 if wish else 1])
            self.clock.at(self.clock.now + self.cap, lambda: self.begin(job, self.clock.now))

        self.ask, self.rest = ask, rest
        ask(0)
        while self.clock.plans or self.service.waiting:
            if self.service.waiting:
                self.service.draw(*self.service.following())
            else:
                self.clock.take(max(0.0, self.clock.plans[0][0] - self.clock.now))
        return self

    def begin(self, job, when):
        """The sound of a sentence may begin."""
        sound = self.sounds[job]
        reply = next(reply for reply in self.replies if job in reply)
        at = reply.index(job)
        if sound["start"] is not None or "made" not in sound:
            return
        before = self.sounds[reply[at - 1]] if at else None
        if before is not None and before["start"] is None:
            return
        # The way of the picture, and the moment by which the mouth leads.
        sound["start"] = max(when + 0.13, before["start"] + before["seconds"]) if before else when + 0.13
        end = sound["start"] + sound["seconds"]
        if self.tells:
            self.clock.at(sound["start"], lambda: self.service.heard(job, 0.0))
            self.clock.at(end, lambda: self.service.heard(job, None))
        if at + 1 < len(reply):
            behind = reply[at + 1]
            self.clock.at(max(end - 0.05, self.sounds[behind].get("made", end) + 0.01), lambda: self.begin(behind, 0.0))
        elif (which := self.replies.index(reply) + 1) < len(self.replies):
            self.clock.at(end + self.rest, lambda: self.ask(which))

    def numbers(self, job):
        return [header["n"] for _, header in self.records if header["type"] == "frame" and header["job"] == job]

    def seen(self, job):
        """In how much of a sentence the mouth is shown: whether at a picture's moment there is that one, or one shortly before it."""
        sound, there = self.sounds[job], [(when, header["n"]) for when, header in self.records if header["type"] == "frame" and header["job"] == job]
        total = round(sound["seconds"] * 25)
        return sum(any(at - self.hold <= n <= at and when + 0.03 <= sound["start"] + at / 25 + 0.04 for when, n in there) for at in range(total)) / total

    def stands(self, job):
        """For how many pictures at most the mouth of a sentence stays as it is, because the next one is not there."""
        sound, there = self.sounds[job], [(when, header["n"]) for when, header in self.records if header["type"] == "frame" and header["job"] == job]
        return max(at - max((n for when, n in there if n <= at and when + 0.03 <= sound["start"] + at / 25 + 0.04), default=-1) for at in range(round(sound["seconds"] * 25)))

    def held(self, job):
        return self.sounds[job]["start"] - self.sounds[job]["made"]


REPLIES = [4.0, 3.0, 5.0], [2.0, 4.0], [6.0, 3.0, 3.0, 4.0], [3.0, 5.0]


def keeping_up():
    """Sentences on computers of every speed: which pictures are drawn, and whether the mouth is there with the voice."""
    import contextlib
    import io
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        with Conversation(60) as fast:
            fast.talk(*REPLIES)
        slower, warm = {}, {}
        for found in slower, warm:
            for pace, window in (20, 0.1), (15, 0.35), (12, 0.1), (8, 0.1):
                with Conversation(pace, window, faces=3) as found[pace]:
                    if found is warm:
                        found[pace].try_out()
                    found[pace].talk(*REPLIES)
    jobs = range(1, sum(map(len, REPLIES)) + 1)
    totals = {job: round(seconds * 25) for job, seconds in zip(jobs, sum(REPLIES, []))}
    check("a computer that keeps up draws every picture of every sentence, and says nothing new",
          all(fast.numbers(job) == list(range(totals[job])) for job in jobs) and fast.steps == [1]
          and {tuple(header) for _, header in fast.records} == {("type", "job", "n", "base", "side", "brow", "pose", "level"), ("type", "job", "frames", "firstMs", "ms")}
          and min(map(fast.seen, jobs)) == 1)
    for pace in slower:
        cold, one = slower[pace], warm[pace]
        seen = [[round(each.seen(job), 2) for job in jobs] for each in (cold, one)]
        check(f"one that manages {pace} pictures a second shows the mouth with nearly all that is said, from the first sentence on when it was tried out before",
              min(seen[1]) > 0.75 and np.mean(seen[1]) > 0.95, seen[1])
        check("without that it takes a part of the first sentence", min(seen[0]) > 0.6 and min(seen[0][2:]) > 0.75 and np.mean(seen[0]) > 0.9, seen[0])
        check("it settles on every so-manyth picture and never goes back and forth", all(each.steps == sorted(set(each.steps)) and 25 / pace <= each.steps[-1] <= 4 for each in (cold, one)),
              (cold.steps, one.steps))
        frames = {job: [header for _, header in one.records if header["type"] == "frame" and header["job"] == job] for job in jobs}
        check("each sentence ends with its last picture and is done once", [header["job"] for _, header in one.records if header["type"] == "done"] == list(jobs)
              and all(one.numbers(job)[-1] == totals[job] - 1 and one.numbers(job) == sorted(set(one.numbers(job))) for job in jobs))
        check("its pictures have their brows, and their place in the clip", all(one.brows)
              and all(len({(header["base"] - header["n"]) % 200 for header in some}) == 1 for some in frames.values()))
        held = [round(one.held(reply[0]), 2) for reply in one.replies]
        check("no speech is held back for longer than was settled", max(held) < Conversation.CAP + 0.14, held)
    told = [header for _, header in slower[12].records if "every" in header]
    check("what it settled on is said once, with the end of a sentence and in a line for the log", [one["every"] for one in told] == [3]
          and 5 < told[0]["perSecond"] < 14 and "every 3rd picture of the lips is drawn" in said.getvalue(), told)


def large_in_time():
    """Large pictures on computers of every speed: with each wish they come where they are in time, and never at the cost of the lips."""
    import contextlib
    import io
    import serve
    said, jobs = io.StringIO(), range(1, sum(map(len, REPLIES)) + 1)

    def talk(pace, more, wish, tried=True, window=0.05):
        with contextlib.redirect_stdout(said), Conversation(pace, window, more=more) as one:
            if tried:
                one.try_out()
                one.larges.clear()
            one.service.seats["A"].talker.sharp = one.sharp if more is not None else None
            return one.talk(*REPLIES, wish=wish)

    def drawn(one):
        return [one.numbers(job) for job in jobs]

    fast = {wish: talk(60, 0.05, wish) for wish in (None, serve.ALL, serve.FEWER)}
    small = {wish: drawn(talk(60, None, wish)) for wish in fast}
    check("on a computer that keeps up all are large, and they are the same ones that it would draw small: with fewer it is every second",
          all(all(one.larges) and one.rests == 0 and drawn(one) == small[wish] for wish, one in fast.items()), {wish: sum(one.larges) for wish, one in fast.items()})
    check("the large ones say nothing of how it manages the small ones", all(one.steps == [1] for one in fast.values()))
    # A batch of large ones takes 350 ms here: longer than the sound of 5 pictures, and shorter than that of 10.
    fewer, without = talk(25, 0.15, serve.FEWER), talk(25, 0.15, None)
    check("one that is too slow for every large picture still has every second one", all(fewer.larges) and drawn(fewer) == small[serve.FEWER] and max(map(fewer.stands, jobs)) <= 2)
    check("without a wish it has the small ones", without.rests > 0 and not any(without.larges[2:]) and min(map(without.seen, jobs)) == 1, sum(without.larges))
    long = talk(40, 0.1, serve.FEWER, window=0.15)
    check("that it listens to a sentence for long does not count against the large ones", all(long.larges) and max(map(long.stands, jobs)) <= 2, sum(long.larges))
    # From one that is a little too slow for every second large picture to one that does not even manage every second small one.
    for pace, more in (20, 0.2), (15, 0.1), (12, 0.05), (8, 0.2):
        found = []
        for wish in None, serve.FEWER:
            large, small = talk(pace, more, wish), talk(pace, None, wish)
            found.append(([large.stands(job) for job in jobs], [small.stands(job) for job in jobs], sum(large.larges), large.rests, large.steps == small.steps))
        check(f"one that manages {pace} small pictures a second falls back to those before a picture is late, and its lips are as they would be without large ones",
              all(large == small and count <= 1 and rests >= 1 and same for large, small, count, rests, same in found), found)
    cold = [(talk(pace, more, serve.FEWER, False), talk(pace, None, serve.FEWER, False)) for pace, more in ((20, 0.2), (12, 0.05), (8, 0.2))]
    check("where it was not tried out before, there is one batch of large ones to find out", all(sum(large.larges) == 1 and large.larges[0] and min(large.seen(job) - small.seen(job) for job in jobs) > -0.1
                                                                                             for large, small in cold), [[sum(large.larges), min(map(large.seen, jobs))] for large, _ in cold])
    check("why is in the log", "large pictures given up: the last ones took" in said.getvalue() and "large pictures given up: the small ones take" in said.getvalue()
          and "large pictures given up: drawing is too slow" in said.getvalue())


def heard_already():
    """What is not drawn any more: what is over, what comes too late, and all after a word to be quiet. And what a sentence can ask for."""
    import serve
    with Conversation(12, tells=False, cap=9) as one:
        talker = one.service.seats["A"].talker
        one.talk([4.0], wish=serve.ALL)
        check("a sentence can ask for every picture, however late", one.numbers(1) == list(range(100)) and one.steps == [1], one.steps)
        one.records.clear()
        numbers = [n for some, *_ in talker.say(np.ones(100 * 640, np.float32), 0, None, None, 1, 1.0, 1.0, serve.FEWER) for n in some]
        check("or for fewer than every one", numbers == [*range(0, 98, 2), 99], numbers[-3:])
        talker.sharp = type("Sharp", (), {"now": object(), "took": lambda *_: None, "look_ahead": lambda *_: None})()
        one.more = 0
        drawn = [(list(some), large, work) for some, _, _, large, _, work in talker.say(np.ones(20 * 640, np.float32), 0, None, None, 1, 1.0, 1.0, serve.FEWER)]
        check("which are large too, where there are large ones", all(large is talker.sharp.now for _, large, _ in drawn)
              and [(some, work) for some, _, work in drawn] == [([0, 2, 4, 6, 8], (10, 2)), ([10, 12, 14, 16, 19], (10, 2))], drawn)
        light = [large for *_, large, _, _ in talker.say(np.ones(20 * 640, np.float32), 0, None, None, 3)]
        check("but for a page in Light mode they never are", light and not any(light), light)
        talker.sharp = None

    def cut(at, how, *seconds):
        """A few sentences at 60 pictures a second, with something that happens so long after the first was sent."""
        with Conversation(60, tells=False) as one:
            one.clock.at(one.clock.now + 0.4 + at, lambda: how(one.service))
            one.talk(seconds or (8.0, 2.0))
        return one

    one = cut(1.0, lambda service: service.heard(1, None))
    done = [header for _, header in one.records if header["type"] == "done"]
    check("a sentence that is not wanted any more is not drawn to its end, is done all the same, and the next one is whole",
          len(one.numbers(1)) < 70 and [header["job"] for header in done] == [1, 2] and done[0]["frames"] == 200 and one.numbers(2) == list(range(50)), len(one.numbers(1)))
    check("nothing is kept of any of them", one.service.clocks == {})
    one = cut(1.0, lambda service: service.heard(2, None))
    done = [header for _, header in one.records if header["type"] == "done"]
    check("one that was over before it was begun has no picture", len(one.numbers(1)) == 200 and one.numbers(2) == []
          and [(header["job"], header["firstMs"]) for header in done][1:] == [(2, 0)], done[1:])
    one = cut(0.5, lambda service: service.heard(1, 4.0))
    numbers = one.numbers(1)
    gap = max(after - before for before, after in zip(numbers, numbers[1:]))
    check("where the sound is far ahead the pictures go on from there, up to the last one", numbers[-1] == 199 and 60 < gap < 110 and sorted(set(numbers)) == numbers, gap)
    one = cut(1.0, lambda service: service.heard(2, 2.0), 4.0, 8.0)
    check("and where it is far on at the beginning, they begin there", 60 < one.numbers(2)[0] < 90 and one.numbers(2) == list(range(one.numbers(2)[0], 200)), one.numbers(2)[0])
    one = cut(0.5, lambda service: service.heard(1, -0.1))
    check("a word of what is heard changes nothing while all is in time", one.numbers(1) == list(range(200)))
    one = cut(0.5, lambda service: service.cancel())
    check("a word to be quiet still drops all of a sentence", len(one.numbers(1)) < 40 and not any(header["type"] == "done" and header["job"] == 1 for _, header in one.records), len(one.numbers(1)))


def card_turns():
    """The order in which two threads get the card, and what there has to be for a further face."""
    turns, order, over = Turns(), [], []

    def work(name, pause, count):
        for _ in range(count):
            with turns.turn():
                order.append(name)
                time.sleep(pause)
        over.append(name)

    both = [threading.Thread(target=work, args=some) for some in (("batch", 0.004, 60), ("piece", 0.001, 60))]
    for some in both:
        some.start()
    for some in both:
        some.join()
    text = "".join(name[0] for name in order)
    check("the card goes to one after the other: never two pieces between two batches, nor the other way round", "pp" not in text.strip("p") and "bb" not in text.strip("b"), text[:20])
    broken = Turns()
    try:
        with broken.turn():
            raise KeyError
    except KeyError:
        pass
    with broken.turn():
        check("what fails in its turn gives it back", True)
    names = "mem_get_info", "memory_reserved", "memory_allocated"
    kept = [getattr(torch.cuda, name) for name in names]
    try:
        def left(free, reserved, used):
            for name, value in zip(names, ((free << 20, 16 << 30), reserved << 20, used << 20)):
                setattr(torch.cuda, name, lambda value=value: value)
            try:
                need_room_beside()
            except Full as full:
                return str(full)
            return ""
        check("a further face is refused when the card is too full for it, with what PyTorch has to spare counted as free",
              left(1100, 0, 0) == left(500, 900, 300) == "" and left(500, 900, 600).startswith("The graphics card is too full for another face") and "0.8 of 16 GB" in left(500, 900, 600),
              left(500, 900, 600))
    finally:
        for name, value in zip(names, kept):
            setattr(torch.cuda, name, value)


def loaded_beside(root, folder):
    """A further face from its files, with the networks and the card played: what is read, in which pieces, and what is refused."""
    import serve
    home = os.path.join(root, "ditto")
    if not os.path.isdir(os.path.join(home, "vendor", "ditto")):
        print("      (without an install in --root, reading a further face is not checked)")
        return
    from networks import use
    use(home)
    face = os.path.join(folder, "beside")
    clip_in(face)
    for mood in ("smile", "amused"):
        shutil.copytree(os.path.join(face, "baked"), os.path.join(face, "moods", mood))
    still = os.path.join(folder, "beside-still")
    clip_in(still)

    class Brush:
        lips, seen = np.ones((1, 63), np.float32), []

        def extractor(self, squares):
            self.seen.append(len(squares))
            return torch.zeros(len(squares), 32, 16, 64, 64)

        def stitch(self, _, after):
            return after

        def square(self, _, before, after):
            return torch.zeros(len(before), 3, faces.SQUARE, faces.SQUARE)

    class Mover:
        size = 1.0

    tools = serve.Tools(type("Mouth", (), {"mover": Mover}), Brush())
    kept = torch.Tensor.cuda, torch.cuda.mem_get_info
    torch.Tensor.cuda, torch.cuda.mem_get_info = lambda self, *_: self, lambda: (8 << 30, 16 << 30)
    try:
        talker = serve.Talker(home, os.path.join(face, "baked"), 5, 40, tools)
        check("a further face has its own pictures, moods and size, and the networks of the first", talker.moods == ("neutral", "smile", "amused")
              and talker.count == 12 and talker.tools is tools and talker.painter.brush is tools.brush and Brush.seen == [4, 4, 4] and talker.painter.looks["smile"].features is None)
        Brush.seen[:] = []
        turns = tools.turns.served
        alone = serve.Talker(home, os.path.join(still, "baked"), 5, 40, tools)
        check("what one without moods is drawn from is calculated in pieces of a batch, each in its turn", Brush.seen == [5, 1] and alone.painter.looks["neutral"].features.shape[0] == 6
              and tools.turns.served - turns == 7, tools.turns.served - turns)
        steps = []

        def go_on():
            steps.append(1)
            if len(steps) == 3:
                raise serve.Unwanted

        try:
            serve.Talker(home, os.path.join(face, "baked"), 5, 40, tools, go_on)
            check("one that is given up is not read to its end", False)
        except serve.Unwanted:
            check("one that is given up is not read to its end", len(steps) < 9, len(steps))
        older = os.path.join(folder, "older")
        os.makedirs(os.path.join(older, "baked", "full_imgs"))
        words = [refusal(lambda: serve.Talker(home, os.path.join(folder, name, "baked"), 5, 40, tools)) for name in ("older", "nobody")]
        check("one that was never measured is not measured beside another, and one that is not there says so", words == [faces.UNMEASURED, faces.NO_PICTURES], words)
        torch.cuda.mem_get_info = lambda: (1 << 28, 16 << 30)
        try:
            serve.Talker(home, os.path.join(face, "baked"), 5, 40, tools)
            check("without room on the card it is not read at all", False)
        except Full as full:
            check("without room on the card it is not read at all", True, full)
    finally:
        torch.Tensor.cuda, torch.cuda.mem_get_info = kept


def comes(one, seconds=4):
    """Whether it draws in large pictures within so many seconds."""
    end = time.monotonic() + seconds
    while one.now is None and time.monotonic() < end:
        time.sleep(0.01)
    return one.now is not None


def both_sizes(root, folder):
    """The same words in small and in large pictures, on the card."""
    home = os.path.join(root, "ditto")
    from card import hold_card, limit_pytorch
    from serve import FPS, SAMPLE_RATE, Talker
    lock = hold_card(root, 20, "the graphics card is in use by the face")  # noqa: F841
    limit_pytorch()
    talker = Talker(home, os.path.join(folder, "baked"), 5, 40)
    large = hd_live.Large(talker.folders, talker.to_picture, talker.painter.side, talker.points)
    # Something like a voice, and a passage from one mood into another.
    at = np.arange(2 * SAMPLE_RATE) / SAMPLE_RATE
    sound = (0.2 * np.sin(2 * np.pi * 140 * at) * np.sin(2 * np.pi * 3 * at) ** 2 * (1 + np.sin(2 * np.pi * 700 * at))).astype(np.float32)
    drawn, painter, near, least = [], talker.painter, [], []

    def both(*what, large=None):
        del large
        drawn.append((painter_draw(*what), painter_draw(*what, large=sharp)))
        return drawn[-1][0]

    painter_draw, sharp = painter.draw, large
    painter.draw = both
    for _ in talker.say(sound, 3, None, talker.moods[-1]):
        pass
    side = painter.side
    for small, big in drawn:
        for one, other in zip(small, big):
            fitted = cv2.resize(other, (side, side), interpolation=cv2.INTER_AREA)
            near.append(psnr(fitted, one))
            # Moved by a pixel, it would be less like it.
            least.append(near[-1] - max(psnr(np.roll(fitted, by, axis), one) for by in (-1, 1) for axis in (0, 1)))
    count = sum(len(small) for small, _ in drawn)
    check("a sentence has the same pictures in both sizes, in the same place", count == 2 * FPS and min(near) > 28 and min(least) > 0, f"{count} pictures, {min(near):.0f} dB at least, {min(least):.1f} dB less when moved by a pixel")


def given(finder, sources):
    """Look for the face in pictures that were named."""
    for source in sources:
        with tempfile.TemporaryDirectory() as folder:
            take_image(source, folder)
            with Image.open(os.path.join(folder, "00000000.png")) as opened:
                seen = np.array(opened)
        begun = time.monotonic()
        points = finder.find(seen)
        where = "no face" if points is None else f"face {points.min(0).round().tolist()} to {points.max(0).round().tolist()}"
        check(f"{os.path.basename(source)}, {seen.shape[1]} x {seen.shape[0]}", points is not None, f"{where}; {time.monotonic() - begun:.1f} s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=os.path.expanduser("~/midnight-avatars/avatar-engine"))
    parser.add_argument("--face", help="folder of a face that has a sharp version")
    parser.add_argument("pictures", nargs="*")
    args = parser.parse_args()
    if args.pictures:
        given(Finder(os.path.join(args.root, "ditto")), args.pictures)
    elif args.face:
        both_sizes(args.root, args.face)
    else:
        with tempfile.TemporaryDirectory() as folder:
            if os.path.isdir(os.path.join(args.root, "ditto", "models")):
                real = Finder(os.path.join(args.root, "ditto"))
                finding(real)
                cutting(real, folder)
                painted_lids(real, folder)
                large_cut(real, folder)
            else:
                print("      (without an install in --root, finding a face is not checked)")
            sharp_clip(folder)
            sharp_picture(folder)
            moods_of_a_face(folder)
            loaded_beside(args.root, folder)
        passages()
        eased_moods()
        brows_and_head()
        told_with_pictures()
        with NoCard():
            brows_in_pictures(args.root)
        light_feed()
        noise()
        networks()
        pace()
        wishes()
        endings()
        card_turns()
        two_faces()
        two_at_work()
        keeping_up()
        large_in_time()
        heard_already()
    sys.exit(1 if failed else 0)
