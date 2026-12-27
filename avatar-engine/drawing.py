"""The movement of a mouth onto the pictures of a prepared face.

Ditto draws the square around the head anew. Of that, a soft oval over mouth and chin is laid over the
clip's own picture, and while the brows move, the place where they do. That is found out once for each
face and mood (`Painter.find_brows`), because what is drawn is a little softer than what was filmed, which
would be seen in a fringe. Its lines are made clearer there as well (`crisper`). Eyes, hair and background
stay exactly as they were filmed.

The face may have moods beside the neutral one, each a clip of its own with the same pose in every
picture. A picture on the way from one mood to another is made of both, or of three when they are not
at their full strength: what it is drawn from, where the mouth is, and the clip's own pixels.

What draws (`Brush`) is the same for every face and is loaded once. Two faces that talk in turn are two `Painter`s
with one of it.

With the sharp version of the face (`hd_live.py`) the same drawing is laid over its large pictures.
"""
import contextlib
import os
import sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from engines import BATCH, Engine, path  # noqa: E402
from faces import NEUTRAL, SQUARE, cut_square, shrunk  # noqa: E402
from networks import POINTS, network, use  # noqa: E402
from upper import BROWS, FURTHEST, soft  # noqa: E402

# The points of the 21 that move with speech. This and the smoothing are Ditto's own for a clip.
LIPS = (6, 12, 14, 17, 19, 20)
SMOOTH = 13
# The oval in Ditto's square: its middle, how far it reaches to each side, and how wide its edge fades.
MIDDLE, REACH, EDGE = (240, 380), (114, 102), 36
# The points in the middle of the eyes, two for each, which lie well on drawn faces too.
EYES = ((11, 13), (15, 16))
# Where brows can be, in pixels of Ditto's square above the line through both eyes: from the lids, which are left as they
# were filmed, up into the forehead, fading in and out between each two.
ABOVE = (16, 30), (95, 135)
# The same to both sides from the middle between the eyes, in shares of how far those are apart, which is less on a head
# that is turned.
BESIDE = 1.1, 1.5
# How different two pictures of a place are, against how much there is to see at all: up to the first there is no brow that
# moves, and over the second there is. What is as even as FLAT does not count.
STILL, MOVED, FLAT = 0.2, 0.6, 150
# Pixels of Ditto's square that are looked at as one for that, and in which it is kept.
CELL = 4
# How much clearer the lines of drawn brows are made. From 1.5 on they get bright edges.
CRISP = 1.0
# The volume in which Ditto moves a face: depth, height, width. A face has this many features in it.
VOLUME = (16, 64, 64)
FEATURES = 32


def smoothed(values):
    import numpy as np
    half = SMOOTH // 2
    return np.stack([values[max(0, at - half):at + half + 1].mean(0) for at in range(len(values))])


def oval():
    import numpy as np
    y, x = np.mgrid[0:SQUARE, 0:SQUARE].astype(np.float32)
    away = np.sqrt(((x - MIDDLE[0]) / REACH[0]) ** 2 + ((y - MIDDLE[1]) / REACH[1]) ** 2)
    share = ((1 - away) * REACH[1] / EDGE).clip(0, 1)
    return (share * share * (3 - 2 * share)).astype(np.float32)


def eyes(points):
    """Where both eyes are in Ditto's square, in pixels: n x 2 x 2. `points` are the 21 of each picture."""
    import numpy as np
    return (points[:, np.array(EYES), :2].mean(2) + 1) * SQUARE / 2


def forehead(points):
    """How much of each cell of a picture's square may be brows, 0 to 1. The eyes among its 21 `points` say where that is, and how
    it leans."""
    import numpy as np
    import torch
    (left, right), (down, across) = eyes(points[None])[0], np.mgrid[0:SQUARE:CELL, 0:SQUARE:CELL] + (CELL - 1) / 2
    apart = np.linalg.norm(right - left)
    along, low = (right - left) / apart
    x, y = across - (left[0] + right[0]) / 2, down - (left[1] + right[1]) / 2
    above, beside = x * low - y * along, np.abs(x * along + y * low) / apart
    (begins, whole), (fades, over), (wide, widest) = *ABOVE, BESIDE
    return torch.from_numpy(np.float32(soft((above - begins) / (whole - begins)) * soft((over - above) / (over - fades))
                                       * soft((widest - beside) / (widest - wide))))


def blurred(pictures, reach, wide):
    """Each pixel as an average of those up to `reach` away, which count the more the nearer they are."""
    import torch
    import torch.nn.functional as F
    near = torch.exp(-torch.arange(-reach, reach + 1, device=pictures.device).float() ** 2 / wide)
    near, channels = near[:, None] * near[None] / near.sum() ** 2, pictures.shape[1]
    return F.conv2d(F.pad(pictures, (reach,) * 4, mode="replicate"), near.expand(channels, 1, -1, -1), groups=channels)


def crisper(drawn):
    """Drawn pictures, n x 3 x h x w and 0 to 1, with their lines about as clear as those of the clip."""
    return (drawn + CRISP * (drawn - blurred(drawn, 3, 2))).clip(0, 1)


def moving(one, other):
    """Where two drawings of a face, each 3 x 512 x 512 and 0 to 1, show something else: 0 to 1 for each cell."""
    import torch
    import torch.nn.functional as F
    small = [F.avg_pool2d(drawn[None].clip(0, 1) * 255, CELL) for drawn in (one, other)]

    def around(values):
        return blurred(values, 6, 15)

    there = sum(around(((picture - around(picture)) ** 2).mean(1, True)) for picture in small)
    moved = around(((small[0] - small[1]) ** 2).mean(1, True)) / (there + FLAT)
    moved = torch.from_numpy(soft((moved.numpy() - STILL) / (MOVED - STILL)))
    # A little further than that, and without an edge.
    return around(F.max_pool2d(moved, 5, 1, 2))[0, 0]


def carried(places, points, first, mask):
    """What `mask` is at these places in the squares of some pictures, n x h x w x 2 in pixels.

    It was made for the first picture of the clip, where the head stood as in `first`, and goes along with the eyes to where
    it stands in `points`. The mask is n x 1 x some, one number for each cell.
    """
    import numpy as np
    import torch
    import torch.nn.functional as F
    now, then = eyes(points), eyes(first)
    turn = [(one[:, 1] - one[:, 0]) @ (1, 1j) for one in (now, then)]
    turn = turn[1] / turn[0]
    # A turn and a change of size, as one matrix for each picture, and where it goes.
    back = np.stack([turn.real, turn.imag, -turn.imag, turn.real], 1).reshape(-1, 2, 2)
    middle = then.mean(1) - np.einsum("nk,nkc->nc", now.mean(1), back)
    back, middle = (torch.from_numpy(one.astype(np.float32)).cuda() for one in (back, middle))
    there = torch.einsum("nhwk,nkc->nhwc", places, back) + middle[:, None, None]
    return F.grid_sample(mask, (there + 0.5) * 2 / SQUARE - 1, align_corners=False)


class Look:
    """The face in one mood. Its pictures stay in normal memory; what is due goes up to the card.

    What the drawn face is made from, its features, is 4 MB a picture, three times the picture itself.
    A face without moods has them in memory as well. With moods they are calculated when they are due,
    from small squares of 0.2 MB: that takes 4 ms longer for five pictures, of the 60 ms that drawing
    the five takes, and four moods need no more memory than one has with its features.
    """

    def __init__(self, face, threads=8):
        import numpy as np
        import torch
        count = len(face.pictures)
        squares = np.empty((count, 3, SQUARE // 2, SQUARE // 2), np.uint8)

        def cut(at):
            squares[at] = shrunk(cut_square(face.pictures[at], face.to_picture[at])).transpose(2, 0, 1)

        with ThreadPoolExecutor(threads) as pool:
            list(pool.map(cut, range(count)))
        self.pictures, self.squares = torch.from_numpy(face.pictures), torch.from_numpy(squares)
        self.features = None
        self.values = {name: smoothed(value) for name, value in face.values.items()}
        # The 21 points when nothing is said.
        self.still = self.points(slice(None), self.values["exp"])
        # Where the brows move, in the square of the first picture. Set by `Painter.find_brows`.
        self.brows = None

    def points(self, at, expression):
        """The 21 points in space for some pictures' pose and this expression."""
        import numpy as np
        from core.atomic_components.motion_stitch import transform_keypoint
        chosen = {name: value[at] for name, value in self.values.items()}
        return transform_keypoint({**chosen, "exp": expression}).astype(np.float32)


class Brush:
    """What faces are drawn with: Ditto's networks. Nothing in it belongs to one face."""

    def __init__(self, home):
        import numpy as np
        import torch
        use(home)
        from core.models.modules.util import kp2gaussian, make_coordinate_grid
        self.kp2gaussian = kp2gaussian
        self.field, self.render = Engine(path(home, "field")), Engine(path(home, "render"))
        dense = network(home, "WarpingNetwork", "warp_network.pth").dense_motion_network
        self.compress, self.norm = dense.compress.cuda(), dense.norm.cuda()
        self.places = make_coordinate_grid(VOLUME, ref=torch.zeros(1, device="cuda")).view(1, 1, *VOLUME, 3)
        self.extractor = network(home, "AppearanceFeatureExtractor", "appearance_extractor.pth").cuda()
        self.lips = np.zeros((POINTS, 3), np.float32)
        self.lips[list(LIPS)] = 1
        self.lips = self.lips.reshape(1, -1)
        self.stitch = network(home, "StitchingNetwork", "stitch_network.pth")
        self.oval = torch.from_numpy(oval())[None, None].cuda()

    def square(self, features, before, after):
        """Ditto's warping network and decoder: n x 3 x 512 x 512, 0 to 1. The engines always draw BATCH."""
        import torch
        import torch.nn.functional as F
        count, (depth, height, width) = len(before), VOLUME
        if count < BATCH:
            features, before, after = (torch.cat([x, x[-1:].expand(BATCH - count, *x.shape[1:])])
                                       for x in (features, before, after))
        motions = POINTS + 1
        # Each point moves the volume its own way; the first way is not at all.
        ways = self.places - after.view(BATCH, POINTS, 1, 1, 1, 3) + before.view(BATCH, POINTS, 1, 1, 1, 3)
        ways = torch.cat([self.places.expand(BATCH, -1, -1, -1, -1, -1), ways], 1)
        few = F.relu(self.norm(self.compress(features)))
        channels = few.shape[1]
        moved = F.grid_sample(
            few[:, None].expand(-1, motions, -1, -1, -1, -1).reshape(BATCH * motions, channels, *VOLUME),
            ways.view(BATCH * motions, *VOLUME, 3), align_corners=False).view(BATCH, motions, channels, *VOLUME)
        heat = (self.kp2gaussian(after, spatial_size=VOLUME, kp_variance=0.01)
                - self.kp2gaussian(before, spatial_size=VOLUME, kp_variance=0.01))
        heat = torch.cat([torch.zeros_like(heat[:, :1]), heat], 1)[:, :, None]
        mask, occlusion = self.field(x=torch.cat([heat, moved], 2).view(BATCH, motions * (channels + 1), *VOLUME))
        way = (ways * mask.float()[..., None]).sum(1)
        volume = F.grid_sample(features, way, align_corners=False).view(BATCH, -1, height, width)
        return self.render(volume=volume, occlusion=occlusion)[0][:count].float()


class Painter:
    """Draws one face, in the moods it has. `faces` are those by name, all of the same size and length.

    One that is made while another face speaks gets a `turn` for each time it uses the card, and fewer `threads`.
    """

    def __init__(self, brush, faces, person_size, threads=8, turn=contextlib.nullcontext):
        import numpy as np
        import torch
        self.brush = brush
        neutral = faces[NEUTRAL]
        self.count, self.side = neutral.pictures.shape[:2]
        self.looks = {mood: Look(face, threads) for mood, face in faces.items()}
        if len(faces) == 1:
            self.keep_features(self.looks[NEUTRAL], turn)
        # How much larger the reference person's movement is than this face's.
        self.size = person_size / float(self.looks[NEUTRAL].values["scale"][0, 0])

        back = np.linalg.inv(neutral.to_picture)[:, :2].astype(np.float32)
        y, x = np.mgrid[0:self.side, 0:self.side]
        pixels = np.stack([x, y, np.ones_like(x)], -1).astype(np.float32)
        # Where in Ditto's square each pixel of the picture lies.
        with turn():
            self.back = torch.from_numpy(back).cuda()
            self.pixels = torch.from_numpy(pixels).cuda()

    def find_brows(self, turn=contextlib.nullcontext):
        """See where the brows of this face go, in each mood: it is drawn with them at their limits, and what differs is that.

        Both drawings are as soft, so nothing else does. It takes a batch for each mood.
        """
        import numpy as np
        import torch
        up, apart = ((0, 1, 0), (0, -1, 0)), ((1, 0, 0), (-1, 0, 0))
        limits = np.float32([up, np.negative(up), apart, np.negative(apart)]) * FURTHEST
        at = [0] * len(limits)
        for look in self.looks.values():
            with turn(), torch.no_grad():
                before, after = self.move(at, np.zeros((len(at), 63), np.float32), [1.0] * len(at), lambda part: part(look), limits)
                drawn = self.brush.square(self.features(look, at), torch.from_numpy(before).cuda(),
                                          torch.from_numpy(after).cuda()).cpu()
            moved = torch.maximum(moving(drawn[0], drawn[1]), moving(drawn[2], drawn[3])) * forehead(look.still[0])
            with turn():
                look.brows = moved[None, None].cuda()

    def move(self, at, movement, share, mixed, lifts=None):
        """Where the points are before and after a movement of the mouth (n x 63) on the pictures `at`, and one of the brows."""
        import numpy as np
        import torch
        moved = self.brush.lips * self.size * movement
        if lifts is not None:
            moved.reshape(-1, POINTS, 3)[:, BROWS, :] = self.size * lifts
        before = mixed(lambda look: look.still[at])
        after = mixed(lambda look: look.points(at, look.values["exp"][at] + moved))
        with torch.no_grad():
            after = self.brush.stitch(torch.from_numpy(before), torch.from_numpy(after)).numpy()
        return before, before + np.asarray(share, np.float32)[:, None, None] * (after - before)

    def features(self, look, at):
        """What the drawn face is made from, for the pictures `at`."""
        import torch
        if look.features is not None:
            return look.features[at].cuda().float()
        with torch.no_grad(), torch.autocast("cuda", torch.float16):
            return self.brush.extractor(look.squares[at].cuda().float() / 255).float()

    def keep_features(self, look, turn):
        """Calculates the features of every picture now. The small squares are not needed after that."""
        import torch
        features = torch.empty((self.count, FEATURES, *VOLUME), dtype=torch.float16)
        for some in torch.arange(self.count).split(BATCH):
            with turn():
                features[some] = self.features(look, some).half().cpu()
        look.features, look.squares = features, None

    def draw(self, at, movement, share, looks, brows=None, large=None):
        """Pictures `at` of the face with this movement of the mouth, n x side x side x 3, or as those of `large`.

        `share` says for each how much of the drawing is seen, from 0, the untouched picture, to 1.
        `looks` are the moods they are in, each with its share in every picture (float32), which come to 1 together.
        `brows` is how far those are moved, n x 2 x 3, and how much of them is laid on, n; without it they stay as they were
        filmed.
        At most BATCH pictures at once.
        """
        import numpy as np
        import torch
        import torch.nn.functional as F
        looks = [(self.looks[mood], much, mood) for mood, much in looks]
        # Unpacked while the mouth is drawn.
        fetched = large and large.fetch(at, [(mood, much) for _, much, mood in looks])

        def mixed(part):
            """What `part` takes from a mood, from all of them in their shares."""
            if len(looks) == 1:
                return part(looks[0][0])
            whole = 0
            for look, much, _ in looks:
                own = part(look)
                much = much.reshape(-1, *[1] * (own.ndim - 1))
                whole = whole + own * (much if isinstance(own, np.ndarray) else torch.from_numpy(much).cuda())
            return whole

        lifts, laid = brows or (None, None)
        if lifts is not None and laid.max() == 0:
            lifts = laid = None
        before, after = self.move(at, movement, share, mixed, lifts)

        def upon(places):
            """How much of the brows is laid on at these places in the square, n x h x w x 2 in pixels."""
            mask = mixed(lambda look: look.brows.expand(len(before), -1, -1, -1))
            much = carried(places, before, mixed(lambda look: look.still[[0] * len(before)]), mask)
            return much * torch.from_numpy(laid).cuda().view(-1, 1, 1, 1)

        with torch.no_grad():
            shown, count, at = at, len(at), torch.as_tensor(np.asarray(at))
            drawn = self.brush.square(mixed(lambda look: self.features(look, at)), torch.from_numpy(before).cuda(),
                                      torch.from_numpy(after).cuda())
            if laid is not None:
                # Only above the oval of the mouth, which stays as it is without brows.
                end = MIDDLE[1] - REACH[1]
                drawn = torch.cat([crisper(drawn[:, :, :end]), drawn[:, :, end:]], 2)
            if large is not None:
                return large.lay(fetched, drawn, shown, share, None if laid is None else upon)
            places = torch.einsum("hwc,bkc->bhwk", self.pixels, self.back[at.cuda()]) / (SQUARE - 1) * 2 - 1
            drawn = F.grid_sample(drawn.clip(0, 1) * 255, places, align_corners=True)
            seen = F.grid_sample(self.brush.oval.expand(count, -1, -1, -1), places, align_corners=True).clip(0, 1)
            seen = seen * torch.tensor(share, device="cuda", dtype=torch.float32).view(-1, 1, 1, 1)
            own = mixed(lambda look: look.pictures[at].cuda().permute(0, 3, 1, 2).float())
            if laid is not None:
                seen = torch.maximum(seen, upon((places + 1) / 2 * (SQUARE - 1)))
            whole = (drawn * seen + own * (1 - seen)).clip(0, 255).byte()
            return whole.permute(0, 2, 3, 1).contiguous().cpu().numpy()
