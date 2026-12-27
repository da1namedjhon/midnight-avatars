"""Look at a prepared face once, so that the page can move its head and its eyes.

  make.py --root ~/midnight-avatars/avatar-engine --face <folder with the clip>

The folder is the one that `idle.webm` and `baked/` lie in. It gets a folder `life` with `life.json` and `depth.png`,
whole or not at all, and nothing else in it is touched. All moods of a face have the head, the lids and the irises in
the same places, so one look does for all of them. It runs on the processor alone, for one to three minutes.

The last line on stdout is a JSON object, everything else goes to stderr:
  {"type":"done","eyes":true,"why":""}     without live eyes when `eyes` is false; `why` says what is missing
  {"type":"error","message":"...","about":"clip"}     `about` only when it is because of the clip, and would be so again
Exit codes: 0 done, 1 failed, 47 not installed. It ends at once when its stdin closes.
"""
import argparse
import json
import os
import shutil
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
sys.dont_write_bytecode = True
from upload import Refused  # noqa: E402
# Before any network is loaded: the graphics card belongs to the face that is live.
os.environ["CUDA_VISIBLE_DEVICES"] = ""

# The version of the files. The page and the server know it as well: `voice-face-life.ts` and `life.ts`.
FORMAT = 1
# The numbers in the file are whole, so many to one.
SCALE = 10_000
NOT_INSTALLED = 47
# As many processors as this may keep busy: the user may be at the computer.
THREADS = 4
# The folders in which files are written before they have their place.
WORK = ".life-"


def whole(numbers):
    import numpy as np
    return np.rint(np.asarray(numbers, np.float64) * SCALE).astype(int).ravel().tolist()


def clip_size(folder):
    """What tells one clip from another: the size of its pictures, as in `hd.json`."""
    return os.path.getsize(os.path.join(folder, "baked", "clip.npz"))


def write(folder, life, depth):
    """Put both files in their place at once. What was there before goes."""
    from PIL import Image
    # Left by one that was ended at this very moment.
    for name in os.listdir(folder):
        if name.startswith(WORK):
            shutil.rmtree(os.path.join(folder, name), ignore_errors=True)
    work = tempfile.mkdtemp(prefix=WORK, dir=folder)
    try:
        Image.fromarray(depth).save(os.path.join(work, "depth.png"), optimize=True)
        with open(os.path.join(work, "life.json"), "w") as file:
            json.dump(life, file, separators=(",", ":"))
        os.chmod(work, 0o755)
        place = os.path.join(folder, "life")
        shutil.rmtree(place, ignore_errors=True)
        os.rename(work, place)
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise


def pictures_of(folder):
    """Every picture of the clip in this folder, in order, and where Ditto has the face in the first one, if that is known."""
    import faces
    baked = os.path.join(folder, "baked")
    face = faces.load(os.path.join(baked, faces.FILE))
    if face is not None:
        return list(face.pictures), faces.frame_of(face)
    # Not measured by the service yet.
    plain = os.path.join(baked, "full_imgs")
    files = [os.path.join(plain, name) for name in sorted(os.listdir(plain))] if os.path.isdir(plain) else []
    if not files:
        raise Refused("This face has no pictures. Add it again.")
    return faces.read_pictures(files), None


def look(root, folder):
    """Look at the face in a folder. Returns what is written about it, and its depth picture."""
    import cv2
    import numpy as np
    import head
    import sight
    from finder import Finder, plain
    from points import steady_points
    cv2.setNumThreads(THREADS)
    size = clip_size(folder)
    pictures, frame = pictures_of(folder)
    found = list(Finder(os.path.join(root, "ditto"), frame).follow(pictures))
    if found[-1] is None:
        raise Refused("No face is found in this clip.")
    found = np.stack(found)
    points = steady_points(found)
    if points is None:
        raise Refused("The points of the face jump about, so nothing can be moved with them.")
    width = pictures[0].shape[1]
    depth, about, saw = head.look(os.path.join(root, "life", "depth.onnx"), pictures[0], plain(points[0]))
    why = {} if saw else {"head": "no depth, so its shape is a guess"}
    shut = [0] * len(pictures)
    try:
        eyes, shut, note = sight.look(pictures, found, points)
        eyes = {**eyes, "rows": whole(eyes["rows"]), "gaze": whole(eyes["gaze"])}
        shut = [int(one) for one in shut]
        if note:
            why["eyes"] = note
    except sight.NotFound as reason:
        eyes, why["eyes"] = None, str(reason)
    if clip_size(folder) != size:
        raise ValueError("The clip was replaced meanwhile.")
    return {"format": FORMAT, "clip": size, "frames": len(pictures), "reach": whole(about["reach"])[0], "neck": whole(about["neck"]),
            "stands": whole(head.stands(plain(points), width)), "shut": shut, "eyes": eyes, "why": why}, depth


def failed(error):
    """What is said about an error. Only a refusal is about the clip; anything else, such as too little memory, may pass."""
    said = {"type": "error", "message": str(error) or type(error).__name__}
    return {**said, "about": "clip"} if isinstance(error, Refused) else said


def end_with_stdin():
    """The server closes it to end this, also by going away. Nothing is lost: the files are put in place at once."""
    def wait():
        while os.read(0, 4096):
            pass
        os._exit(1)

    threading.Thread(target=wait, daemon=True).start()


def main():
    asked = argparse.ArgumentParser()
    asked.add_argument("--root", required=True)
    asked.add_argument("--face", required=True)
    args = asked.parse_args()
    tell = os.fdopen(os.dup(1), "w")
    # Libraries print to stdout as they please.
    os.dup2(2, 1)

    end_with_stdin()
    root = os.path.expanduser(args.root)
    if not os.path.exists(os.path.join(root, "life", "depth.onnx")):
        print("life/depth.onnx is missing, see README.md", file=sys.stderr)
        return NOT_INSTALLED
    code = 0
    try:
        life, depth = look(root, args.face)
        write(args.face, life, depth)
        said = {"type": "done", "eyes": life["eyes"] is not None, "why": "; ".join(life["why"].values())}
    except Exception as error:  # noqa: BLE001 - whatever it is, the face goes on without
        import traceback
        traceback.print_exc()
        said, code = failed(error), 1
    print(json.dumps(said), file=tell, flush=True)
    return code


if __name__ == "__main__":
    sys.exit(main())
