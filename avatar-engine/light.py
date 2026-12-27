"""The light feed: of each picture of speech only the mouth, small, for a page on a slow line.

A whole picture has 70 to 100 kB, which is 20 Mbit/s. All that speech changes in it is Ditto's oval over mouth
and chin (`drawing.py`); the rest is the clip's own picture, which the page plays by itself. So only the box
around that oval is sent, with fewer pixels, as WebP, and every second picture is left out: about 1.5 kB each,
0.15 Mbit/s. The page lays it over its clip with a soft oval edge.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from drawing import MIDDLE, REACH  # noqa: E402

# Of so many pictures one is drawn and sent.
EVERY = 2
# How far the box reaches, as a share of the oval, whose last pixels hardly differ from the clip.
WITHIN = 0.95
# The pixels it is sent with. A face that fills the picture has a larger mouth, which does not need more of them.
PIXELS = 18_000
QUALITY = 45


def boxes(to_picture):
    """The box around the oval in every picture, as (left, top, width, height). All have the same size, and may reach over the edge."""
    import numpy as np
    turned = to_picture[:, :2, :2]
    middles = turned @ np.array(MIDDLE, float) + to_picture[:, :2, 2]
    reach = WITHIN * np.sqrt((turned[:, :, 0] * REACH[0]) ** 2 + (turned[:, :, 1] * REACH[1]) ** 2)
    half = np.ceil(reach.max(0)).astype(int)
    corners = np.round(middles).astype(int) - half
    return [(int(left), int(top), int(2 * half[0]), int(2 * half[1])) for left, top in corners]


class Mouths:
    """Cuts the mouth out of the pictures of one face."""

    def __init__(self, to_picture):
        self.boxes = boxes(to_picture)
        _, _, width, height = self.boxes[0]
        smaller = min(1.0, (PIXELS / (width * height)) ** 0.5)
        self.size = (max(1, round(width * smaller)), max(1, round(height * smaller)))

    def cut(self, picture, at):
        """The box of the picture `at` of the clip; where that reaches over the edge, the edge goes on."""
        import cv2
        left, top, width, height = self.boxes[at]
        high, wide = picture.shape[:2]
        seen = picture[max(0, top):min(high, top + height), max(0, left):min(wide, left + width)]
        whole = cv2.copyMakeBorder(seen, max(0, -top), max(0, top + height - high), max(0, -left), max(0, left + width - wide),
                                   cv2.BORDER_REPLICATE)
        return cv2.resize(whole, self.size, interpolation=cv2.INTER_AREA)

    def pack(self, picture, at):
        """The mouth in this picture as a WebP."""
        import cv2
        ok, packed = cv2.imencode(".webp", cv2.cvtColor(self.cut(picture, at), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_WEBP_QUALITY, QUALITY])
        if not ok:
            raise RuntimeError("a mouth could not be encoded")
        return packed.tobytes()
