"""The two small networks of the sharp face, and how the drawn mouth and brows go into a large picture.

  weights/sharp.pt         a whole picture of a clip, three times as large. Used once, by `hd.py`.
  weights/mouth-lively.pt  the part of Ditto's square around the mouth, four times as large. Used live,
                           for every picture that is spoken, and for the part around the brows while they move.

Both were trained on drawn portraits of 4000 pixels and are the same for every face; nothing is
trained here. They add nothing that was not there: on a small JPEG that was made larger they sharpen
its blocks as well, so a single picture never goes through the first one.

Without the two files there are no large pictures, whoever asks for them is told so (`NO_WEIGHTS`), and
the face speaks in its normal ones.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from drawing import ABOVE, BESIDE, MIDDLE, REACH, eyes, oval  # noqa: E402
from engines import BATCH  # noqa: E402
from faces import SQUARE  # noqa: E402
from upload import Refused  # noqa: E402

WEIGHTS = os.path.join(HERE, "weights")
# Side of a large picture.
LARGE = 1920
# The part of Ditto's square that the mouth network sees: left, top, width, height. The oval lies in it.
PART = 96, 256, 288, 256
# How much of it that is for the brows, width and height, which lie elsewhere on every face, and over how many pixels they
# fade towards the edge of it, should they reach so far.
FOREHEAD, RIM = (336, 224), 12
# File, layers and enlargement of each network.
WHOLE, MOUTH = ("sharp.pt", 16, 3), ("mouth-lively.pt", 10, 4)
CHANNELS = 64
NO_WEIGHTS = ("The sharp picture (HD) and its livelier mouth are not there, because weights/sharp.pt or "
              "weights/mouth-lively.pt is missing; the face speaks in its normal picture.")
# Differences up to this many of 255 are noise, and are not given back.
NOISE = 0.8
# From this much of a line on, less and less is given back: it is the network's own work there.
LINE = 8
# The side of the part that is laid in is a multiple of this.
STEP = 16


def missing_weights():
    """The files of the two networks that are not there."""
    return [file for file, *_ in (WHOLE, MOUTH) if not os.path.exists(os.path.join(WEIGHTS, file))]


def enlarger(which, device="cuda"):
    """One of the two networks, on the card in half precision. n x 3 x h x w, 0 to 1, at the small size in.

    Refused when its file is not there.
    """
    if which[0] in missing_weights():
        raise Refused(NO_WEIGHTS)
    import torch
    from torch import nn
    from torch.nn import functional as F
    file, blocks, times = which

    class Block(nn.Module):
        def __init__(self):
            super().__init__()
            self.a, self.b = (nn.Conv2d(CHANNELS, CHANNELS, 3, 1, 1) for _ in range(2))

        def forward(self, x):
            return x + self.b(F.relu(self.a(x))) * 0.2

    class Enlarger(nn.Module):
        """Adds to the picture made larger by itself what is missing in it. All the work is done at the small size."""

        def __init__(self):
            super().__init__()
            self.head = nn.Conv2d(3, CHANNELS, 3, 1, 1)
            self.body = nn.Sequential(*(Block() for _ in range(blocks)))
            self.end = nn.Conv2d(CHANNELS, CHANNELS, 3, 1, 1)
            self.tail = nn.Sequential(nn.Conv2d(CHANNELS, 3 * times * times, 3, 1, 1), nn.PixelShuffle(times))

        def forward(self, x):
            seen = self.head(x - 0.5)
            return (F.interpolate(x, scale_factor=times, mode="bicubic", align_corners=False)
                    + self.tail(self.end(self.body(seen)) + seen))

    network = Enlarger().eval()
    network.load_state_dict(torch.load(os.path.join(WEIGHTS, file), map_location="cpu", weights_only=True))
    # The processor calculates in full precision only.
    network = network.half() if device == "cuda" else network.float()
    return network.to(device).to(memory_format=torch.channels_last)


class Part:
    """Lays a part of Ditto's drawing, made sharp, into the large pictures of a face."""

    def __init__(self, network, box, to_picture, side, rims):
        """`box` is the part of Ditto's square: left, top, width, height. `to_picture`: n x 3 x 3, that square to the small
        picture of each; `side` is that of a small picture. `rims`: n x 3 x some, what of the square has to have room."""
        import numpy as np
        import torch
        self.network, self.box = network, box
        times = LARGE / side
        # Pixels are counted by their middles, which move by half a pixel less than their corners.
        larger = np.array([[times, 0, (times - 1) / 2], [0, times, (times - 1) / 2], [0, 0, 1]])
        to_large = np.stack([larger @ one for one in to_picture])
        around = np.stack([(one @ rim)[:2] for one, rim in zip(to_large, rims)])
        low, high = around.min(2), around.max(2)
        # One size for all pictures, and the place of each.
        size = np.minimum(np.ceil((high - low).max(0) / STEP + 0.5).astype(int) * STEP, LARGE)
        self.width, self.height = (int(length) for length in size)
        self.places = np.clip(np.round((low + high) / 2 - size / 2), 0, LARGE - size).astype(int)

        # Where in Ditto's square each pixel of the part lies.
        back = np.stack([(np.linalg.inv(one) @ np.array([[1, 0, x], [0, 1, y], [0, 0, 1]], float))[:2]
                         for one, (x, y) in zip(to_large, self.places)])
        y, x = np.mgrid[0:self.height, 0:self.width]
        self.back = torch.from_numpy(back.astype(np.float32)).cuda()
        self.pixels = torch.from_numpy(np.stack([x, y, np.ones_like(x)], -1).astype(np.float32)).cuda()
        near = torch.exp(-torch.arange(-2, 3).float() ** 2 / 2)
        near = near[:, None] * near[None]
        self.soft = (near / near.sum()).expand(3, 1, 5, 5).cuda()
        self.lines = torch.tensor([[0.0, 1, 0], [1, -4, 1], [0, 1, 0]]).expand(3, 1, 3, 3).cuda()

    def part(self, at):
        """Which part of the large picture `at` this is laid into, as (rows, columns)."""
        x, y = self.places[at]
        return slice(y, y + self.height), slice(x, x + self.width)

    def sharpened(self, drawn):
        """The part of Ditto's square, n x 3 x 512 x 512, 0 to 1, four times as large, 0 to 255. At most BATCH at once."""
        import torch
        from torch.nn import functional as F
        left, top, width, height = self.box
        times, count = MOUTH[2], len(drawn)
        small = drawn[:, :, top:top + height, left:left + width].clip(0, 1)
        if count < BATCH:
            # Always as many: the first time with another number takes up to a second, in the middle of a sentence.
            small = torch.cat([small, small[-1:].expand(BATCH - count, -1, -1, -1)])
        large = self.network(small.half().contiguous(memory_format=torch.channels_last)).float().clip(0, 1) * 255
        # What the network took for noise, freckles above all, goes back in, but not at the lines it made sharp.
        small = small.float() * 255
        lost = small - F.avg_pool2d(large, times)
        lost = lost.sign() * (lost.abs() - NOISE).clip(min=0) * 1.25
        line = F.conv2d(F.conv2d(small, self.soft, padding=2, groups=3), self.lines, padding=1, groups=3)
        line = F.avg_pool2d(line.abs().amax(1, True), 5, 1, 2)
        sharp = large + F.interpolate(lost * (1.6 - line / LINE).clip(0, 1), scale_factor=times, mode="bilinear",
                                      align_corners=False)
        return sharp[:count]

    def laid(self, drawn, at, own, seen):
        """The parts of the large pictures `at` with the drawing in them, n x height x width x 3, uint8.

        `drawn` is Ditto's square on the card, `own` those parts as they are. `seen(places)` says how much of the drawing is
        seen, by where in the square each pixel lies.
        """
        import numpy as np
        import torch
        from torch.nn import functional as F
        left, top, width, height = self.box
        with torch.no_grad():
            places = torch.einsum("hwc,bkc->bhwk", self.pixels, self.back[torch.as_tensor(np.asarray(at)).cuda()])
            corner, size = (torch.tensor(pair, device="cuda") for pair in ((left, top), (width, height)))
            sharp = F.grid_sample(self.sharpened(drawn), (places - corner + 0.5) * 2 / size - 1, align_corners=False,
                                  padding_mode="border")
            own = torch.from_numpy(own).cuda().permute(0, 3, 1, 2).float()
            much = seen(places)
            whole = (sharp * much + own * (1 - much)).clip(0, 255).round().byte()
            return whole.permute(0, 2, 3, 1).contiguous().cpu().numpy()


class Mouth(Part):
    def __init__(self, to_picture, side):
        import numpy as np
        import torch
        turn = np.linspace(0, 2 * np.pi, 73)
        rim = np.stack([MIDDLE[0] + REACH[0] * np.cos(turn), MIDDLE[1] + REACH[1] * np.sin(turn), np.ones(73)])
        super().__init__(enlarger(MOUTH), PART, to_picture, side, [rim] * len(to_picture))
        self.oval = torch.from_numpy(oval())[None, None].cuda()

    def lay(self, drawn, at, own, share):
        """`share` is how much of the mouth is seen in each picture."""
        import torch
        from torch.nn import functional as F

        def seen(places):
            there = F.grid_sample(self.oval.expand(len(at), -1, -1, -1), places / (SQUARE - 1) * 2 - 1,
                                  align_corners=True).clip(0, 1)
            return there * torch.tensor(share, device="cuda", dtype=torch.float32).view(-1, 1, 1, 1)

        return self.laid(drawn, at, own, seen)


class Brows(Part):
    def __init__(self, network, to_picture, side, points):
        """`points`: n x 21 x 3, the face's own in each picture of the clip."""
        import numpy as np
        places = eyes(points)
        middle, way = places.mean(1), places[:, 1] - places[:, 0]
        lift = way[:, ::-1] * (1, -1) / np.linalg.norm(way, axis=1, keepdims=True)
        rims = np.stack([middle + beside * BESIDE[1] * way + above * lift
                         for beside in (-1, 1) for above in (ABOVE[0][0], ABOVE[1][1])], 2)
        middle = (rims.min((0, 2)) + rims.max((0, 2))) / 2
        corner = (int(np.clip(round(at - length / 2), 0, SQUARE - length)) for at, length in zip(middle, FOREHEAD))
        super().__init__(network, (*corner, *FOREHEAD), to_picture, side, np.concatenate([rims, np.ones_like(rims[:, :1])], 1))

    def lay(self, drawn, at, own, upon):
        """`upon(places)`: how much of the brows is laid on, as in `Painter.draw`."""
        import torch
        left, top, width, height = self.box

        def seen(places):
            across, down = places.unbind(-1)
            edge = torch.stack([across - left, left + width - across, down - top, top + height - down]).amin(0) / RIM
            return upon(places) * edge.clip(0, 1)[:, None]

        return self.laid(drawn, at, own, seen)
