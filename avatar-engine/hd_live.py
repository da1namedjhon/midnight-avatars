"""Speaking with the sharp version of a face, only while someone wants it and this computer keeps up.

The face is always ready to speak in small pictures. The large ones are loaded beside it when they
are asked for, and let go when they no longer are. Whatever goes wrong with them, the face speaks on
in small ones.
"""
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import faces  # noqa: E402
import hd  # noqa: E402
from engines import BATCH  # noqa: E402
from sharp import Brows, Mouth  # noqa: E402
from upload import Refused  # noqa: E402

# What has to be free on the card to begin. It takes about 0.4 GB, and the rest is for the other programs.
ROOM_GB = 1.5
# With less than this left while it is drawn in, it is given up, or another program may fail.
LEFT_GB = 0.5
# How far drawing or sending may fall behind the sound before the pictures become small again, and how much of what
# they are ahead of it counts against that.
BEHIND_S, AHEAD_S = 0.3, 0.5
# How long they then stay small: at first, and at most. Each time it was too slow again soon, it is twice as long.
REST_S, MOST_REST_S = 60, 600
SLOW = "This PC is too busy for the sharp picture right now."
FULL = "There is too little free memory for the sharp picture right now."


class Pace:
    """How far something that makes pictures is behind the sound they belong to; below 0 it is ahead of it."""

    def __init__(self, fps):
        self.fps, self.behind = fps, 0.0

    def slow(self, pictures, seconds, begins):
        """Count so many pictures, drawn or left out, that took so long, the first of a sentence if it `begins`. True when it is
        too far behind."""
        # A sentence may begin at any time, so nobody is ahead of it.
        before = max(0.0, self.behind) if begins else self.behind
        self.behind = max(-AHEAD_S, before + seconds - pictures / self.fps)
        return self.behind > BEHIND_S


class Large:
    """The sharp version of a face in the moods it has, ready to be drawn in."""

    def __init__(self, folders, to_picture, side, points):
        """`folders`: that of each mood by its name. `to_picture` and `side`: of the small pictures, the same for all.
        `points`: the 21 of the face in each picture of the neutral clip."""
        if any(hd.about(folder) is None for folder in folders.values()):
            raise Refused("This face has no sharp version yet.")

        def opened(folder):
            return hd.Pictures(os.path.join(folder, hd.FOLDER, faces.FILE))

        with ThreadPoolExecutor(faces.READERS) as pool:
            self.pictures = dict(zip(folders, pool.map(opened, folders.values())))
        for mood, pictures in self.pictures.items():
            if len(pictures) != len(to_picture):
                raise RuntimeError(f"the sharp version of {mood} has another number of pictures than its clip")
        self.mouth = Mouth(to_picture, side)
        self.brows = Brows(self.mouth.network, to_picture, side, points)
        self.unpacking = ThreadPoolExecutor(BATCH)

    def warm(self):
        """Draw a few that nobody sees, because the first ones are slow."""
        import torch
        at, whole = [0] * BATCH, [1.0] * BATCH
        for _ in range(2):
            self.lay(self.fetch(at, [(next(iter(self.pictures)), whole)]),
                     torch.zeros(BATCH, 3, faces.SQUARE, faces.SQUARE, device="cuda"), at, whole,
                     lambda places: torch.ones_like(places[:, None, :, :, 0]))

    def fetch(self, at, moods):
        """Begin to unpack the pictures `at`. `moods`: each mood that is in them, with its share in every one."""
        def one(place, here):
            import cv2
            seen = [(self.pictures[mood][at[place]], share) for mood, share in here if share > 0]
            whole, much = seen[0]
            for other, share in seen[1:]:
                whole, much = cv2.addWeighted(whole, much, other, share, 0), 1
            return whole

        return [self.unpacking.submit(one, place, [(mood, float(shares[place])) for mood, shares in moods])
                for place in range(len(at))]

    def lay(self, fetched, drawn, at, share, upon=None):
        """The pictures `at` with the drawn mouth in them, each 1920 x 1920 x 3. `fetched` is what `fetch` began.

        `upon` says where the drawn brows are laid on as well, as in `Painter.draw`; without it none are.
        """
        whole = [one.result() for one in fetched]
        if upon is not None:
            self.into(whole, self.brows, drawn, at, upon)
        self.into(whole, self.mouth, drawn, at, share)
        return whole

    @staticmethod
    def into(whole, part, drawn, at, *how):
        """Lay one part of the drawing into these pictures, where it has its place."""
        import numpy as np
        places = [part.part(one) for one in at]
        done = part.lay(drawn, at, np.stack([picture[place] for picture, place in zip(whole, places)]), *how)
        for picture, place, new in zip(whole, places, done):
            picture[place] = new


class Sharpness:
    """Whether the face speaks in large pictures. A thread of its own loads them and lets go of them.

    `tell(state, why, message)` is called with every change: `loading`, `ready`, or `off` for the reason
    `''` (not asked for), `none`, `slow`, `memory` or `failed`.
    """

    def __init__(self, folders, to_picture, side, points, fps, tell):
        self.about, self.fps, self.tell = (folders, to_picture, side, points), fps, tell
        self.changed = threading.Condition()
        self.asked = self.wanted = self.over = False
        # What is drawn in now, and what is loaded: it stays loaded while it rests for being too slow.
        self.now = self.loaded = None
        self.trouble = None          # (why, message) of what went wrong with the large pictures since
        self.rest = REST_S
        self.paces = ()
        self.lately = [0.0, 0.0]     # how long the last ones took to draw, and to send
        threading.Thread(target=self.run, daemon=True).start()

    def want(self, wanted):
        """Each time it is asked for, it is answered, also when nothing changes."""
        with self.changed:
            self.wanted, self.asked = wanted, True
            self.changed.notify()

    def end(self):
        """The face is let go of, and these with it. Nobody is told."""
        with self.changed:
            self.over, self.asked, self.wanted = True, True, False
            self.changed.notify()

    def give_up(self, large, why, message):
        """Go on in small pictures, unless these large ones are given up already. Called by whoever draws or sends."""
        with self.changed:
            if self.now is large:
                self.now, self.trouble = None, (why, message)
                self.changed.notify()

    def broke(self, large, error):
        """Drawing in these large pictures failed."""
        import torch
        print(f"large pictures given up: {type(error).__name__}: {error}", flush=True)
        if isinstance(error, (MemoryError, torch.cuda.OutOfMemoryError)):
            self.give_up(large, "memory", FULL)
        else:
            self.give_up(large, "failed", "The sharp picture does not work.")

    def too_slow(self, large, reason):
        """This computer does not keep up with these large pictures. `reason` is for the log."""
        print(f"large pictures given up: {reason}", flush=True)
        self.give_up(large, "slow", SLOW)

    def look_ahead(self, in_time):
        """Before the next ones are drawn, in a sentence that is being heard: `in_time(seconds)` says whether they are if they take so
        long. If not when they take as long as the last ones, the small ones have to do."""
        large, seconds = self.now, sum(self.lately)
        if large and not in_time(seconds):
            self.too_slow(large, f"the last ones took {seconds * 1000:.0f} ms, and the next would be late")

    def took(self, large, sending, pictures, seconds, begins, alone=None):
        """Drawing, or sending, large pictures took so long. They stand for so many of the clip: as many as they are, or twice as many
        where every second one is left out. `begins`: they are the first of a sentence. `alone`: how long it took without listening to
        the sound before, where that is known."""
        import torch
        with self.changed:
            self.lately[sending] = seconds if alone is None else alone
            slow = self.now is large and self.paces[sending].slow(pictures, seconds, begins)
        if slow:
            self.too_slow(large, f"{'sending' if sending else 'drawing'} is too slow, the last took {seconds * 1000:.0f} ms for "
                                 f"{pictures * 1000 // self.fps} ms of sound")
        elif not sending and torch.cuda.mem_get_info()[0] < LEFT_GB * (1 << 30):
            self.give_up(large, "memory", FULL)

    def run(self):
        while True:
            with self.changed:
                self.changed.wait_for(lambda: self.asked or self.trouble)
                self.asked = False
                wanted = self.wanted
            if not wanted:
                # Looking for what to let go of holds up everybody, so not without a reason.
                if self.loaded is not None or not self.over:
                    self.let_go()
                if self.over:
                    return
                # Nothing can be wrong with them any more, now that they are gone.
                self.trouble, self.rest = None, REST_S
                self.tell("off", "", "")
                continue
            if self.now is None and self.trouble is None:
                self.begin()
            elif self.now is not None:
                self.tell("ready", "", "")
            if self.trouble is not None:
                self.pause()

    def begin(self):
        """Load what is not loaded, and draw in it from now on."""
        import torch
        try:
            if self.loaded is None:
                self.tell("loading", "", "")
                if torch.cuda.mem_get_info()[0] < ROOM_GB * (1 << 30):
                    raise MemoryError
                large = Large(*self.about)
                large.warm()
                self.loaded = large
        except Refused as refused:
            self.trouble = "none", str(refused)
        except (MemoryError, torch.cuda.OutOfMemoryError):
            self.trouble = "memory", FULL
        except Exception as error:  # noqa: BLE001 - the face goes on without it
            print(f"no large pictures: {type(error).__name__}: {error}", flush=True)
            self.trouble = "failed", "The sharp picture could not be loaded."
        if self.trouble is not None:
            return
        with self.changed:
            if not self.wanted:
                return
            self.paces = Pace(self.fps), Pace(self.fps)
            self.now, self.since = self.loaded, time.monotonic()
        self.tell("ready", "", "")

    def pause(self):
        """Say what is wrong, and try again after a rest when that can help. Ends when nobody wants them any more."""
        why, message = self.trouble
        if why != "slow":
            self.let_go()
        elif time.monotonic() - self.since > self.rest:
            self.rest = REST_S
        self.tell("off", why, message)
        again = time.monotonic() + self.rest if why in ("slow", "memory") else None
        while True:
            with self.changed:
                self.changed.wait_for(lambda: self.asked, None if again is None else max(0, again - time.monotonic()))
                asked, self.asked = self.asked, False
                if not self.wanted:
                    # For `run`, which lets go of them.
                    self.asked, self.trouble = True, None
                    return
            if not asked:
                break
            self.tell("off", why, message)
        self.rest = min(2 * self.rest, MOST_REST_S)
        with self.changed:
            self.trouble, self.asked = None, True

    def let_go(self):
        import gc
        import torch
        with self.changed:
            self.now = self.loaded = None
        # A batch that is drawn in them at this moment still has them for a few hundredths of a second.
        time.sleep(0.3)
        gc.collect()
        torch.cuda.empty_cache()
