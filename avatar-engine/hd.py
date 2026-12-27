"""The sharp version of a face: its pictures at 1920 x 1920, for desktop full screen.

It lies in a folder `hd` beside the clip it was made from, so in that of the face for the neutral one
and in `moods/<mood>` for each mood. A clip that is replaced takes its sharp version with it.

  clip.npz     the pictures as JPEGs, as many as the clip has
  idle.webm    for a clip: the pictures forwards and backwards, as the page plays them in silence
  picture.jpg  the first of them
  lids.png     for a single picture that can blink: its closed eyes at this size
  hd.json      {"side","frames","clip","lids"?}. Written last: without it the rest is not finished. `clip`
               is the size in bytes of the clip it was made from, and tells when that is another one now.

The pictures of a clip come from its small ones: their noise is averaged out where nothing moves, a
network makes them three times as large, and what it took for noise is given back. A single picture is
cut out of the large one that was uploaded, `large.png` in the folder of its face. Without one, or
with one that shows no more than the small one, it has no sharp version.
"""
import json
import os
import shutil
import sys
from collections import deque
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import faces  # noqa: E402
from sharp import LARGE, LINE, NOISE, WHOLE, enlarger  # noqa: E402
from upload import KEPT, Refused, open_picture, write_film  # noqa: E402

FOLDER, FILM, PICTURE, LIDS, ABOUT = "hd", "idle.webm", "picture.jpg", "lids.png", "hd.json"
FORMAT = 1
# JPEG quality of the pictures: a mood of 13 s is 140 MB, and once more as a JPEG no one sees the difference.
QUALITY = 92
FILM_CODEC, FILM_BITS = "libvpx-vp9", 10_000_000
FILM_OPTIONS = {"row-mt": "1", "tile-columns": "2", "threads": "8"}
# How much of the time the pictures of a clip take; the rest is its film.
PICTURES_PART = 0.3
# Pictures before and after one whose noise is compared with its own, and how alike they have to be.
AROUND, ALIKE = 3, 1.8
WORKERS = 8
NO_LARGE = "This face was made from a small picture. Add it again from a large one for a sharp version."


def source(folder):
    """The clip in the folder of a face or of a mood."""
    baked = os.path.join(folder, "baked")
    return os.path.join(baked if os.path.isdir(baked) else folder, faces.FILE)


def about(folder):
    """What `make` wrote about the sharp version in this folder, or None when it is not whole or not of the clip there now."""
    try:
        with open(os.path.join(folder, FOLDER, ABOUT)) as file:
            said = json.load(file)
        return said if said["side"] == LARGE and said["clip"] == os.path.getsize(source(folder)) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


class Pictures:
    """Large pictures as they lie on the disk, unpacked one at a time: a second of them would be 280 MB."""

    def __init__(self, path):
        import numpy as np
        with np.load(path, allow_pickle=False) as file:
            if int(file["format"]) != FORMAT:
                raise ValueError("a sharp version from another version of this file")
            self.source, self.jpeg, self.ends = int(file["source"]), file["jpeg"], file["ends"]

    def __len__(self):
        return len(self.ends)

    def packed(self, at):
        return self.jpeg[self.ends[at - 1] if at else 0:self.ends[at]]

    def __getitem__(self, at):
        import cv2
        return cv2.imdecode(self.packed(at), cv2.IMREAD_COLOR_RGB)


def save(jpegs, clip, path):
    import numpy as np
    with open(path + ".part", "wb") as file:
        np.savez(file, format=FORMAT, source=clip, jpeg=np.concatenate(jpegs), ends=np.cumsum([len(one) for one in jpegs]))
    os.replace(path + ".part", path)


def packed(picture):
    import cv2
    ok, jpeg = cv2.imencode(".jpg", cv2.cvtColor(picture, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, QUALITY])
    if not ok:
        raise RuntimeError("a picture could not be encoded")
    return jpeg.reshape(-1)


def calm(pictures, at):
    """The picture with its own noise averaged out over its neighbours, where nothing moves. Sharpened, it would flicker."""
    import cv2
    import numpy as np
    own = pictures[at].astype(np.float32)
    whole, share = own.copy(), np.ones((*own.shape[:2], 1), np.float32)
    for other in range(max(0, at - AROUND), min(len(pictures), at + AROUND + 1)):
        if other == at:
            continue
        near = pictures[other].astype(np.float32)
        off = np.maximum(cv2.GaussianBlur(np.abs(near - own).max(2), (0, 0), 1.2),
                         1.2 * np.abs(cv2.GaussianBlur(near - own, (0, 0), 2.5)).max(2))
        much = np.exp(-(off / ALIKE) ** 2)[..., None]
        whole += much * near
        share += much
    return whole / share


def give_back(large, small):
    """The large picture with what the network took for noise, freckles above all, but not at the lines it made sharp."""
    import cv2
    import numpy as np
    large = large.astype(np.float32)
    lost = small - cv2.resize(large, small.shape[1::-1], interpolation=cv2.INTER_AREA)
    line = np.abs(cv2.Laplacian(cv2.GaussianBlur(small, (0, 0), 1.0), cv2.CV_32F)).max(2)
    line = cv2.GaussianBlur(line, (0, 0), 1.5)
    lost = np.sign(lost) * np.maximum(np.abs(lost) - NOISE, 0) * np.clip(1.6 - line / LINE, 0, 1)[..., None] * 1.25
    return (large + cv2.resize(lost, large.shape[1::-1], interpolation=cv2.INTER_CUBIC)).clip(0, 255).round().astype(np.uint8)


def on_card():
    """What makes a small picture, side x side x 3 and 0 to 255, three times as large."""
    import torch
    network = enlarger(WHOLE)

    def whole(small):
        with torch.no_grad():
            seen = torch.from_numpy(small).cuda().permute(2, 0, 1)[None].half() / 255
            return (network(seen).float().clip(0, 1) * 255).round().byte()[0].permute(1, 2, 0).contiguous().cpu().numpy()

    return whole


def enlarged(pictures, whole, tell):
    """The pictures of a clip at the large size, as JPEGs. `whole` makes one of them large, one after the other."""
    done, calming, finishing = [], deque(), deque()
    with ThreadPoolExecutor(WORKERS) as pool:
        for at in range(len(pictures) + WORKERS):
            if at < len(pictures):
                calming.append(pool.submit(calm, pictures, at))
            if at >= WORKERS and calming:
                small = calming.popleft().result()
                finishing.append(pool.submit(lambda large, small: packed(give_back(large, small)), whole(small), small))
            # No more than this many at once: a large picture takes 11 MB.
            while finishing and (len(finishing) > WORKERS or not calming):
                done.append(finishing.popleft().result())
                tell(len(done) / len(pictures))
    return done


def put(work, folder, names):
    """Copy files into the folder, each under its name only once it is whole."""
    os.makedirs(folder, exist_ok=True)
    for name in names:
        shutil.copyfile(os.path.join(work, name), os.path.join(folder, name + ".part"))
        os.replace(os.path.join(folder, name + ".part"), os.path.join(folder, name))


def finish(folder, said):
    """Say that the sharp version in this folder is whole."""
    path = os.path.join(folder, FOLDER, ABOUT)
    with open(path + ".part", "w") as file:
        json.dump(said, file)
    os.replace(path + ".part", path)


def make_clip(folder, work, tell, larger=on_card):
    """The sharp version of the clip in this folder. What an earlier try finished is not made again."""
    target = os.path.join(folder, FOLDER)
    clip = os.path.getsize(source(folder))
    if os.path.exists(os.path.join(target, ABOUT)):
        os.remove(os.path.join(target, ABOUT))
    try:
        pictures = Pictures(os.path.join(target, faces.FILE))
        if pictures.source != clip:
            pictures = None
    except (OSError, ValueError, KeyError, EOFError):
        pictures = None
    if pictures is None:
        small = faces.load(source(folder)).pictures
        jpegs = enlarged(small, larger(), lambda share: tell(PICTURES_PART * share))
        save(jpegs, clip, os.path.join(work, faces.FILE))
        with open(os.path.join(work, PICTURE), "wb") as file:
            file.write(jpegs[0].tobytes())
        put(work, target, (PICTURE, faces.FILE))
        pictures = Pictures(os.path.join(work, faces.FILE))
        del small, jpegs
    count = len(pictures)

    def there_and_back():
        for at in range(2 * count):
            tell(PICTURES_PART + (1 - PICTURES_PART) * at / (2 * count))
            yield pictures[at if at < count else 2 * count - 1 - at]

    write_film(there_and_back(), os.path.join(work, FILM), FILM_CODEC, FILM_BITS, FILM_OPTIONS)
    put(work, target, (FILM,))
    said = {"side": LARGE, "frames": count, "clip": clip}
    finish(folder, said)
    return said


def make_still(folder, work, describe):
    """The sharp version of a face made from one picture, cut from the large one.

    `describe(picture, folder)` paints the closed eyes for the picture into the folder, and says where they belong.
    """
    import numpy as np
    from PIL import Image
    if not os.path.exists(os.path.join(folder, KEPT)):
        raise Refused(NO_LARGE)
    target = os.path.join(folder, FOLDER)
    clip = os.path.getsize(source(folder))
    shutil.rmtree(target, ignore_errors=True)
    picture = open_picture(os.path.join(folder, KEPT)).resize((LARGE, LARGE), Image.LANCZOS)
    picture.save(os.path.join(work, PICTURE), quality=95)
    save([packed(np.array(picture))], clip, os.path.join(work, faces.FILE))
    lids = describe(picture, work).get("lids")
    put(work, target, (PICTURE, faces.FILE, *((LIDS,) if lids else ())))
    said = {"side": LARGE, "frames": 1, "clip": clip, **({"lids": lids} if lids else {})}
    finish(folder, said)
    return said
