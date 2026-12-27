"""That building the engines goes on where it was broken off. Nothing is built: a stand-in takes the place of the processes.

    python3 avatar-engine/verify-engines.py
"""
import contextlib
import importlib.util
import io
import os
import sys
import tempfile
import types

HERE = os.path.dirname(os.path.abspath(__file__))
# What needs PyTorch is not needed here.
sys.modules["card"] = types.SimpleNamespace(hold_card=None)
sys.modules["networks"] = types.SimpleNamespace(MOTION=0, WINDOW=0, motion_network=None, network=None)
spec = importlib.util.spec_from_file_location("engines", os.path.join(HERE, "engines.py"))
engines = importlib.util.module_from_spec(spec)
spec.loader.exec_module(engines)
ALL = list(engines.HALF)


class Killed(BaseException):
    """The process is gone at once: nothing after it runs, as when the app or the PC goes off."""


def run(home, fails=None, kills=None):
    """Build with a stand-in. Returns the parts that ran, and what was printed."""
    ran = []

    def needed(_args, part, folder, *names):
        word = " ".join((part, *names))
        ran.append(word)
        if word == kills:
            if part == "build":
                open(os.path.join(folder, f"{names[0]}.half"), "w").close()
            raise Killed
        if word == fails:
            sys.exit(1)
        if part == "export":
            for name in ALL:
                open(os.path.join(folder, f"{name}.onnx"), "w").close()
        if part == "build":
            assert os.path.exists(os.path.join(folder, f"{names[0]}.onnx")), "its network is missing"
            open(os.path.join(folder, "engines", f"{names[0]}.engine"), "w").close()
            os.remove(os.path.join(folder, f"{names[0]}.onnx"))
        if part == "load":
            assert sorted(os.listdir(folder)) == sorted(f"{name}.engine" for name in ALL), os.listdir(folder)

    engines.needed = needed
    said = io.StringIO()
    with contextlib.redirect_stdout(said), contextlib.suppress(Killed, SystemExit):
        engines.make(None, home, os.path.join(home, "engines", "card-trt1-r1"))
    return ran, said.getvalue().splitlines()


def leftovers(home):
    return [name for name in os.listdir(home) if name.startswith("building-")]


def is_whole(home):
    return sorted(os.listdir(os.path.join(home, "engines", "card-trt1-r1"))) == sorted(f"{name}.engine" for name in ALL)


first, second, third = ALL
EVERYTHING = ["export", *(f"build {name}" for name in ALL), "load"]

with tempfile.TemporaryDirectory() as home:
    ran, said = run(home)
    assert ran == EVERYTHING and is_whole(home) and not leftovers(home), ran
    assert len([line for line in said if line.startswith(("exporting", "built"))]) == 4, said
print("PASS  from nothing: all of them, and nothing is left over")

with tempfile.TemporaryDirectory() as home:
    run(home, kills=f"build {second}")
    ran, said = run(home, kills=f"build {third}")
    assert ran == [f"build {second}", f"build {third}"], ran
    assert said[:2] == ["exporting the networks", f"{first} was built before"], said
    ran, said = run(home)
    assert ran == [f"build {third}", "load"] and len(said) == 5 and is_whole(home) and not leftovers(home), (ran, said)
print("PASS  killed twice: it goes on with the one it was at, and tells as many steps")

with tempfile.TemporaryDirectory() as home:
    run(home, kills="export")
    assert run(home, fails=f"build {second}")[0] == ["export", f"build {first}", f"build {second}"]
    assert run(home)[0] == ["export", f"build {second}", f"build {third}", "load"] and is_whole(home)
print("PASS  killed while exporting, or failed at one: the networks are exported anew, and what is finished stays")

with tempfile.TemporaryDirectory() as home:
    run(home, fails="load")
    assert not leftovers(home) and run(home)[0] == EVERYTHING
print("PASS  engines that do not load are not kept")

with tempfile.TemporaryDirectory() as home:
    os.makedirs(os.path.join(home, "building-of-another-version", "engines"))
    run(home, kills=f"build {second}")
    assert len(leftovers(home)) == 1 and "another" not in leftovers(home)[0]
print("PASS  what another version left goes")
