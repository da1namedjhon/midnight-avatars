"""Where the face is in a picture, and 203 points on it, with three small networks. They run on the processor; whoever follows
a face through a clip can have the third one on the card.

  blaze_face.onnx    BlazeFace: boxes around what looks like a face, in a small copy of the picture or of a part of it
  face_mesh.onnx     FaceMesh: whether there really is a face in such a box, how large it is and how far it leans
  landmark203.onnx   the points everything else goes by. It is shown where the face is believed to be, says where the points
                     are, and is shown that place the next time; after a few times it stays there.

The points, always as they are seen in the picture, from left to right:
  0-23, 24-47    around the opening of each eye: 0 and 24 the left corner, 12 and 36 the right one, the upper lid between them
  48-107         the lips
  108-144        the jaw from ear to ear, with 126 for the chin
  145-184        around each brow, see BROWS
  185-202        the nose
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from networks import on_processor, use, weights  # noqa: E402

EYES, BROWS = (slice(0, 24), slice(24, 48)), (slice(145, 165), slice(165, 185))
# Which of them, or the middle between which two, are the 68 that such points commonly are: jaw, brows, nose, eyes and mouth.
PLAIN = [108, 110, 112, 115, 117, 119, 121, 124, 126, 128, 131, 133, 135, 137, 140, 142, 144, *range(146, 155, 2), *range(166, 175, 2),
         199, (199, 200), 200, 201, 189, 190, 202, 191, 192, *range(0, 48, 4), *range(48, 84, 3), *range(84, 108, 3)]
# The points of an eye lie on the outer side of its lids. This far within them, in widths of the eye, the eyeball begins. With
# more, a lid that is drawn down takes a line of white along, and with less it loses its lashes.
WITHIN = 0.025
# An eye that is so much narrower than the other one is almost hidden by the nose. One at 0.58 is still seen well.
HIDDEN = 0.45

# The sides of what the first two networks are shown.
BOXES, MESH = 128, 256
# How sure BlazeFace is of a box at least, and what two boxes share at most, or they are of the same face. It is sure of plates and
# folds as well, so FaceMesh has to agree. That one takes a moment to find its place: its first word does not count, and on
# something else than a face it does not say the same twice.
SURE, SHARED, PRESENT, LOOKS = 0.5, 0.3, 0.5, 4
# How Ditto shows a face to the third network.
TRACKING = {"dsize": 224, "scale": 1.5, "vy_ratio": -0.1, "pt_crop_flag": False}
SETTLE = 8
# After so many times its points hold still on a face: one more moves them by a thousandth of its size on the average. On
# anything else they go on wandering, by a hundredth or more.
STILL = 0.004
# BlazeFace sees a face when it takes a seventh of what it is shown, or more. In parts of this side and less it would only see
# faces that are too small to be used.
LEAST_PART = 520
# A face larger than this is looked at in a smaller copy of the picture, or the networks would be shown only some of its pixels.
LARGE = 512
# In a clip the third network goes on from the picture before and never says that it has lost the face, so FaceMesh looks this often.
LOOK_EVERY = 12


def plain(points):
    """The 68 usual points of the 203, for one picture or for many."""
    import numpy as np
    return np.stack([points[..., one, :] if isinstance(one, int) else points[..., one, :].mean(-2) for one in PLAIN], -2)


def hidden_eye(points):
    """The eye that the nose hides for the most part, 0 for the left one in the picture and 1 for the right one, or None."""
    import numpy as np
    left, right = np.linalg.norm(points[[12, 36]] - points[[0, 24]], axis=1)
    return None if min(left, right) >= HIDDEN * max(left, right) else int(right < left)


def eyeball(ring):
    """The 24 points of an eye, moved from the outside of its lids to where the eyeball begins."""
    import numpy as np
    across = ring[12] - ring[0]
    wide = max(np.linalg.norm(across), 1e-6)
    right = across / wide
    down = np.array([-right[1], right[0]])
    along, below = ((ring - ring[0]) @ right / wide)[:, None], ((ring - ring[0]) @ down)[:, None]
    return ring + (1 - 2 * along) * WITHIN * wide * right - np.sign(below) * np.minimum(np.abs(below), WITHIN * wide) * down


def parts(length, part):
    """Where parts of a picture begin that cover it, each with a quarter of itself or more also in the one before."""
    steps = max(0, math.ceil((length - part) / (0.75 * part)))
    return [round(step * (length - part) / max(1, steps)) for step in range(steps + 1)]


def around(points):
    """The middle, the side and the lean of the square around some points of a face."""
    import numpy as np
    low, most = points.min(0), points.max(0)
    right = points[36] - points[0]
    return (low + most) / 2, float((most - low).max()), math.atan2(right[1], right[0])


def square(picture, middle, side, lean, size):
    """A square of the picture, `size` wide and turned so that the face in it is level, and the matrix from there to the picture."""
    import cv2
    import numpy as np
    right = side / size * np.array([math.cos(lean), math.sin(lean)])
    down = np.array([-right[1], right[0]])
    back = np.column_stack([right, down, middle - size / 2 * (right + down)])
    return cv2.warpAffine(picture, back, (size, size), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP), back


class Finder:
    """Finds one face: the largest in the picture, or the one in a frame that was laid over it by hand.

    `frame` is (x, y, width, height) in shares of the picture. With it nothing is looked for: the points are begun from there.
    """

    def __init__(self, home, frame=None):
        import numpy as np
        use(home)
        folder = os.path.join(home, "models", "ditto_onnx")
        self.frame = frame
        self.boxes = on_processor(os.path.join(folder, "blaze_face.onnx"))
        self.mesh = on_processor(os.path.join(folder, "face_mesh.onnx"))
        self.marks = on_processor(weights(home, "aux_models/landmark203.onnx"))
        # BlazeFace answers twice for each place of a grid of 16 x 16, and six times for each of one of 8 x 8.
        self.places = np.concatenate([np.repeat([((x + 0.5) / count, (y + 0.5) / count) for y in range(count) for x in range(count)],
                                                times, axis=0) for count, times in ((16, 2), (8, 6))]) * BOXES

    def within(self, cut):
        """The pictures were cut to this square, given as `upload.crop_to_head` returns it. The frame goes along."""
        if self.frame is not None:
            x, y, wide, high = self.frame
            self.frame = ((x - cut["x"]) / cut["width"], (y - cut["y"]) / cut["height"], wide / cut["width"], high / cut["height"])

    def find(self, picture):
        """The points of the face, 203 x 2 in pixels of the picture, or None when there is none."""
        import numpy as np
        high, wide = picture.shape[:2]
        if self.frame is not None:
            x, y, across, along = self.frame * np.array((wide, high, wide, high))
            return self.settle(picture, np.array((x + across / 2, y + along / 2)), max(across, along), 0)
        # As a whole first, then with an empty edge, in which a face shows that fills the picture, and then in parts.
        side = max(high, wide)
        for shown in (side, 1.5 * side):
            points = self.largest(picture, [(0, 0)], shown)
            if points is not None:
                return points
        while side > LEAST_PART:
            side = side / 2
            points = self.largest(picture, [(left, top) for top in parts(high, side) for left in parts(wide, side)], side)
            if points is not None:
                return points
        return None

    def largest(self, picture, corners, side):
        """The points of the largest face in squares of this side, or None. The squares are looked at one by one."""
        seen = [box for left, top in corners for box in self.boxes_in(picture, left, top, side)]
        for middle, large, lean in sorted(seen, key=lambda box: -box[1]):
            sure, *place = self.look(picture, middle, large, lean)
            points = self.settle(picture, *place) if sure >= PRESENT else None
            if points is not None:
                return points
        return None

    def boxes_in(self, picture, left, top, side):
        """What BlazeFace takes for faces in a square of the picture: (middle, side, lean) of each, in pixels of the picture."""
        import cv2
        import numpy as np
        part = picture[round(top):round(top + side), round(left):round(left + side)]
        scale = BOXES / side
        small = cv2.resize(part, [max(1, round(length * scale)) for length in part.shape[1::-1]], interpolation=cv2.INTER_AREA)
        # In the middle of the square when it does not fill it.
        beside, above = (BOXES - small.shape[1]) // 2, (BOXES - small.shape[0]) // 2
        shown = np.zeros((BOXES, BOXES, 3), np.float32)
        shown[above:above + small.shape[0], beside:beside + small.shape[1]] = small
        about, sure = (out[0].astype(np.float64) for out in self.boxes.run(None, {"input": shown[None] / 127.5 - 1}))
        # The middle, the size, and six points of which the first two are the eyes.
        about[:, :2] += self.places
        about[:, 4:] += np.tile(self.places, 6)
        # Of the boxes around one face the surest counts, as it is: their average would be less sure than that.
        kept = cv2.dnn.NMSBoxes(np.hstack([about[:, :2] - about[:, 2:4] / 2, about[:, 2:4]]).tolist(),
                                (1 / (1 + np.exp(-sure[:, 0].clip(-50, 50)))).tolist(), SURE, SHARED)
        return [((one[:2] - (beside, above)) / scale + (left, top), one[2:4].max() / scale, math.atan2(one[7] - one[5], one[6] - one[4]))
                for one in about[np.array(kept, int)]]

    def look(self, picture, middle, side, lean):
        """How surely there is a face at this place, 0 to 1, and its middle, side and lean as FaceMesh has them."""
        import numpy as np
        picture, scale = smaller(picture, side)
        middle, side, said = middle * scale, side * scale, []
        for _ in range(LOOKS):
            seen, back = square(picture, middle, 1.5 * side, lean, MESH)
            out = self.mesh.run(None, {"input": seen[None].astype(np.float32) / 255})
            points = out[0].reshape(-1, 3)[:, :2].astype(np.float64)
            low, most = points.min(0), points.max(0)
            # From the middle of the corners of one eye to that of the other.
            right = back[:, :2] @ (points[[362, 263]].mean(0) - points[[33, 133]].mean(0))
            middle, side = back @ np.append((low + most) / 2, 1), 1.5 * side / MESH * (most - low).max()
            lean = math.atan2(right[1], right[0])
            said.append(1 / (1 + math.exp(-float(out[1].ravel()[0]))))
        return min(said[1:]), middle / scale, side / scale, lean

    def settle(self, picture, middle, side, lean):
        """The points of the face at about this place, in pixels of the picture, or None when they find no hold there."""
        import numpy as np
        if not side >= 1:
            return None
        picture, scale = smaller(picture, side)
        points = self.lay(*square(picture, middle * scale, 1.5 * side * scale, lean, TRACKING["dsize"]), self.marks)
        for _ in range(SETTLE):
            before, points = points, self.step(picture, points)
        return points / scale if np.abs(points - before).mean() < STILL * around(points)[1] else None

    def step(self, picture, points, marks=None):
        """Where the points are, from where they were a moment ago. `marks` is the network when it is to be another one."""
        from core.utils.crop import crop_image
        close = crop_image(picture, points, **TRACKING)
        return self.lay(close["img_crop"], close["M_c2o"], marks or self.marks)

    def lay(self, seen, back, marks):
        import numpy as np
        placed = marks.run(None, {"input": (seen.astype(np.float32) / 255).transpose(2, 0, 1)[None]})[2]
        return placed[0].reshape(-1, 2) * TRACKING["dsize"] @ back[:2, :2].T + back[:2, 2]

    def is_there(self, picture, points):
        """Whether the points still lie on a face."""
        import numpy as np
        middle, side, lean = around(points)
        sure, seen, *_ = self.look(picture, middle, side, lean)
        return sure >= PRESENT and np.linalg.norm(seen - middle) < side / 2

    def follow(self, pictures, marks=None):
        """The points in one picture of a clip after the other. The last is None when there is no face, or from where it is lost.

        `marks` is as for `step`.
        """
        points = self.find(pictures[0])
        # What was framed by hand may be a face that FaceMesh does not know as one. Then there is nobody to ask.
        asks = self.frame is None or points is not None and self.is_there(pictures[0], points)
        for at, picture in enumerate(pictures):
            if points is not None:
                points = self.step(picture, points, marks)
            if points is None or at and asks and (at % LOOK_EVERY == 0 or at == len(pictures) - 1) and not self.is_there(picture, points):
                yield None
                return
            yield points


def smaller(picture, side):
    """The picture, or a copy of it in which something of this side is not larger than `LARGE`, and the scale of that."""
    import cv2
    if side <= LARGE:
        return picture, 1
    scale = LARGE / side
    return cv2.resize(picture, [max(1, round(length * scale)) for length in picture.shape[1::-1]], interpolation=cv2.INTER_AREA), scale
