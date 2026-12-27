"""What tells an eyeball from what is around it, for eyes of any colour. `sight.py` and `../lids.py` use it.

Nothing here knows what colour an eye has. From places that are known to lie between the lids, and others that lie around
them, it is learned which colours this face has in each. Two smooth lines, the edges of the upper and the lower lid, are then
laid so that they part the two as well as can be. The iris is the round part between them that is not white.

Lengths are counted in dots, `FINE` of them to the width of the eye.
"""
import os
import sys

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from finder import eyeball  # noqa: E402

FINE = 64
# What is looked at around the middle of the eye, in widths of it: so far to either side, and up and down.
ACROSS, ALONG = 0.9, 0.62
# How many colours are told apart between the lids, and around them.
INSIDE, OUTSIDE = 7, 9
# How sure one dot can be, so that a glint or a single lash does not outweigh the rest.
SUREST = 3.0
# The lines: both corners (across, along), then three heights of the upper lid over the line between them, and
# three depths of the lower one.
UPPER, LOWER = slice(4, 7), slice(7, 10)
# How the height of an opening is judged: more by its middle than by its ends.
MIDDLE = np.array([0.25, 0.375, 0.25])
# An opening that is less high than this, in shares of its width, is shut. A shut one has up to 0.13, a narrow one 0.26.
SHUT = 0.15
# How well the lines of an eye have to part its colours from those around them, 0 to 1. Every eye that was tried has 0.39 or more;
# under hair, a patch or dark glasses it is 0.
COVERED = 0.25
# Ways to change them: each by itself, both corners together, a lid as a whole, and both lids up or down.
MOVES = np.vstack([np.eye(10), [
    [1, 0, 1, 0, 0, 0, 0, 0, 0, 0], [0, 1, 0, 1, 0, 0, 0, 0, 0, 0], [1, 0, -1, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 1, 1, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 1, 1, 1], [0, 0, 0, 0, 1, 0, -1, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 1, 0, -1], [0, 1, 0, 1, -1, -1, -1, 1, 1, 1]]])
MOVES = np.vstack([MOVES, -MOVES]).astype(np.float32)
# What it costs when the lower lid hangs down in the middle, for each dot squared.
SAG = 2.0


def grid():
    """The places looked at, in dots from the middle of the eye."""
    return (np.arange(-round(ACROSS * FINE), round(ACROSS * FINE) + 1, dtype=np.float32),
            np.arange(-round(ALONG * FINE), round(ALONG * FINE) + 1, dtype=np.float32))


U, V = grid()


def lids(lines, columns=U):
    """The edges of the upper and the lower lid in each of the columns; both the same outside the corners. K x columns."""
    lines = np.atleast_2d(lines)
    first, last = lines[:, 0:1], lines[:, 2:3]
    share = (columns - first) / np.maximum(last - first, 1)
    inside = (share > 0) & (share < 1)
    t = np.clip(share, 0, 1)
    chord = lines[:, 1:2] + (lines[:, 3:4] - lines[:, 1:2]) * t
    upper = chord - np.einsum("kh,hkc->kc", lines[:, UPPER], bows(t))
    lower = chord + np.einsum("kh,hkc->kc", lines[:, LOWER], bows(t))
    return upper, np.where(inside, np.maximum(lower, upper), upper)


def bows(t):
    """What each of the three heights of a lid adds to it, at so much of the way from corner to corner."""
    return np.stack([4 * t * (1 - t) ** 3, 6 * t ** 2 * (1 - t) ** 2, 4 * t ** 3 * (1 - t)])


def height(lines):
    """How far the lids are apart."""
    return (lines[..., UPPER] + lines[..., LOWER]) @ MIDDLE


def fit(sure, begin, hold):
    """The lines that part `sure` best, more than 0 where the eyeball is and less around it. Returns them and their worth."""
    high = len(V)
    summed = np.vstack([np.zeros(len(U)), np.cumsum(sure, 0)]).astype(np.float32)
    columns = np.arange(len(U))
    stiff = np.r_[np.full(4, hold[0]), np.full(6, hold[1])].astype(np.float32)

    def until(edge):
        at = np.clip(edge - V[0] + 0.5, 0, high - 1e-3)
        row = at.astype(np.int32)
        part = at - row
        return summed[row, columns] * (1 - part) + summed[row + 1, columns] * part

    def worth(lines):
        upper, lower = lids(lines)
        # The lower lid is flatter in the middle than towards the corners. Without this it would sag to
        # take in a patch of skin of the colour of the iris.
        sag = np.maximum(lines[:, 8] - (lines[:, 7] + lines[:, 9]) / 2, 0)
        return (until(lower) - until(upper)).sum(1) - (stiff * (lines - begin) ** 2).sum(1) - SAG * sag ** 2

    best = np.asarray(begin, np.float32)
    value = worth(best[None])[0]
    for step in (4, 2, 1, 0.5):
        for _ in range(40):
            tries = best + step * MOVES
            found = worth(tries)
            at = int(found.argmax())
            if found[at] <= value + 1e-3:
                break
            best, value = tries[at], found[at]
    return best, value


def region(lines, grow=0.0):
    """What lies between the lines, as a mask over the grid."""
    upper, lower = lids(lines)
    return (V[:, None] > upper[0] - grow) & (V[:, None] < lower[0] + grow) & (lower[0] - upper[0] > 0.5)


class NotSeen(Exception):
    """There is nothing in the pictures that could be an eye."""


class Colours:
    """Which colours something has, as a handful of them with how much each varies and how common it is."""

    def __init__(self, dots, count, least=9):
        import cv2
        dots = np.asarray(dots, np.float32)
        if len(dots) < 5 * count:
            raise NotSeen
        dots = dots[::len(dots) // 6000 + 1]
        cv2.setRNGSeed(1)
        _, label, self.middle = cv2.kmeans(dots, count, None, (3, 20, 0.5), 2, cv2.KMEANS_PP_CENTERS)
        label = label[:, 0]
        self.common = np.array([(label == k).mean() for k in range(count)]) + 1e-3
        # A colour seen in one place only still varies a little, or its neighbours would count as strange.
        self.varies = np.array([((dots[label == k] - self.middle[k]) ** 2).mean() if (label == k).any() else 1
                                for k in range(count)]) + least
        self.begin = (np.log(self.common) - 1.5 * np.log(self.varies)).astype(np.float32)

    def far(self, dots):
        """How far each dot is from each of the colours, squared."""
        flat = dots.reshape(-1, 3)
        middle = self.middle.astype(np.float32)
        far = (flat ** 2).sum(1)[:, None] - 2 * flat @ middle.T + (middle ** 2).sum(1)
        return far.reshape(*dots.shape[:-1], -1)

    def fits(self, dots):
        """How well each dot fits, as the logarithm of its likelihood."""
        fits = (self.begin - self.far(dots) / (2 * self.varies).astype(np.float32)).max(-1)
        # Nothing is ruled out: a colour that was not there while learning is strange to both sides.
        return np.maximum(fits, -22)


def is_seen(looks, lines):
    """Whether there is an eye between the lines, in some looks at it: one that is neither shut nor covered."""
    if np.median(height(lines) / (lines[:, 2] - lines[:, 0])) < SHUT:
        return False
    within, between, near, wider = (np.stack([region(one, grow) for one in lines]) for grow in (-1.5, 0, 2.5, 14))
    try:
        ours, others = Colours(looks[within], INSIDE), Colours(looks[wider & ~near], OUTSIDE)
    except NotSeen:
        return False
    # How surely each dot is of the eye, in shares. Lines that are right have all of that between them.
    sure = np.clip(ours.fits(looks) - others.fits(looks), 0, SUREST) / SUREST * wider
    return (sure[between].sum() - sure[~near].sum()) / between.sum() >= COVERED


RADII = np.arange(0.19, 0.345, 0.0156) * FINE


def ring(white, between, radii, near=(0, 0)):
    """The iris: (across, along, radius, how well it fits). It is the round part `between` the lids in which nothing is white.

    It is looked for around `near`, over a third of the eye's width to each side and a fifth up and down.
    """
    import cv2
    # What is not white counts for it, what is white against it, and a little what lies under the lids.
    counts = np.where(between, 1 - 3 * white, -0.12).astype(np.float32)
    best = (0, 0, 0, -1e10)
    for radius in radii:
        size = int(radius) + 1
        away = np.arange(-size, size + 1)
        kernel = np.clip(radius + 0.5 - np.hypot(away, away[:, None]), 0, 1).astype(np.float32)
        found = cv2.filter2D(counts, -1, kernel, borderType=cv2.BORDER_CONSTANT)
        found[np.abs(V - near[1]) > 0.2 * FINE] = found[:, np.abs(U - near[0]) > 0.35 * FINE] = -1e9
        row, column = np.unravel_index(found.argmax(), found.shape)
        if found[row, column] > best[3]:
            best = (float(U[column]), float(V[row]), float(radius), float(found[row, column]))
    return best


def whiteness(seen, colours, skin, alike):
    """How surely each dot is of the white of the eye, 0 to 1: what is lightest between the lids and has least colour.
    Shades of it within `alike` of each other count as well.

    In the light that falls on the face the white takes on some of the colour of its skin, but not of any other.
    """
    middle, varies = colours.middle, np.maximum(colours.varies, 16)
    tint = skin / max(np.linalg.norm(skin), 1e-3)
    along = middle[:, 1:] @ tint
    other = np.linalg.norm(middle[:, 1:] - along[:, None] * tint, axis=1) + np.maximum(-along, 0)
    pale = middle[:, 0] - 1.5 * other - 0.7 * np.maximum(along, 0)
    # A glint is lighter still, but small.
    best = np.where(colours.common > 0.05, pale, -1e3).argmax()
    like = np.linalg.norm((middle - middle[best]) * (0.5, 1, 1), axis=1) < alike
    each = np.log(colours.common) - 1.5 * np.log(varies) - colours.far(seen) / (2 * varies)
    each = np.exp(each - each.max(-1, keepdims=True))
    return (each[..., like].sum(-1) / each.sum(-1)).astype(np.float32)


def disc(ring):
    """What lies within a ring, as a mask over the grid."""
    across, along, radius = ring[:3]
    return ((U - across) / radius) ** 2 + ((V[:, None] - along) / radius) ** 2 < 1


# How far apart two shades of the white may be. Each is a guess, and the one is taken with which it all goes together best.
ALIKE = (5, 9, 14)


def level(points):
    """Right and down on the tilted head, n x 2 x 2, from the outer corners of both eyes. `points` are n x 203."""
    right = points[:, 36] - points[:, 0]
    right = right / np.linalg.norm(right, axis=1)[:, None]
    return np.stack([right, np.stack([-right[:, 1], right[:, 0]], 1)], 2)


class Eye:
    """One eye through the whole clip."""

    def __init__(self, rings, axes):
        """`rings`: n x 24 points of this eye, one row a picture; `axes`: what `level` says of all points."""
        self.axes, self.middle = axes, rings.mean(1)
        self.wide = np.linalg.norm(rings[:, 12] - rings[:, 0], axis=1)

    def place(self, at):
        """The 2 x 3 matrix from dots to pixels."""
        return np.column_stack([self.axes[at] * self.wide[at] / FINE, self.middle[at]])

    def dots(self, points, at):
        """Points of the picture in dots."""
        return (points - self.middle[at]) @ self.axes[at] * FINE / self.wide[at]

    def outline(self, ring, at):
        """The lids as ten numbers, from the 24 points around the eye in this picture."""
        ring = eyeball(self.dots(ring, at))
        first, last = ring[0], ring[12]
        t = (ring[:, 0] - first[0]) / (last[0] - first[0])
        above = first[1] + (last[1] - first[1]) * t - ring[:, 1]
        heights = [np.linalg.lstsq(bows(t[part]).T, side[part], rcond=None)[0]
                   for part, side in ((slice(1, 12), above), (slice(13, 24), -above))]
        return np.r_[first, last, heights[0], heights[1]]

    def look(self, picture, at):
        """The surroundings of the eye, upright, in Lab."""
        import cv2
        matrix = self.place(at) @ np.array([[1, 0, U[0]], [0, 1, V[0]], [0, 0, 1]])
        seen = cv2.warpAffine(picture, matrix, (len(U), len(V)), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                              borderMode=cv2.BORDER_REPLICATE)
        return cv2.cvtColor(seen.astype(np.float32) / 255, cv2.COLOR_RGB2LAB)
