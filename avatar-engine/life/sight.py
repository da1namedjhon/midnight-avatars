"""Where the eyes of a face are in every picture of its clip, exactly enough to move an iris and to pull down a lid.

The outline of what is seen of the eyeball comes from the points of the face (`../finder.py`), picture by picture. The iris is
what is not white between the lids, found by their colours (`eyes.py`). The clip's own blinks are where the opening gets smaller.

A face has live eyes only when both of them are seen: neither is shut all the time, nor covered by hair or a patch, which their
colours say. There is one exception: when the head is turned so far that the nose hides most of the far eye, the near one has to
be seen as well as ever, and of the far one what the nose leaves to be seen (`Sliver`). Such a face blinks with both, and looks
aside and winks with the near one alone. The lengths in here are dots, `FINE` of them to the width of the eye, as in `eyes.py`.
"""
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..")]
import eyes  # noqa: E402
from eyes import FINE, height  # noqa: E402
from finder import BROWS, EYES, HIDDEN  # noqa: E402
from points import smooth  # noqa: E402

# Of the points around a brow, those along its lower edge, from left to right.
UNDER = [0, *range(19, 9, -1)]
# From here on the eyes count as open, and below that as in a blink, in shares of what is usual.
OPEN, BLINKS = 0.9, 0.87
# An eye that is not seen may be hidden by the nose when it is at most this wide against the other one. At less than `HIDDEN` it is.
TURNED = 0.75
# How much of the points around a hidden eye surely lies on it, in shares of their size, and how much further down than their
# middle: they take in the lashes above it.
SURELY, FURTHER_DOWN = 0.5, 0.1
# How far around that the edge of it is looked for, in dots, and how often the colours are learned again.
NEAR_BY, ROUNDS = 20, 4
# How strongly the lines are held to those they begin with, corners and heights: hardly, and in each picture alone.
HOLD_FIRST, HOLD_EACH = (0.02, 0.01), (0.5, 0.35)
# How well its lines have to part its colours from those around it, 0 to 1, and how high it is at most against the other eye.
# Eyes that were found right had 0.59 to 0.90, and at most 1.57 where the lashes were taken in.
PARTED, TALL = 0.4, 1.6
# How well a ring has to be the iris. A cloudy eye has 0.39, the least of the clear ones 0.63.
FAIR = 0.55
# How far an iris goes to the side and up or down, in widths of the eye, how much of its radius stays this side of the
# corner, and less than which it is not worth it.
ASIDE, UPDOWN, KEEPS, LEAST = 0.13, 0.04, 0.75, 0.05
# How many pictures are learned from.
LEARN = 12


class NotFound(Exception):
    """The eyes cannot be moved; the message says why."""


def under_brow(brow, eye, at, lines):
    """How far it is from the upper lid to the brow above it."""
    edge = eye.dots(brow[UNDER], at)
    columns = np.linspace(0.7 * lines[0] + 0.3 * lines[2], 0.3 * lines[0] + 0.7 * lines[2], 9)
    return np.median(eyes.lids(lines, columns)[0][0] - np.interp(columns, edge[:, 0], edge[:, 1])) - 2


class Side:
    """One eye through the whole clip."""

    def __init__(self, steady, axes, rings):
        """`rings`: n x 24 points of this eye as they were found, `steady`: the same without trembling, for where it is."""
        self.eye = eyes.Eye(steady, axes)
        lines = np.array([self.eye.outline(ring, at) for at, ring in enumerate(rings)])
        high = height(lines)
        usual = np.median(high)
        if usual < eyes.SHUT * np.median(lines[:, 2] - lines[:, 0]):
            raise NotFound("an eye stays shut")
        self.open = high / usual
        # In a blink the lines are those before and after it: what is moved then is only on its way back.
        clear, all_of = np.flatnonzero(self.open > OPEN), np.arange(len(rings))
        self.lines = smooth(np.stack([np.interp(all_of, clear, lines[clear, k]) for k in range(10)], 1))
        self.learned = clear[np.linspace(0, len(clear) - 1, min(LEARN, len(clear))).astype(int)]
        self.wide = np.median(self.lines[:, 2] - self.lines[:, 0]) / FINE

    def looks(self, pictures):
        """The surroundings of the eye in the pictures that are learned from."""
        return np.stack([self.eye.look(pictures[at], at) for at in self.learned])

    def need_seen(self, pictures):
        if not eyes.is_seen(self.looks(pictures), self.lines[self.learned]):
            raise NotFound("an eye is covered")

    def lid(self, brows):
        """How far up the skin goes that can be pulled over it, from the points around its brow in every picture."""
        high = float(np.median(height(self.lines)))
        away = [under_brow(brows[at], self.eye, at, self.lines[at]) for at in self.learned]
        return np.clip(np.median(away), 0.6 * high, 1.3 * high)

    def find_iris(self, pictures):
        """Where the iris is in every picture, n x 3, and how well a ring goes with what is there."""
        looks = self.looks(pictures)
        inside = np.stack([eyes.region(self.lines[at], -2) for at in self.learned])
        skin = np.stack([~eyes.region(self.lines[at], 8) & eyes.region(self.lines[at], 34) for at in self.learned])
        try:
            colours = eyes.Colours(looks[inside], eyes.INSIDE)
        except eyes.NotSeen:
            return None, 0.0
        tint, best = np.median(looks[skin][:, 1:], 0), None
        for alike in eyes.ALIKE:
            whites = np.stack([eyes.whiteness(one, colours, tint, alike) for one in looks])
            # One size of iris for the whole clip, the one that fits best on the whole.
            rings = max(([eyes.ring(*one, [size]) for one in zip(whites, inside)] for size in eyes.RADII),
                        key=lambda some: sum(one[3] for one in some))
            discs, colour = np.stack([eyes.disc(one) for one in rings]), 1 - whites
            # Between the lids, what is not white should be just what lies in the ring.
            fair = float((colour * (discs & inside)).sum() / (np.maximum(colour, discs) * inside).sum())
            if best is None or fair > best[0]:
                best = fair, alike, rings[0][2]
        fair, alike, radius = best
        rings = [eyes.ring(eyes.whiteness(self.eye.look(picture, at), colours, tint, alike),
                           eyes.region(self.lines[at], -2), [radius])[:3] for at, picture in enumerate(pictures)]
        clear = np.flatnonzero(self.open > OPEN)
        return smooth(np.stack([np.interp(np.arange(len(rings)), clear, np.array(rings)[clear, k]) for k in range(3)], 1)), fair

    def middle_iris(self):
        """An iris as it would be in the middle of the opening, for an eye in which none can be told from the white."""
        across = self.lines[:, [0, 2]].mean(1)
        upper, lower = zip(*(eyes.lids(lines, np.array([at])) for lines, at in zip(self.lines, across)))
        along = (np.array(upper) + np.array(lower)).reshape(-1) / 2
        return np.stack([across, along, np.full(len(across), 0.28 * self.wide * FINE)], 1)

    def rows(self, width, iris, lid):
        """What the page needs of every picture, n x 18; see `voice-face-life.ts`."""
        right = self.eye.axes[:, :, 0]
        return np.column_stack([
            (self.eye.middle + 0.5) / width, np.arctan2(right[:, 1], right[:, 0]), self.eye.wide / width,
            self.lines / FINE, iris / FINE, np.full(len(iris), lid / FINE)])


class Sliver(Side):
    """The far eye of a head that is turned far away, as far as the nose leaves it to be seen.

    Its points lie on the lashes as much as on the eye. The middle of them is surely a spot in it, and from there on the
    colours say how far the eye goes.
    """

    def __init__(self, pictures, steady, near):
        import cv2
        self.eye = eyes.Eye(steady, near.eye.axes)
        # Its points are no measure, and it is as large as the other one.
        self.eye.wide = near.eye.wide
        self.open, self.learned = near.open, near.learned
        ring = np.mean([self.eye.dots(steady[at], at) for at in self.learned], 0)
        ring = ring.mean(0) + SURELY * (ring - ring.mean(0)) + (0, FURTHER_DOWN * np.ptp(ring[:, 1]))
        spot = cv2.fillPoly(np.zeros((len(eyes.V), len(eyes.U)), np.uint8), [np.rint(ring - (eyes.U[0], eyes.V[0])).astype(np.int32)], 1) > 0
        looks = self.looks(pictures)
        around = cv2.dilate(spot.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * NEAR_BY + 1, 2 * NEAR_BY + 1))) > 0

        def learn(inside, outside):
            """What tells how surely a dot is of the eye, from where it is known."""
            ours, others = (eyes.Colours(looks[:, where].reshape(-1, 3), count)
                            for where, count in ((inside, eyes.INSIDE), (outside, eyes.OUTSIDE)))
            return lambda seen: np.where(around, np.clip(ours.fits(seen) - others.fits(seen), -eyes.SUREST, eyes.SUREST),
                                         -eyes.SUREST).astype(np.float32)

        try:
            sure_of = learn(spot, around & ~spot)
            rows, columns = np.nonzero(spot)
            middle, high = np.median(rows) + eyes.V[0], np.ptp(rows) / 2
            usual = np.r_[columns.min() + eyes.U[0], middle, columns.max() + eyes.U[0], middle, np.full(6, high)]
            for _ in range(ROUNDS):
                usual = eyes.fit(np.mean([sure_of(one) for one in looks], 0), usual, HOLD_FIRST)[0]
                # Not what lies on the lines themselves: there both are mixed.
                sure_of = learn(eyes.region(usual, -1.5), around & ~eyes.region(usual, 2.5))
        except eyes.NotSeen:
            raise NotFound("one eye is almost hidden") from None
        claimed, between = np.mean([sure_of(one) for one in looks], 0).clip(0) / eyes.SUREST, eyes.region(usual)
        parted = (claimed[between].sum() - claimed[~eyes.region(usual, 2.5)].sum()) / between.sum()
        tall = height(usual) / np.median(height(near.lines))
        print(f"the hidden eye: its lines part the colours by {parted:.2f}, at least {PARTED} is all right, "
              f"and it is {tall:.2f} as high as the other one, at most {TALL}", file=sys.stderr)
        if parted < PARTED or tall > TALL:
            raise NotFound("one eye is almost hidden")
        clear = np.flatnonzero(self.open > OPEN)
        lines = np.array([eyes.fit(sure_of(self.eye.look(pictures[at], at)), usual, HOLD_EACH)[0] for at in clear])
        self.lines = smooth(np.stack([np.interp(np.arange(len(pictures)), clear, lines[:, k]) for k in range(10)], 1))
        self.wide = np.median(self.lines[:, 2] - self.lines[:, 0]) / FINE


def closed(opened, shut):
    """How far the clip has the eyes shut in every picture, in percent."""
    return np.where(shut, np.round(100 * (1 - opened)), 0).clip(0, 100).astype(int)


def both(pictures, steady, axes, rings):
    """Both eyes, how far they are open, and where they are shut. NotFound when one of them is not seen."""
    sides = [Side(one, axes, some) for one, some in zip(steady, rings)]
    for side in sides:
        side.need_seen(pictures)
    opened = np.mean([side.open for side in sides], 0)
    return sides, opened, opened < BLINKS


def one_way(lines, iris):
    """How far the one iris can go that is seen of a turned head: to the left, to the right, and up or down.

    The eyes look back from where the head is turned to, so the iris lies towards one corner already. Further that way no eye
    goes, and it goes only the other way. What it uncovers is filled with the little that lies beside it there, which is
    stretched to twice its width at most. Up or down it stays: the lashes that hang before it would go along.
    """
    beside = np.median([iris[:, 0] - iris[:, 2] - lines[:, 0], lines[:, 2] - iris[:, 0] - iris[:, 2]], 1) / FINE
    to = int(beside[1] > beside[0])
    far = min(beside[1 - to], beside[to] + (1 - KEEPS) * np.median(iris[:, 2]) / FINE, ASIDE)
    return [0 if side != to or far < LEAST else far for side in (0, 1)] + [0]


def turned(pictures, steady, axes, rings, brows, far):
    """What `look` returns for a head that is turned so far that the nose hides most of the `far` eye, 0 or 1.

    The other one alone would be a wink at every blink, so both are found or none: NotFound. Only the other one looks aside
    and winks, because of the hidden one too little is seen for that.
    """
    near = Side(steady[1 - far], axes, rings[1 - far])
    near.need_seen(pictures)
    # Of its brow as little is seen as of the eye, but its lid is as long as the other one.
    sides, lid = [near, Sliver(pictures, steady[far], near)], near.lid(brows[1 - far])
    iris, fair = near.find_iris(pictures)
    print(f"the iris of the other eye fits with {fair:.2f}, at least {FAIR} is all right", file=sys.stderr)
    gaze = one_way(near.lines, iris) if fair >= FAIR else [0, 0, 0]
    rows = [side.rows(pictures[0].shape[1], one, lid)
            for side, one in zip(sides, (iris if any(gaze) else near.middle_iris(), sides[1].middle_iris()))]
    names = "left", "right"
    return {"rows": np.stack(rows if far else rows[::-1], 1), "gaze": gaze, "blink": True, "wink": names[1 - far], "hidden": names[far]}, \
        closed(near.open, near.open < BLINKS), f"one eye is almost hidden, so {'only the other one looks' if any(gaze) else 'they do not look'} aside"


def look(pictures, found, points):
    """What the page needs of the eyes: {"rows", "gaze", "blink", "wink"}, how far each picture has them shut in percent, and a note.

    `found` are the points of the face in each picture, n x 203, and `points` the same without their trembling. With "hidden" in
    what it returns, the eye that the nose hides for the most part, only the other one looks aside and winks. Raises NotFound
    when the eyes are to stay as the clip has them.
    """
    axes = eyes.level(points)
    steady, rings, brows = ([some[:, part] for part in which] for some, which in ((points, EYES), (found, EYES), (found, BROWS)))
    wide = [np.median(eyes.Eye(one, axes).wide) for one in steady]
    try:
        if min(wide) < HIDDEN * max(wide):
            raise NotFound("one eye is almost hidden")
        sides, opened, shut = both(pictures, steady, axes, rings)
    except NotFound:
        if min(wide) > TURNED * max(wide):
            raise
        return turned(pictures, steady, axes, rings, brows, int(np.argmin(wide)))
    irises, fair = zip(*(side.find_iris(pictures) for side in sides))
    print(f"the irises fit with {fair[0]:.2f} and {fair[1]:.2f}, at least {FAIR} is all right", file=sys.stderr)
    clear = [one >= FAIR for one in fair]
    if not any(clear):
        raise NotFound("no iris was found")
    irises = [iris if sure else side.middle_iris() for iris, sure, side in zip(irises, clear, sides)]
    # How far they can go to the left and to the right until the first of them is at its corner.
    room = np.min([(np.median((iris[:, 0] - side.lines[:, 0]) / FINE - KEEPS * iris[:, 2] / FINE),
                    np.median((side.lines[:, 2] - iris[:, 0]) / FINE - KEEPS * iris[:, 2] / FINE))
                   for iris, side in zip(irises, sides)], 0)
    room = np.where(room < LEAST, 0, np.minimum(room, ASIDE))
    # One that lies in its corner uncovers a place that has no white to be filled with: it goes only half as far from there.
    if (room == 0).any():
        room = room / 2
    rows = []
    for number, (side, iris) in enumerate(zip(sides, irises)):
        rows.append(side.rows(pictures[0].shape[1], iris, side.lid(brows[number])))
    seen = [sure * float(np.median(side.eye.wide)) * side.wide * float(np.median(height(side.lines))) for side, sure in zip(sides, clear)]
    note = "" if all(clear) else "one iris cannot be told from the white, so the middle of that eye is moved"
    return {"rows": np.stack(rows, 1), "gaze": [*room, UPDOWN if room.any() else 0], "blink": True,
            "wink": "left" if seen[0] >= seen[1] else "right"}, closed(opened, shut), note
