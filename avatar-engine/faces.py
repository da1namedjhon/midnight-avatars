"""A prepared face: its pictures, and for each what Ditto measured in it.

`prepare.py` writes it into the face's `baked/clip.npz`. A face that only has its pictures, as PNG files in
`baked/full_imgs`, is measured by the service once, the first time it starts with that face, and the service
writes the file itself.

The features the pictures are drawn from are not in the file. They are 4 MB a picture, and the card
calculates them again faster than the disk reads them.

A face made from a clip may have moods beside this neutral one. A mood is the same clip with another
expression, picture for picture, in a file of the same form: `moods/<mood>/clip.npz`.
"""
import os
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from finder import Finder  # noqa: E402
from networks import network, on_card, use, weights  # noqa: E402
from upload import NO_FACE, Refused  # noqa: E402

FILE = "clip.npz"
FORMAT = 1
NEUTRAL = "neutral"
MOODS = ("smile", "thinking", "concerned", "surprised", "amused")
# So many of them are read at once: five take no longer than three did one after the other.
READERS = 3
VALUES = ("scale", "pitch", "yaw", "roll", "t", "exp", "kp")
# The square around the head that Ditto draws. These are its own values.
SQUARE = 512
AROUND = {"dsize": SQUARE, "scale": 2.3, "vx_ratio": 0, "vy_ratio": -0.125, "flag_do_rot": True, "pt_crop_flag": False}
LOST = "The face cannot be followed through the whole clip. Use one take in which it looks at the viewer."
# How far the pixels of a mood may be from those of the neutral clip, of 255, on the average of any one picture: in all of
# it, and in the outer tenth, where no mood moves anything. The moods of all faces that were tried were within 6.1 and 2.0, the first
# only when surprised, on a face that fills the picture; the clip itself a fifth of a second later mostly has over 3 outside.
NUDGED, NUDGED_OUTSIDE = 8, 3
NO_PICTURES = "this face has no pictures; add it again"
UNMEASURED = ("The pictures of this face have not been measured yet. Choose it once with Single, "
              "and then it can be beside another one.")
OTHER_CLIP = "This is not the face's own clip with another expression: the pictures of the two do not lie on each other."


class Face:
    """pictures: n x side x side x 3, uint8. values: each n x something. to_picture: n x 3 x 3, Ditto's square to the picture."""

    def __init__(self, pictures, values, to_picture):
        self.pictures, self.values, self.to_picture = pictures, values, to_picture


def shrunk(square):
    """What both of Ditto's measuring networks look at: 256 x 256 x 3."""
    import cv2
    return cv2.resize(square, (SQUARE // 2, SQUARE // 2), interpolation=cv2.INTER_AREA)


def cut_square(picture, to_picture):
    """Ditto's square out of a picture, exactly as `measure` saw it."""
    import cv2
    import numpy as np
    return cv2.warpAffine(picture, np.linalg.inv(to_picture)[:2].astype(np.float32), (SQUARE, SQUARE), flags=cv2.INTER_LINEAR)


class Reader:
    """Reads the pose and expression of the face in Ditto's square."""

    def __init__(self, home):
        self.network = network(home, "MotionExtractor", "motion_extractor.pth").cuda()
        self.rows = []

    def read(self, square):
        import numpy as np
        import torch
        seen = (shrunk(square).astype(np.float32) / 255).transpose(2, 0, 1)[None]
        with torch.no_grad(), torch.autocast("cuda", torch.float16):
            read = self.network(torch.from_numpy(seen).cuda())
        self.rows.append({name: value.float().cpu().numpy().reshape(-1)
                          for name, value in zip(("pitch", "yaw", "roll", "t", "exp", "scale", "kp"), read)})

    def values(self):
        """What was read, each n x something."""
        import numpy as np
        return {name: np.stack([row[name] for row in self.rows]).astype(np.float32) for name in VALUES}


def measure(home, pictures, finder, tell=lambda share: None):
    """Follow the face through the pictures, and read its pose and expression in each."""
    use(home)
    import numpy as np
    from core.utils.crop import crop_image
    # For a single picture the card is not worth loading the network on it.
    marks = on_card(weights(home, "aux_models/landmark203.onnx"), 1) if len(pictures) > 1 else None
    reader = Reader(home)
    squares = []
    for at, (picture, points) in enumerate(zip(pictures, finder.follow(pictures, marks))):
        if points is None:
            raise Refused(LOST if at else NO_FACE)
        square = crop_image(picture, points, **AROUND)
        reader.read(square["img_crop"])
        squares.append(square["M_c2o"])
        tell((at + 1) / len(pictures))
    return Face(np.stack(pictures), reader.values(), np.stack(squares).astype(np.float64))


def frame_of(face):
    """Where the face is in its first picture, as a frame for the `Finder`, from the square that Ditto draws around it."""
    import numpy as np
    to_picture, (high, wide) = face.to_picture[0], face.pictures.shape[1:3]
    middle = to_picture[:2] @ (SQUARE / 2, SQUARE * (0.5 - AROUND["vy_ratio"]), 1)
    side = np.linalg.norm(to_picture[:2, 0]) * SQUARE / AROUND["scale"]
    return (middle[0] - side / 2) / wide, (middle[1] - side / 2) / high, side / wide, side / high


def lies_on(picture, own):
    """Whether a picture is that one with no more than another expression."""
    import numpy as np
    off = np.abs(picture.astype(np.int16) - own).mean(2)
    high, wide = (side // 10 for side in off.shape)
    outside = np.ones(off.shape, bool)
    outside[high:-high, wide:-wide] = False
    return off.mean() <= NUDGED and off[outside].mean() <= NUDGED_OUTSIDE


def measure_mood(home, pictures, neutral, tell=lambda share: None):
    """Read the expression in the pictures of a mood, in the squares of the neutral clip.

    Followed anew, the squares would lie up to 13 pixels from those, and the drawn mouth would jump
    when the mood changes.
    """
    import numpy as np
    reader = Reader(home)
    for at, (picture, own, to_picture) in enumerate(zip(pictures, neutral.pictures, neutral.to_picture)):
        if not lies_on(picture, own):
            raise Refused(OTHER_CLIP)
        reader.read(cut_square(picture, to_picture))
        tell((at + 1) / len(pictures))
    return Face(np.stack(pictures), reader.values(), neutral.to_picture)


def save(face, files, path):
    """`files` are the PNG files of the same pictures, which go in as they are."""
    import numpy as np
    raw = []
    for name in files:
        with open(name, "rb") as file:
            raw.append(file.read())
    ends = np.cumsum([len(one) for one in raw])
    # Under another name first: a service that is ended while it writes leaves no half file behind.
    with open(path + ".part", "wb") as file:
        np.savez(file, format=FORMAT, png=np.frombuffer(b"".join(raw), np.uint8), ends=ends,
                 to_picture=face.to_picture, **face.values)
    os.replace(path + ".part", path)


def load(path, threads=8, each=1):
    """The face `save` wrote, or None when it is not there or from another version of this file. Of its pictures only every `each`-th."""
    import cv2
    import numpy as np
    if not os.path.exists(path):
        return None
    with np.load(path, allow_pickle=False) as file:
        if int(file["format"]) != FORMAT:
            return None
        png, ends = file["png"], file["ends"]
        values = {name: file[name] for name in VALUES}
        to_picture = file["to_picture"]

    def one(at):
        begin = ends[at - 1] if at else 0
        return cv2.imdecode(png[begin:ends[at]], cv2.IMREAD_COLOR_RGB)

    def put(place):
        pictures[place] = one(place * each)

    # Filled picture by picture: collecting them first would need the memory twice.
    pictures = np.empty((len(range(0, len(ends), each)), *one(0).shape), np.uint8)
    with ThreadPoolExecutor(threads) as pool:
        list(pool.map(put, range(len(pictures))))
    return Face(pictures, values, to_picture)


def read_pictures(files):
    import numpy as np
    from PIL import Image
    with ThreadPoolExecutor(8) as pool:
        return list(pool.map(lambda name: np.array(Image.open(name).convert("RGB")), files))


def opened(home, baked):
    """The face in this folder, measured now if nobody did yet."""
    path = os.path.join(baked, FILE)
    face = load(path)
    if face is not None:
        return face
    plain = os.path.join(baked, "full_imgs")
    files = [os.path.join(plain, name) for name in sorted(os.listdir(plain))] if os.path.isdir(plain) else []
    if not files:
        raise Refused(NO_PICTURES)
    print(f"first start with this face: measuring {len(files)} picture(s)", flush=True)
    face = measure(home, read_pictures(files), Finder(home))
    save(face, files, path)
    return face


def measured(baked, threads):
    """The face in this folder, for one that is loaded beside another.

    Measuring one takes networks of its own, which have no room there and would hold up what is being said.
    """
    face = load(os.path.join(baked, FILE), threads)
    if face is None:
        raise Refused(UNMEASURED if os.path.isdir(os.path.join(baked, "full_imgs")) else NO_PICTURES)
    return face


def moods(baked, neutral, readers=READERS, threads=8, go_on=lambda: None):
    """The moods of the face in this folder, by name. One that cannot be used is left out, and the face speaks without it.

    So many `readers` at once, each with so many `threads`. `go_on` is called before each, and ends it with what it raises.
    """
    import numpy as np

    def one(mood):
        go_on()
        try:
            face = load(os.path.join(os.path.dirname(os.path.normpath(baked)), "moods", mood, FILE), threads)
        except Exception as error:  # noqa: BLE001 - whatever is wrong with the file
            print(f"mood {mood} left out: {type(error).__name__}: {error}", flush=True)
            return None
        if face is None:
            return None
        if face.pictures.shape != neutral.pictures.shape or not np.array_equal(face.to_picture, neutral.to_picture):
            print(f"mood {mood} left out: it was not made for this clip", flush=True)
            return None
        return face

    with ThreadPoolExecutor(readers) as pool:
        return {mood: face for mood, face in zip(MOODS, pool.map(one, MOODS)) if face is not None}
