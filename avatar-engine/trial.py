"""One short test of all of it together: a drawn face is prepared as an uploaded picture would be, and says one second of sound.

  trial.py --root ~/midnight-avatars/avatar-engine

It prints how many pictures came, and ends with a fault when none did. What it makes is removed again.
"""
import argparse
import io
import json
import os
import subprocess
import sys
import tempfile
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from wire import read_record, write_record  # noqa: E402

RATE = 16_000
SIDE = 768


def draw(file):
    """The picture. In a process of its own, because it needs what the checks need."""
    from PIL import Image
    from verify import picture
    Image.fromarray(picture(SIDE, SIDE, (SIDE // 2, SIDE // 2, 300))).save(file)


def sound():
    """One second of noise that swells and falls like syllables, as a WAV."""
    import numpy as np
    at = np.arange(RATE) / RATE
    loud = 0.2 * np.sin(4 * np.pi * at) ** 2 * np.random.default_rng(1).normal(0, 1, RATE)
    body = io.BytesIO()
    with wave.open(body, "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes((loud.clip(-1, 1) * 32767).astype("<i2").tobytes())
    return body.getvalue()


def python(script, *words):
    return [sys.executable, "-I", "-B", os.path.join(HERE, script), *words]


def prepare(root, source, out):
    done = subprocess.run(python("prepare.py", "--root", root, "--source", source, "--kind", "image", "--out", out), stdout=subprocess.PIPE, text=True)
    said = json.loads((done.stdout.splitlines() or ["{}"])[-1])
    if said.get("type") != "done":
        raise RuntimeError(f"the picture could not be prepared: {said.get('message', done.returncode)}")


def speak(root, face):
    """Have the service say the sound. Returns how many pictures came, and what it says of the time."""
    service = subprocess.Popen(python("serve.py", "--root", root, "--face", face), stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    try:
        pictures = 0
        while (record := read_record(service.stdout)) is not None:
            header, body = record
            if header["type"] == "ready":
                write_record(service.stdin, {"type": "speak", "job": 1}, sound())
            elif header["type"] == "frame":
                pictures += body[:2] == b"\xff\xd8"
            elif header["type"] == "done":
                return pictures, header["firstMs"]
            elif header["type"] == "error":
                raise RuntimeError(f"the service: {header['message']}")
        raise RuntimeError("the service has ended before it was through")
    finally:
        # It ends with its input.
        service.stdin.close()
        service.wait(30)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="where install.sh put the service")
    parser.add_argument("--draw", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.draw:
        draw(args.draw)
        return
    with tempfile.TemporaryDirectory(prefix="avatar-trial-") as work:
        source, out = os.path.join(work, "face.png"), os.path.join(work, "face")
        os.mkdir(out)
        subprocess.run(python("trial.py", "--root", args.root, "--draw", source), check=True)
        prepare(args.root, source, out)
        pictures, first = speak(args.root, os.path.join(out, "baked"))
    if pictures == 0:
        raise RuntimeError("no picture came")
    print(f"{pictures} pictures came, the first after {first} ms")


if __name__ == "__main__":
    main()
