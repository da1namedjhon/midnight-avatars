"""Speech to the motion of a face, a few pictures at a time.

Ditto's motion network looks at 80 pictures at once, a little over three seconds. Its own pipeline
waits until they are full. Here the window ends with the last picture that is needed, and what lies
before the sentence is silence that was calculated once, so the first pictures need only a few
pictures of sound. Each further window begins earlier than the last one ended, and the two are faded
into each other.

One number of a picture of motion follows another, as `networks.py` says: the pose first, the points
of the face from EXPRESSION on.

The mouth takes the points as they are, against the silent face. Brows and head have a say of their own in
`Speaker.say`, for `upper.py` to make something of them.
"""
import copy
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from engines import Engine, path  # noqa: E402
from networks import EXPRESSION, MOTION, POINTS, SAMPLE_RATE, WINDOW, motion_network, on_card, settings, weights  # noqa: E402
from upper import BROWS  # noqa: E402

FPS = 25
SAMPLES = SAMPLE_RATE // FPS
# Ditto's own number of sampling steps for live use.
STEPS = 10
# Pictures over which one window is faded into the next.
FADE = 10
# The sound network takes 5 pictures of sound at a time, with 3 before and 2 after them.
CHUNK, BEFORE = 5, 3
CHUNK_SAMPLES = (BEFORE + CHUNK + 2) * SAMPLES + 80
# Which of Ditto's eight moods; the only one here that it speaks in.
NEUTRAL = 4
# Each angle of the head is told in so many numbers, one for every three degrees; the first of them begin after the size.
ANGLES, ANGLE = 3, 66
# Which way they go: Ditto's second angle is above 0 for a head that looks to the left of the picture, and the page's for
# one that looks to the right.
SIGNS = (1, -1, 1)


def degrees(motion):
    """How the head stands in n pictures of motion: n x 3, how far it looks down, to the right of the picture, and leans to that side."""
    import numpy as np
    bins = motion[:, 1:1 + ANGLES * ANGLE].reshape(-1, ANGLES, ANGLE).astype(np.float64)
    share = np.exp(bins - bins.max(-1, keepdims=True))
    share /= share.sum(-1, keepdims=True)
    return ((share * np.arange(ANGLE)).sum(-1) * 3 - 97.5) * SIGNS


class Voice:
    """Speech to what the motion network hears of it."""

    def __init__(self, home):
        import numpy as np
        self.session = on_card(weights(home, "aux_models/hubert_streaming_fix_kv.onnx"), 2.5)
        self.silence = self.run(np.zeros(CHUNK_SAMPLES, np.float32))

    def run(self, samples):
        heard = self.session.run(None, {"input_values": samples.reshape(1, -1)})[0]
        # Two values for each picture, the last four belong to the sound after the chunk.
        return heard[-2 * (CHUNK + 2):-4].reshape(CHUNK, 2, 1024).mean(1)

    def __call__(self, samples):
        return self.run(samples) if samples.any() else self.silence


class Mover:
    """The motion network: 80 pictures of sound to 80 pictures of motion."""

    def __init__(self, home, seed):
        import numpy as np
        import torch
        given = settings(home)
        person = given["ch_info"]
        # Ditto's reference person. The network speaks as that person, and the face takes over the movement
        # alone, scaled to its own size: a face with a wide open mouth or closed eyes cannot disturb it.
        first = person["x_s_info_lst"][0]
        self.size = float(np.asarray(first["scale"]).item())
        rest = [np.asarray(first[name], np.float32).reshape(-1) for name in ("scale", "pitch", "yaw", "roll", "t", "exp")]
        rest[0] = rest[0] - 1
        self.rest = np.concatenate(rest)[None]
        self.low, self.high = (np.asarray(limit, np.float32) for limit in given["v_min_max_for_clip"][:2])
        mood = np.zeros(8, np.float32)
        mood[NEUTRAL] = 8
        mood = np.exp(mood) / np.exp(mood).sum()
        always = np.concatenate([mood, np.asarray(person["eye_open_lst"][0], np.float32).reshape(-1),
                                 np.asarray(person["eye_ball_lst"][0], np.float32).reshape(-1),
                                 np.asarray(person["sc"], np.float32).reshape(-1)])
        self.always = torch.from_numpy(always).cuda()

        network = motion_network(home)
        # Everything but the layers that listen is in the engine.
        network.model.seqTransDecoder = None
        network.cuda()
        network.device = "cuda"
        torch.manual_seed(seed)
        network.setup(STEPS)
        self.network, self.step = network, Engine(path(home, "step"))
        self.chance = torch.Generator("cuda").manual_seed(seed)

    def __call__(self, before, heard):
        """`before` is the pose just before the window (1 x MOTION), `heard` 80 x 1024."""
        import torch
        network, model = self.network, self.network.model
        with torch.no_grad():
            sound = torch.cat([torch.from_numpy(heard).cuda(), self.always.expand(WINDOW, -1)], 1)[None]
            tokens = model.cond_encoder(model.cond_projection(sound))
            hidden = torch.cat([model.null_cond_hidden, model.non_attn_cond_projection(tokens.mean(-2))])
            tokens = torch.cat([model.null_cond_embed, tokens])
            before = torch.from_numpy(before).cuda().unsqueeze(1).expand(1, WINDOW, MOTION)
            x = torch.randn((1, WINDOW, MOTION), device="cuda", generator=self.chance)
            for at, (_, following) in enumerate(network.time_pairs):
                time = network.time_cond_list[at]
                start = self.step(x=x, before=before, tokens=tokens, hidden=hidden, time=time)[0].float()
                if following < 0:
                    return start[0].cpu().numpy()
                noise = network.predict_noise_from_start(x, time, start)
                x = (start * network.alpha_next_sqrt_list[at] + network.c_list[at] * noise
                     + network.sigma_list[at] * network.noise_list[at])


class Track:
    """Sound in, motion out, on one count of pictures.

    motion[:done] is final. motion[done:done + FADE] will still be faded into the next window.
    """

    def __init__(self, voice, mover):
        import numpy as np
        self.voice, self.mover = voice, mover
        # The sound begins 3 pictures and 80 samples before the first picture.
        self.sound = np.zeros((WINDOW + BEFORE) * SAMPLES + 80, np.float32)
        self.heard = np.concatenate([voice.silence] * (WINDOW // CHUNK))
        self.motion = np.tile(mover.rest, (WINDOW, 1))
        self.done = WINDOW - FADE
        self.fresh = True

    def fork(self):
        """A track that goes on from here by itself. Nothing is changed in place, so the arrays are shared."""
        return copy.copy(self)

    def rewind(self, picture):
        """Forget the sound and the motion from here on, but keep the motion the next window is faded into."""
        self.sound = self.sound[:(picture + BEFORE) * SAMPLES + 80]
        self.heard = self.heard[:picture]
        self.motion = self.motion[:picture + FADE]
        self.done = picture

    def add(self, samples):
        import numpy as np
        self.sound = np.concatenate([self.sound, samples])

    def hear(self, upto):
        """Whether the sound reaches as far as picture `upto`."""
        import numpy as np
        while len(self.heard) < upto:
            at = len(self.heard) * SAMPLES
            chunk = self.sound[at:at + CHUNK_SAMPLES]
            if len(chunk) < CHUNK_SAMPLES:
                return False
            self.heard = np.concatenate([self.heard, self.voice(chunk)])
        return True

    def advance(self, pictures):
        """Make so many more pictures final, in one window. False when there is not enough sound for it."""
        import numpy as np
        known = self.done + FADE
        end = known + pictures
        if not self.hear(-(-end // CHUNK) * CHUNK):
            return False
        begin = end - WINDOW
        before = self.mover.rest.copy()
        before[:, :EXPRESSION] = self.motion[begin - 1, :EXPRESSION]
        window = self.mover(before, self.heard[begin:end])
        if self.fresh:
            # There is only the rest position before it, which it is not faded into.
            motion = np.concatenate([self.motion[:begin], window])
            first, last, lowest = begin, end, begin
            self.fresh = False
        else:
            share = (np.arange(FADE, dtype=np.float32) / FADE)[:, None]
            motion = self.motion[:known].copy()
            motion[-FADE:] = motion[-FADE:] * (1 - share) + window[known - FADE - begin:known - begin] * share
            motion = np.concatenate([motion, window[known - begin:]])
            first, last, lowest = known - FADE, known + 1, 0
        # Ditto's own smoothing of the pose, over three pictures.
        rough = motion.copy()
        for at in range(first, last):
            motion[at, :EXPRESSION] = rough[max(lowest, at - 1):at + 2, :EXPRESSION].mean(0)
        self.motion, self.done = motion, end - FADE
        return True


class Speaker:
    """One sentence after the other to the movement of the mouth."""

    def __init__(self, home, seed=1234):
        import numpy as np
        self.voice, self.mover = Voice(home), Mover(home, seed)
        # Every sentence begins from the same silence, so none depends on what was said or dropped before it.
        self.quiet = Track(self.voice, self.mover)
        self.quiet.add(np.zeros(2 * WINDOW * SAMPLES, np.float32))
        self.quiet.advance(FADE)
        # The first picture the network itself made: the face saying nothing, which all movement is measured from.
        self.zero = self.expression(self.quiet.motion[FADE:FADE + 1])
        self.quiet.advance(FADE)
        self.quiet.rewind(WINDOW)
        # How the head stands in the picture before every sentence.
        self.level = degrees(self.quiet.motion[WINDOW - 1:WINDOW])

    def expression(self, motion):
        import numpy as np
        return np.clip(motion, self.mover.low, self.mover.high)[:, EXPRESSION:]

    def say(self, sound, first, most):
        """The movement in `sound`, a few pictures at a time. The windows grow from `first` pictures to `most`.

        Each time that is the points against the silent face, n x 63, the brows as Ditto has them, n x 2 x 3, over three
        pictures each, and how the head is turned against the one before the sentence, n x 3 as in `degrees`.
        """
        import numpy as np
        total = -(-len(sound) // SAMPLES)
        track = self.quiet.fork()
        # The last window reaches this far beyond the sentence.
        track.add(np.pad(sound, (0, total * SAMPLES - len(sound) + (most + FADE + 2 * CHUNK) * SAMPLES)))
        said, size = 0, first
        while said < total:
            if not track.advance(size):
                raise RuntimeError("the sentence has no sound left")
            ready = min(track.done - WINDOW, total)
            # With the picture before and the one after it, which is settled as well: the next window is faded in from there.
            around = track.motion[WINDOW + said - 1:WINDOW + ready + 1]
            brows = self.expression(around).reshape(-1, POINTS, 3)[:, BROWS, :]
            yield (self.expression(around[1:-1]) - self.zero, (brows[:-2] + brows[1:-1] + brows[2:]) / 3,
                   degrees(around[1:-1]) - self.level)
            said, size = ready, min(2 * size, most)
