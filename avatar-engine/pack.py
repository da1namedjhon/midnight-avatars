"""Make the film file of an avatar, which `bring.py` turns into a face on another PC without the graphics card.

  pack.py [--not-ai] --faces <folder of faces> --out <folder> [<name or folder of a face>...]
  pack.py --hd [--not-ai] --faces <folder of faces> --out <folder> [<name or folder of a face>...]

For the avatars that come with the app, and for everybody who wants to pass on one of their own. Without names it takes every face in the
folder that was made from a clip, or that has a moving clip in use. One that was made from a picture alone has no films.

`bring.py` says what is in a film file. It gets the pictures, what was measured in them, the recorded sounds and the name of the avatar, and
nothing else that is in the folder: not who the avatar is, and not what it remembers.

The films and the sounds say in the file, where programs can read it, that AI made them (`made_by_ai.py`), and so does what `bring.py` makes of them. For
an avatar that was drawn by hand, or whose clip is from a camera, say `--not-ai`: its file says nothing of that.

The films are made from the lossless pictures in `clip.npz`. After that each is unpacked again and compared with those: every picture has to
be there, in its place, and hardly different. The graphics card is not needed. An avatar with a clip of 5 s and five moods takes about three
minutes, one of 13 s about ten. A mood that the service could not use is left out, and named on stderr.

With --hd it makes the HD file of each face instead, `avatar-<name>-hd.zip`, for `bring.py --hd`: its large pictures, which have to be there for the
calm clip and for every mood, and nothing else. They are taken as they are in their JPEGs. Before that each is held against the small one it belongs
to, and after it the file is unpacked again as `bring.py` does it, and those pictures are compared. That takes three to five minutes for
a clip of 5 s with five moods, and up to twenty for one of 13 s.

The same faces give the same bytes, as long as the packages are the same. For each file there is a line of JSON on stdout,
{"name","file","bytes","sha256","frames","moods","off"}: `off` is how far the pictures are from the originals, of 255, on the average of
all and of the worst one.
"""
import argparse
import hashlib
import io
import json
import os
import re
import sys
import unicodedata
import zipfile
from fractions import Fraction

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bring  # noqa: E402
import faces  # noqa: E402
import hd  # noqa: E402
import made_by_ai  # noqa: E402
from sharp import LARGE  # noqa: E402
from upload import FPS, Refused  # noqa: E402

# Chosen by comparing. At this quality no difference is to be seen in the face, the hair and the thin lines, also three times enlarged. With the usual
# 4:2:0 instead of full colour a picture is off at least twice as far, however large the file, above all where red meets black. The filters
# that take out noise are off, because they take the finest lines out of the first picture as well.
CODEC = "libaom-av1"
# The colours of a JPEG, as numbers of FFmpeg.
BT601, FULL_RANGE = 6, 2
QUALITY = {"crf": "5", "b": "0", "cpu-used": "5", "row-mt": "1", "arnr-strength": "0", "arnr-max-frames": "0",
           "aom-params": "enable-keyframe-filtering=0"}
# The most that a picture may be off, of 255, on its average. The worst of those that come with the app are at 0.9.
MOST_OFF = 1.5
# The same for the large pictures, chosen in the same way. What they are off is mostly noise, and three times enlarged no line or colour looks different.
# With the filters that take out noise a film has to be half as large again to be as near.
HD_QUALITY = {**QUALITY, "crf": "18", "tiles": "2x2"}
HD_THREADS = 6
MOST_OFF_HD = 2


def film(pictures, by_ai=True):
    """The pictures as a WebM, each side x side x 3. With `by_ai` it says that AI made them."""
    import av

    def frame(picture):
        return av.VideoFrame.from_ndarray(picture, format="rgb24").reformat(
            format=bring.COLOURS, src_colorspace=bring.BT709, dst_colorspace=bring.BT709)

    return encoded(map(frame, pictures), pictures.shape[1:3], QUALITY, bring.COLOURS, bring.BT709, bring.VIDEO_RANGE, bring.THREADS, by_ai)


def hd_film(large, by_ai=True):
    """The same of large pictures. Their colours are those of a JPEG, and stay so."""
    import numpy as np

    def frame(at):
        return bring.frame_of([part.astype(np.uint16) << bring.HD_BITS for part in bring.parts_of(large.packed(at))], bring.HD_COLOURS)

    return encoded(map(frame, range(len(large))), (LARGE, LARGE), HD_QUALITY, bring.HD_COLOURS, BT601, FULL_RANGE, HD_THREADS, by_ai)


def encoded(frames, size, quality, colours, matrix, spread, threads, by_ai):
    """These frames as a WebM."""
    import av
    file = io.BytesIO()
    # `bitexact` leaves out what is different each time.
    with av.open(file, "w", format="webm", container_options={"fflags": "bitexact"}) as opened:
        opened.metadata.update(made_by_ai.TAGS if by_ai else {})
        stream = opened.add_stream(CODEC, rate=FPS, options=quality)
        (stream.height, stream.width), stream.pix_fmt = size, colours
        about = stream.codec_context
        about.colorspace, about.color_range = matrix, spread
        about.color_primaries = about.color_trc = bring.BT709
        about.bit_rate, about.thread_count = 0, threads
        for at, frame in enumerate(frames):
            frame.pts, frame.time_base = at, Fraction(1, FPS)
            opened.mux(stream.encode(frame))
        opened.mux(stream.encode(None))
    return file.getvalue()


def read_json(path):
    try:
        with open(path, encoding="utf-8") as file:
            return json.load(file)
    except (OSError, ValueError):
        return {}


def name_of(folder):
    return next((name for name in (read_json(os.path.join(folder, file)).get("name") for file in ("look.json", "given.json")) if name),
                os.path.basename(folder))


def file_name(name, sharp=False):
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    return f"avatar-{re.sub(r'[^a-z0-9]+', '-', plain).strip('-') or 'unnamed'}{'-hd' if sharp else ''}.zip"


def about_face(folder):
    """What `face.json` says of the face in this folder, which has to be made of a clip."""
    face = read_json(os.path.join(bring.home(folder), "face.json"))
    if face.get("kind") != "video":
        raise Refused("it was made from a picture alone, so it has no films")
    return face


def files_of(folder, by_ai):
    """What goes into the film file of the face in this folder, by name and in order, and how far its pictures are off."""
    import numpy as np
    face = about_face(folder)
    baked = os.path.join(bring.home(folder), "baked")
    neutral = faces.measured(baked, bring.THREADS)
    clips = {faces.NEUTRAL: neutral, **faces.moods(baked, neutral, readers=1, threads=bring.THREADS)}
    moods = [mood for mood in faces.MOODS if mood in clips]
    about = {"format": bring.FORMAT, "name": name_of(folder), "side": neutral.pictures.shape[1], "frames": len(neutral.pictures),
             **({"cut": face["cut"]} if "cut" in face else {}), "moods": moods}
    files = {bring.ABOUT: json.dumps(about, ensure_ascii=False).encode()}
    for clip, one in clips.items():
        if not all(faces.lies_on(picture, own) for picture, own in zip(one.pictures, neutral.pictures)):
            raise Refused(f"{clip}: {faces.OTHER_CLIP}")
        files[bring.film_of(clip)] = film(one.pictures, by_ai)
    numbers = io.BytesIO()
    np.savez(numbers, to_picture=neutral.to_picture,
             **{f"{clip}.{name}": one.values[name] for clip, one in clips.items() for name in faces.VALUES})
    files[bring.NUMBERS] = numbers.getvalue()
    sounds = os.path.join(folder, "sounds")
    for name in sorted(f"sounds/{one}" for one in (os.listdir(sounds) if os.path.isdir(sounds) else ())):
        if bring.SOUND.fullmatch(name):
            with open(os.path.join(folder, *name.split("/")), "rb") as file:
                sound = bring.plain_wav(file.read())
            files[name] = made_by_ai.sound(sound) if by_ai else sound
    return about, files, clips


def hd_files_of(folder, by_ai):
    """What goes into the HD file of the face in this folder, by name and in order, and its large pictures."""
    about_face(folder)
    folders = bring.clips_in(bring.home(folder))
    without = [clip for clip, one in folders.items() if hd.about(one) is None]
    if without:
        raise Refused(f"it has no HD version of {', '.join(without)}, which the app makes with Make HD")
    marks, films, clips = {}, {}, {}
    for clip, one in folders.items():
        small, large = faces.load(hd.source(one)), hd.Pictures(os.path.join(one, hd.FOLDER, faces.FILE))
        if len(small.pictures) != len(large) or not all(
                bring.one_by_one(bring.is_large, ((large.packed(at), own) for at, own in enumerate(small.pictures)), HD_THREADS)):
            raise Refused(f"{clip}: the HD version is not that of this clip")
        marks[clip], clips[clip], films[bring.film_of(clip)] = bring.mark(small), large, hd_film(large, by_ai)
    about = {"format": bring.FORMAT, "kind": bring.HD_KIND, "name": name_of(folder), "side": LARGE, "frames": len(clips[faces.NEUTRAL]),
             "moods": [mood for mood in faces.MOODS if mood in clips], "of": marks}
    return about, {bring.ABOUT: json.dumps(about, ensure_ascii=False).encode(), **films}, clips


def write(files, path):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as archive:
        for name, content in files.items():
            # A day that is always the same, and the system too.
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system, info.external_attr = 3, 0o644 << 16
            archive.writestr(info, content)


def compare(path, clips):
    """How far the pictures in the file are from those they were made from: the average, and that of the worst one."""
    import numpy as np
    opened, off = bring.FilmFile(path), []
    for clip, one in clips.items():
        for picture, own in zip(opened.pictures(clip), one.pictures, strict=True):
            off.append(np.abs(picture.astype(np.int16) - own).mean())
        if not all(np.array_equal(opened.values[clip][name], one.values[name]) for name in faces.VALUES):
            raise RuntimeError(f"{clip}: the numbers did not come out as they went in")
    return how_far(off, MOST_OFF)


def compare_hd(path, clips):
    """The same of an HD file, with the JPEGs that `bring.py` makes of it."""
    import cv2
    import numpy as np
    opened, off = bring.HdFile(path), []
    for clip, large in clips.items():
        def one(at, parts, large=large):
            return np.abs(cv2.imdecode(bring.as_jpeg(parts), cv2.IMREAD_COLOR_RGB).astype(np.int16) - large[at]).mean()

        off.extend(bring.one_by_one(one, enumerate(opened.pictures(clip)), HD_THREADS))
    return how_far(off, MOST_OFF_HD)


def how_far(off, most):
    """The average, and that of the worst one, which may not be more than `most`."""
    if max(off) > most:
        raise RuntimeError(f"a picture came out {max(off):.2f} off")
    return {"average": round(float(sum(off) / len(off)), 3), "worst": round(float(max(off)), 3)}


def pack(folder, out, sharp=False, by_ai=True):
    about, files, clips = (hd_files_of if sharp else files_of)(folder, by_ai)
    path = os.path.join(out, file_name(about["name"], sharp))
    try:
        write(files, path + ".part")
        off = (compare_hd if sharp else compare)(path + ".part", clips)
        os.replace(path + ".part", path)
    finally:
        if os.path.exists(path + ".part"):
            os.remove(path + ".part")
    with open(path, "rb") as file:
        checksum = hashlib.sha256(file.read()).hexdigest()
    return {"name": about["name"], "file": os.path.basename(path), "bytes": os.path.getsize(path), "sha256": checksum,
            "frames": about["frames"], "moods": about["moods"], "off": off}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--faces", required=True, help="the folder with the faces, each in a folder of its own")
    parser.add_argument("--out", required=True, help="where the film files go")
    parser.add_argument("--hd", action="store_true", help="make the HD files instead")
    parser.add_argument("--not-ai", action="store_true", help="the pictures were not made by AI, so do not write into the file that they were")
    parser.add_argument("only", nargs="*", metavar="name or folder", help="only these faces")
    args = parser.parse_args()
    found = [os.path.join(args.faces, name) for name in sorted(os.listdir(args.faces))
             if os.path.exists(os.path.join(args.faces, name, "face.json"))]
    chosen = [folder for folder in found if not args.only or {name_of(folder), os.path.basename(folder)} & set(args.only)]
    names = [file_name(name_of(folder), args.hd) for folder in chosen]
    out = os.fdopen(os.dup(1), "w", buffering=1)
    # What else prints, such as `faces.moods` about a mood it leaves out, does so to stdout.
    os.dup2(2, 1)
    failed = len(chosen) < len(args.only) or not chosen
    if failed:
        print("not all of these faces are in the folder" if args.only else "there is no face in the folder", file=sys.stderr)
    os.makedirs(args.out, exist_ok=True)
    for folder, name in zip(chosen, names):
        try:
            if names.count(name) > 1:
                raise Refused("another face has the same name")
            print(json.dumps(pack(folder, args.out, args.hd, not args.not_ai)), file=out, flush=True)
        except Refused as refused:
            print(f"{name_of(folder)}: {refused}", file=sys.stderr, flush=True)
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
