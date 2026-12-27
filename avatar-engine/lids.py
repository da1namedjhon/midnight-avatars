"""Eyelids for a face made from one picture, so that it can blink while the page shows it.

Each eye's own upper lid, with its lashes, is drawn down over the opening: the skin
between brow and lashes stretches, and the lashes keep their shape. The result is a strip
of small pictures, from a little closed to shut, which the page lays over the eyes.
Nothing else of the picture is touched, and nothing is invented by a model.

The openings and the brows come from the points of the face (`finder.py`). There are no lids, and the
face does not blink, when the nose hides most of one eye, or when the colours say that an eye is
shut or covered. Clear glasses are not noticed: the lids would be painted over their rims. For such a
face `prepare.py` has `--no-lids`.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from finder import BROWS, EYES, eyeball, hidden_eye  # noqa: E402
from life import eyes  # noqa: E402

# How far the eyes are closed in each picture of the strip. The last one is shut.
AMOUNTS = (0.25, 0.5, 0.75, 1.0)


def drawn(shape, outlines):
    """What lies within some outlines, as a mask over the picture."""
    import cv2
    import numpy as np
    whole = np.zeros(shape, np.uint8)
    for one in outlines:
        # In sixteenths of a pixel.
        cv2.fillPoly(whole, [np.rint(16 * one).astype(np.int32)], 1, cv2.LINE_8, 4)
    return whole > 0


def is_seen(pixels, points, which):
    """Whether this eye is open and nothing lies over it."""
    eye = eyes.Eye(points[None, which], eyes.level(points[None]))
    return eyes.is_seen(eye.look(pixels, 0)[None], eye.outline(points[which], 0)[None])


def opening(ring, shape):
    """The outline of one eye as (first column, top of each column, bottom of each), or None when it is too small."""
    import numpy as np
    whole = drawn(shape, [eyeball(ring)])
    columns = np.flatnonzero(whole.any(axis=0))
    if len(columns) < 12:
        return None
    blob = whole[:, columns[0]:columns[-1] + 1]
    top = blob.argmax(axis=0).astype(np.float32)
    bottom = (blob.shape[0] - blob[::-1].argmax(axis=0)).astype(np.float32)
    # The outline has steps of whole pixels; the lid's edge must not.
    at = np.linspace(-1, 1, len(top))
    top, bottom = (np.polyval(np.polyfit(at, line, 5), at) for line in (top, bottom))
    return int(columns[0]), top, np.maximum(bottom, top)


def close_eye(pixels, brows, eye, amount):
    """The picture with one eye closed by `amount`, and how much of each pixel is lid."""
    import cv2
    import numpy as np
    first, top, bottom = eye
    height, width = brows.shape
    high = float((bottom - top).max())
    # Past the corners the lid moves less and less, or the lashes there would tear off.
    margin = max(3, round(0.18 * len(top)))
    columns = np.arange(first - margin, first + len(top) + margin)
    inside = np.clip(columns - first, 0, len(top) - 1)
    fade = np.clip(1 - np.maximum(first - columns, columns - (first + len(top) - 1)) / margin, 0, 1)
    fade = fade * fade * (3 - 2 * fade)
    edge = top[inside]
    # A little over the lower edge, so no line of white stays.
    drop = amount * fade * (bottom - top + 0.09 * high)[inside]
    # The lid begins under the brow, and the lashes are as thick as they are drawn.
    lid = np.full(len(columns), 1.3 * high)
    for at, (x, y) in enumerate(zip(columns, edge)):
        above = np.flatnonzero(brows[max(0, int(y - 1.3 * high)):max(0, int(y - 0.4 * high)), min(max(x, 0), width - 1)])
        if len(above):
            lid[at] = min(lid[at], y - (max(0, int(y - 1.3 * high)) + above[-1]) - 1)
    lid = cv2.GaussianBlur(np.maximum(lid, 0.6 * high).astype(np.float32).reshape(1, -1), (0, 0), 3)[0]
    lashes = np.minimum(0.45 * high, 0.6 * lid)

    rows = np.arange(height, dtype=np.float32)[:, None]
    begin, end = edge - lid, edge + drop
    skin = np.clip((rows - begin) / np.maximum(end - lashes - begin, 1), 0, 1)
    source = np.where((rows > begin) & (rows <= end + 2), rows - drop * skin, rows)
    # A step above the eye itself, whose white would otherwise shine through the lashes.
    source = np.where(rows > end - 1, np.minimum(source, edge - 1), source)
    across = np.broadcast_to(columns.astype(np.float32), source.shape)
    moved = cv2.remap(pixels, across.astype(np.float32), source.astype(np.float32), cv2.INTER_CUBIC,
                      borderMode=cv2.BORDER_REPLICATE)
    # Soft at both ends: at the lashes over a pixel or two, and where the lid begins over a few.
    cover = np.clip((end - rows + 1) / 1.5, 0, 1) * np.clip((rows - begin) / 3, 0, 1)
    cover *= np.clip(drop / 0.75, 0, 1)
    whole, share = pixels.copy(), np.zeros((height, width), np.float32)
    keep = (columns >= 0) & (columns < width)
    whole[:, columns[keep]] = moved[:, keep]
    share[:, columns[keep]] = cover[:, keep]
    return whole, share


def make_lids(picture, points, path):
    """Write the strip of lids for a picture to `path`. `points` are those of `finder.py`.

    Returns {"x","y","width","height","count"}, where on the picture it belongs and how many
    there are one below the other, or None when the eyes are not to be closed.
    """
    import numpy as np
    from PIL import Image
    pixels = np.array(picture)
    shape = pixels.shape[:2]
    if hidden_eye(points) is not None or not all(is_seen(pixels, points, which) for which in EYES):
        return None
    openings = [opening(points[which], shape) for which in EYES]
    if None in openings:
        return None
    brows = drawn(shape, [points[which] for which in BROWS])
    layers = []
    for amount in AMOUNTS:
        whole, share = pixels.copy(), np.zeros(shape, np.float32)
        for eye in openings:
            closed, own = close_eye(pixels, brows, eye, amount)
            whole[own > share] = closed[own > share]
            share = np.maximum(share, own)
        layers.append(np.dstack([whole, np.round(255 * share).astype(np.uint8)]))
    used = np.max([layer[..., 3] for layer in layers], axis=0) > 0
    (top, bottom), (left, right) = (np.flatnonzero(used.any(axis=axis))[[0, -1]] for axis in (1, 0))
    # A clear edge around each, so that scaled down none shows a trace of the next.
    top, left = max(0, top - 4), max(0, left - 4)
    bottom, right = min(shape[0] - 1, bottom + 4), min(shape[1] - 1, right + 4)
    strip = np.vstack([layer[top:bottom + 1, left:right + 1] for layer in layers])
    Image.fromarray(strip, "RGBA").save(path)
    return {"x": int(left), "y": int(top), "width": int(right - left + 1), "height": int(bottom - top + 1),
            "count": len(AMOUNTS)}
