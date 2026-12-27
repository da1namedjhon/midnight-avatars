"""Checks of the film files of avatars and of their HD files: how `pack.py` makes them and what `bring.py` makes of them, and that both say what AI made
(`made_by_ai.py`), with small painted faces of its own, and of what is in `samples/`. Prints PASS and FAIL lines. The graphics card, the network and an
installed model are not used.

  verify-films.py [--films <folder with the film files of the avatars in samples/>]

It takes about four minutes. With `--films` it also looks whether those files are the ones that `samples/` names, whole or in parts, and unpacks
each, which takes a quarter of an hour more. Exit code 1 when something failed.
"""
import argparse
import hashlib
import io
import json
import os
import pathlib
import re
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import wave
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.dont_write_bytecode = True
import av  # noqa: E402
import cv2  # noqa: E402
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
import bring  # noqa: E402
import faces  # noqa: E402
import hd  # noqa: E402
import pack  # noqa: E402
import upload  # noqa: E402

SIDE, FRAMES = 256, 25
APP = os.path.dirname(HERE)
# What must never leave the folder of a face.
SECRET = "nobody else is to read this"
PRIVATE = ("persona.txt", "story.md", "diary.md", "diary-old.md")
# What a file has in it that AI made, and what it could have there instead.
BY_AI = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"
OTHERWISE = b"trainedAlgorithmicMedia", b"trainedAlgorithmicThing"
failed = 0


def check(what, right, detail=""):
    global failed
    failed += not right
    print(f"{'PASS' if right else 'FAIL'}  {what}{f'  ({detail})' if detail != '' and not right else ''}", flush=True)


def paint(at, mouth=0, seed=1):
    """A picture of a clip: a soft background, a head that moves a little, and a mouth that is more or less open."""
    tones = np.random.default_rng(seed).uniform(40, 200, (6, 6, 3)).astype(np.float32)
    picture = cv2.resize(tones, (SIDE, SIDE), interpolation=cv2.INTER_CUBIC).clip(0, 255).astype(np.uint8)
    middle = 128 + 2 * at
    cv2.ellipse(picture, (middle, 130), (55, 70), 0, 0, 360, (225, 180, 150), -1, cv2.LINE_AA)
    cv2.ellipse(picture, (middle, 165), (18, 4 + mouth), 0, 0, 360, (190, 20, 30), -1, cv2.LINE_AA)
    cv2.putText(picture, str(at), (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 1, cv2.LINE_AA)
    return picture


def make_clip(path, work, mouth=0, seed=1):
    """What `prepare.py` keeps of a clip, with numbers by chance. The squares are the same for all clips."""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    files = []
    for at in range(FRAMES):
        files.append(os.path.join(work, f"{at:08d}.png"))
        Image.fromarray(paint(at, mouth, seed)).save(files[-1])
    by_chance = np.random.default_rng(mouth + 10)
    values = {name: by_chance.normal(size=(FRAMES, wide)).astype(np.float32) for name, wide in bring.WIDE.items()}
    squares = np.stack([np.array(((1.2, -0.1, at), (0.1, 1.2, 5), (0, 0, 1)), np.float64) for at in range(FRAMES)])
    faces.save(faces.Face(None, values, squares), files, path)


def make_sound(path, channels=1):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with wave.open(path, "wb") as sound:
        sound.setnchannels(channels)
        sound.setsampwidth(2)
        sound.setframerate(24000)
        sound.writeframes(np.arange(2400 * channels, dtype=np.int16).tobytes())


def make_face(folder, name, moods, in_clip=False):
    """A face as the app keeps it. With `in_clip` it was made from a picture and has a moving clip in use."""
    home = os.path.join(folder, "clip") if in_clip else folder
    with tempfile.TemporaryDirectory() as work:
        make_clip(os.path.join(home, "baked", "clip.npz"), work)
        for at, mood in enumerate(moods):
            make_clip(os.path.join(home, "moods", mood, "clip.npz"), work, 2 + 2 * at)
    about = {"kind": "video", "width": SIDE, "height": SIDE, "frames": FRAMES, "cut": {"x": 0.1, "y": 0.0, "width": 0.5, "height": 1.0}}
    put(home, "face.json", json.dumps(about))
    if in_clip:
        put(home, "used", "")
        put(folder, "face.json", json.dumps({"kind": "image", "width": 768, "height": 768, "frames": 1}))
    put(folder, "given.json", json.dumps({"name": name, "colour": "#ffffff"}))
    for private in PRIVATE:
        put(folder, private, SECRET)
    make_sound(os.path.join(folder, "sounds", "laugh-1.wav"))
    make_sound(os.path.join(folder, "sounds", "sigh-12.wav"))
    put(os.path.join(folder, "sounds"), "notes.txt", SECRET)
    return folder


def put(folder, name, text):
    os.makedirs(folder, exist_ok=True)
    pathlib.Path(folder, name).write_text(text)


def python(script, *words):
    return [sys.executable, "-I", "-B", "-W", "ignore", os.path.join(HERE, script), *words]


def run(script, *words):
    """Returns the exit code, the lines of JSON and what else was said, without a graphics card to be seen."""
    done = subprocess.run(python(script, *words), capture_output=True, text=True, env={**os.environ, "CUDA_VISIBLE_DEVICES": ""})
    return done.returncode, [json.loads(line) for line in done.stdout.splitlines()], done.stderr


def checksum(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def tree(folder):
    """Every file in it with its checksum. An `idle.webm` has another number in it each time, so it only counts by its size."""
    return {str(path.relative_to(folder)): path.stat().st_size if path.name == "idle.webm" else checksum(path)
            for path in sorted(pathlib.Path(folder).rglob("*")) if path.is_file()}


def content(path):
    with zipfile.ZipFile(path) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def chunks(wav):
    """What a WAV consists of, by name."""
    at, found = 12, {}
    while at < len(wav):
        name, size = struct.unpack("<4sI", wav[at:at + 8])
        found[name], at = wav[at + 8:at + 8 + size], at + 8 + size + size % 2
    return found if (wav[:4], wav[8:12], at) == (b"RIFF", b"WAVE", len(wav)) and struct.unpack("<I", wav[4:8])[0] == len(wav) - 8 else {}


def by_ai(files):
    """Of the pictures, films and sounds among these, each with its bytes, those that say that AI made them, and those that do not."""
    found = {True: [], False: []}
    for name, raw in sorted(files.items()):
        if name.endswith(".jpg"):
            with Image.open(io.BytesIO(raw)) as picture:
                found[BY_AI.encode() in picture.info.get("xmp", b"")].append(name)
        elif name.endswith(".webm"):
            with av.open(io.BytesIO(raw)) as clip:
                found[clip.metadata.get("DIGITAL_SOURCE_TYPE") == BY_AI].append(name)
        elif name.endswith(".wav"):
            found[BY_AI.encode() in chunks(raw).get(b"_PMX", b"")].append(name)
    return found[True], found[False]


def in_folder(folder):
    """The pictures, films and sounds in it."""
    return {str(path.relative_to(folder)): path.read_bytes() for path in pathlib.Path(folder).rglob("*") if path.suffix in (".jpg", ".webm", ".wav")}


def about_pack(work):
    """Returns the film file of a face with all moods, its folder, and the file of one with a single mood."""
    where = os.path.join(work, "faces")
    whole = make_face(os.path.join(where, "0a0a0a0a0a0a"), "Ad\u00e4 B.", faces.MOODS)
    make_face(os.path.join(where, "0b0b0b0b0b0b"), "Ben", ["amused"], in_clip=True)
    put(os.path.join(where, "0c0c0c0c0c0c"), "face.json", json.dumps({"kind": "image", "width": 768, "height": 768, "frames": 1}))
    first, second = os.path.join(work, "first"), os.path.join(work, "second")
    code, said, faults = run("pack.py", "--faces", where, "--out", first)
    check("every face with a clip gets its file, also one whose clip is beside its picture",
          sorted(os.listdir(first)) == ["avatar-ada-b.zip", "avatar-ben.zip"] and [one["name"] for one in said] == ["Ad\u00e4 B.", "Ben"], (said, faults))
    check("one that was made from a picture alone is named and left out", code == 1 and "0c0c0c0c0c0c: it was made from a picture" in faults, faults)
    path = os.path.join(first, "avatar-ada-b.zip")
    check("it says how large the file is, and its checksum", (said[0]["bytes"], said[0]["sha256"]) == (os.path.getsize(path), checksum(path)))
    code, _, faults = run("pack.py", "--faces", where, "--out", second, "Ben", "0a0a0a0a0a0a")
    check("the same faces give the same bytes, also chosen by name or folder", code == 0 and tree(first) == tree(second), faults)
    check("a name that is not there is said", run("pack.py", "--faces", where, "--out", second, "Cleo")[0] == 1)
    with zipfile.ZipFile(path) as archive:
        check("nothing in it is compressed", all(one.compress_type == zipfile.ZIP_STORED for one in archive.infolist()))
        check("it has the films, the numbers and the sounds, and nothing else", sorted(archive.namelist()) == sorted(
            ["about.json", "numbers.npz", "neutral.webm", "sounds/laugh-1.wav", "sounds/sigh-12.wav", *(f"{mood}.webm" for mood in faces.MOODS)]))
    check("nothing of who the avatar is or what it remembers is in it", SECRET.encode() not in pathlib.Path(path).read_bytes())
    marked, others = by_ai(content(path))
    check("every film and every sound says that AI made it", len(marked) == 3 + len(faces.MOODS) and others == [], (marked, others))

    twins = os.path.join(work, "twins")
    shutil.copytree(os.path.join(where, "0b0b0b0b0b0b"), os.path.join(twins, "0d0d0d0d0d0d"))
    shutil.copytree(os.path.join(where, "0b0b0b0b0b0b"), os.path.join(twins, "0e0e0e0e0e0e"))
    code, said, _ = run("pack.py", "--faces", twins, "--out", os.path.join(work, "third"))
    check("two of the same name do not overwrite one another", code == 1 and said == [])
    with tempfile.TemporaryDirectory() as pictures:
        make_clip(os.path.join(twins, "0d0d0d0d0d0d", "clip", "moods", "smile", "clip.npz"), pictures, 4, seed=2)
    code, said, faults = run("pack.py", "--faces", twins, "--out", os.path.join(work, "third"), "0d0d0d0d0d0d")
    check("a mood that is another clip is refused", code == 1 and faces.OTHER_CLIP in faults and os.listdir(os.path.join(work, "third")) == [], faults)
    pathlib.Path(twins, "0e0e0e0e0e0e", "clip", "moods", "amused", "clip.npz").write_bytes(b"x" * 100)
    code, said, faults = run("pack.py", "--faces", twins, "--out", os.path.join(work, "third"), "0e0e0e0e0e0e")
    check("a mood that is broken is left out and named", code == 0 and said[0]["moods"] == [] and "mood amused left out" in faults, (said, faults))
    return path, whole, os.path.join(first, "avatar-ben.zip")


def about_bring(work, file, source, one_mood):
    out = os.path.join(work, "Jo & [x]", "made")
    put(out, "story.md", SECRET)
    code, said, faults = run("bring.py", "--root", "/nowhere", "--source", file, "--out", out)
    check("a film file becomes a face", code == 0 and said[-1]["type"] == "done", (said, faults))
    percent = [one["percent"] for one in said[:-1]]
    check("it says how far it is", {one["type"] for one in said[:-1]} == {"progress"} and percent == sorted(percent) and 0 < percent[0] and percent[-1] <= 99, percent)
    check("the folder has what the app looks for, and what was there", sorted(tree(out)) == sorted(
        ["baked/clip.npz", "idle.webm", "picture.jpg", "face.json", "story.md", "sounds/laugh-1.wav", "sounds/sigh-12.wav",
         *(f"moods/{mood}/{name}" for mood in faces.MOODS for name in ("clip.npz", "idle.webm"))]), sorted(tree(out)))
    check("face.json is that of a clip", json.loads(pathlib.Path(out, "face.json").read_text()) == json.loads(pathlib.Path(source, "face.json").read_text()))

    made, own = (faces.load(os.path.join(folder, "baked", "clip.npz")) for folder in (out, source))
    pairs = {"neutral": (made, own)}
    moods = faces.moods(os.path.join(out, "baked"), made)
    check("the service takes all of its moods", tuple(moods) == faces.MOODS, tuple(moods))
    pairs.update({mood: (face, faces.load(os.path.join(source, "moods", mood, "clip.npz"))) for mood, face in moods.items()})
    check("every number is the one that was measured", all(
        np.array_equal(one.to_picture, other.to_picture) and one.to_picture.dtype == other.to_picture.dtype
        and all(np.array_equal(one.values[name], other.values[name]) and one.values[name].dtype == other.values[name].dtype for name in faces.VALUES)
        for one, other in pairs.values()))
    check("every picture is there, in its place, and looks the same", all(
        one.pictures.shape == other.pictures.shape and nearest(one.pictures, other.pictures) == list(range(FRAMES))
        and np.abs(one.pictures.astype(np.int16) - other.pictures).mean((1, 2, 3)).max() < pack.MOST_OFF for one, other in pairs.values()))
    red = [np.abs(one.pictures[0][160:170, 120:136].astype(int) - other.pictures[0][160:170, 120:136]).mean() for one, other in pairs.values()]
    check("a red mouth keeps its colour", max(red) < 3, red)
    for name in ("idle.webm", "moods/smile/idle.webm"):
        with av.open(os.path.join(out, name)) as clip:
            count = sum(1 for _ in clip.decode(video=0))
        check(f"{name} goes forwards and backwards", count == 2 * FRAMES, count)
    with Image.open(os.path.join(out, "picture.jpg")) as picture:
        check("picture.jpg is the first picture", picture.size == (SIDE, SIDE) and np.abs(np.array(picture).astype(int) - own.pictures[0]).mean() < 3)
    packed, sounds = content(file), ("sounds/laugh-1.wav", "sounds/sigh-12.wav")
    check("the sounds are the same, and as they are in the file", all(
        chunks(packed[name])[b"data"] == chunks(pathlib.Path(source, name).read_bytes())[b"data"] and packed[name] == pathlib.Path(out, name).read_bytes() for name in sounds))
    marked, others = by_ai(in_folder(out))
    check("the picture, the films for the page and the sounds say that AI made them", len(marked) == 4 + len(faces.MOODS) and others == [], (marked, others))

    program = ("import sys; sys.path.insert(0, sys.argv.pop(1)); import bring; bring.main(); "
               "print([name for name in ('torch', 'onnxruntime', 'tensorrt') if name in sys.modules], file=sys.stderr)")
    done = subprocess.run([sys.executable, "-I", "-B", "-c", program, HERE, "--source", one_mood, "--out", out], capture_output=True, text=True)
    check("nothing that could want the graphics card is loaded", done.stderr.strip().endswith("[]"), done.stderr)
    check("an avatar with fewer moods has just those, also after another one in the same folder",
          done.stdout.splitlines()[-1].endswith('"moods": ["amused"]}') and os.listdir(os.path.join(out, "moods")) == ["amused"], done.stdout)
    return out


def nearest(pictures, others):
    """For each picture the place of the one among the others that it is most like."""
    small = [np.stack([cv2.resize(one, (64, 64), interpolation=cv2.INTER_AREA) for one in many]).astype(np.float32) for many in (pictures, others)]
    return [int(np.abs(small[1] - one).mean((1, 2, 3)).argmin()) for one in small[0]]


def packed_numbers(raw, **changes):
    with np.load(io.BytesIO(raw)) as file:
        numbers = {**{name: file[name] for name in file.files}, **changes}
    out = io.BytesIO()
    np.savez(out, **{name: value for name, value in numbers.items() if value is not None})
    return out.getvalue()


def about_what_is_refused(work, file, made):
    """Each fault has to be told in a sentence, and to leave a face that is there as it is."""
    files, before = content(file), tree(made)
    about = json.loads(files["about.json"])
    pose = np.random.default_rng(1).normal(size=(FRAMES, 63)).astype(np.float32)
    whole = pathlib.Path(file).read_bytes()
    bad = bytearray(whole)
    bad[whole.index(files["neutral.webm"]) + len(files["neutral.webm"]) // 2] ^= 1
    stereo = os.path.join(work, "stereo.wav")
    make_sound(stereo, channels=2)

    def told(**changes):
        return {"about.json": json.dumps({**about, **changes}).encode()}

    def numbers(**changes):
        return {"numbers.npz": packed_numbers(files["numbers.npz"], **changes)}

    cases = [
        ("an empty file", b"", bring.DAMAGED),
        ("a picture", b"\x89PNG\r\n\x1a\n" + b"x" * 1000, bring.NOT_ONE),
        ("a file that was cut off", whole[:len(whole) // 2], bring.DAMAGED),
        ("a file that lacks its last byte", whole[:-1], bring.DAMAGED),
        ("a film with one wrong bit", bytes(bad), bring.DAMAGED),
        ("a ZIP of something else", {"readme.txt": b"hello"}, bring.NOT_ONE),
        ("another format", {**files, **told(format=2), "new.bin": b"x"}, bring.OTHER_FORMAT),
        ("no format", {**files, "about.json": b'{"name": "x"}'}, bring.NOT_ONE),
        ("about.json that is no JSON", {**files, "about.json": b"{"}, bring.DAMAGED),
        ("a name that leads out", {**files, "../../out.txt": b"x"}, bring.DAMAGED),
        ("a name that begins at the top", {**files, "/tmp/out.txt": b"x"}, bring.DAMAGED),
        ("a sound with a path in its name", {**files, "sounds/../laugh-1.wav": files["sounds/laugh-1.wav"]}, bring.DAMAGED),
        ("a story", {**files, "story.md": b"x"}, bring.DAMAGED),
        ("a mood that is missing", {name: one for name, one in files.items() if name != "smile.webm"}, bring.DAMAGED),
        ("a mood that is not named", {**files, **told(moods=["smile"])}, bring.DAMAGED),
        ("a mood that does not exist", {**files, **told(moods=[*faces.MOODS, "furious"]), "furious.webm": files["smile.webm"]}, bring.DAMAGED),
        ("moods named twice", {**files, **told(moods=[*faces.MOODS, "smile"])}, bring.DAMAGED),
        ("no numbers", {name: one for name, one in files.items() if name != "numbers.npz"}, bring.DAMAGED),
        ("numbers that are none", {**files, "numbers.npz": b"x" * 100}, bring.DAMAGED),
        ("a number that is not finite", {**files, **numbers(**{"smile.exp": np.where(pose == pose[3, 3], np.nan, pose)})}, bring.DAMAGED),
        ("numbers for fewer pictures", {**files, **numbers(**{"smile.exp": pose[1:]})}, bring.DAMAGED),
        ("numbers of another kind", {**files, **numbers(**{"smile.exp": pose.astype(np.float64)})}, bring.DAMAGED),
        ("a Python object instead of numbers", {**files, **numbers(**{"smile.exp": np.array([{}], object)})}, bring.DAMAGED),
        ("numbers that are missing", {**files, **numbers(**{"smile.exp": None})}, bring.DAMAGED),
        ("squares without a size", {**files, **numbers(to_picture=np.tile(np.diag((0.0, 0.0, 1.0)), (FRAMES, 1, 1)))}, bring.DAMAGED),
        ("more pictures than there are", {**files, **told(frames=FRAMES + 1)}, bring.DAMAGED),
        ("a clip of an hour", {**files, **told(frames=90000)}, bring.DAMAGED),
        ("a side of 0", {**files, **told(side=0)}, bring.DAMAGED),
        ("a cut that is none", {**files, **told(cut={"x": "a"})}, bring.DAMAGED),
        ("a sound of another kind", {**files, "sounds/laugh-1.wav": pathlib.Path(stereo).read_bytes()}, bring.DAMAGED),
        ("a sound that is none", {**files, "sounds/laugh-1.wav": b"x" * 100}, bring.DAMAGED),
    ]
    path = os.path.join(work, "wrong.zip")
    for what, wrong, sentence in cases:
        if isinstance(wrong, bytes):
            pathlib.Path(path).write_bytes(wrong)
        else:
            pack.write(wrong, path)
        code, said, faults = run("bring.py", "--source", path, "--out", made)
        check(f"refused: {what}", code == 2 and said == [{"type": "error", "message": sentence}] and tree(made) == before, (code, said, faults[-300:]))

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, one in files.items():
            archive.writestr(name, one)
    check("refused: a compressed one", run("bring.py", "--source", path, "--out", made)[0] == 2 and tree(made) == before)
    twice = io.BytesIO(whole)
    with zipfile.ZipFile(twice, "a") as archive:
        archive.writestr("smile.webm", files["smile.webm"])
    pathlib.Path(path).write_bytes(twice.getvalue())
    check("refused: the same name twice", run("bring.py", "--source", path, "--out", made)[0] == 2 and tree(made) == before)
    check("refused: a file that is not there", run("bring.py", "--source", path + "x", "--out", made)[1][-1]["type"] == "error" and tree(made) == before)

    # What only shows once a film is unpacked. The folder is unfinished then, and says so.
    other = pack.film(np.stack([paint(at, seed=2) for at in range(FRAMES)]))
    short = pack.film(np.stack([paint(at) for at in range(FRAMES - 1)]))
    long = pack.film(np.stack([paint(at % FRAMES) for at in range(FRAMES + 1)]))
    small = pack.film(np.stack([paint(at)[:128, :128] for at in range(FRAMES)]))
    for what, wrong in (("a film that lacks a picture", {"neutral.webm": short}), ("a film with one too many", {"smile.webm": long}),
                        ("a film of another size", {"neutral.webm": small}), ("a mood that is another clip", {"smile.webm": other}),
                        ("a film that is none", {"smile.webm": b"x" * 5000})):
        pack.write({**files, **wrong}, path)
        out = os.path.join(work, "unfinished")
        code, said, _ = run("bring.py", "--source", path, "--out", out)
        check(f"refused: {what}", code == 2 and said[-1] == {"type": "error", "message": bring.DAMAGED}
              and not os.path.exists(os.path.join(out, "face.json")) and not os.path.exists(os.path.join(out, bring.WORK)), said)
        shutil.rmtree(out)
    check("nothing was written beside", not any(os.path.exists(os.path.join(place, "out.txt")) for place in ("/tmp", work, os.path.dirname(work))))


def about_the_mark(work, film, file, source):
    """What says that AI made it, and what does not. `film` and `file` are the two files of the face in `source`."""
    out, where = os.path.join(work, "without"), os.path.dirname(source)
    for how in ((), ("--hd",)):
        run("pack.py", "--not-ai", *how, "--faces", where, "--out", out, os.path.basename(source))
    plain, plain_hd = (os.path.join(out, os.path.basename(one)) for one in (film, file))
    files, others = content(film), content(plain)
    check("with --not-ai nothing in either file says so", by_ai(others)[0] == by_ai(content(plain_hd))[0] == [])

    def packets(raw):
        with av.open(io.BytesIO(raw)) as clip:
            stream = clip.streams.video[0]
            return [(one.pts, one.duration, one.is_keyframe, bytes(one)) for one in clip.demux(stream)], stream.codec_context.extradata, stream.average_rate

    check("nor is anything else different", files.keys() == others.keys() and all(
        packets(files[name]) == packets(others[name]) if name.endswith(".webm") else
        chunks(files[name])[b"data"] == chunks(others[name])[b"data"] if name.endswith(".wav") else
        files[name] == others[name] for name in files))

    made = {}
    for what, first, second in ("both", film, file), ("neither", plain, plain_hd), ("only the HD", plain, file), ("only the films", film, plain_hd):
        made[what] = os.path.join(work, f"mark in {what}")
        codes = run("bring.py", "--source", first, "--out", made[what])[0], run("bring.py", "--hd", "--source", second, "--out", made[what])[0]
        marked, bare = by_ai(in_folder(made[what]))
        sharp = [hd.FOLDER in pathlib.Path(name).parts for name in marked]
        check(f"the mark is in {what}: so it is with what is made of them, and HD fits the face", codes == (0, 0) and
              (len(marked), sum(sharp), len(bare)) == {"both": (12, 6, 0), "neither": (0, 0, 12), "only the HD": (6, 6, 6), "only the films": (6, 0, 6)}[what],
              (codes, marked, bare))
    pictures = {what: {name: one for name, one in tree(folder).items() if name.endswith((".npz", ".json"))} for what, folder in made.items()}
    check("the pictures and what was measured are the same with and without", len(pictures["both"]) == 10 and all(one == pictures["both"] for one in pictures.values()))
    seen = [[np.array(Image.open(os.path.join(made[what], name))) for name in ("picture.jpg", "hd/picture.jpg")] for what in ("both", "neither")]
    check("and so are the still ones", all(np.array_equal(one, other) for one, other in zip(*seen)))

    path, odd = os.path.join(work, "odd.zip"), os.path.join(work, "odd")
    own = "sounds/laugh-1.wav"
    more = others[own][:4] + struct.pack("<I", len(others[own]) + 4) + others[own][8:] + struct.pack("<4sI4s", b"LIST", 4, b"INFO")
    pack.write({**files, "neutral.webm": files["neutral.webm"].replace(*OTHERWISE), "sounds/sigh-12.wav": files["sounds/sigh-12.wav"].replace(*OTHERWISE), own: more}, path)
    code = run("bring.py", "--source", path, "--out", odd)[0]
    found = in_folder(odd)
    check("a film or a sound that says something else is taken without that", code == 0 and by_ai(found)[1] == ["idle.webm", "picture.jpg", own, "sounds/sigh-12.wav"]
          and OTHERWISE[1] not in b"".join(found.values()) and all(found[name] == others[name] for name in (own, "sounds/sigh-12.wav")), (code, by_ai(found)))

    stills = [os.path.join(work, f"{at}.png") for at in range(2)]
    for at, still in enumerate(stills):
        Image.fromarray(paint(at)).save(still)
    upload.write_idle(stills, os.path.join(work, "own.webm"))
    check("what a user makes a face of says nothing of AI", by_ai({"own.webm": pathlib.Path(work, "own.webm").read_bytes()}) == ([], ["own.webm"]))


def about_the_end(work, file):
    whole, out = os.path.join(work, "whole"), os.path.join(work, "again")
    run("bring.py", "--source", file, "--out", whole)
    for share in (5, 45, 85):
        process = subprocess.Popen(python("bring.py", "--source", file, "--out", out), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        while json.loads(process.stdout.readline()).get("percent", 100) < share:
            pass
        process.send_signal(signal.SIGKILL)
        process.wait()
        process.stdout.close()
        check(f"killed at {share} %, the face does not count as ready", not os.path.exists(os.path.join(out, "face.json")) and os.path.isdir(out))
    code, said, faults = run("bring.py", "--source", file, "--out", out)
    check("started again, it is whole and nothing is left over", code == 0 and tree(out) == tree(whole), (said[-1:], faults))
    code, _, _ = run("bring.py", "--source", file, "--out", out)
    check("and once more over a face that is ready", code == 0 and tree(out) == tree(whole))


def make_hd(folder, moods):
    """What `hd.py` would make of the clips of a face, with something simple in the place of the network. Its film is none, for nobody plays it."""
    for clip in (faces.NEUTRAL, *moods):
        one = folder if clip == faces.NEUTRAL else os.path.join(folder, "moods", clip)
        size, target = os.path.getsize(hd.source(one)), os.path.join(one, hd.FOLDER)
        jpegs = [hd.packed(cv2.resize(picture, (hd.LARGE, hd.LARGE), interpolation=cv2.INTER_CUBIC)) for picture in faces.load(hd.source(one)).pictures]
        os.makedirs(target, exist_ok=True)
        hd.save(jpegs, size, os.path.join(target, faces.FILE))
        pathlib.Path(target, hd.PICTURE).write_bytes(jpegs[0].tobytes())
        put(target, hd.FILM, "not looked at")
        hd.finish(one, {"side": hd.LARGE, "frames": len(jpegs), "clip": size})


def small_of(folder):
    """Everything of a face but its HD."""
    return {name: one for name, one in tree(folder).items() if hd.FOLDER not in pathlib.Path(name).parts}


def hd_of(folder):
    """The HD of a face, each file with when it was written."""
    return {str(path.relative_to(folder)): path.stat().st_mtime_ns for path in sorted(pathlib.Path(folder).rglob(f"{hd.FOLDER}/*"))}


def sharp_clips(folder):
    """The clips of a face of which the service and the app would show the HD."""
    return [clip for clip, one in bring.clips_in(bring.home(folder)).items() if hd.about(one) is not None]


HD_MOODS = ["smile", "amused"]
WHOLE = ["neutral", *HD_MOODS]


def about_pack_hd(work):
    """Returns the film file and the HD file of a face with two moods, its folder, and an HD file of another face."""
    where, out = os.path.join(work, "sharp"), os.path.join(work, "sharp-files")
    source = make_face(os.path.join(where, "0a0a0a0a0a0a"), "Ad\u00e4 B.", HD_MOODS)
    other = make_face(os.path.join(where, "0b0b0b0b0b0b"), "Ben", HD_MOODS, in_clip=True)
    with tempfile.TemporaryDirectory() as pictures:
        make_clip(os.path.join(other, "clip", "baked", "clip.npz"), pictures, 1)
    make_hd(source, HD_MOODS)
    make_hd(os.path.join(other, "clip"), ["smile"])
    code, said, faults = run("pack.py", "--hd", "--faces", where, "--out", out)
    check("a face with HD gets its HD file, and one that lacks some of it is named and left out",
          code == 1 and os.listdir(out) == ["avatar-ada-b-hd.zip"] and "Ben: it has no HD version of amused" in faults, (said, faults))
    path = os.path.join(out, "avatar-ada-b-hd.zip")
    check("it says how large the file is, its checksum, and that no picture is far off", (said[0]["bytes"], said[0]["sha256"]) == (os.path.getsize(path), checksum(path))
          and said[0]["off"]["worst"] < 1.5, said)
    with zipfile.ZipFile(path) as archive:
        check("it has the large films and what they belong to, uncompressed, and nothing else", sorted(archive.namelist()) == sorted(["about.json", *(f"{clip}.webm" for clip in WHOLE)])
              and all(one.compress_type == zipfile.ZIP_STORED for one in archive.infolist()) and SECRET.encode() not in pathlib.Path(path).read_bytes(), archive.namelist())
    run("pack.py", "--hd", "--faces", where, "--out", os.path.join(work, "sharp-again"), "0a0a0a0a0a0a")
    check("the same HD gives the same bytes", checksum(os.path.join(work, "sharp-again", "avatar-ada-b-hd.zip")) == checksum(path))

    make_hd(os.path.join(other, "clip"), HD_MOODS)
    code, said, faults = run("pack.py", "--hd", "--faces", where, "--out", out, "Ben")
    check("one whose moving clip is beside its picture too", code == 0 and [one["file"] for one in said] == ["avatar-ben-hd.zip"], faults)
    shutil.copytree(os.path.join(other, "clip", "moods", "smile", hd.FOLDER), os.path.join(other, "clip", "moods", "amused", hd.FOLDER), dirs_exist_ok=True)
    hd.finish(os.path.join(other, "clip", "moods", "amused"), {"side": hd.LARGE, "frames": FRAMES, "clip": os.path.getsize(os.path.join(other, "clip", "moods", "amused", "clip.npz"))})
    code, said, faults = run("pack.py", "--hd", "--faces", where, "--out", os.path.join(work, "none"), "Ben")
    check("HD of another mood is refused", code == 1 and said == [] and "amused: the HD version is not that of this clip" in faults, faults)
    run("pack.py", "--faces", where, "--out", out)
    return os.path.join(out, "avatar-ada-b.zip"), path, source, os.path.join(out, "avatar-ben-hd.zip")


def about_bring_hd(work, film, file, source):
    """Returns a face that has its HD."""
    out = os.path.join(work, "sharp made")
    run("bring.py", "--source", film, "--out", out)
    put(out, "story.md", SECRET)
    before = small_of(out)
    code, said, faults = run("bring.py", "--root", "/nowhere", "--hd", "--source", file, "--out", out)
    check("an HD file gives a finished face its HD", code == 0 and said[-1] == {"type": "done", "side": hd.LARGE, "frames": FRAMES, "moods": HD_MOODS}, (said, faults))
    percent = [one["percent"] for one in said[:-1]]
    check("it says how far it is", percent == sorted(percent) and 0 < percent[0] and percent[-1] <= 99 and len(set(percent)) > 20, percent)
    check("the calm clip and every mood have it whole, and nothing is left over", sharp_clips(out) == WHOLE and sorted(hd_of(out)) == sorted(
        str(pathlib.Path(folder, hd.FOLDER, name)) for folder in ("", "moods/smile", "moods/amused") for name in (faces.FILE, hd.FILM, hd.PICTURE, hd.ABOUT)), sorted(hd_of(out)))
    check("nothing else of the face is touched", small_of(out) == before)
    far, tone = [], []
    for folder in ("", "moods/smile", "moods/amused"):
        made, own = (hd.Pictures(os.path.join(one, folder, hd.FOLDER, faces.FILE)) for one in (out, source))
        far += [np.abs(made[at].astype(np.int16) - own[at]).mean() for at in range(FRAMES)] if len(made) == len(own) == FRAMES else [99]
        with av.open(os.path.join(out, folder, hd.FOLDER, hd.FILM)) as clip:
            stream = clip.streams.video[0]
            about = stream.codec_context
            shown = [frame.reformat(format="rgb24", src_colorspace=5, dst_colorspace=0).to_ndarray() for frame in clip.decode(stream)]
            tone.append(("vp9" in about.name, len(shown), about.width, about.height, about.colorspace, about.color_range))
        order = (*range(FRAMES), *range(FRAMES - 1, -1, -1))
        tone.append(max(np.abs(shown[at].astype(np.int16) - own[order[at]]).mean() for at in range(0, 2 * FRAMES, 7)) < 2)
        with Image.open(os.path.join(out, folder, hd.FOLDER, hd.PICTURE)) as picture:
            tone.append(picture.size == (hd.LARGE, hd.LARGE) and np.abs(np.array(picture.convert("RGB")).astype(np.int16) - own[0]).mean() < 1.5)
    check("every picture is the one that was packed, in its place", max(far) < 1.5, max(far))
    check("the film plays them forwards and backwards, in the colours of the others, and the picture is the first", tone == [(True, 2 * FRAMES, 1920, 1920, 6, 1), True, True] * 3, tone)

    times = hd_of(out)
    code, said, _ = run("bring.py", "--hd", "--source", file, "--out", out)
    check("brought a second time, it stays as it is", code == 0 and said[-1]["type"] == "done" and hd_of(out) == times and small_of(out) == before)
    os.remove(os.path.join(out, "moods", "smile", hd.FOLDER, hd.FILM))
    code, _, _ = run("bring.py", "--hd", "--source", file, "--out", out)
    fresh = {name for name, at in hd_of(out).items() if times.get(name) != at}
    check("where something of one clip is missing, only that one is made again", code == 0 and sharp_clips(out) == WHOLE and fresh == {f"moods/smile/{hd.FOLDER}/{name}"
          for name in (faces.FILE, hd.FILM, hd.PICTURE, hd.ABOUT)}, fresh)
    program = ("import sys; sys.path.insert(0, sys.argv.pop(1)); import bring; bring.main(); "
               "print([name for name in ('torch', 'onnxruntime', 'tensorrt') if name in sys.modules], file=sys.stderr)")
    done = subprocess.run([sys.executable, "-I", "-B", "-c", program, HERE, "--hd", "--source", file, "--out", out], capture_output=True, text=True)
    check("nothing that could want the graphics card is loaded for it either", done.stderr.strip().endswith("[]"), done.stderr)

    # A face whose moving clip lies beside its picture, as the app keeps one.
    still = os.path.join(work, "sharp still")
    shutil.copytree(source, os.path.join(still, "clip"), ignore=shutil.ignore_patterns(hd.FOLDER, "sounds", "*.md", "*.txt"))
    put(os.path.join(still, "clip"), "used", "")
    put(still, "face.json", json.dumps({"kind": "image", "width": 768, "height": 768, "frames": 1}))
    code, _, faults = run("bring.py", "--hd", "--source", file, "--out", still)
    check("it goes to the clip that is in use", code == 0 and sharp_clips(still) == WHOLE and not os.path.exists(os.path.join(still, hd.FOLDER)), faults)
    return out


def about_what_is_refused_hd(work, film, file, other_file, made):
    """Each fault is told in a sentence, and leaves the face and the HD it has as they are."""
    files, whole = content(file), pathlib.Path(file).read_bytes()
    about = json.loads(files["about.json"])
    bad = bytearray(whole)
    bad[whole.index(files["smile.webm"]) + len(files["smile.webm"]) // 2] ^= 1

    def told(**changes):
        return {"about.json": json.dumps({**about, **changes}).encode()}

    marks = about["of"]
    cases = [
        ("an empty file", b"", bring.DAMAGED),
        ("a picture", b"\x89PNG\r\n\x1a\n" + b"x" * 1000, bring.NOT_ONE_HD),
        ("one that was cut off", whole[:len(whole) // 2], bring.DAMAGED),
        ("one with a wrong bit", bytes(bad), bring.DAMAGED),
        ("the file with the normal films", pathlib.Path(film).read_bytes(), bring.NOT_ONE_HD),
        ("another format", {**files, **told(format=2)}, bring.OTHER_FORMAT),
        ("a name that leads out", {**files, "../../out.txt": b"x"}, bring.DAMAGED),
        ("numbers, which it has none of", {**files, "numbers.npz": b"x"}, bring.DAMAGED),
        ("a sound", {**files, "sounds/laugh-1.wav": b"x"}, bring.DAMAGED),
        ("a mood that is missing", {name: one for name, one in files.items() if name != "smile.webm"}, bring.DAMAGED),
        ("another size", {**files, **told(side=1024)}, bring.DAMAGED),
        ("a clip of an hour", {**files, **told(frames=90000)}, bring.DAMAGED),
        ("nothing said of what it was made for", {**files, **told(of=None)}, bring.DAMAGED),
        ("a clip of which that is not said", {**files, **told(of={"neutral": marks["neutral"], "smile": marks["smile"]})}, bring.DAMAGED),
        ("a checksum that is none", {**files, **told(of={**marks, "smile": "../../x"})}, bring.DAMAGED),
        ("the HD of another avatar", pathlib.Path(other_file).read_bytes(), bring.OTHER_FACE),
        ("one made for other moods", {**files, **told(of={**marks, "smile": marks["amused"], "amused": marks["smile"]})}, bring.OTHER_FACE),
        ("one with fewer moods than the face has", {**{name: one for name, one in files.items() if name != "smile.webm"},
                                                    **told(moods=["amused"], of={name: one for name, one in marks.items() if name != "smile"})}, bring.OTHER_FACE),
    ]
    path = os.path.join(work, "wrong-hd.zip")
    bare = os.path.join(work, "bare")
    shutil.copytree(made, bare, ignore=shutil.ignore_patterns(hd.FOLDER))
    for what, wrong, sentence in cases:
        pathlib.Path(path).write_bytes(wrong) if isinstance(wrong, bytes) else pack.write(wrong, path)
        before, times = tree(made), hd_of(made)
        results = [run("bring.py", "--hd", "--source", path, "--out", out) for out in (made, bare)]
        check(f"refused as HD: {what}", all((code, said[-1]) == (2, {"type": "error", "message": sentence}) for code, said, _ in results)
              and (tree(made), hd_of(made)) == (before, times) and hd_of(bare) == {}, [(code, said, faults[-300:]) for code, said, faults in results])
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, one in files.items():
            archive.writestr(name, one)
    check("refused as HD: a compressed one", run("bring.py", "--hd", "--source", path, "--out", bare)[0] == 2 and hd_of(bare) == {})
    code, said, _ = run("bring.py", "--source", file, "--out", bare)
    check("and an HD file is refused where the normal films belong", (code, said) == (2, [{"type": "error", "message": bring.NOT_ONE}]) and tree(bare) == small_of(made), said)

    nobody = os.path.join(work, "nobody")
    put(nobody, "story.md", SECRET)
    unfinished = os.path.join(work, "half a face")
    shutil.copytree(bare, unfinished)
    os.remove(os.path.join(unfinished, "face.json"))
    results = [run("bring.py", "--hd", "--source", file, "--out", out) for out in (nobody, unfinished)]
    check("a face that is not there or not finished gets none", all((code, said[-1].get("message")) == (2, bring.NOT_FINISHED) for code, said, _ in results)
          and os.listdir(nobody) == ["story.md"] and hd_of(unfinished) == {}, results)
    fewer = os.path.join(work, "fewer moods")
    shutil.copytree(bare, fewer)
    shutil.rmtree(os.path.join(fewer, "moods", "smile"))
    check("nor does one that lacks a mood of it", run("bring.py", "--hd", "--source", file, "--out", fewer)[1][-1].get("message") == bring.OTHER_FACE and hd_of(fewer) == {})

    # What only shows in the pictures. What was finished before that stays, for it is right; of the wrong clip there is nothing.
    calm, smile, amused = (hd.Pictures(os.path.join(made, folder, hd.FOLDER, faces.FILE)) for folder in ("", "moods/smile", "moods/amused"))

    class Some:
        """Some of the pictures of a clip, and some of another one behind them."""

        def __init__(self, clip, order, other=None, more=()):
            self.pictures = [(clip, at) for at in order] + [(other, at) for at in more]

        def __len__(self):
            return len(self.pictures)

        def packed(self, at):
            clip, which = self.pictures[at]
            return clip.packed(which)

    short, back, long, turned = map(pack.hd_film, (Some(calm, range(FRAMES - 1)), Some(calm, range(FRAMES - 1, -1, -1)), Some(amused, range(FRAMES), amused, [0]),
                                                   Some(amused, range(12), smile, range(12, FRAMES))))
    full = pack.film(np.stack([cv2.resize(paint(at), (hd.LARGE, hd.LARGE)) for at in range(FRAMES)]))
    for what, wrong, sentence, finished in (
            ("the films of two moods the wrong way round", {"smile.webm": files["amused.webm"], "amused.webm": files["smile.webm"]}, bring.OTHER_FACE, []),
            ("a film that turns into another mood", {"amused.webm": turned}, bring.OTHER_FACE, ["neutral", "smile"]),
            ("a film that runs backwards", {"neutral.webm": back}, bring.OTHER_FACE, []),
            ("a film that lacks a picture", {"neutral.webm": short}, bring.DAMAGED, []),
            ("a film with one too many", {"amused.webm": long}, bring.DAMAGED, ["neutral", "smile"]),
            ("a film of another kind", {"neutral.webm": full}, bring.DAMAGED, []),
            ("a film of the normal size", {"smile.webm": content(film)["smile.webm"]}, bring.DAMAGED, []),
            ("a film that is none", {"amused.webm": b"x" * 5000}, bring.DAMAGED, [])):
        pack.write({**files, **wrong}, path)
        out = os.path.join(work, "wrong pictures")
        shutil.copytree(bare, out)
        code, said, faults = run("bring.py", "--hd", "--source", path, "--out", out)
        check(f"refused as HD: {what}", code == 2 and said[-1] == {"type": "error", "message": sentence} and sharp_clips(out) == finished
              and len(hd_of(out)) == 4 * len(finished) and small_of(out) == small_of(made), (said[-1], sharp_clips(out), sorted(hd_of(out)), faults))
        shutil.rmtree(out)
    return bare


def about_the_end_hd(file, bare, made):
    """Ended at any moment, no clip counts as sharp that is not, the face stays whole, and the next run makes the rest."""
    before = small_of(bare)
    # In the pictures of the first clip, in its film, and in the second and the last one.
    for share, finished in (5, []), (25, []), (40, ["neutral"]), (90, ["neutral", "smile"]):
        process = subprocess.Popen(python("bring.py", "--hd", "--source", file, "--out", bare), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        while json.loads(process.stdout.readline()).get("percent", 100) < share:
            pass
        process.send_signal(signal.SIGKILL)
        process.wait()
        process.stdout.close()
        check(f"killed at {share} %, only what is finished counts as HD, and the face is as it was", sharp_clips(bare) == finished and small_of(bare) == before, sharp_clips(bare))
        kept = {name: at for name, at in hd_of(bare).items() if pathlib.Path(name).parts[:2] == (hd.FOLDER, hd.ABOUT)}
        if share == 5:
            put(os.path.join(bare, hd.FOLDER), hd.ABOUT, "{")
    code, said, faults = run("bring.py", "--hd", "--source", file, "--out", bare)
    check("started again, it goes on from there, is whole, and nothing is left over", code == 0 and sharp_clips(bare) == WHOLE and set(hd_of(bare)) == set(hd_of(made))
          and all(hd_of(bare)[name] == at for name, at in kept.items()) and small_of(bare) == before, (said[-1:], faults, sorted(hd_of(bare))))
    pictures = [checksum(os.path.join(out, "moods", "amused", hd.FOLDER, name)) for out in (bare, made) for name in (faces.FILE, hd.PICTURE)]
    check("with the same pictures as one that was never broken off", pictures[:2] == pictures[2:])


def typescript(path, name):
    """The words of a constant list of the server, so that both have the same."""
    text = pathlib.Path(APP, "server", *path).read_text(encoding="utf-8")
    return re.findall(r"'([a-z]+)'", re.search(rf"{name} = \[(.*?)\]", text, re.S)[1])


def whole_file(films, name, work):
    """A file as it lies there, or put together of its parts."""
    if os.path.exists(os.path.join(films, name)):
        return os.path.join(films, name)
    with open(os.path.join(work, name), "wb") as file:
        for at in range(1, 100):
            if not os.path.exists(part := os.path.join(films, f"{name}.{at}")):
                break
            file.write(pathlib.Path(part).read_bytes())
    return os.path.join(work, name)


def about_samples(films, work):
    kinds = typescript(("avatar", "voice-avatar.ts"), "SOUND_KINDS")
    check("the kinds of sounds are those of the server", kinds and all(bring.SOUND.fullmatch(f"sounds/{kind}-1.wav") for kind in kinds)
          and bring.SOUND.pattern.count("|") == len(kinds) - 1)
    check("the moods are those of the server", typescript(("avatar", "faces.ts"), "FACE_MOODS") == list(faces.MOODS))
    effects = typescript(("avatar", "faces.ts"), "FACE_EFFECTS")
    samples = pathlib.Path(APP, "samples")
    places = {}
    for folder in sorted(one for one in samples.iterdir() if one.is_dir()):
        faults = []

        def need(what, right):
            if not right:
                faults.append(what)

        about = json.loads((folder / "about.json").read_text(encoding="utf-8"))
        need("the files", sorted(one.name for one in folder.iterdir()) == ["about.json", "persona.txt", "picture.jpg", "story.md"])
        need("the fields", set(about) == {"place", "name", "voice", "effect", "colour", "line", "film", "hd"}
             and set(about["film"]) == {"file", "bytes", "sha256", "frames", "unpacked"} and set(about["hd"]) == {"file", "bytes", "sha256", "unpacked"})
        places[about["place"]] = about["name"]
        need("the name", about["name"].lower() == folder.name and pack.file_name(about["name"]) == about["film"]["file"]
             and pack.file_name(about["name"], True) == about["hd"]["file"])
        need("the voice", re.fullmatch(r"[ab][fm]_[a-z]+", about["voice"]))
        need("the effect", about["effect"] in ("", *effects))
        need("the colour", re.fullmatch(r"#[0-9a-f]{6}", about["colour"]))
        need("the line", 0 < len(about["line"]) <= 90)
        need("the checksums", all(re.fullmatch(r"[0-9a-f]{64}", about[kind]["sha256"]) for kind in ("film", "hd")))
        need("the numbers of the films", all(type(one) is int for kind in ("film", "hd") for name, one in about[kind].items() if name not in ("file", "sha256"))
             and all(about[kind]["unpacked"] > about[kind]["bytes"] > 0 for kind in ("film", "hd")) and about["film"]["frames"] >= FRAMES)
        persona, story = ((folder / name).read_text(encoding="utf-8") for name in ("persona.txt", "story.md"))
        need("the persona", 0 < len(persona.strip()) <= 600)
        words = len([word for word in story.split() if word != "##"])
        need(f"the story, {words} words", 150 <= words <= 300 and story.startswith("## ") and re.search(r"^## .*\bgreet", story, re.I | re.M))
        with Image.open(folder / "picture.jpg") as picture:
            need("the picture", picture.format == "JPEG" and picture.size == (512, 512) and not picture.getexif() and set(picture.info) <= {"jfif", "jfif_version", "jfif_unit", "jfif_density", "xmp"})
            need("the mark that says it was made by AI", b"digitalsourcetype/trainedAlgorithmicMedia" in picture.info.get("xmp", b""))
        if films:
            out, before = os.path.join(work, "sample"), 0
            # The small films for the page grow a little with the number of processors, by 1.1 % of the whole for Valerian. The large ones do not.
            for kind, how, near in ("film", (), 0.02), ("hd", ("--hd",), 0.01):
                file = whole_file(films, about[kind]["file"], work)
                need(f"the file {about[kind]['file']}", os.path.exists(file) and (os.path.getsize(file), checksum(file)) == (about[kind]["bytes"], about[kind]["sha256"]))
                code, said, _ = run("bring.py", *how, "--source", file, "--out", out)
                need(f"what comes out of {about[kind]['file']}", code == 0 and said[-1].get("frames") == about["film"]["frames"])
                need(f"the mark in {about[kind]['file']}", not by_ai(content(file))[1])
                large = sum(one.stat().st_size for one in pathlib.Path(out).rglob("*") if one.is_file()) - before
                need(f"how large that is, {large}", abs(large - about[kind]["unpacked"]) < near * large)
                before += large
            need("HD of every clip", set(sharp_clips(out)) == set(bring.clips_in(out)))
            marked, others = by_ai(in_folder(out))
            need("the mark in what comes out", len(marked) > 20 and not others)
            shutil.rmtree(out, ignore_errors=True)
        check(f"samples/{folder.name}", not faults, ", ".join(faults))
    check("each has a place of its own, and Vesper the first", places.get(1) == "Vesper" and sorted(places) == list(range(1, len(places) + 1)), places)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--films", help="the folder with the film files of the avatars in samples/")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="verify-films-") as work:
        file, source, one_mood = about_pack(work)
        made = about_bring(work, file, source, one_mood)
        about_what_is_refused(work, file, made)
        about_the_end(work, file)
        film, sharp, own, other = about_pack_hd(work)
        made = about_bring_hd(work, film, sharp, own)
        bare = about_what_is_refused_hd(work, film, sharp, other, made)
        about_the_end_hd(sharp, bare, made)
        about_the_mark(work, film, sharp, own)
        about_samples(args.films, work)
    print("all passed" if failed == 0 else f"{failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
