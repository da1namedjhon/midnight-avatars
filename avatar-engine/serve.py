"""The talking face service: sentences of speech in, numbered pictures of the face out.

It runs Ditto's networks for one or two prepared faces, and speaks the records of `wire.py` on stdin
and stdout. There is no port. It ends when stdin ends, whatever it is doing, so it cannot
outlive the process that started it.

Silence is not drawn here: the page plays the prepared clip, or the still picture, by itself, and
says with `base` which picture of it a sentence begins on. A clip counts forwards and backwards.

A face made from a clip may have moods, which are the same clip with another expression. The page
shows one of them in silence, says with `from` which, and with `mood` how the sentence is spoken.
A mood need not stay as strong as it came: with `ease` it is there in full at first, and then falls back.

With the voice the brows move too, and the head would (`upper.py`). The brows are drawn, but only in whole pictures; the head
is not turned here. Both are told with every picture, light ones too, and it is for the page to do something with them.

A face with a sharp version (`hd.py`) draws in 1920 x 1920 pixels while that is asked for, and as long
as it keeps up. Until then, after it, and whenever something is wrong with it, the pictures are small.
Both sizes can be in one sentence, and `base` counts the same pictures in both.

For a page on a slow line a sentence can be spoken `light` (`light.py`): then only the mouth is sent, small, and
only of every second picture. That is asked for with each sentence, and every other one is what it always was.

A computer that does not keep up with all pictures is given fewer (`Sparing`): every second, third or fourth of a sentence, whole ones
with their moods and brows, and the last one always. How well it keeps up is seen from the pictures themselves. With "pictures" a
sentence can ask for all of them, whatever comes of it, or for every second at most.

Lips in time come before large pictures. With "fewer", and on a computer that does not keep up with all of the small ones, none is begun in
large that would come later than the sound it belongs to: from there on they are small.

What can no longer be shown is not drawn. "heard" says where in a sentence the sound is. From then on the pictures are left out whose
moment would be over before they are there, so the mouth joins a sentence that is heard already as soon as it can, and nobody waits
for one that is over. Without that word all of them are drawn, one sentence after the other.

Two faces. The process starts with one, `--face`, and is `ready` with that. "faces" then says which are to be up, and may
do so again at any time. A face in it that is not up is loaded while the others go on, one that is no longer in it is let
go of with all its sentences, and one that is up stays as it is, whatever its place. The networks are shared (`Tools`), and
so is the one queue: the sentences of both are drawn in the order they came, and "speak" says whose each is. A face has its
own pictures, moods, size and mouth, and its own place in its clip where its next sentence goes on.
Loading reads beside, with few threads, and uses the card in short pieces, never more than one of them between two batches
of a sentence (`card.py`). What goes wrong with it is told of that face alone. With two there are no large pictures: those
there are, are let go of when "faces" names a second.
Whoever knows of one face only sends no "faces" and names no face with a sentence, and everything is as it was with one.

In:
  {"type":"speak","job":n,"face":id?,"base":n?,"mood":m?,"from":m?,"fromLevel":x?,"ease":x?,"light":b?,
   "pictures":p?}
                                      body: a WAV. `base` is the picture of the clip to
                                      begin on; without it the clip goes on from the last job.
                                      The first pictures lead over from the mood `from` to `mood`,
                                      which lasts to the end of the sentence. A mood that is not
                                      said, or that this face does not have, is the neutral one.
                                      `fromLevel` is how strong `from` is on the first picture, 0 to 1. `ease`, 0 to 1:
                                      1.8 s after the beginning `mood` falls softly, within 1.5 s, from its full strength to
                                      this, and stays there. What there is less of a mood, there is more of the neutral
                                      one. Without the two, both are 1.
                                      `pictures`: "all", or "fewer" for every second at most, large ones too.
                                      Without it as many are drawn as this computer keeps up with. Of a light sentence it says
                                      nothing.
                                      `face` is one of those in "faces"; without it, the first of them.
  {"type":"heard","job":n,"at":x?}    x seconds of the sentence have been heard by now; below 0 it begins in so many. Without `at`
                                      nothing of it is wanted any more. Its "done" comes all the same.
  {"type":"cancel"}                   drops every job, of both faces; nothing of them is sent after "cancelled".
  {"type":"hd","on":b}                whether large pictures are wanted. Answered each time with "hd".
  {"type":"faces","asked":n,"faces":[{"id":id,"baked":folder},...]}
                                      only these are to be up, one or two. `asked` is a new number each time.
                                      `baked` is a folder as for --face, by which a face that is up is known.
Out:
  {"type":"hello","pid":n}            at once, before anything is loaded
  {"type":"ready","width","height","fps","frames","loadMs","vramMb","every"?,"perSecond"?}
                                      every: only every so-manyth picture is drawn, because this computer manages no more
                                      than about `perSecond` of them. Both are there only where it is not every one.
  {"type":"frame","job","n","base","side","brow","pose","level"}
                                      body: a JPEG of side x side. Due n / fps after the sentence begins.
                                      Of a light sentence it has "at":[left, top, width, height] too, where
                                      in a picture of side x side the body belongs: a WebP, with fewer pixels.
                                      brow: how far the brows are up against how they were filmed, -1 to 1, which is as far
                                      as they ever go; most of a sentence is within 0.3. In a whole picture they are drawn so
                                      already, in a light one they are not. Not there with --brows off.
                                      pose: [pitch, yaw, roll], how the voice would turn the head against the clip, in
                                      degrees, up to about 7 and seldom more. It is drawn nowhere. For who looks at the
                                      picture, above 0 is down, to the right, and leaning to the right.
                                      Both are 0 in the first picture of a sentence and in its last.
                                      level: how much of its mood is in it, 0 to 1. That of the last picture is what the next
                                      sentence can begin with as `fromLevel`.
  {"type":"face","asked","id","state","message"?,"loadMs"?}
                                      the answer to "faces", for each of them: at once when it is up, otherwise when
                                      that is decided. state: ready, or failed with a message for the user. `asked`
                                      is that of the last "faces", so an answer with another number is out of date.
                                      One that failed is tried again with the next "faces" that has it.
                                      Where not every picture is drawn, the numbers have gaps.
  {"type":"done","job","frames","firstMs","ms","every"?,"perSecond"?}
                                      frames: how many the sentence has, drawn or not; firstMs: 0 when none was. The last two as in
                                      "ready", when that is another one than was said last.
  {"type":"cancelled"}
  {"type":"hd","state","why","message"}
                                      state: loading, ready or off. why: "" (not wanted), none (there is no
                                      sharp version), slow, memory, failed, double (there are two faces). After slow
                                      and memory it tries again by itself. message: words for the user.
  {"type":"error","job"?,"message"}   without a job, the process ends after it: with 47 when it
                                      has no engines, so that nobody tries again
"""
import argparse
import collections
import contextlib
import functools
import io
import math
import os
import sys
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from card import Full, Turns, hold_card, limit_pytorch, need_room, need_room_beside  # noqa: E402
from hd_live import Pace, Sharpness  # noqa: E402
from light import EVERY, Mouths  # noqa: E402
from sharp import NO_WEIGHTS, missing_weights  # noqa: E402
from wire import follow, write_record  # noqa: E402

FPS = 25
SAMPLE_RATE = 16000
# How long another service may take to let go of the graphics card.
LOCK_WAIT_S = 10
# What has to be free on the card to start.
ROOM_GB = 5
NOT_INSTALLED = 47
# Drawn batches that may wait to be sent; drawing pauses when the server does not take them.
AHEAD = 10
# As many of them one batch of large pictures counts for: it takes 55 MB.
LARGE_COUNTS = 3
# Pictures over which a sentence takes over from the clip and gives back to it.
FADE_IN, FADE_OUT = 4, 5
# Pictures over which a sentence passes from one mood into another. A smile takes longer to come and to go: one that
# is there at once looks put on. Surprise does not wait for it.
DISSOLVE, SMILE_DISSOLVE = 8, 16
SMILES = ("smile", "amused")
SURPRISE = "surprised"
# When a mood that is to ease begins to, and how long that takes, in seconds. A smile that somebody means lasts about 1.8 s.
PEAK_S, EASES_S = 1.8, 1.5
# A mood of which there is less than this in a picture is not in it.
NOTHING = 1e-4
# Threads that read a face while another one may be speaking, whose pictures need six.
BESIDE = 4
ONE_ONLY = "There is no sharp picture while two avatars are shown."
# What a sentence can ask for: every picture, or every second one at most.
ALL, FEWER = "all", "fewer"
# Of so many pictures one is drawn at the least. The page holds one for eight at most.
MOST_EVERY = 4
# So many batches have to have taken longer than their sound before fewer are drawn: one alone is a hiccup.
SLOW_BATCHES = 2
# More are drawn again after so many seconds of sound, if they would take no more than this part of the time there is.
CALM_S, EASY = 3, 0.8
# How much each batch leaves of what those before it say about the speed.
LATELY = 0.9
# How long a picture is on its way from here to the screen: through two processes, over the line, and decoded.
WAY_S = 0.1
# Threads for what the processor does between two uses of the card, which is little. Shared out over the whole processor, it waits for
# its last thread each time, and that has to wait for its turn while other programs keep the processor busy: about 200 ms for each
# batch in place of 20, on four processors with as many busy programs.
FEW_THREADS = 2


def decode_wav(raw):
    """A WAV as mono float32 at 16 kHz."""
    import numpy as np
    import soundfile
    import soxr
    samples, rate = soundfile.read(io.BytesIO(raw), dtype="float32", always_2d=True)
    mono = samples.mean(axis=1)
    if rate != SAMPLE_RATE:
        mono = soxr.resample(mono, rate, SAMPLE_RATE)
    return np.nan_to_num(np.asarray(mono, dtype=np.float32))


def lead(mood, leaving, total, strong=1.0):
    """Over how many of its `total` pictures a sentence passes from the mood `leaving` into `mood`, 0 when they are the same.

    One that is there already, but not as `strong` as it can be, rises as if it were new.
    That is how the face looks. The mouth moves with the sound from the first picture on, whatever it is between.
    """
    if mood == leaving and strong == 1:
        return 0
    # The last picture of a very short sentence is in its mood too, for that is what the page shows next.
    is_smile = SURPRISE not in (mood, leaving) and (mood in SMILES or leaving in SMILES)
    return min(SMILE_DISSOLVE if is_smile else DISSOLVE, total - 1)


def mixture(numbers, total, mood, leaving, neutral, strong=1.0, ease=1.0):
    """How much of which mood is in the pictures `numbers` of a sentence of `total`.

    `strong` is how much of `leaving` there is in the first one, and `ease` what `mood` falls back to. What is missing is
    `neutral`. Returns [(mood, its share in each)], at most three and only those there is anything of, and the share of `mood`.
    """
    import numpy as np
    from upper import soft
    numbers = np.asarray(numbers)
    turn = lead(mood, leaving, total, strong)
    arrived = np.float32([min(1.0, n / turn) if turn else 1.0 for n in numbers])
    held = np.float32(1 - (1 - ease) * soft((numbers / FPS - PEAK_S) / EASES_S))
    shares = {mood: arrived * held}
    shares[leaving] = shares.get(leaving, 0) + (1 - arrived) * np.float32(strong)
    if strong < 1 or ease < 1:
        shares[neutral] = shares.get(neutral, 0) + (1 - sum(shares.values())).clip(0)
    return [(one, share) for one, share in shares.items() if share.max() > NOTHING], shares[mood]


class Sparing:
    """Of how many pictures one is drawn, `every`, so that they do not come later than the sound they belong to.

    What counts is the clock, from the moment a batch is begun until it is sent: it can be the card that is too slow, or the
    processor, which reads and packs the pictures. A batch takes about as long whatever part of the sentence it stands for.
    """

    def __init__(self):
        self.lock = threading.Lock()
        self.every = self.told = 1
        self.pace = Pace(FPS)
        self.sent = 0.0                      # when the last batch was
        self.slow = 0                        # batches that took longer than their sound since nothing was late
        self.seconds = self.sound = 0.0      # how long it took of late, since `every` is what it is, to draw for how much sound
        self.managed = 0                     # pictures a second, when `every` changed last
        self.first = self.next = 0.0         # how long it was, of late, until the first batch of a sentence was sent, and a further one

    def took(self, began, pictures, every, begins):
        """A batch is sent that was begun then, one of `every` out of so many pictures. `begins`: it is the first of its sentence."""
        with self.lock:
            now, before = time.monotonic(), self.sent
            self.sent = now
            if begins:
                self.first = now - began
            else:
                self.next = now - began
            if begins and began > before:
                # Nothing else was to be said, so the sound waits for this one, and nothing is late.
                self.pace.behind, self.slow = 0.0, 0
                return
            seconds, sound = now - max(began, before), pictures / FPS
            is_late, is_slow = self.pace.slow(pictures, seconds, False), seconds > sound
            self.slow += is_slow
            if self.pace.behind <= 0:
                self.slow = 0
            if every < self.every:
                return                       # it was begun before the last change
            self.seconds, self.sound = LATELY * self.seconds + seconds, LATELY * self.sound + sound
            if is_late and is_slow and self.slow >= SLOW_BATCHES and every < MOST_EVERY:
                self.turn(every + 1, every)

    def begin(self):
        """A sentence begins. More are drawn from here on if that is sure to go well, also if each picture costs the same."""
        with self.lock:
            if self.every > 1 and self.sound >= CALM_S and self.seconds * self.every < EASY * self.sound * (self.every - 1):
                self.turn(self.every - 1, self.every)

    def turn(self, every, before):
        self.managed = round(self.sound * FPS / before / self.seconds)
        self.every, self.seconds, self.sound = every, 0.0, 0.0
        # What is late by now is left out or was too late anyway. The new number is judged by what comes with it.
        self.pace.behind, self.slow = 0.0, 0
        which = {1: "every picture", 2: "every 2nd picture", 3: "every 3rd picture"}.get(every, f"every {every}th picture")
        print(f"about {self.managed} pictures a second are managed here: {which} of the lips is drawn", flush=True)

    def soon(self, begins):
        """In how many seconds a picture is on the screen whose batch is begun now, as the first of its sentence or behind another."""
        with self.lock:
            return (self.first if begins else self.next) + WAY_S

    def news(self):
        """What the server is told, once after each change."""
        with self.lock:
            if self.every == self.told:
                return {}
            self.told = self.every
            return {"every": self.every, "perSecond": self.managed}


class Unwanted(Exception):
    """The face that is being loaded is not to be up any more."""


class Tools:
    """What every face speaks and is drawn with. It is loaded once, however many faces there are."""

    def __init__(self, speaker, brush, brows=True):
        """`brows`: whether those move with the voice."""
        self.speaker, self.brush, self.brows, self.turns, self.sparing = speaker, brush, brows, Turns(), Sparing()


class Talker:
    """One face that can say a sentence."""

    def __init__(self, home, baked, first, most, tools=None, go_on=lambda: None, brows=True):
        """With `tools` they are those of a face that is up and may be speaking, and this one is loaded beside it.

        `go_on` is called before each piece of that, and ends it with what it raises. `brows` is for the first face alone; a
        further one does as that does.
        """
        import torch
        from drawing import Brush, Painter
        from faces import NEUTRAL, measured, moods, opened
        from motion import Speaker
        self.first, self.most = first, most

        @contextlib.contextmanager
        def turn():
            go_on()
            with tools.turns.turn():
                yield

        if tools is None:
            neutral = opened(home, baked)
            # Read while the networks load, or a face with moods would take longer to start.
            with ThreadPoolExecutor(1) as beside:
                reading = beside.submit(moods, baked, neutral)
                speaker = Speaker(home)
                looks = {NEUTRAL: neutral, **reading.result()}
            tools = Tools(speaker, Brush(home), brows)
            self.painter = Painter(tools.brush, looks, speaker.mover.size)
        else:
            with turn():
                need_room_beside()
            neutral = measured(baked, BESIDE)
            looks = {NEUTRAL: neutral, **moods(baked, neutral, 1, BESIDE, go_on)}
            self.painter = Painter(tools.brush, looks, tools.speaker.mover.size, BESIDE, turn)
        if tools.brows:
            self.painter.find_brows(turn)
        self.tools = tools
        self.neutral, self.moods = NEUTRAL, tuple(looks)
        # For the sharp version: where that of each mood is, Ditto's square on every picture, and the points of the face.
        own = os.path.dirname(os.path.normpath(baked))
        self.folders = {mood: own if mood == NEUTRAL else os.path.join(own, "moods", mood) for mood in looks}
        self.to_picture, self.points = neutral.to_picture, self.painter.looks[NEUTRAL].still
        self.sharp = None                    # set by the service when it can tell about it
        self.mouths = Mouths(neutral.to_picture)
        self.pictures = self.painter.count
        # A clip plays forwards and backwards. Prepared faces hold it once.
        self.count = 2 * self.pictures if self.pictures > 1 else 1
        with turn():
            torch.cuda.empty_cache()

    def due(self, at):
        """Which prepared picture is shown at this place of the clip."""
        at %= self.count
        return at if at < self.pictures else self.count - 1 - at

    def known(self, mood):
        """The mood, or the neutral one when this face does not have it."""
        return mood if mood in self.moods else self.neutral

    def draw(self, *what):
        """A batch in large pictures if that is wanted and works, otherwise in small ones. Also what it was drawn in."""
        large = self.sharp and self.sharp.now
        if large:
            try:
                return self.painter.draw(*what, large=large), large
            except Exception as error:  # noqa: BLE001 - it is drawn once more without
                self.sharp.broke(large, error)
        return self.painter.draw(*what), None

    def rehearse(self):
        """Draw a batch that nobody sees, on the way from one mood to another. The first one is slow, and a face whose
        files do not fit together is found out before it is to speak."""
        import numpy as np
        from engines import BATCH
        from upper import FURTHEST
        looks, _ = mixture(range(BATCH), BATCH + 1, self.moods[-1], self.neutral, self.neutral)
        brows = (np.full((BATCH, 2, 3), FURTHEST, np.float32), np.ones(BATCH, np.float32)) if self.tools.brows else None
        with self.tools.turns.turn():
            self.painter.draw([self.due(n) for n in range(BATCH)], np.zeros((BATCH, 63), np.float32), [1.0] * BATCH,
                              looks, brows)

    def moved(self, sound, every=1):
        """The movement in the sound, a few pictures at a time, each made in a turn of its own on the card. There is enough of it
        each time for whole batches of one in `every`, which cost no less when they are not full."""
        from engines import BATCH
        whole = BATCH * every
        first, most = (self.first, self.most) if every == 1 else (self.first * every, max(whole, self.most // whole * whole))
        movements = self.tools.speaker.say(sound, first, most)
        while True:
            with self.tools.turns.turn():
                movement = next(movements, None)
            if movement is None:
                return
            yield movement

    def spacing(self, wish):
        """Of how many pictures one is drawn now, for a sentence that is not light. In large ones it is every one, or with FEWER every
        second. Large ones are given up where not even as many small ones would be in time."""
        from engines import BATCH
        least, large, sparing = 2 if wish == FEWER else 1, self.sharp and self.sharp.now, self.tools.sparing
        if large and wish != ALL and sparing.every > least and sparing.next > least * BATCH / FPS:
            self.sharp.too_slow(large, f"the small ones take {sparing.next * 1000:.0f} ms already")
            large = None
        return least if wish == ALL or large else max(least, sparing.every)

    def say(self, sound, base, mood=None, leaving=None, every=1, strong=1.0, ease=1.0, wish=None, due=lambda *_: 0):
        """The pictures of a sentence in order, a few at a time, as (numbers, total, pictures, large, told, work).

        `large` is None for small ones, and `told` has for each picture what the page is told with it. With `every` only each
        so-many-th is drawn, always small, and with the brows as they were filmed. `strong` and `ease` as in `mixture`.
        `wish` is ALL, FEWER or None. `work` is for how many pictures these stand and of how many one is drawn, as `Sparing.took` has
        it, or None where nobody is to learn from it how well this computer keeps up.
        `due(seconds, total)` is the first picture that is of use when it is on the screen in so many seconds: none before that is
        drawn. What is of no use at the beginning is not even listened to, and the mouth comes in from rest.
        """
        from engines import BATCH
        from motion import SAMPLES
        from upper import Upper, raised
        mood, leaving = self.known(mood), self.known(leaving)
        light, sparing, began = every > 1, self.tools.sparing, time.monotonic()
        total = -(-len(sound) // SAMPLES)
        begin = at = first = 0 if light else due(sparing.soon(True), total)
        if begin >= total:
            return
        if not light and wish != ALL:
            sparing.begin()
        upper = Upper(total - begin)
        for movement, *rest in self.moved(sound[begin * SAMPLES:], 1 if light else self.spacing(wish)):
            lifts, laid, turned = upper(*rest)
            end = first + len(movement)
            while at < end:
                if not light:
                    if at > begin and self.sharp and self.sharp.now and (wish == FEWER or (wish != ALL and sparing.every > 1)):
                        # Lips in time come first. The sound may begin with the first picture, and before the second batch nobody says so.
                        self.sharp.look_ahead(lambda seconds, at=at: seconds <= (at - begin) / FPS and due(seconds + WAY_S, total) <= at)
                    every = self.spacing(wish)
                    if at > begin:
                        at = max(at, due(sparing.soon(False), total))
                    if at >= total:
                        return
                    if at >= end:
                        break
                which, here = range(at, min(end, at + BATCH * every), every), at
                at = which[-1] + every
                if every > 1 and not light:
                    # The last one closes the mouth and leaves the head and the brows as they were.
                    if end == total and at >= total:
                        which = [*which[:BATCH - 1], total - 1] if which[-1] < total - 1 else which
                    at = min(at, total - 1) if which[-1] < total - 1 else total
                these = slice(which[0] - first, which[-1] - first + 1, every) if every == 1 or light else [n - first for n in which]
                some, lifted = movement[these], raised(lifts[these])
                share = [min(1.0, (n - begin + 1) / FADE_IN, (total - n) / FADE_OUT) for n in which]
                looks, level = mixture(which, total, mood, leaving, self.neutral, strong, ease)
                what, heard = ([self.due(base + n) for n in which], some, share, looks), time.monotonic()
                with self.tools.turns.turn():
                    if light:
                        pictures, large = self.painter.draw(*what), None
                    elif every == 1 or (every == 2 and wish == FEWER):
                        pictures, large = self.draw(*what, (lifts[these], laid[these]) if self.tools.brows else None)
                    else:
                        pictures, large = self.painter.draw(*what, (lifts[these], laid[these]) if self.tools.brows else None), None
                stands = min(at, total) - here
                if large:
                    now = time.monotonic()
                    self.sharp.took(large, False, stands, now - began, which[0] == begin, now - heard)
                yield (which, total, pictures, large, told(lifted if self.tools.brows else None, turned[these], level),
                       None if light or (wish == ALL and not large) else (stands, every))
                began = time.monotonic()
            first = end


def told(brows, head, level):
    """What a page is told with each picture, short, for a slow line has to carry it too."""
    # Adding 0.0 makes a plain 0 of the -0.0 that is left of a little less than nothing.
    def short(value, places):
        return round(float(value), places) + 0.0

    return [{**({} if brows is None else {"brow": short(brows[at], 2)}), "pose": [short(angle, 1) for angle in head[at]],
             "level": short(level[at], 2)} for at in range(len(head))]


def in_words(error):
    """Why a face could not be loaded, for the user. The log has the rest."""
    import torch
    from upload import Refused
    if isinstance(error, (Full, Refused)):
        return str(error)
    if isinstance(error, (MemoryError, torch.cuda.OutOfMemoryError)):
        return "There is too little free memory for this face right now."
    return "This face could not be loaded. Its files may be damaged."


class Seat:
    """A face that is up."""

    def __init__(self, talker):
        self.talker = talker
        self.base = 0                        # where in its clip its next job goes on
        self.gone = False                    # let go of: nothing more of it is drawn or sent


class Service:
    """The faces that are up, and the jobs for them, one after the other. One thread draws, one sends, one loads."""

    def __init__(self, out, talker, quality, folder="", load=None):
        """`talker` is the face in `folder`, and `load(folder, go_on)` makes a further one beside those that are up."""
        self.out, self.quality, self.load = out, quality, load
        # Guards everything below and every write, so nothing of a dropped job follows "cancelled".
        self.lock = threading.Condition()
        self.waiting = collections.deque()   # (seat, job, wav, base, moods, levels, light, wish, arrived)
        self.clocks = {}                     # when each job that is not done began to be heard, or None while nobody has said so
        self.era = 0
        self.encoders = ThreadPoolExecutor(6)
        self.sender = ThreadPoolExecutor(1)
        self.room = threading.Semaphore(AHEAD)
        self.seats = {}                      # those that are up, by their folder
        self.asked = 0                       # the number of the last "faces"
        self.wanted = {None: os.path.normpath(folder)}    # the folder of each face that is to be up, by its id
        self.failed = set()                  # folders that were tried in vain since then
        self.sit(self.wanted[None], talker)
        if load is not None:
            threading.Thread(target=self.load_for_ever, daemon=True).start()

    def send(self, header, body=b""):
        with self.lock:
            write_record(self.out, header, body)

    def tell_hd(self, state, why, message):
        self.send({"type": "hd", "state": state, "why": why, "message": message})

    def sit(self, folder, talker):
        """This face is up from now on."""
        talker.sharp = Sharpness(talker.folders, talker.to_picture, talker.painter.side, talker.points, FPS, self.tell_hd)
        self.seats[folder] = Seat(talker)

    def arrange(self, asked, faces):
        """Have these faces up and no others. Those that are up already are answered at once."""
        with self.lock:
            self.asked, self.wanted = asked, {face["id"]: os.path.normpath(face["baked"]) for face in faces}
            self.failed.clear()
            for folder in [folder for folder in self.seats if folder not in self.wanted.values()]:
                seat = self.seats.pop(folder)
                seat.gone = True
                seat.talker.sharp.end()
            for one in [one for one in self.waiting if one[0].gone]:
                self.waiting.remove(one)
                self.clocks.pop(one[1], None)
            for folder, seat in self.seats.items():
                if len(self.wanted) > 1 and seat.talker.sharp.wanted:
                    seat.talker.sharp.want(False)
                self.answer(folder, "ready")
            self.lock.notify_all()

    def answer(self, folder, state, **more):
        """How the face in this folder stands. Called with the lock."""
        for name, wanted in self.wanted.items():
            if wanted == folder:
                write_record(self.out, {"type": "face", "asked": self.asked, "id": name, "state": state, **more})

    def missing(self):
        """The folder of the next face to load, or None."""
        return next((folder for folder in self.wanted.values() if folder not in self.seats and folder not in self.failed), None)

    def load_for_ever(self):
        while True:
            with self.lock:
                folder = self.lock.wait_for(self.missing)
            self.bring(folder)

    def bring(self, folder):
        """Load a face, unless it is given up on the way."""
        def go_on():
            if folder not in self.wanted.values():
                raise Unwanted

        began = time.monotonic()
        try:
            talker = self.load(folder, go_on)
        except Unwanted:
            return
        except Exception as error:  # noqa: BLE001 - whatever it is, the other face goes on
            traceback.print_exc()
            with self.lock:
                self.failed.add(folder)
                self.answer(folder, "failed", message=in_words(error))
            return
        with self.lock:
            # It may have been given up with its last piece.
            if folder in self.wanted.values():
                self.sit(folder, talker)
                self.answer(folder, "ready", loadMs=round((time.monotonic() - began) * 1000))

    def want_large(self, wanted):
        """There are large pictures of one face only while it is the only one."""
        with self.lock:
            seats = [] if len(self.wanted) > 1 else list(self.seats.values())
        for seat in seats:
            seat.talker.sharp.want(wanted)
        if not seats:
            self.tell_hd("off", "double" if wanted else "", ONE_ONLY if wanted else "")

    def speak(self, job, wav, base, moods, light=False, face=None, levels=(1.0, 1.0), wish=None):
        """`moods` are the one to speak in and the one to begin on, and `levels` how strong the second is there and what the
        first falls back to. `light`: only the mouth is sent. `face`: None is the first. `wish`: ALL, FEWER, or as many as go."""
        with self.lock:
            seat = self.seats.get(next(iter(self.wanted.values()), None) if face is None else self.wanted.get(face))
            if seat is None:
                self.send({"type": "error", "job": job, "message": "the face that is to say it is not up"})
                return
            self.waiting.append((seat, job, wav, base, moods, levels, light, wish, time.monotonic()))
            self.clocks[job] = None
            self.lock.notify_all()

    def heard(self, job, at):
        """So many seconds of a sentence have been heard by now. None: it is over, or never will be heard."""
        with self.lock:
            if job in self.clocks:
                self.clocks[job] = -math.inf if at is None else time.monotonic() - at

    def due(self, job, seconds, total):
        """The first of its `total` pictures whose moment is not over in so many seconds; the first of all while it is not heard."""
        clock = self.clocks.get(job)
        gone = 0 if clock is None else (time.monotonic() + seconds - clock) * FPS
        return total if gone >= total else max(0, math.floor(gone))

    def cancel(self):
        with self.lock:
            self.era += 1
            self.waiting.clear()
            self.clocks.clear()
            write_record(self.out, {"type": "cancelled"})

    def draw_for_ever(self):
        while True:
            # Nothing of a job stays here, or a face that was let go of would be kept until the next one.
            self.draw(*self.following())

    def following(self):
        with self.lock:
            self.lock.wait_for(lambda: self.waiting)
            return self.era, *self.waiting.popleft()

    def draw(self, era, seat, job, *what):
        try:
            self.draw_job(era, seat, job, *what)
        finally:
            with self.lock:
                self.clocks.pop(job, None)

    def draw_job(self, era, seat, job, wav, base, moods, levels, light, wish, arrived):
        try:
            sound = decode_wav(wav)
        except Exception as error:  # noqa: BLE001 - one bad sentence must not end the service
            self.send({"type": "error", "job": job, "message": f"unreadable sound: {error}"})
            return
        if len(sound) == 0:
            self.send({"type": "done", "job": job, "frames": 0, "firstMs": 0, "ms": 0})
            return
        about = {"id": job, "seat": seat, "base": seat.base if base is None else base, "arrived": arrived, "first": None, "light": light}
        seat.base = about["base"] + -(-len(sound) * FPS // SAMPLE_RATE)
        how = *moods, EVERY if light else 1, *levels, wish, functools.partial(self.due, job)
        began, which = time.monotonic(), None
        for which, total, pictures, large, with_them, work in seat.talker.say(sound, about["base"], *how):
            # Dropped in the meantime: what is left of the sentence is never drawn.
            if self.dropped(era, seat):
                return
            for _ in range(LARGE_COUNTS if large else 1):
                self.room.acquire()
            self.sender.submit(self.deliver, about, era, which, total, pictures, large, with_them, work, began)
            began = time.monotonic()
        # It was heard to its end before that was drawn.
        total = -(-len(sound) * FPS // SAMPLE_RATE)
        if which is None or (which[-1] < total - 1 and not light):
            self.sender.submit(self.finish, about, era, total)

    def dropped(self, era, seat):
        """Whether the jobs of this era, or of this face, are no longer wanted."""
        return era != self.era or seat.gone

    def encode(self, picture):
        return as_jpeg(picture, self.quality)

    def deliver(self, job, era, which, total, pictures, large, with_them, work, made):
        """`which` pictures of the sentence these are. `work` is as in `Talker.say`, and `made` when they were begun."""
        try:
            if job["light"]:
                self.deliver_light(job, era, which, total, pictures, with_them)
                return
            began, begins, sparing = time.monotonic(), job["first"] is None, job["seat"].talker.tools.sparing
            for n, jpeg, more in zip(which, self.encoders.map(self.encode, pictures), with_them):
                with self.lock:
                    if self.dropped(era, job["seat"]):
                        return
                    if job["first"] is None:
                        job["first"] = time.monotonic() - job["arrived"]
                    write_record(self.out, {"type": "frame", "job": job["id"], "n": n,
                                            "base": (job["base"] + n) % job["seat"].talker.count,
                                            "side": len(pictures[0]), **more}, jpeg)
            if work is not None and not large:
                sparing.took(made, *work, begins)
            if which[-1] == total - 1:
                self.finish(job, era, total)
            if large:
                job["seat"].talker.sharp.took(large, True, work[0], time.monotonic() - began, begins)
        except Exception as error:  # noqa: BLE001 - this thread has no caller that would notice
            give_up(self.out, error)
        finally:
            self.room.release(LARGE_COUNTS if large else 1)

    def finish(self, job, era, total):
        """Say that no more pictures of a sentence come."""
        with self.lock:
            if not self.dropped(era, job["seat"]):
                write_record(self.out, {
                    "type": "done", "job": job["id"], "frames": total,
                    "firstMs": round((job["first"] or 0) * 1000),
                    "ms": round((time.monotonic() - job["arrived"]) * 1000), **job["seat"].talker.tools.sparing.news()})

    def deliver_light(self, job, era, numbers, total, pictures, with_them):
        """The same of a light sentence: the mouth out of every picture there is, and where it belongs."""
        talker = job["seat"].talker
        mouths = talker.mouths
        shown = [talker.due(job["base"] + n) for n in numbers]
        for n, at, webp, more in zip(numbers, shown, self.encoders.map(mouths.pack, pictures, shown), with_them):
            with self.lock:
                if self.dropped(era, job["seat"]):
                    return
                if job["first"] is None:
                    job["first"] = time.monotonic() - job["arrived"]
                write_record(self.out, {"type": "frame", "job": job["id"], "n": n, "base": (job["base"] + n) % talker.count,
                                        "side": len(pictures[0]), "at": mouths.boxes[at], **more}, webp)
                if n + EVERY >= total:
                    write_record(self.out, {
                        "type": "done", "job": job["id"], "frames": total,
                        "firstMs": round(job["first"] * 1000),
                        "ms": round((time.monotonic() - job["arrived"]) * 1000)})


def as_jpeg(picture, quality):
    """A picture as it is sent."""
    import cv2
    ok, jpeg = cv2.imencode(".jpg", cv2.cvtColor(picture, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("a picture could not be encoded")
    return jpeg.tobytes()


def listen(source, service):
    """Obey, and end the process with `source`, also in the middle of loading or of a picture nobody takes.

    `service()` is None while it loads.
    """
    def obey(header, body):
        now = service()
        if now is None:
            return
        if header["type"] == "speak":
            now.speak(header["job"], body, header.get("base"), (header.get("mood"), header.get("from")), header.get("light") is True,
                      header.get("face"), (header.get("fromLevel", 1.0), header.get("ease", 1.0)), header.get("pictures"))
        elif header["type"] == "heard":
            now.heard(header["job"], header.get("at"))
        elif header["type"] == "cancel":
            now.cancel()
        elif header["type"] == "hd":
            now.want_large(header["on"])
        elif header["type"] == "faces":
            now.arrange(header["asked"], header["faces"])

    try:
        follow(source, obey)
    finally:
        # No teardown: the system takes the card's memory back faster, and nothing is left to save.
        os._exit(0)


def give_up(out, error, code=1):
    """Say why to the server, which has nothing else to go by, and end."""
    if not isinstance(error, BrokenPipeError):
        traceback.print_exception(error)
        try:
            write_record(out, {"type": "error", "message": str(error) or type(error).__name__})
        except OSError:
            pass  # nobody is left to tell
    os._exit(code)


def load(args, home, brows=True):
    """The face, after a few sentences of noise so the first real one is not the slow one, and so that it is known by then how many
    pictures this computer keeps up with."""
    import numpy as np
    import torch
    limit_pytorch()
    few_threads()
    before, total = torch.cuda.mem_get_info()
    talker = Talker(home, args.face, args.first, args.most, brows=brows)
    noise = np.random.default_rng(0).normal(0, 0.05, 60 * SAMPLE_RATE // FPS).astype(np.float32)
    # From a mood to the neutral one, when there is a mood: that too is slow the first time.
    for _ in talker.say(noise, 0, None, talker.moods[-1]):
        pass
    for _ in range(2):
        try_out(talker, noise, args.quality)
    after, _ = torch.cuda.mem_get_info()
    print(f"card memory: {torch.cuda.max_memory_reserved() >> 20} MB reserved by PyTorch at most, "
          f"{(before - after) >> 20} MB taken by this process, {(total - after) >> 20} MB in use on the card", flush=True)
    return talker, (before - after) >> 20


def few_threads():
    """Have PyTorch and OpenCV use few threads for each thing they do, for things are done beside each other already."""
    import cv2
    import torch
    torch.set_num_threads(FEW_THREADS)
    cv2.setNumThreads(1)


def try_out(talker, sound, quality):
    """Say something that nobody hears, packed as if it were sent, and learn from it how well this computer keeps up."""
    with ThreadPoolExecutor(6) as encoders:
        began = time.monotonic()
        for which, _, pictures, _, _, work in talker.say(sound, 0, None, talker.moods[-1]):
            list(encoders.map(lambda picture: as_jpeg(picture, quality), pictures))
            talker.tools.sparing.took(began, *work, which[0] == 0)
            began = time.monotonic()


def load_beside(args, home, tools, folder, go_on):
    """A further face, while one that is up may be speaking."""
    import torch
    before, _ = torch.cuda.mem_get_info()
    talker = Talker(home, folder, args.first, args.most, tools, go_on)
    talker.rehearse()
    after, _ = torch.cuda.mem_get_info()
    print(f"card memory: {(before - after) >> 20} MB more in use on the card with a further face", flush=True)
    return talker


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, help="where install.sh put the service")
    parser.add_argument("--face", required=True, help="the baked folder of a face made by prepare.py")
    parser.add_argument("--quality", type=int, default=88, help="JPEG quality of the pictures")
    parser.add_argument("--first", type=int, default=5, help="new pictures in the first window of a sentence")
    parser.add_argument("--most", type=int, default=40, help="new pictures in a window at most")
    parser.add_argument("--brows", choices=("on", "off"), default="on", help="whether the brows move with the voice")
    args = parser.parse_args()
    home = os.path.join(args.root, "ditto")

    # What the libraries print must not end up between the records.
    out = os.fdopen(os.dup(1), "wb", buffering=0)
    out = io.BufferedWriter(out, 1 << 20)
    os.dup2(2, 1)
    write_record(out, {"type": "hello", "pid": os.getpid()})

    service = None
    began = time.monotonic()
    if missing_weights():
        print(NO_WEIGHTS, flush=True)

    source = os.fdopen(0, "rb", buffering=1 << 20)
    threading.Thread(target=listen, args=(source, lambda: service), daemon=True).start()

    try:
        # One service at a time on this computer, whoever starts it. Held until the process ends.
        lock = hold_card(args.root, LOCK_WAIT_S, "another talking face service is still running")  # noqa: F841
        from engines import missing
        if missing(home):
            give_up(out, RuntimeError("The face service has no engines for this graphics card yet. "
                                      "The setup of the app makes them."), NOT_INSTALLED)
        need_room(ROOM_GB)
        talker, vram = load(args, home, args.brows == "on")
        starting = Service(out, talker, args.quality, args.face, functools.partial(load_beside, args, home, talker.tools))
        side = talker.painter.side
        starting.send({"type": "ready", "width": side, "height": side, "fps": FPS, "frames": talker.count,
                       "loadMs": round((time.monotonic() - began) * 1000), "vramMb": vram, **talker.tools.sparing.news()})
        # Held here, its pictures would stay in memory when another face takes its place.
        del talker
        service = starting
        starting.draw_for_ever()
    except Exception as error:  # noqa: BLE001 - whatever it is, the server has to hear of it
        give_up(out, error)


if __name__ == "__main__":
    # Models come from the disk or not at all, and no account on this computer is used.
    os.environ.update(HF_HUB_OFFLINE="1", HF_HUB_DISABLE_IMPLICIT_TOKEN="1", HF_HUB_DISABLE_TELEMETRY="1")
    main()
