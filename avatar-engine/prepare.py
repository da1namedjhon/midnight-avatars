"""Turn one uploaded picture or clip into a face the service can use, a clip into a mood of such a face, or make either sharp.

  prepare.py --root ~/midnight-avatars/avatar-engine --source <file> --kind image|video --out <empty folder> [--like <face folder>]
             [--frame <x> <y> <width> <height>] [--no-lids]
  prepare.py --root ~/midnight-avatars/avatar-engine --source <clip> --mood smile|thinking|concerned|surprised|amused --like <face folder> --out <folder>
  prepare.py --root ~/midnight-avatars/avatar-engine --hd <folder of a face or of a mood>

The upload is checked before anything is loaded: what it really is, its size in pixels, and
for a clip its length. The pictures are then cut to a square with the head and shoulders, and
Ditto measures the face in each of them (`faces.py`). The folder gets:

  baked/clip.npz  what serve.py loads
  picture.jpg     the first picture, shown while the face is not speaking
  idle.webm       for a clip: the pictures forwards and backwards, for the same purpose
  lids.png        for a picture: closed eyes to lay over it, see lids.py; missing when an eye is hidden, shut or covered
  large.png       for a picture: the same cut at the size it was uploaded in, when that shows more than picture.jpg
  hd/             for a picture with large.png: its sharp version, see hd.py
  face.json       {"kind","width","height","frames","head"?,"lids"?,"cut"?}

`head` is where the face is on a picture, {"x","y","width","height"} from ear to ear and
brow to chin. The page moves the head a little by it; a clip moves by itself.

`cut` is the square that was cut out of a clip, as shares of its width and height. Each clip is
cut around its own first picture, so two clips of one face would sit a few pixels apart. With
`--like` a further clip of the face in that folder is cut to the same square as the one it has.
Clips that were made from a face's own picture are square and cut already, and stay whole.

A face that is not found by itself can be given with `--frame`: a frame around it, from ear to ear and from the
brows to the chin, as shares of the width and the height of the picture, like `cut`. In a clip it is that of the first
picture. Laid a third beside the face or half as large again it still leads there. Of two faces it says which one is meant.

With `--no-lids` a picture gets no closed eyes, so its face does not blink. That is for a face with glasses: the lids would be
painted over their rims, and nothing here notices glasses that are clear.

With `--mood` the clip is the face's own clip with another expression: the same pictures in the same
order, changed a little, for the service passes from one to the other between any two of them. It gets
the cut of the face and the places where Ditto found the face in its clip. The folder, which is
`moods/<mood>` in the face's own, gets `clip.npz` and `idle.webm` as above. The clip is put there last,
so a folder without it is known to be unfinished; what was there before stays until then.

With `--hd` the clip in the folder gets its sharp version, the folder `hd` in it (`hd.py`), at 1920 x 1920
pixels: about two and a half minutes for a clip of 13 s, most of it on the processor. Ended in the middle, it
goes on where it was.

Every line on stdout is a JSON object: {"type":"progress","percent":n}, then one of
{"type":"done",...} and {"type":"error","message":"words for the user"}.
"""
import argparse
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import faces  # noqa: E402
import hd  # noqa: E402
from card import hold_card, limit_pytorch  # noqa: E402
from finder import Finder  # noqa: E402
from upload import (KEPT, NO_FACE, Refused, crop_to_head, describe_still, open_picture, take_clip,  # noqa: E402
                    take_image, write_idle)

LOCK_WAIT_S = 20
# How the folders are named in which a face is made.
WORK = "face-"
# Side of the prepared square. A clip is seen moving, and every picture of it stays in memory.
SIDE = {"image": 768, "video": 640}


def about(folder):
    """What this script wrote about the face in this folder. `cut` is missing when it came from a single picture."""
    with open(os.path.join(folder, "face.json")) as file:
        return json.load(file)


def sweep(home, mine):
    """Remove what a preparation left that was killed. There is never a second one at work: this one holds the card."""
    for name in os.listdir(home):
        if name.startswith(WORK) and name != os.path.basename(mine):
            shutil.rmtree(os.path.join(home, name), ignore_errors=True)


def use_card(args, home, work):
    """Take the card, which is for one of these at a time; the service gives it up when it ends. Returns what holds it."""
    lock = hold_card(args.root, LOCK_WAIT_S, "the graphics card is still in use by another face")
    sweep(home, work)
    limit_pytorch()
    return lock


def make_face(args, home, work, tell):
    """A face of its own, from a picture or a clip."""
    frames = os.path.join(work, "frames")
    os.mkdir(frames)
    if args.kind == "image":
        take_image(args.source, frames)
    else:
        take_clip(args.source, frames, args.seconds)
    tell({"type": "progress", "percent": 3})

    lock = use_card(args, home, work)  # noqa: F841
    finder = Finder(home, args.frame)
    cut = crop_to_head(frames, args.side or SIDE[args.kind], finder, about(args.like).get("cut") if args.like else None,
                       keep=work if args.kind == "image" else None)
    finder.within(cut)
    files = [os.path.join(frames, name) for name in sorted(os.listdir(frames))]
    tell({"type": "progress", "percent": 10})
    pictures = faces.read_pictures(files)
    face = faces.measure(home, pictures, finder, lambda share: tell(
        {"type": "progress", "percent": 10 + round(70 * share)}))
    os.mkdir(os.path.join(work, "baked"))
    faces.save(face, files, os.path.join(work, "baked", faces.FILE))
    tell({"type": "progress", "percent": 85})

    picture = open_picture(files[0])
    picture.save(os.path.join(work, "picture.jpg"), quality=92)
    said = {"kind": "video" if len(files) > 1 else "image", "width": picture.width, "height": picture.height,
            "frames": len(files)}
    if len(files) > 1:
        write_idle(files, os.path.join(work, "idle.webm"))
        said["cut"] = cut
    else:
        points = finder.find(pictures[0])
        said.update(describe_still(picture, points, work, not args.no_lids))
        if os.path.exists(os.path.join(work, KEPT)):
            try:
                still_hd(home, work, picture.width, points, "lids" in said)
            except Exception as error:  # noqa: BLE001 - a face that is not sharp is still a face
                print(f"no sharp version: {type(error).__name__}: {error}", file=sys.stderr)
    shutil.rmtree(frames)
    shutil.copytree(work, args.out, dirs_exist_ok=True)
    # Last, so a folder without it is known to be unfinished.
    with open(os.path.join(args.out, "face.json"), "w") as file:
        json.dump(said, file)
    return said


def still_hd(home, folder, side, points, blink):
    """The sharp version of a face made from one picture, whose `points` were found in it as it was prepared, `side` wide."""
    points = (points + 0.5) * hd.LARGE / side - 0.5
    with tempfile.TemporaryDirectory(dir=home, prefix=WORK) as work:
        return hd.make_still(folder, work, lambda picture, into: describe_still(picture, points, into, blink))


def make_hd(args, home, work, tell):
    """The sharp version of the clip or picture in the folder `--hd`."""
    # What the user does at the computer comes first; most of this is the processor's.
    os.nice(10)
    lock = use_card(args, home, work)  # noqa: F841
    if not os.path.exists(hd.source(args.hd)):
        # A face that only has its pictures is measured when it is first used.
        faces.opened(home, os.path.join(args.hd, "baked"))
    face = faces.load(hd.source(args.hd))
    if len(face.pictures) == 1:
        points = Finder(home, faces.frame_of(face)).find(face.pictures[0])
        if points is None:
            raise Refused(NO_FACE)
        # It blinks when the face itself does.
        said = still_hd(home, args.hd, face.pictures.shape[2], points, "lids" in about(args.hd))
    else:
        del face
        said = hd.make_clip(args.hd, work, lambda share: tell({"type": "progress", "percent": round(99 * share)}))
    return {"hd": True, "frames": said["frames"]}


def make_mood(args, home, work, tell):
    """A mood of the face in `--like`."""
    face = about(args.like)
    if face["kind"] != "video":
        raise Refused("This face was made from a picture. Only a face that was made from a clip can have moods.")
    if "cut" not in face:
        raise Refused("This face was added before faces could have moods. Add its clip again.")
    frames = os.path.join(work, "frames")
    # Taken like the clip of the face, for one made from the same file. Taking 25 pictures a second can
    # leave one out by rounding, so one made from the pictures the face has needs every one it brings.
    for every in (False, True):
        shutil.rmtree(frames, ignore_errors=True)
        os.mkdir(frames)
        take_clip(args.source, frames, args.seconds, every)
        files = [os.path.join(frames, name) for name in sorted(os.listdir(frames))]
        if len(files) == face["frames"]:
            break
    else:
        raise Refused(f"This clip has {len(files)} pictures and the face's own has {face['frames']}. "
                      "A mood has to be made from the face's own clip and be exactly as long.")
    tell({"type": "progress", "percent": 5})

    lock = use_card(args, home, work)  # noqa: F841
    neutral = faces.opened(home, os.path.join(args.like, "baked"))
    crop_to_head(frames, neutral.pictures.shape[1], None, face["cut"])
    tell({"type": "progress", "percent": 15})
    mood = faces.measure_mood(home, faces.read_pictures(files), neutral, lambda share: tell(
        {"type": "progress", "percent": 15 + round(45 * share)}))
    clip, idle = faces.FILE, "idle.webm"
    faces.save(mood, files, os.path.join(work, clip))
    write_idle(files, os.path.join(work, idle))
    tell({"type": "progress", "percent": 95})

    os.makedirs(args.out, exist_ok=True)
    for name in (idle, clip):
        shutil.copyfile(os.path.join(work, name), os.path.join(args.out, name + ".part"))
    # The clip of an earlier time goes first, or it could be left beside an idle clip that is not its own.
    if os.path.exists(os.path.join(args.out, clip)):
        os.remove(os.path.join(args.out, clip))
    for name in (idle, clip):
        os.replace(os.path.join(args.out, name + ".part"), os.path.join(args.out, name))
    return {"mood": args.mood, "frames": len(files)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="where install.sh put the service")
    parser.add_argument("--source", help="what to make it from")
    what = parser.add_mutually_exclusive_group(required=True)
    what.add_argument("--kind", choices=("image", "video"), help="make a face, from a picture or from a clip")
    what.add_argument("--mood", choices=faces.MOODS, help="make this mood of the face in --like, from a clip")
    what.add_argument("--hd", metavar="FOLDER", help="make the sharp version of the face or the mood in this folder")
    parser.add_argument("--out")
    parser.add_argument("--like", help="folder of a face this is another clip of")
    parser.add_argument("--frame", type=float, nargs=4, metavar=("X", "Y", "WIDTH", "HEIGHT"),
                        help="where the face is, in shares of the picture, when it is not found by itself")
    parser.add_argument("--no-lids", action="store_true", help="paint no closed eyes; the face of a picture then does not blink")
    parser.add_argument("--side", type=int, help="side of the prepared square; a mood has that of its face")
    parser.add_argument("--seconds", type=int, default=20, help="how much of a clip is used")
    args = parser.parse_args()
    if args.mood and not args.like:
        parser.error("--mood needs --like")
    if not args.hd and not (args.source and args.out):
        parser.error("--source and --out are needed")
    if args.frame and not (all(0 <= share <= 1 for share in args.frame) and min(args.frame[2:]) > 0):
        parser.error("--frame needs four shares of the picture between 0 and 1, and a width and a height above 0")
    home = os.path.join(args.root, "ditto")

    out = os.fdopen(os.dup(1), "w", buffering=1)

    def tell(message):
        print(json.dumps(message), file=out, flush=True)

    os.dup2(2, 1)
    work = tempfile.mkdtemp(prefix=WORK, dir=home)
    try:
        said = (make_hd if args.hd else make_mood if args.mood else make_face)(args, home, work, tell)
        tell({"type": "done", **said})
    except Refused as refused:
        tell({"type": "error", "message": str(refused)})
        return 2
    except Exception as error:  # noqa: BLE001 - said to the server, which has nothing else to go by
        import traceback
        traceback.print_exc()
        what = "sharp version" if args.hd else "mood" if args.mood else "face"
        tell({"type": "error", "message": f"The {what} could not be prepared: {type(error).__name__}: {error}"})
        return 1
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == "__main__":
    # Models come from the disk or not at all, and no account on this computer is used.
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_IMPLICIT_TOKEN="1", HF_HUB_DISABLE_TELEMETRY="1")
    sys.exit(main())
