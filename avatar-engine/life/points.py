"""The points of the face over the time of a clip, without their trembling."""
import sys

# How much the points may tremble around their even way, in shares of the distance between the eyes.
MOST_SHAKE = 0.05


def smooth(rows):
    """The same over time without its trembling: a bell over 13 pictures. Works on anything with one row a picture."""
    import numpy as np
    bell = np.exp(-0.5 * (np.arange(-6, 7) / 2.5) ** 2)
    padded = np.pad(rows, ((6, 6),) + ((0, 0),) * (rows.ndim - 1), mode="edge")
    return np.stack([np.tensordot(bell / bell.sum(), padded[at:at + 13], 1) for at in range(len(rows))])


def steady_points(found):
    """Points that follow the head without trembling, or None when they jump about too much. `found` is n x 203 x 2."""
    import numpy as np
    steady = smooth(found)
    size = np.linalg.norm(steady[:, 36] - steady[:, 0], axis=1)
    shake = float((np.abs(found - steady).mean((1, 2)) / size).max())
    print(f"face points tremble by {shake:.3f}, at most {MOST_SHAKE} is all right", file=sys.stderr)
    return steady if shake <= MOST_SHAKE else None
