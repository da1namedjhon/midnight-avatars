"""What the page moves a head by: how near everything in the first picture of a clip is, and where the head is in the others.

The depth comes from Depth Anything V2 (small), on the processor. It is turned into a small picture of three parts:
  red    how near the face is, before the axis that a head turns on: 0 beside the ears, 1 at the tip of the nose
  green  what goes along with the head: hair, hats and horns as well, down to the chin
  blue   what rises with a breath: the shoulders and what is on them
Each of them fades out in the background and not on the person, so that no hair is stretched and only the
background gives way a little, where nobody looks.

Where the network sees no head, a dome over the points of the face does, which has no hat.
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from networks import on_processor  # noqa: E402

# The side of the picture. More would show nothing: it is smoothed.
SIDE = 192
# What the network looks at.
LOOK = 518
MEAN, SPREAD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)
# How far the nose is before the axis, in heights from the eyes to the chin.
REACH = 1.05
# How steep the depth can be, in dots of movement from one dot to the next for a turn of one radian. A head that nods
# turns by a sixteenth of that, and what is behind a steep edge, as the neck behind the chin, would be folded over.
STEEPEST = 5.5
# Points that keep their place on the head, whatever eyes, brows and mouth do.
FIRM = [*range(0, 17), *range(27, 36), 36, 39, 42, 45]


def soft(share):
    share = np.clip(share, 0, 1)
    return share * share * (3 - 2 * share)


def depth(model, picture):
    """How near each place of an RGB picture is, `LOOK` wide and high; larger is nearer, and nothing else is known."""
    import cv2
    net = on_processor(model)
    seen = cv2.resize(picture, (LOOK, LOOK), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255
    seen = ((seen - np.float32(MEAN)) / np.float32(SPREAD)).transpose(2, 0, 1)[None]
    return net.run(None, {net.get_inputs()[0].name: seen})[0][0]


class Shape:
    """The points of the face in the first picture, in dots of the small one, and what follows from them."""

    def __init__(self, points, width):
        import cv2
        self.points = points = points * SIDE / width
        self.eyes, self.chin = points[36:48].mean(0), points[8]
        self.tall = float(np.linalg.norm(self.chin - self.eyes))
        right = points[45] - points[36]
        self.right = right / np.linalg.norm(right)
        self.down = np.array([-self.right[1], self.right[0]])
        x, y = np.meshgrid(np.arange(SIDE) + 0.5, np.arange(SIDE) + 0.5)
        self.x, self.y = x, y
        # Below the chin, and beside the middle of the face, in heights of the face.
        self.below = ((x - self.chin[0]) * self.down[0] + (y - self.chin[1]) * self.down[1]) / self.tall
        self.middle = (points[0] + points[16]) / 2
        self.beside = np.abs((x - self.middle[0]) * self.right[0] + (y - self.middle[1]) * self.right[1]) / self.tall
        self.face = np.zeros((SIDE, SIDE), np.uint8)
        cv2.fillPoly(self.face, [np.rint(cv2.convexHull(points.astype(np.float32))[:, 0]).astype(np.int32)], 1)


def round_square(size):
    import cv2
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * size + 1, 2 * size + 1))


def filled(mask):
    """The same without holes, up to a tenth of the picture: a gap between two locks is a part of the head."""
    import cv2
    count, blobs, stats, _ = cv2.connectedComponentsWithStats(1 - mask)
    x, y, wide, high, area = stats.T
    outside = (x == 0) | (y == 0) | (x + wide == SIDE) | (y + high == SIDE) | (area > 0.1 * SIDE ** 2)
    return mask | ~outside[blobs] & (blobs > 0)


def faded(share, over=4):
    """A part with a soft edge that lies outside of it."""
    import cv2
    wider = cv2.dilate(share.astype(np.float32), round_square(2 * over))
    return np.maximum(cv2.GaussianBlur(wider, (0, 0), over), 0)


def even(part, most):
    """The same without steps of more than `most` from one dot to the next, halfway between levelling them up and down."""
    import cv2
    both = []
    for sign in (1, -1):
        now = sign * part
        for _ in range(SIDE):
            before = now
            lower = cv2.erode(now, np.ones((3, 1), np.uint8)), cv2.erode(now, np.ones((1, 3), np.uint8))
            now = np.minimum(now, np.minimum(*lower) + most)
            if np.abs(now - before).max() < 1e-3:
                break
        both.append(sign * now)
    return (both[0] + both[1]) / 2


def by_depth(seen, shape):
    """(how near the face is, what is the head, what is the person) out of the network's picture, or None where there is no head in it."""
    import cv2
    near = cv2.resize(seen, (SIDE, SIDE), interpolation=cv2.INTER_AREA).astype(np.float32)
    face = shape.face > 0
    nose, middle, back = np.quantile(near[face], 0.97), np.median(near[face]), np.quantile(near, 0.03)
    if nose - back < 1e-3 or middle - back < 0.2 * (nose - back):
        return None
    person = near > back + 0.42 * (middle - back)
    # A hand or a branch before the face is not the head.
    mask = (person & (near < nose + 0.12 * (nose - back))).astype(np.uint8)
    # Only what hangs together with the face, by more than a lock of hair, and above the chin: a collar that stands
    # up beside the head is a part of the shoulders.
    thin = cv2.erode(mask, round_square(2)) * (shape.below < -0.12)
    _, blobs = cv2.connectedComponents(thin.astype(np.uint8))
    under = blobs[face & (blobs > 0)]
    if len(under) < 0.5 * face.sum():
        return None
    above = blobs == np.bincount(under).argmax()
    head = cv2.dilate((above | (shape.below >= -0.12)).astype(np.uint8), round_square(3)) & mask
    head = filled(cv2.morphologyEx(head | shape.face, cv2.MORPH_CLOSE, round_square(5)))
    # The edge of the face, a little within it, is where a head turns to the side without moving.
    edge = shape.points[[0, 1, 2, 3, 13, 14, 15, 16]]
    edge = (edge + 0.12 * (shape.middle - edge)).astype(int).clip(0, SIDE - 1)
    ear = min(np.median(near[edge[:, 1], edge[:, 0]]), nose - 0.25 * (nose - back))
    return np.clip((near - ear) / (nose - ear), 0, 1.1), head, filled(person.astype(np.uint8) | head)


def dome(shape):
    """The same without depth: a round head over the points of the face."""
    across = shape.beside / (np.linalg.norm(shape.points[16] - shape.points[0]) / 2 / shape.tall)
    # From the chin to the top of the skull, which is twice as far as to the eyes.
    along = (shape.below + 0.95) / 1.05
    far = across ** 2 + along ** 2
    head = (across ** 2 / 1.25 ** 2 + along ** 2 / 1.1 ** 2 < 1).astype(np.uint8)
    shoulders = (shape.below > 0.35) & (shape.beside < 1.6 + 0.8 * shape.below)
    return np.sqrt(np.clip(1 - far, 0, 1)), head, head | shoulders.astype(np.uint8)


def picture_of(near, head, person, shape):
    """The three parts as one picture of 8 bits, RGB."""
    import cv2
    # The neck carries the head: what lies below the chin goes along less and less. Beside the neck that begins
    # further up, as shoulders and collars stand there.
    low = 1 - soft((shape.below + 1.1 * np.maximum(shape.beside - 0.72, 0) - 0.02) / 0.5)
    green = np.clip(faded(head), 0, 1) * low
    red = even(cv2.GaussianBlur((near * head).astype(np.float32), (0, 0), 2.2) * low, STEEPEST / (REACH * shape.tall))
    blue = np.clip(faded(person), 0, 1) * (0.45 + 0.55 * soft((shape.below + 0.2) / 0.9))
    return np.round(255 * np.clip(np.dstack([red / 1.1, green, blue]), 0, 1)).astype(np.uint8)


def look(model, picture, points):
    """(the depth picture, {"reach", "neck"} in parts of the picture's width, whether the network saw the head)."""
    width = picture.shape[1]
    shape = Shape(points, width)
    found = by_depth(depth(model, picture), shape)
    if found is None:
        print("there is no head in the depth picture, a dome will do", file=sys.stderr)
    neck = (shape.middle + 0.75 * shape.tall * shape.down) / SIDE
    # Red goes up to 1.1 there, so that nothing before the nose is cut off.
    return picture_of(*(found or dome(shape)), shape), {
        "reach": 1.1 * REACH * shape.tall / SIDE, "neck": [float(one) for one in neck]}, found is not None


def stands(points, width):
    """Where the head is in each picture: n x 4, the matrix (a, -b, x; b, a, y) from there to the first picture.

    In parts of the picture's width. `points` are n x 68, without trembling.
    """
    flat = points[:, FIRM, 0] / width + 1j * points[:, FIRM, 1] / width
    middle = flat.mean(1, keepdims=True)
    own, first = flat - middle, flat[0] - middle[0]
    turn = (np.conj(own) * first).sum(1) / (np.abs(own) ** 2).sum(1)
    move = middle[0] - turn * middle[:, 0]
    return np.stack([turn.real, turn.imag, move.real, move.imag], axis=1)
