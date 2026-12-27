"""What a sentence does to a head besides its mouth: how the brows go along, and which way the head would turn.

Ditto works both out from the sound together with the mouth (`motion.py`). The brows lift on stressed words, but by a
few steps only where thirty are a full raise, so they are made larger here, and `drawing.py` draws them. The head is
not turned by this service at all: the page does that, and gets the numbers with every picture.

Both count against how this one holds them on the average, as far as he has been heard, and both are at rest in the
first picture of a sentence and in the last, so that nothing jumps where the clip goes on by itself.

Numbers only: nothing here needs a network or the card.
"""

# The points of the 21 that are the brows. Up is the first of them down and the second up in the numbers, by as much each.
BROWS = (1, 2)
# How Ditto's reference person holds them while it speaks, each across, down and near. That is the same for every voice, and
# a sentence is too short to find it out anew: it would be over before its average was any good.
HELD = ((-0.0015, -0.0004, 0.0), (0.0037, -0.0040, 0.0))
# Over so many pictures what somebody does with the brows, or the head, is how he holds them and no movement any more.
BROWS_OVER, HEAD_OVER = 75, 50
# How much larger the brows move than Ditto has them, and how far at most: two thirds of what the networks that draw them
# were made for. Every face that was tried still looks like somebody then.
LARGER, FURTHEST = 3, 0.02
# How late they are held back on the way there, softly: at half of it that takes 1.5 % off them, and at all of it 16 %.
LATE = 4
# Over how many pictures brows and head come out of rest at the beginning of a sentence, and go back at its end.
COME, GO = 8, 10
# What is drawn is a little softer than what was filmed. So brows that move by less than FAINT are laid on the less, the less
# they do, but are not taken off again at once: over so many pictures, or they would be soft and sharp by turns.
FAINT, LINGER = 0.002, 25


def soft(share):
    """From 0 to 1 without a corner at either end."""
    import numpy as np
    share = np.clip(share, 0, 1)
    return share * share * (3 - 2 * share)


class Average:
    """What something is like by and by. It needs nothing of what is yet to come."""

    def __init__(self, first, over):
        self.now, self.over = first, over

    def off(self, values):
        """How far each value is from the average there is with it."""
        import numpy as np
        found = []
        for value in values:
            self.now = self.now + (value - self.now) / self.over
            found.append(value - self.now)
        return np.stack(found)


class Upper:
    """Brows and head of one sentence of `total` pictures."""

    def __init__(self, total):
        import numpy as np
        self.total, self.at = total, 0
        self.brows, self.head = Average(np.asarray(HELD), BROWS_OVER), Average(np.zeros(3), HEAD_OVER)
        self.laid = 0.0

    def __call__(self, brows, head):
        """The next pictures, as `Speaker.say` has them: how far the points of the brows are to be moved, n x 2 x 3, how much of
        the drawn brows is laid on, n, 0 to 1, and how the head is turned, n x 3, in degrees."""
        import numpy as np
        numbers = np.arange(self.at, self.at + len(brows))
        self.at += len(brows)
        there = soft(numbers / COME) * soft((self.total - 1 - numbers) / GO)
        lifts = self.brows.off(brows) * LARGER * there[:, None, None]
        lifts = lifts / (1 + (np.abs(lifts) / FURTHEST) ** LATE) ** (1 / LATE)
        laid = []
        for much in soft(np.abs(lifts).max((1, 2)) / FAINT):
            self.laid = max(much, self.laid - 1 / LINGER)
            laid.append(self.laid)
        return lifts.astype(np.float32), (laid * there).astype(np.float32), self.head.off(head) * there[:, None]


def raised(lifts):
    """How far up the brows are in each picture, both together: -1 to 1, which is as far as they ever go."""
    return (lifts[:, 0, 1] - lifts[:, 1, 1]) / 2 / FURTHEST
