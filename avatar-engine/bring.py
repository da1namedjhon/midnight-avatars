"""Turn a film file into a face the service can use. That is how the avatars that come with the app get their films, and their HD pictures.

  bring.py --source <film file> --out <folder of the face>
  bring.py --hd --source <HD file> --out <folder of the face>

What Ditto measured in the pictures is in the file as well, so nothing is looked for or measured here. It needs neither the graphics card
nor the network nor an installed model, and takes well under a minute for most avatars. `pack.py` makes such a file.

A film file is a ZIP without compression, `avatar-<name>.zip`, with these files and no other:

  about.json                    {"format","name","side","frames","cut"?,"moods"}
  neutral.webm                  the calm clip, forwards and once, `side` pixels on each side: AV1 with 10 bits and full colour (4:4:4)
  <mood>.webm                   the same for each of `moods`, picture for picture
  numbers.npz                   what faces.py calls `to_picture`, and of each clip its `values`, as <clip>.<value>
  sounds/<kind>-<number>.wav    the recorded sounds of the avatar, if it has any

A film and a sound can say in the file that AI made them (`made_by_ai.py`), and those of the avatars that come with the app do. What is made of such a film
says so too: its `idle.webm`, and `picture.jpg`. Such a sound comes out as it is, and of one with anything else in it only the sound does.

The folder gets what `prepare.py` makes of a clip and of its moods: `baked/clip.npz`, `idle.webm`, `picture.jpg`, `moods/<mood>/` and
`face.json`, and `sounds/`. Whatever else is in it stays: who the avatar is and what it remembers. `face.json` is written last, and one
that is there goes first, so a folder without it is known to be unfinished. Ended in the middle, it is started again and begins anew.

Everything in the file is looked at before the folder is touched, and nothing in it says where something is written.

With --hd a face that is finished gets its sharp version. An HD file is a ZIP of the same kind, `avatar-<name>-hd.zip`:

  about.json                    {"format","kind":"hd","name","side","frames","moods","of"}: `of` has for each clip what tells it from every
                                other, a checksum of what was measured in it (`mark`)
  neutral.webm, <mood>.webm     the clips, forwards and once, 1920 pixels on each side: AV1 with 10 bits. The colours are at half size, as in
                                the JPEGs they were made from, and go from there into the new ones without being calculated anew

Beside the calm clip and beside each mood that makes the folder `hd`, as `hd.py` describes it. The file has to be made for the clips that are
there, or it is refused: the numbers have to be the same, and every eighth picture has to be the small one of that mood. Nothing else in the
folder of the face is touched, so it can be used meanwhile. `hd.json` is written last for each clip. Ended in the middle, the next run leaves the
clips that are finished as they are and makes the others.

Every line on stdout is a JSON object, as in `prepare.py`: {"type":"progress","percent":n}, then one of {"type":"done",...} and
{"type":"error","message":"words for the user"}. Exit codes: 0 done, 2 the file was refused, 1 anything else.
"""
import argparse
import hashlib
import io
import json
import math
import os
import re
import shutil
import sys
import wave
import zipfile
from collections import deque
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import faces  # noqa: E402
import hd  # noqa: E402
import made_by_ai  # noqa: E402
from sharp import LARGE  # noqa: E402
from upload import FPS, MIN_CLIP_S, MIN_SIDE, Refused, open_picture, write_film, write_idle  # noqa: E402

FORMAT = 1
ABOUT, NUMBERS = "about.json", "numbers.npz"
# The colour of the films, as numbers of FFmpeg: BT.709, video range. With 10 bits every picture survives the way there and back unchanged.
BT709, VIDEO_RANGE = 1, 1
COLOURS = "yuv444p10le"
# How many numbers each of these has for a picture.
WIDE = {"scale": 1, "pitch": 66, "yaw": 66, "roll": 66, "t": 3, "exp": 63, "kp": 63}
# The same kinds as in server/avatar/voice-avatar.ts.
SOUND = re.compile(r"sounds/(?:chuckle|laugh|sigh|phew|breath|hmm|mmhm|uhhuh|ahh|ohh|oh|aww)-\d{1,3}\.wav")
# The most bytes of a file in it, the most pixels on a side, the most seconds of a clip, and the most sounds.
MOST = {ABOUT: 1 << 16, NUMBERS: 1 << 23, "film": 1 << 27, "sound": 1 << 20}
MOST_SIDE, MOST_S, MOST_SOUNDS = 1024, 20, 100
THREADS = 4
# Of so many pictures one is kept to see that a mood lies on the calm clip.
EACH = 8
# In the folder of the face, for as long as this takes.
WORK = ".bring"
# The films of the sharp version: every value of the JPEGs, 0 to 255, and two bits more to calculate with.
HD_KIND, HD_COLOURS, HD_BITS = "hd", "yuv420p10le", 2
# The film for the page. At this speed one of 264 pictures takes 6 s with four threads where that of `hd.py` takes 38, and it is as near to the
# pictures. It is a little larger where there is much movement.
HD_FILM = {**hd.FILM_OPTIONS, "deadline": "realtime", "cpu-used": "6", "threads": str(THREADS)}
# How much of the time the pictures of a clip take; the rest is its film.
HD_PICTURES_PART = 0.4
# How far a large picture, made small, may be from the small one, of 255, on the average of any of PARTS x PARTS squares of it. In those of the 13
# avatars it is 6.1 at most, and another mood of the same face is off by 15.8 at least in one of the pictures that are looked at.
PARTS, NEAR = 20, 10

NOT_ONE = "This is not a file with the films of an avatar."
NOT_ONE_HD = "This is not a file with the HD pictures of an avatar."
NOT_FINISHED = "This avatar is not there, or not finished. HD needs its normal pictures first."
OTHER_FACE = "These HD pictures were made for another avatar, or for other clips of this one."
OTHER_FORMAT = "This file was made for another version of the app."
DAMAGED = "The file with the films is damaged or not complete. Fetch it again."


def film_of(clip):
    return f"{clip}.webm"


class Films:
    """An open file of films in which everything but the pictures has been looked at. Raises Refused."""

    # Of which `kind` it has to be, and what is said of a file that is something else.
    kind, not_one = None, NOT_ONE

    def __init__(self, path):
        with open(path, "rb") as file:
            begins = file.read(4)
        if begins != b"PK\x03\x04":
            raise Refused(self.not_one if begins else DAMAGED)
        try:
            self.archive = zipfile.ZipFile(path)
            self.files = {one.filename: one for one in self.archive.infolist()}
            self.about = self.read_about()
            self.clips = (faces.NEUTRAL, *self.about["moods"])
            self.look()
        except Refused:
            raise
        except Exception as error:  # noqa: BLE001 - whatever a broken file leads to
            print(f"film file refused: {type(error).__name__}: {error}", file=sys.stderr)
            raise Refused(DAMAGED) from None

    def read_about(self):
        if ABOUT not in self.files:
            raise Refused(self.not_one)
        self.look_at(ABOUT, MOST[ABOUT])
        about = json.loads(self.archive.read(ABOUT))
        if not isinstance(about, dict) or "format" not in about or about.get("kind") != self.kind:
            raise Refused(self.not_one)
        if about["format"] != FORMAT:
            raise Refused(OTHER_FORMAT)
        frames, moods = about.get("frames"), about.get("moods")
        if type(frames) is not int or not MIN_CLIP_S * FPS <= frames <= MOST_S * FPS:
            raise ValueError("frames")
        if not isinstance(moods, list) or any(mood not in faces.MOODS for mood in moods) or len(set(moods)) < len(moods):
            raise ValueError("moods")
        return about

    def look_at(self, name, most):
        """That a file is as large as it says and not compressed, so that nothing in here can unpack to more than it is."""
        file = self.files[name]
        if file.compress_type != zipfile.ZIP_STORED or file.file_size != file.compress_size or file.file_size > most:
            raise ValueError(f"{name}: compressed or too large")

    def look_at_files(self, more=()):
        """That the films are there, and `more`, each name with the most bytes it may have, and nothing else, and that all of it is whole."""
        most = {ABOUT: MOST[ABOUT], **{film_of(clip): MOST["film"] for clip in self.clips}, **dict(more)}
        if len(self.archive.infolist()) > len(self.files) or set(self.files) != set(most):
            raise ValueError("files are missing, or there are some that do not belong here")
        for name in most:
            self.look_at(name, most[name])
        broken = self.archive.testzip()
        if broken is not None:
            raise ValueError(f"{broken}: wrong checksum")

    def pictures(self, clip):
        """The pictures of a film, one after the other, each as `taken` makes it. Raises Refused when it has others than it should."""
        import av
        side, frames, count = self.about["side"], self.about["frames"], 0
        try:
            with self.archive.open(film_of(clip)) as film, av.open(film, format="matroska") as opened:
                stream = opened.streams.video[0]
                stream.thread_type, stream.codec_context.thread_count = "AUTO", THREADS
                for frame in opened.decode(stream):
                    if count == frames or (frame.width, frame.height) != (side, side):
                        raise ValueError("more pictures than there should be, or larger ones")
                    count += 1
                    yield self.taken(frame)
                if count < frames:
                    raise ValueError(f"{count} pictures instead of {frames}")
        except Exception as error:  # noqa: BLE001 - whatever the decoder makes of a broken film
            print(f"{film_of(clip)} refused: {type(error).__name__}: {error}", file=sys.stderr)
            raise Refused(DAMAGED) from None

    def is_by_ai(self, clip):
        """Whether a film, of which the pictures have been read, says that AI made it."""
        import av
        with self.archive.open(film_of(clip)) as film, av.open(film, format="matroska") as opened:
            return made_by_ai.is_in(opened.metadata)


class FilmFile(Films):
    """The films, the numbers and the sounds of an avatar."""

    def read_about(self):
        about = super().read_about()
        side, cut = about.get("side"), about.get("cut")
        if type(side) is not int or side % 2 or not MIN_SIDE <= side <= MOST_SIDE:
            raise ValueError("side")
        if cut is not None and not (set(cut) == {"x", "y", "width", "height"} and all(
                type(share) in (int, float) and 0 <= share <= 1 for share in cut.values())):
            raise ValueError("cut")
        return about

    def look(self):
        self.sounds = sorted(name for name in self.files if SOUND.fullmatch(name))
        if len(self.sounds) > MOST_SOUNDS:
            raise ValueError("too many sounds")
        self.look_at_files({NUMBERS: MOST[NUMBERS], **{name: MOST["sound"] for name in self.sounds}})
        self.to_picture, self.values = self.read_numbers()
        self.recordings = {name: recording(self.archive.read(name)) for name in self.sounds}

    def read_numbers(self):
        """`to_picture`, and the values of each clip, all of them finite and as many as there are pictures."""
        import numpy as np
        raw, frames = self.archive.read(NUMBERS), self.about["frames"]
        with zipfile.ZipFile(io.BytesIO(raw)) as packed:
            if sum(one.file_size for one in packed.infolist()) > len(raw):
                raise ValueError("compressed numbers")
        wanted = {"to_picture": (np.float64, (frames, 3, 3)),
                  **{f"{clip}.{name}": (np.float32, (frames, wide)) for clip in self.clips for name, wide in WIDE.items()}}
        with np.load(io.BytesIO(raw), allow_pickle=False) as file:
            if set(file.files) != set(wanted):
                raise ValueError("other numbers than there should be")
            numbers = {name: file[name] for name in wanted}
        for name, (kind, shape) in wanted.items():
            if numbers[name].dtype != kind or numbers[name].shape != shape or not np.isfinite(numbers[name]).all():
                raise ValueError(f"{name}: not the numbers it should have")
        to_picture = numbers.pop("to_picture")
        if not (to_picture[:, 2] == (0, 0, 1)).all() or np.abs(np.linalg.det(to_picture)).min() < 1e-3:
            raise ValueError("to_picture: no square of a picture")
        return to_picture, {clip: {name: numbers[f"{clip}.{name}"] for name in WIDE} for clip in self.clips}

    @staticmethod
    def taken(frame):
        """A picture as it is: side x side x 3."""
        return frame.reformat(format="rgb24", src_colorspace=BT709, dst_colorspace=BT709).to_ndarray()


class HdFile(Films):
    """The films of the sharp version of an avatar."""

    kind, not_one = HD_KIND, NOT_ONE_HD

    def read_about(self):
        about = super().read_about()
        if about.get("side") != LARGE:
            raise ValueError("side")
        marks = about.get("of")
        if not isinstance(marks, dict) or set(marks) != {faces.NEUTRAL, *about["moods"]} or not all(
                isinstance(one, str) and re.fullmatch(r"[0-9a-f]{64}", one) for one in marks.values()):
            raise ValueError("of")
        return about

    def look(self):
        self.look_at_files()

    @staticmethod
    def taken(frame):
        """A picture as a JPEG has it: how light it is, and its two colours at half the size, 0 to 255."""
        import cv2
        if frame.format.name != HD_COLOURS:
            raise ValueError(f"a film in {frame.format.name}")
        return [cv2.convertScaleAbs(values, alpha=1 / (1 << HD_BITS)) for values in values_of(frame, "uint16")]


def values_of(frame, kind):
    """What a picture consists of as it is in memory, to be read or written: how light it is, and its two colours."""
    import numpy as np
    return [np.frombuffer(plane, kind).reshape(plane.height, -1)[:, :plane.width] for plane in frame.planes]


def frame_of(parts, form):
    """The same as a picture for an encoder that takes the form `form`."""
    import av
    frame = av.VideoFrame(parts[0].shape[1], parts[0].shape[0], form)
    for room, values in zip(values_of(frame, parts[0].dtype), parts, strict=True):
        room[:] = values
    return frame


def parts_of(jpeg):
    """What a JPEG consists of, untouched. Its colours have to be at half the size."""
    import av
    decoder = av.CodecContext.create("mjpeg", "r")
    decoder.thread_count = 1
    frame, = decoder.decode(av.Packet(jpeg.tobytes()))
    if frame.format.name != "yuvj420p":
        raise ValueError(f"a JPEG in {frame.format.name}")
    return values_of(frame, "uint8")


def as_jpeg(parts):
    """A JPEG that consists of this, as those of `hd.py` are."""
    import numpy as np
    from PIL import Image
    light, *colours = parts
    whole = [light, *(one.repeat(2, 0).repeat(2, 1) for one in colours)]
    file = io.BytesIO()
    Image.merge("YCbCr", [Image.fromarray(one) for one in whole]).save(file, "JPEG", quality=hd.QUALITY, subsampling="4:2:0")
    return np.frombuffer(file.getvalue(), np.uint8)


def mark(face):
    """What tells a clip from every other one: a checksum of what was measured in it."""
    checksum = hashlib.sha256(face.to_picture.tobytes())
    for name in faces.VALUES:
        checksum.update(face.values[name].tobytes())
    return checksum.hexdigest()


def is_large(jpeg, small):
    """Whether a JPEG is this small picture, in the same mood, and only larger."""
    import cv2
    import numpy as np
    seen = cv2.resize(cv2.imdecode(jpeg, cv2.IMREAD_COLOR_RGB), small.shape[1::-1], interpolation=cv2.INTER_AREA)
    off = np.abs(seen.astype(np.int16) - small).mean(2).astype(np.float32)
    return faces.lies_on(seen, small) and cv2.resize(off, (PARTS, PARTS), interpolation=cv2.INTER_AREA).max() <= NEAR


def home(folder):
    """The folder a face consists of: that of its moving clip when it is in use, as in server/avatar/faces.ts."""
    clip = os.path.join(folder, "clip")
    return clip if all(os.path.exists(os.path.join(clip, name)) for name in ("used", "face.json")) else folder


def clips_in(folder):
    """The clips of the face in this folder, each with its own folder."""
    clips = {faces.NEUTRAL: folder, **{mood: os.path.join(folder, "moods", mood) for mood in faces.MOODS}}
    return {clip: one for clip, one in clips.items() if os.path.exists(hd.source(one))}


def plain_wav(raw):
    """A recording with nothing in it but the sound: one channel, 16 bits."""
    with wave.open(io.BytesIO(raw)) as sound:
        if sound.getnchannels() != 1 or sound.getsampwidth() != 2 or sound.getnframes() == 0:
            raise ValueError("a sound of another kind")
        rate, samples = sound.getframerate(), sound.readframes(sound.getnframes())
    file = io.BytesIO()
    with wave.open(file, "wb") as sound:
        sound.setnchannels(1)
        sound.setsampwidth(2)
        sound.setframerate(rate)
        sound.writeframes(samples)
    return file.getvalue()


def recording(raw):
    """The same, with the mark that AI made it when it came with exactly that."""
    plain = plain_wav(raw)
    marked = made_by_ai.sound(plain)
    return marked if raw == marked else plain


def write_picture(jpeg, path, by_ai):
    with open(path, "wb") as file:
        file.write(made_by_ai.picture(jpeg) if by_ai else jpeg)


def bring_clip(film, clip, work, into, own, tell):
    """Make `clip.npz` and `idle.webm` of one film. `into` are the two paths, `own` every eighth picture of the calm clip."""
    from PIL import Image
    shutil.rmtree(work, ignore_errors=True)
    os.mkdir(work)
    files, kept = [], []

    def put(picture, path):
        Image.fromarray(picture).save(path, compress_level=1)

    with ThreadPoolExecutor(THREADS) as pool:
        jobs = []
        for at, picture in enumerate(film.pictures(clip)):
            if at % EACH == 0:
                if clip != faces.NEUTRAL and not faces.lies_on(picture, own[at // EACH]):
                    raise Refused(DAMAGED)
                kept.append(picture)
            files.append(os.path.join(work, f"{at:08d}.png"))
            jobs.append(pool.submit(put, picture, files[-1]))
            # No more of them than this wait in memory.
            if at >= 2 * THREADS:
                jobs[at - 2 * THREADS].result()
        for job in jobs:
            job.result()
    tell(0.3)
    clip_file, idle = into
    for path in into:
        os.makedirs(os.path.dirname(path), exist_ok=True)
    faces.save(faces.Face(None, film.values[clip], film.to_picture), files, clip_file)
    tell(0.4)
    write_idle(files, os.path.join(work, "idle.webm"), made_by_ai.TAGS if film.is_by_ai(clip) else None)
    os.replace(os.path.join(work, "idle.webm"), idle)
    return files[0], kept


def bring(source, out, tell):
    film = FilmFile(source)
    about, clips = film.about, film.clips
    tell(2)
    os.makedirs(out, exist_ok=True)
    face, work = os.path.join(out, "face.json"), os.path.join(out, WORK)
    if os.path.exists(face):
        os.remove(face)
    try:
        own = None
        for at, clip in enumerate(clips):
            calm = clip == faces.NEUTRAL
            home = out if calm else os.path.join(out, "moods", clip)
            into = os.path.join(out, "baked", faces.FILE) if calm else os.path.join(home, faces.FILE), os.path.join(home, "idle.webm")
            first, kept = bring_clip(film, clip, work, into, own, lambda share, at=at: tell(2 + math.floor(96 * (at + share) / len(clips))))
            if calm:
                own, jpeg = kept, io.BytesIO()
                open_picture(first).save(jpeg, "JPEG", quality=92)
                write_picture(jpeg.getvalue(), os.path.join(out, "picture.jpg"), film.is_by_ai(clip))
            tell(2 + math.floor(96 * (at + 1) / len(clips)))
        # A mood or a sound of an earlier file would not belong to these pictures.
        for mood in set(faces.MOODS) - set(clips):
            shutil.rmtree(os.path.join(out, "moods", mood), ignore_errors=True)
        shutil.rmtree(os.path.join(out, "sounds"), ignore_errors=True)
        for name, recording in film.recordings.items():
            path = os.path.join(out, *name.split("/"))
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as file:
                file.write(recording)
        said = {"kind": "video", "width": about["side"], "height": about["side"], "frames": about["frames"],
                **({"cut": about["cut"]} if about.get("cut") else {})}
        with open(os.path.join(work, "face.json"), "w") as file:
            json.dump(said, file)
        os.replace(os.path.join(work, "face.json"), face)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {**said, "moods": about["moods"]}


def one_by_one(work, items, threads):
    """What `work` makes of each of these, in their order, several at once. No more than a few of them are in memory."""
    waiting = deque()
    with ThreadPoolExecutor(threads) as pool:
        for item in items:
            waiting.append(pool.submit(work, *item))
            if len(waiting) > 2 * threads:
                yield waiting.popleft().result()
        while waiting:
            yield waiting.popleft().result()


def is_sharp(folder, frames):
    """Whether this clip has its sharp version, with everything that belongs to it."""
    said = hd.about(folder)
    return said is not None and said.get("frames") == frames and all(
        os.path.exists(os.path.join(folder, hd.FOLDER, name)) for name in (faces.FILE, hd.FILM, hd.PICTURE))


def there_and_back(pictures):
    """The pictures of a clip forwards and backwards for the film of the page, whose colours are those of `write_film`: BT.601, video range."""
    import cv2
    import numpy as np
    count, steps = len(pictures), np.arange(256)
    light, colour = (np.rint(16 + steps * 219 / 255).astype(np.uint8), np.rint(128 + (steps - 128) * 224 / 255).astype(np.uint8))

    def one(at):
        return frame_of([cv2.LUT(part, table) for part, table in zip(parts_of(pictures.packed(at)), (light, colour, colour))], "yuv420p")

    return one_by_one(one, ((at,) for at in (*range(count), *range(count - 1, -1, -1))), THREADS // 2)


def sharpen(film, clip, folder, tell):
    """Make the sharp version of one clip. Nothing is written before all of it was looked at."""
    small = faces.load(hd.source(folder), THREADS, EACH).pictures

    def one(at, parts):
        jpeg = as_jpeg(parts)
        if at % EACH == 0 and not is_large(jpeg, small[at // EACH]):
            raise Refused(OTHER_FACE)
        return jpeg

    jpegs = []
    for jpeg in one_by_one(one, enumerate(film.pictures(clip)), THREADS):
        jpegs.append(jpeg)
        tell(HD_PICTURES_PART * len(jpegs) / film.about["frames"])
    target, clip_size, by_ai = os.path.join(folder, hd.FOLDER), os.path.getsize(hd.source(folder)), film.is_by_ai(clip)
    os.makedirs(target, exist_ok=True)
    if os.path.exists(os.path.join(target, hd.ABOUT)):
        os.remove(os.path.join(target, hd.ABOUT))
    halves = [os.path.join(target, name) for name in (hd.PICTURE + ".part", faces.FILE + ".part", "part-" + hd.FILM)]
    try:
        write_picture(jpegs[0].tobytes(), halves[0], by_ai)
        os.replace(halves[0], os.path.join(target, hd.PICTURE))
        hd.save(jpegs, clip_size, os.path.join(target, faces.FILE))
        del jpegs
        pictures = hd.Pictures(os.path.join(target, faces.FILE))

        def shown():
            for at, frame in enumerate(there_and_back(pictures)):
                tell(HD_PICTURES_PART + (1 - HD_PICTURES_PART) * at / (2 * len(pictures)))
                yield frame

        write_film(shown(), halves[2], hd.FILM_CODEC, hd.FILM_BITS, HD_FILM, made_by_ai.TAGS if by_ai else None)
        os.replace(halves[2], os.path.join(target, hd.FILM))
        hd.finish(folder, {"side": LARGE, "frames": len(pictures), "clip": clip_size})
    finally:
        for half in halves:
            if os.path.exists(half):
                os.remove(half)


def bring_hd(source, out, tell):
    film, out = HdFile(source), home(out)
    about, clips = film.about, film.clips
    if not os.path.exists(os.path.join(out, "face.json")):
        raise Refused(NOT_FINISHED)
    tell(1)
    folders = clips_in(out)
    if set(folders) != set(clips):
        raise Refused(OTHER_FACE)
    for clip in clips:
        face = faces.load(hd.source(folders[clip]), THREADS, EACH)
        if face is None or mark(face) != about["of"][clip] or not is_large(as_jpeg(next(film.pictures(clip))), face.pictures[0]):
            raise Refused(OTHER_FACE)
    tell(3)
    for at, clip in enumerate(clips):
        def share(done, at=at):
            tell(3 + math.floor(96 * (at + done) / len(clips)))

        if not is_sharp(folders[clip], about["frames"]):
            sharpen(film, clip, folders[clip], share)
        share(1)
    return {"side": LARGE, "frames": about["frames"], "moods": about["moods"]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", help="given to every script by the server; nothing in there is needed here")
    parser.add_argument("--hd", action="store_true", help="bring the sharp version of a face that is finished")
    parser.add_argument("--source", required=True, help="the film file, or the HD file")
    parser.add_argument("--out", required=True, help="the folder of the face")
    args = parser.parse_args()
    out = os.fdopen(os.dup(1), "w", buffering=1)

    def tell(message):
        print(json.dumps(message), file=out, flush=True)

    # Libraries print to stdout as they please.
    os.dup2(2, 1)
    # What the user does at the computer comes first.
    os.nice(10)
    try:
        work = bring_hd if args.hd else bring
        tell({"type": "done", **work(args.source, args.out, lambda percent: tell({"type": "progress", "percent": percent}))})
    except Refused as refused:
        tell({"type": "error", "message": str(refused)})
        return 2
    except Exception as error:  # noqa: BLE001 - said to the server, which has nothing else to go by
        import traceback
        traceback.print_exc()
        tell({"type": "error", "message": f"The films could not be unpacked: {type(error).__name__}: {error}"})
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
