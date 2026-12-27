"""Checks of this folder that need no graphics card. Prints PASS and FAIL lines; exit code 1 when something failed.

  verify.py [--root ~/midnight-avatars/avatar-engine] [--face <prepared face made from a clip>]

Without `--face` only what can be told from made-up pictures is checked. With it, the clip is looked at for real, from
a copy, which takes about ten seconds. Whether the page moves the face well cannot be told from here.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
sys.dont_write_bytecode = True
import numpy as np  # noqa: E402

import head  # noqa: E402
import make  # noqa: E402
import sight  # noqa: E402

SIDE = head.SIDE
failed = 0


def check(what, right, detail=""):
    global failed
    failed += not right
    print(f"{'PASS' if right else 'FAIL'}  {what}{f'  ({detail})' if detail != '' else ''}", flush=True)


def drawn_points(middle=(96, 80), tall=36):
    """68 points of a plain face, in dots of the small picture: the jaw, brows, nose, eyes and mouth."""
    turn = np.linspace(np.pi, 0, 17)
    jaw = np.stack([np.cos(turn) * 0.8, np.sin(turn) * 1.0], 1)
    brows = np.stack([np.r_[np.linspace(-0.6, -0.15, 5), np.linspace(0.15, 0.6, 5)], np.full(10, -0.25)], 1)
    nose = np.stack([np.r_[np.zeros(4), np.linspace(-0.12, 0.12, 5)], np.r_[np.linspace(0, 0.35, 4), np.full(5, 0.42)]], 1)
    eye = np.array([(-0.13, 0), (-0.05, -0.05), (0.05, -0.05), (0.13, 0), (0.05, 0.05), (-0.05, 0.05)])
    around = np.linspace(0, 2 * np.pi, 20, endpoint=False)
    mouth = np.stack([np.cos(around) * 0.25, 0.68 + np.sin(around) * 0.08], 1)
    return np.concatenate([jaw, brows, nose, eye + (-0.35, 0), eye + (0.35, 0), mouth]) * tall + middle


def shapes():
    points = drawn_points()
    shape = head.Shape(points, SIDE)
    y, x = np.mgrid[:SIDE, :SIDE]
    ball = 1 - ((x - 96) / 34) ** 2 - ((y - 84) / 44) ** 2
    seen = np.where(ball > 0, 5 + 3 * np.sqrt(ball.clip(0)), 0.0)
    # Shoulders under it, a hat that hangs together with it, and something to the side that does not.
    seen = np.maximum(seen, np.where((y > 136) & (np.abs(x - 96) < 70), 5.0, 0))
    seen = np.maximum(seen, np.where((y > 20) & (y < 50) & (np.abs(x - 96) < 20), 5.5, 0))
    seen = np.maximum(seen, np.where((np.abs(y - 60) < 12) & (np.abs(x - 170) < 12), 6.0, 0))
    found = head.by_depth(seen.astype(np.float32), shape)
    check("a head is found in a depth picture", found is not None)
    mask, whole = found[1], head.picture_of(*found, shape)
    check("its hat belongs to it, and something beside it does not", mask[30, 96] == 1 and mask[60, 170] == 0)
    check("the shoulders breathe and do not go along with the head", whole[180, 40, 1] == 0 and whole[180, 40, 2] > 200)
    check("nothing is found where all is equally near", head.by_depth(np.ones((SIDE, SIDE), np.float32), shape) is None)
    for name, parts in {"depth": found, "a dome": head.dome(shape)}.items():
        picture = head.picture_of(*parts, shape).astype(float) / 255
        dots = picture[..., 0] * 1.1 * head.REACH * shape.tall
        steep = max(np.abs(np.diff(dots, axis=axis)).max() for axis in (0, 1))
        check(f"no part of it can fold over another, by {name}", steep < head.STEEPEST + 0.2, f"{steep:.2f}")
        check(f"the nose is nearest and the background stays, by {name}",
              dots[96, 96] > 0.5 * dots.max() and picture[5, 5].max() == 0, f"{dots[96, 96]:.1f} of {dots.max():.1f}")


def places():
    points = drawn_points()
    turn, by = np.exp(0.1j), np.array([4.0, -3.0])
    flat = points[:, 0] + 1j * points[:, 1]
    other = np.stack([(flat * turn).real + by[0], (flat * turn).imag + by[1]], 1)
    a, b, x, y = head.stands(np.stack([points, other]), SIDE)[1]
    back = (a + 1j * b) * (other[:, 0] + 1j * other[:, 1]) / SIDE + x + 1j * y
    check("a head that has moved is led back to where it was", np.abs(back * SIDE - flat).max() < 1e-6)


def hidden_eye():
    import cv2
    from types import SimpleNamespace
    side, wide, count = 320, 90, 14
    # What is seen of it: under a lid that is nearly level, down to a nose that runs aslant, up to the hair on the right.
    seen = np.array([(140, 142), (165, 136), (190, 138), (190, 192), (140, 146)])
    picture = np.full((side, side, 3), (150, 120, 100), np.uint8)
    picture[:, 190:] = 25, 20, 20
    cv2.fillPoly(picture, [seen], (225, 215, 205))
    cv2.circle(picture, (158, 150), 14, (60, 110, 170), -1)
    cv2.polylines(picture, [seen[:3] - (0, 4)], False, (30, 20, 20), 8)
    cv2.fillPoly(picture, [np.array([(0, 0), (132, 0), (128, 110), (138, 143), (190, 193), (230, 240), (230, 320), (0, 320)])], (205, 160, 130))
    whole = cv2.fillPoly(np.zeros((side, side), np.uint8), [seen], 1)
    whole &= (picture[..., 0] != 205).astype(np.uint8)
    # Its points as they are found: the lashes are among them, and the corners are guesses.
    way = np.deg2rad(np.arange(180, 540, 15))
    ring = np.stack([165 + 26 * np.cos(way), 150 + 22 * np.sin(way)], 1)
    noise = np.random.default_rng(1)
    for name, turn in {"right": lambda one: one, "left": lambda one: one[:, ::-1]}.items():
        pictures = [np.clip(turn(picture) + noise.normal(0, 4, (side, side, 3)), 0, 255).astype(np.uint8) for _ in range(count)]
        rings = np.tile(ring if name == "right" else ring[(12 - np.arange(24)) % 24] * (-1, 1) + (side - 1, 0), (count, 1, 1))
        near = SimpleNamespace(eye=SimpleNamespace(axes=np.tile(np.eye(2), (count, 1, 1)), wide=np.full(count, float(wide))),
                               lines=np.tile(np.r_[-32.0, 0, 32, 0, np.full(6, 14)], (count, 1)), open=np.ones(count), learned=np.arange(12))
        found = sight.Sliver(pictures, rings, near)
        there = cv2.warpAffine(turn(whole).astype(np.float32), np.vstack([found.eye.place(0), [0, 0, 1]])[:2]
                               @ np.array([[1, 0, sight.eyes.U[0]], [0, 1, sight.eyes.V[0]], [0, 0, 1]]),
                               (len(sight.eyes.U), len(sight.eyes.V)), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP) > 0.5
        lines = sight.eyes.region(found.lines[0])
        both = (there & lines).sum() / (there | lines).sum()
        check(f"what the nose leaves to be seen of a {name} eye is found from a spot of it", both > 0.75, f"{both:.2f}")
        try:
            sight.Sliver([np.clip(noise.normal(120, 4, (side, side, 3)), 0, 255).astype(np.uint8) for _ in range(count)], rings, near)
            check(f"a {name} eye is left alone when it cannot be told from what is around it", False)
        except sight.NotFound:
            check(f"a {name} eye is left alone when it cannot be told from what is around it", True)


def seen_or_not():
    """An eye that is drawn, and the same place with something over it. The colours have to tell them apart."""
    import cv2
    eyes = sight.eyes
    way = np.deg2rad(np.arange(180, 540, 15))
    ring = np.stack([160 + 48 * np.cos(way), 160 + 24 * np.sin(way)], 1)
    noise = np.random.default_rng(1)
    axes = np.tile(np.eye(2), (3, 1, 1))
    eye = eyes.Eye(np.tile(ring, (3, 1, 1)), axes)
    lines = np.tile(eye.outline(ring, 0), (3, 1))
    for what, wanted in {"an eye": True, "under hair": False, "behind a dark glass": False}.items():
        picture = np.full((320, 320, 3), (205, 160, 130), np.uint8)
        cv2.fillPoly(picture, [np.rint(ring).astype(int)], (240, 236, 230))
        cv2.circle(picture, (160, 158), 22, (60, 110, 170), -1)
        cv2.circle(picture, (160, 158), 9, (20, 15, 15), -1)
        if what == "under hair":
            picture[:, 60:260] = 60, 40, 30
        elif what == "behind a dark glass":
            cv2.ellipse(picture, (160, 160), (90, 70), 0, 0, 360, (30, 30, 35), -1)
        looks = np.stack([eye.look(np.clip(picture + noise.normal(0, 4, picture.shape), 0, 255).astype(np.uint8), at) for at in range(3)])
        check(f"{what} is {'seen' if wanted else 'not taken for one that is seen'}", eyes.is_seen(looks, lines) == wanted)
    flat = np.stack([ring[:, 0], 160 + (ring[:, 1] - 160) * 0.2], 1)
    check("one that is shut is not seen either", not eyes.is_seen(looks, np.tile(eye.outline(flat, 0), (3, 1))))


def one_iris():
    # An eye from -0.5 to 0.6 of its width, and an iris in it: across, and its radius.
    lines = np.tile(np.r_[-0.5, 0, 0.6, 0, np.full(6, 0.2)] * sight.FINE, (5, 1))
    for what, across, radius, wanted in (("away from the corner it lies towards, as far as can be filled", -0.12, 0.3, (0, 0.08, 0)),
                                         ("the same way round on the other side", 0.22, 0.3, (0.08, 0, 0)),
                                         ("no further than any other", -0.05, 0.25, (0, sight.ASIDE, 0)),
                                         ("not at all from right in its corner", -0.18, 0.3, (0, 0, 0)),
                                         ("not at all when it fills the eye", 0.05, 0.53, (0, 0, 0))):
        gaze = sight.one_way(lines, np.tile(np.array([across, 0, radius]) * sight.FINE, (5, 1)))
        check(f"the iris beside a hidden eye goes {what}", np.allclose(gaze, wanted), np.round(gaze, 3).tolist())


def program(root, folder, *more, stdin=subprocess.PIPE):
    return subprocess.Popen([sys.executable, "-I", "-u", os.path.join(HERE, "make.py"), "--root", root, "--face", folder, *more],
                            stdin=stdin, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)


def no_face(folder):
    """A clip as `faces.py` keeps one, of a few plain pictures."""
    import cv2
    import faces
    png = cv2.imencode(".png", np.full((320, 320, 3), 128, np.uint8))[1].ravel()
    os.mkdir(os.path.join(folder, "baked"))
    np.savez(os.path.join(folder, "baked", faces.FILE), format=faces.FORMAT, png=np.tile(png, 3), ends=len(png) * np.arange(1, 4),
             to_picture=np.tile(np.eye(3), (3, 1, 1)), **{name: np.zeros((3, 1)) for name in faces.VALUES})


def refusals(root):
    with tempfile.TemporaryDirectory() as empty:
        # It ends with its stdin, so that stays open until it has said something.
        run = program(empty, empty)
        code = run.wait(30)
        run.stdin.close()
        check("it says when it is not installed", code == make.NOT_INSTALLED, code)
        if not os.path.exists(os.path.join(root, "life", "depth.onnx")):
            return
        run = program(root, empty)
        last = json.loads(run.stdout.read().splitlines()[-1])
        check("a folder without a clip is an error, and gets nothing", last["type"] == "error" and run.wait() == 1 and not os.listdir(empty))
        check("that is not said to be about a clip", "about" not in last)
        run.stdin.close()
        no_face(empty)
        run = program(root, empty)
        last = json.loads(run.stdout.read().splitlines()[-1])
        check("a clip without a face is refused, and that is said to be about the clip",
              last == {"type": "error", "message": "No face is found in this clip.", "about": "clip"} and run.wait() == 1
              and os.listdir(empty) == ["baked"], last)
        run.stdin.close()
    said = make.failed(MemoryError())
    check("an error that may pass is not said to be about the clip", said == {"type": "error", "message": "MemoryError"}, said)


def real(root, face):
    with tempfile.TemporaryDirectory() as copy:
        shutil.copytree(os.path.join(face, "baked"), os.path.join(copy, "baked"))
        for name in ("face.json", "idle.webm"):
            shutil.copy(os.path.join(face, name), copy)
        run = program(root, copy)
        time.sleep(4)
        run.stdin.close()
        check("it ends as soon as its stdin closes", run.wait(5) == 1 and not os.path.exists(os.path.join(copy, "life")))
        run = program(root, copy)
        began = time.monotonic()
        last = json.loads(run.stdout.read().splitlines()[-1])
        # Its stdin stays open until it is gone: closing it ends it with another code, however little was left to do.
        code = run.wait()
        run.stdin.close()
        check("a real face is looked at", last["type"] == "done" and code == 0, f"{time.monotonic() - began:.0f} s, code {code}, {last}")
        with open(os.path.join(copy, "life", "life.json")) as file:
            text = file.read()
        life = json.loads(text)
        frames = life["frames"]
        check("it is about this clip, and says so first", text.startswith(f'{{"format":{make.FORMAT},"clip":{make.clip_size(copy)},'), text[:40])
        check("it is whole", len(life["stands"]) == 4 * frames and len(life["shut"]) == frames
              and (life["eyes"] is None or len(life["eyes"]["rows"]) == 2 * 18 * frames))
        eyes = life["eyes"] or {}
        check("a face with a hidden eye winks with the other one, and looks one way at most", "hidden" not in eyes
              or eyes["blink"] and {eyes["wink"], eyes["hidden"]} == {"left", "right"} and 0 in eyes["gaze"][:2] and eyes["gaze"][2] == 0,
              {name: eyes.get(name) for name in ("hidden", "wink", "gaze")})
        check("nothing else was left in the folder", sorted(os.listdir(copy)) == ["baked", "face.json", "idle.webm", "life"]
              and sorted(os.listdir(os.path.join(copy, "life"))) == ["depth.png", "life.json"])


def main():
    asked = argparse.ArgumentParser()
    asked.add_argument("--root", default="~/midnight-avatars/avatar-engine")
    asked.add_argument("--face")
    args = asked.parse_args()
    root = os.path.expanduser(args.root)
    shapes()
    places()
    hidden_eye()
    seen_or_not()
    one_iris()
    refusals(root)
    if args.face:
        real(root, args.face)
    print(f"{failed} failed" if failed else "all passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
