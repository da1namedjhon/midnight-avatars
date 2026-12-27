"""The graphics card, which only one part of the talking face uses at a time."""
import contextlib
import os
import threading
import time

# The most PyTorch may take of the card. It needs less than 1 GB; the engines and ONNX Runtime come on top.
PYTORCH_GB = 2
# What has to be there for a further face beside one that is up. Worked out from the arrays, not measured: the networks are
# shared, and of the face itself only 7 MB stay on the card, for 768 pixels a side. The rest is what drawing works in, which
# PyTorch may have to ask for anew when this face is larger than the first (0.35 GB for five pictures of that size), or has
# moods and the first has none (0.25 GB for the features of five), and 0.4 GB that are left to other programs.
FURTHER_GB = 1


class Full(RuntimeError):
    """There is too little free on the card. The message is for the user."""


class Turns:
    """Who uses the card within this process: one at a time, in the order they came.

    What speaks takes a turn for each batch, and what is loaded beside it one for each short piece. So never more than one
    such piece comes between two batches, however much there is to load.
    """

    def __init__(self):
        self.changed = threading.Condition()
        self.given = self.served = 0

    @contextlib.contextmanager
    def turn(self):
        with self.changed:
            mine, self.given = self.given, self.given + 1
            self.changed.wait_for(lambda: self.served == mine)
        try:
            yield
        finally:
            with self.changed:
                self.served += 1
                self.changed.notify_all()


def hold_card(root, seconds, problem):
    """Wait until no other part of the talking face uses the card, and keep it until this process ends.

    The service, the preparation and the building of the engines take the same lock, whoever
    starts them. Returns the lock, which has to stay referenced.
    """
    import fcntl
    lock = open(os.path.join(root, "service.lock"), "w")
    deadline = time.monotonic() + seconds
    while True:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return lock
        except BlockingIOError:
            if time.monotonic() > deadline:
                raise RuntimeError(problem) from None
            time.sleep(0.1)


def need_room(gigabytes):
    """Refuse at once when other programs have left too little of the card, instead of failing in the middle."""
    import torch
    free, total = torch.cuda.mem_get_info()
    if free < gigabytes * (1 << 30):
        raise Full(f"The graphics card is too full for the face: {free / (1 << 30):.1f} of "
                   f"{total / (1 << 30):.0f} GB are free, and it needs {gigabytes:g}")


def need_room_beside():
    """The same for a further face, which can also have what PyTorch holds and does not use."""
    import torch
    free, total = torch.cuda.mem_get_info()
    free += torch.cuda.memory_reserved() - torch.cuda.memory_allocated()
    if free < FURTHER_GB * (1 << 30):
        raise Full(f"The graphics card is too full for another face beside the one that is there: {free / (1 << 30):.1f} of "
                   f"{total / (1 << 30):.0f} GB are free, and it needs {FURTHER_GB:g}.")


def limit_pytorch():
    """Hold PyTorch to what it needs here.

    cuDNN picks a way to calculate by the memory it may have, and without a limit it can take several
    times as much for a moment as it needs. With this limit it picks another way, which is no slower here.
    """
    import torch
    _, total = torch.cuda.mem_get_info()
    torch.cuda.set_per_process_memory_fraction(PYTORCH_GB * (1 << 30) / total)
