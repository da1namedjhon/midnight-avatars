"""From an upload to square pictures of one face, and what the page shows of them in silence.

`prepare.py` uses this.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from finder import plain  # noqa: E402
from lids import make_lids  # noqa: E402

FPS = 25
MIN_SIDE = 256
# Larger is not a picture of a face, and is refused before it is unpacked.
MAX_SIDE = 8192
MAX_PIXELS = 40_000_000
MAX_CLIP_SIDE = 4096
MIN_CLIP_S = 1
# Brow to chin. Below it the mouth is a few pixels, and there is nothing to work from.
MIN_FACE = 80
# What was cut out of a single picture is kept under this name as large as it was uploaded, for the sharp version of
# the face, when it shows at least so many pixels on each side. A smaller one adds little to the prepared 768.
KEPT = "large.png"
LEAST_KEPT = 960
# The share of a square picture that the head and shoulders have to take for it to stay as it is.
ALREADY_CUT = 0.95
NO_FACE = "No face was found. Use a picture of one face that looks at the viewer."
NOT_IN_FRAME = "No face was found in the frame. Lay it closely around the face, from the brows to the chin."


class Refused(Exception):
    """The upload cannot be a face; the message is for the user."""


def check_size(width, height, most):
    if min(width, height) < MIN_SIDE:
        raise Refused(f"The picture is {width} x {height}. It has to be at least {MIN_SIDE} on each side.")
    if max(width, height) > most or width * height > MAX_PIXELS:
        raise Refused(f"The picture is {width} x {height}, which is too large.")


def take_image(source, folder):
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    try:
        with Image.open(source, formats=("PNG", "JPEG", "WEBP")) as opened:
            # The header alone; nothing is unpacked before the size is known to be all right.
            check_size(*opened.size, MAX_SIDE)
            picture = ImageOps.exif_transpose(opened)
            if picture.mode in ("RGBA", "LA", "PA", "P"):
                picture = picture.convert("RGBA")
                picture = Image.alpha_composite(Image.new("RGBA", picture.size, (128, 128, 128, 255)), picture)
            picture = picture.convert("RGB")
    except Refused:
        raise
    except Exception as error:  # noqa: BLE001 - whatever the decoder makes of a broken file
        print(f"image refused: {type(error).__name__}", file=sys.stderr)
        raise Refused("This file is not a PNG, JPEG or WebP picture that can be read.") from None
    picture.save(os.path.join(folder, "00000000.png"), compress_level=1)


def take_clip(source, folder, seconds, every=False):
    """The pictures of a clip as PNG files, 25 for each second, or with `every` all of them, whatever their times are."""
    import av
    count = 0
    try:
        # Only a file, and only as a container that holds its own pictures: a playlist could name others.
        with av.open(source, options={"protocol_whitelist": "file"}) as clip:
            if not {"mp4", "mov", "webm", "matroska"} & set(clip.format.name.split(",")):
                raise Refused("This file is not an MP4, MOV or WebM clip.")
            if not clip.streams.video:
                raise Refused("This clip has no picture.")
            stream = clip.streams.video[0]
            check_size(stream.width, stream.height, MAX_CLIP_SIDE)
            stream.thread_type = "AUTO"
            begin = None
            for frame in clip.decode(stream):
                if frame.time is None:
                    continue
                begin = frame.time if begin is None else begin
                # One picture for every 1/25 s, whatever the clip's own rate is.
                if not every and (frame.time - begin) * FPS < count:
                    continue
                check_size(frame.width, frame.height, MAX_CLIP_SIDE)
                turned = getattr(frame, "rotation", 0) % 360
                # A phone's 4K is brought down here, so the working copies stay small.
                scale = min(1, 1920 / max(frame.width, frame.height))
                # PyAV reads every clip as BT.601. HD clips are BT.709, and would come out too red.
                # Without a tag, the size decides, as in players.
                hd = frame.colorspace == 1 or (frame.colorspace == 2 and frame.height >= 720)
                picture = frame.reformat(width=round(frame.width * scale), height=round(frame.height * scale),
                                         format="rgb24", src_colorspace=1 if hd else 5, dst_colorspace=0).to_image()
                if turned:
                    picture = picture.rotate(turned, expand=True)
                picture.save(os.path.join(folder, f"{count:08d}.png"), compress_level=1)
                count += 1
                if count >= seconds * FPS:
                    break
    except Refused:
        raise
    except Exception as error:  # noqa: BLE001 - as above
        print(f"clip refused: {type(error).__name__}", file=sys.stderr)
        raise Refused("This file is not an MP4, MOV or WebM clip that can be read.") from None
    if count < MIN_CLIP_S * FPS:
        raise Refused(f"The clip is too short: it needs at least {MIN_CLIP_S} s, better 10 to 20 s.")


def cut_around(points, width, height):
    """The square with the head and shoulders, as (left, top, right, bottom) in pixels. `points` are those of `finder.py`."""
    points = plain(points)
    (left, brow), (right, chin) = points.min(axis=0), points.max(axis=0)
    if chin - brow < MIN_FACE:
        raise Refused(f"The face is only {round(chin - brow)} pixels high. Use a picture in which it is larger.")
    # From the brow to the chin is about two fifths of what a head and shoulders take.
    size = min(width, height, max(2.4 * (chin - brow), 1.6 * (right - left)))
    # A clip made from a face's own picture is cut already. Taken whole, it lies exactly on that picture.
    if width == height and size > ALREADY_CUT * width:
        return 0, 0, width, height
    x = min(max(0, (left + right) / 2 - size / 2), width - size)
    y = min(max(0, brow - 0.4 * size), height - size)
    return tuple(round(v) for v in (x, y, x + size, y + size))


def cut_like(cut, width, height):
    """The square an earlier picture of the same face was cut to, on a picture of this size."""
    x, y = cut["x"] * width, cut["y"] * height
    wide, high = cut["width"] * width, cut["height"] * height
    if abs(wide - high) > 0.01 * wide:
        raise Refused("This clip has other proportions than the ones this face already has.")
    return tuple(round(v) for v in (x, y, x + wide, y + wide))


def crop_to_head(folder, side, finder, cut=None, keep=None):
    """Cut every picture to one square, around the head and shoulders of the first, and scale it to `side`.

    `cut` is what this returned for another clip of the same face. Two clips cut each around its own
    face sit a few pixels apart, and the picture would jump from one to the other. Returns the square
    as shares of the picture, {"x","y","width","height"}. With `keep`, a folder, the cut of the first picture is
    also kept there at its own size, if it is large enough to be of use.
    """
    import numpy as np
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image
    paths = [os.path.join(folder, name) for name in sorted(os.listdir(folder))]
    first = open_picture(paths[0])
    if cut is None:
        found = finder.find(np.array(first))
        if found is None:
            raise Refused(NO_FACE if finder.frame is None else NOT_IN_FRAME)
        box = cut_around(found, first.width, first.height)
        print(f"face found, cut to {box}", file=sys.stderr)
    else:
        box = cut_like(cut, first.width, first.height)
        print(f"cut to {box}, like the clip before", file=sys.stderr)
    if keep is not None and box[2] - box[0] >= LEAST_KEPT:
        first.crop(box).save(os.path.join(keep, KEPT))

    def one(path):
        open_picture(path).crop(box).resize((side, side), Image.LANCZOS).save(path, compress_level=1)

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(one, paths))
    return {"x": box[0] / first.width, "y": box[1] / first.height,
            "width": (box[2] - box[0]) / first.width, "height": (box[3] - box[1]) / first.height}


def describe_still(picture, points, folder, blink=True):
    """What the page needs to make a single picture blink and move: the place of the head, and the lids if it is to `blink`."""
    (left, brow), (right, chin) = plain(points).min(axis=0), plain(points).max(axis=0)
    about = {"head": {"x": round(float(left)), "y": round(float(brow)),
                      "width": round(float(right - left)), "height": round(float(chin - brow))}}
    lids = None
    if blink:
        try:
            lids = make_lids(picture, points, os.path.join(folder, "lids.png"))
        except Exception as error:  # noqa: BLE001 - a face that does not blink is still a face
            print(f"no eyelids: {type(error).__name__}: {error}", file=sys.stderr)
        print("eyelids made" if lids else "an eye is hidden, shut or covered, so no eyelids", file=sys.stderr)
    return {**about, **({"lids": lids} if lids else {})}


def write_idle(frames, path, tags=None):
    """The clip forwards and backwards, as the service counts it. `frames` are the files of its pictures."""
    import numpy as np
    write_film((np.array(open_picture(name)) for name in frames + frames[::-1]), path, "libvpx", 3_000_000, {}, tags)


def write_film(pictures, path, codec, bits, options, tags=None):
    """A WebM of these pictures, 25 a second: each height x width x 3, or a frame that is in the form and the colours of the film already.

    `tags` is what the file says about itself, by name.
    """
    from fractions import Fraction
    import av
    stream = None
    with av.open(path, "w") as clip:
        clip.metadata.update(tags or {})
        for at, picture in enumerate(pictures):
            frame = picture if isinstance(picture, av.VideoFrame) else av.VideoFrame.from_ndarray(picture, format="rgb24")
            if stream is None:
                stream = clip.add_stream(codec, rate=FPS)
                stream.width, stream.height, stream.pix_fmt = frame.width, frame.height, "yuv420p"
                # Said in the file (BT.601, video range): without it Chrome takes BT.709, and the face changes
                # colour each time it begins or stops speaking.
                about = stream.codec_context
                about.colorspace, about.color_primaries, about.color_trc, about.color_range = 6, 1, 1, 1
                stream.bit_rate = bits
                stream.options = {"deadline": "good", "cpu-used": "4", **options}
            frame.pts, frame.time_base = at, Fraction(1, FPS)
            clip.mux(stream.encode(frame))
        clip.mux(stream.encode(None))


def open_picture(path):
    from PIL import Image
    return Image.open(path).convert("RGB")
