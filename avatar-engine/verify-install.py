"""Checks of what the installation does inside the Linux (`install.sh`, `wheel.py`), with small files of its own instead of the real ones.
Prints PASS and FAIL lines. The graphics card, the network and an installed engine are not used.

  verify-install.py [<folder for what it makes>]

The Python that runs it stands for the one that is installed, and needs pip. Exit code 1 when something failed.
"""
import base64
import csv
import hashlib
import io
import os
import pathlib
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
SITE = f"ditto/env/lib/python{sys.version_info[0]}.{sys.version_info[1]}/site-packages"
failed = 0


def check(what, right, detail=""):
    global failed
    failed += not right
    print(f"{'PASS' if right else 'FAIL'}  {what}{f'  ({detail})' if detail != '' and not right else ''}", flush=True)


def checksum(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


class Bench:
    """A folder to install into, and one with what is installed, whose name has all that a user's can have."""

    def __init__(self, work):
        self.home = os.path.join(work, "home")
        self.root = os.path.join(self.home, "avatars", "engine")
        self.files = os.path.join(work, "J\u00f6rg & [Co] 'x' $HOME (1)", "downloads")
        os.makedirs(self.files)
        os.makedirs(self.home)

    def start(self, *words, **more):
        return subprocess.Popen(["bash", os.path.join(HERE, "install.sh"), "~/avatars/engine", *words], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, cwd="/", env={"HOME": self.home, "PATH": "/usr/bin:/bin", "LANG": "C.UTF-8"}, **more)

    def run(self, *words):
        """Returns the exit code, what was printed, and the last line of the faults."""
        process = self.start(*words)
        # `communicate` would close stdin at once, and that ends it.
        out, err = process.stdout.read(), process.stderr.read()
        code = process.wait()
        process.stdin.close()
        return code, out, (err.strip().splitlines() or [""])[-1]

    def path(self, *names):
        return os.path.join(self.root, *names)

    def isin(self, file):
        return checksum(file) in self.run("has")[1].split()

    def python(self, *words):
        return subprocess.run([self.path("ditto/env/bin/python"), "-I", "-B", *words], capture_output=True, text=True)

    def archive(self, name, extra=()):
        """A Python as it is fetched: the one that runs this, seen from a folder of its own."""
        import pip
        path = os.path.join(self.files, name)
        with tarfile.open(path, "w:gz") as tar:
            def add(entry, content=b"", **more):
                info = tarfile.TarInfo(entry)
                info.size = len(content)
                for key, value in more.items():
                    setattr(info, key, value)
                tar.addfile(info, io.BytesIO(content))
            add("python/bin/python", type=tarfile.SYMTYPE, linkname=os.path.realpath(sys.executable))
            add("python/pyvenv.cfg", f"home = {os.path.dirname(os.path.realpath(sys.executable))}\ninclude-system-site-packages = false\n".encode())
            tar.add(os.path.dirname(pip.__file__), f"python/{SITE.removeprefix('ditto/env/')}/pip", filter=lambda one: None if "__pycache__" in one.name else one)
            for entry, content in extra:
                add(entry, content)
        return path

    def wheel(self, package, version, files, records=True):
        """A finished package. `files` is (name, content, its kind and rights)."""
        path = os.path.join(self.files, f"{package}-{version}-py3-none-any.whl")
        info = f"{package}-{version}.dist-info"
        files = [*files, (f"{info}/METADATA", f"Metadata-Version: 2.1\nName: {package}\nVersion: {version}\n", 0o100644),
                 (f"{info}/WHEEL", "Wheel-Version: 1.0\nGenerator: check\nRoot-Is-Purelib: true\nTag: py3-none-any\n", 0o100644)]
        rows = io.StringIO()
        for name, content, _ in files:
            digest = base64.urlsafe_b64encode(hashlib.sha256(content.encode()).digest()).rstrip(b"=").decode()
            csv.writer(rows, lineterminator="\n").writerow((name, f"sha256={digest}", len(content)))
        rows.write(f"{info}/RECORD,,\n")
        with zipfile.ZipFile(path, "w") as archive:
            for name, content, mode in [*files, *([(f"{info}/RECORD", rows.getvalue(), 0o100644)] if records else [])]:
                entry = zipfile.ZipInfo(name)
                entry.external_attr = mode << 16
                archive.writestr(entry, content)
        return path


def about_python(bench):
    code, out, _ = bench.run("has")
    check("at first nothing is in", (code, out) == (0, ""), (code, out))
    good = bench.archive("python.tar.gz")
    code, _, said = bench.run("python", good, "0" * 64)
    check("a Python with another checksum is not unpacked, with a sentence", code == 3 and said.endswith("was not used.") and not os.path.exists(bench.path("ditto/env")), said)
    code, _, said = bench.run("python", good, checksum(good))
    check("Python is unpacked and can run", code == 0 and bench.python("-m", "pip", "--version").returncode == 0 and bench.isin(good), said)
    hostile = bench.archive("hostile.tar.gz", [("python/../../../outside", b"x")])
    code, _, said = bench.run("python", hostile, checksum(hostile))
    outside = [str(one) for one in pathlib.Path(bench.home).rglob("outside")]
    check("an archive that leads out of its folder is a fault, and the Python that is there stays", code != 0 and outside == [] and bench.isin(good), (code, said, outside))


def about_packages(bench):
    code_of = ("demo/__init__.py", "SAYS = 'one'\n", 0o100644)
    one = bench.wheel("demo", "1.0", [code_of, ("demo/old.py", "", 0o100644)])
    code, _, said = bench.run("package", one, checksum(one))
    check("pip installs a package from a folder with any name", code == 0 and bench.python("-c", "import demo; print(demo.SAYS)").stdout == "one\n" and bench.isin(one), said)
    check("nothing is compiled beforehand", not [*pathlib.Path(bench.path(SITE, "demo")).rglob("*.pyc")])
    code, _, said = bench.run("package", one, checksum(one))
    check("it can be repeated", code == 0 and bench.isin(one), said)
    two = bench.wheel("demo", "2.0+cu128", [("demo/__init__.py", "SAYS = 'two'\n", 0o100644)])
    code, _, _ = bench.run("package", two, "0" * 64)
    check("another checksum: it is not installed", code != 0 and not bench.isin(two))
    code, _, said = bench.run("package", two, checksum(two))
    names = sorted(name for name in os.listdir(bench.path(SITE)) if name.startswith("demo"))
    check("a new version leaves nothing of the old one", code == 0 and names == ["demo", "demo-2.0+cu128.dist-info"] and not os.path.exists(bench.path(SITE, "demo/old.py"))
          and bench.isin(two) and not bench.isin(one), (said, names))
    # As if it had been broken off: a part of it is there, without a record.
    os.remove(bench.path(SITE, "demo-2.0+cu128.dist-info/RECORD"))
    pathlib.Path(bench.path(SITE, "demo/__init__.py")).write_text("SAY")
    check("one that is there only in part does not count", not bench.isin(two))
    code, _, said = bench.run("package", two, checksum(two))
    check("and is installed over it", code == 0 and bench.python("-c", "import demo; print(demo.SAYS)").stdout == "two\n" and bench.isin(two), said)

    files = [("big_libs/__init__.py", "", 0o100644), ("big_libs/lib.so", "kept", 0o100755), ("big_libs/lib_win_a.so", "left out", 0o100755),
             ("big_libs/lib_win_b.so", "left out", 0o100755), ("big_libs/lib_sm80.so.1", "left out", 0o100755)]
    big = bench.wheel("big_libs", "3.0", files)
    left_out = ("big_libs/lib_win_*", "big_libs/lib_sm80.so*")
    code, _, said = bench.run("package", big, "0" * 64, *left_out)
    check("the same of one that is unpacked here: another checksum", code == 3 and said.endswith("was not used.") and not os.path.exists(bench.path(SITE, "big_libs")), said)
    for again in ("", ", also a second time"):
        code, _, said = bench.run("package", big, checksum(big), *left_out)
        there = sorted(os.listdir(bench.path(SITE, "big_libs"))) if code == 0 else []
        check(f"what nobody needs is left out{again}", there == ["__init__.py", "lib.so"] and os.access(bench.path(SITE, "big_libs/lib.so"), os.X_OK) and bench.isin(big), (code, said, there))
    with open(bench.path(SITE, "big_libs-3.0.dist-info/RECORD"), newline="") as rows:
        noted = [row[0] for row in csv.reader(rows)]
    lies = [name for name in noted if not os.path.exists(bench.path(SITE, name))]
    check("its record names what is there, and nothing else", lies == [] and len(noted) == len(set(noted)) == 6, (noted, lies))
    done = bench.python("-m", "pip", "uninstall", "-y", "big-libs")
    check("pip knows it, and can take all of it out", done.returncode == 0 and not [name for name in os.listdir(bench.path(SITE)) if name.startswith("big")], done.stderr)
    check("then it counts as missing", not bench.isin(big))

    for what, entry in (("a way up", ("bad/../../../out.py", "x", 0o100644)), ("a whole path", ("/tmp/out.py", "x", 0o100644)), ("a way of Windows", ("bad\\..\\out.py", "x", 0o100644)),
                        ("a drive", ("C:/out.py", "x", 0o100644)), ("a link", ("bad/out.py", "/etc/passwd", 0o120777)), ("a folder for elsewhere", ("bad-1.0.data/scripts/out.py", "x", 0o100755)),
                        ("a file that Python runs at each start", ("out.pth", "import os", 0o100644))):
        before = sorted(os.listdir(bench.path(SITE)))
        bad = bench.wheel("bad", "1.0", [("bad/__init__.py", "", 0o100644), ("bad/more_win.so", "", 0o100644), entry])
        code, _, said = bench.run("package", bad, checksum(bad), "bad/more_win*")
        check(f"{what} in a package: nothing of it is unpacked", code == 3 and sorted(os.listdir(bench.path(SITE))) == before and not bench.isin(bad), (code, said))
    bare = bench.wheel("bare", "1.0", [("bare/__init__.py", "", 0o100644)], records=False)
    check("one without a record is refused", bench.run("package", bare, checksum(bare), "bare/none*")[0] == 3 and not os.path.exists(bench.path(SITE, "bare")))


def about_files(bench):
    model = os.path.join(bench.files, "a model.onnx")
    pathlib.Path(model).write_bytes(b"weights")
    place = "ditto/models/deep/a_model.onnx"
    code, _, said = bench.run("file", model, "1" * 64, place)
    check("a model with another checksum does not get its name", code == 3 and "a model.onnx is not" in said and not os.path.exists(bench.path(place)), said)
    code, _, said = bench.run("file", model, checksum(model), place)
    first = checksum(model)
    check("a model gets its place", code == 0 and pathlib.Path(bench.path(place)).read_bytes() == b"weights" and bench.isin(model), said)
    pathlib.Path(model).write_bytes(b"other weights")
    bench.run("file", model, checksum(model), place)
    check("another one in the same place: only that is in", bench.run("has")[1].split().count(first) == 0 and bench.isin(model))
    os.truncate(bench.path(place), 0)
    check("an empty file does not count", not bench.isin(model))
    check("no file is put outside", [bench.run("file", model, checksum(model), one)[0] for one in ("../out", "a/../../out", "/out", "a//b")] == [3] * 4)
    check("a step that is not known is a fault", bench.run("other")[0] == 3)


def about_the_end(bench):
    pipe = os.path.join(bench.files, "never ends")
    os.mkfifo(pipe)
    held = os.open(pipe, os.O_RDWR)
    try:
        process = bench.start("python", pipe, "0" * 64)
        time.sleep(1)
        group = [one for one in os.listdir("/proc") if one.isdigit() and group_of(one) == process.pid]
        is_running = process.poll() is None and len(group) > 2
        process.stdin.close()
        code = process.wait(5)
        time.sleep(0.3)
        left = [one for one in group if os.path.exists(f"/proc/{one}") and group_of(one) == process.pid]
        check("when the pipe closes, all of it ends at once", is_running and code == -signal.SIGKILL and left == [], (group, code, left))
    finally:
        os.close(held)


def group_of(pid):
    try:
        with open(f"/proc/{pid}/stat") as file:
            return int(file.read().rsplit(")", 1)[1].split()[2])
    except OSError:
        return None


def main():
    with tempfile.TemporaryDirectory(prefix="verify-install-", dir=sys.argv[1] if len(sys.argv) > 1 else None) as work:
        bench = Bench(work)
        for part in (about_python, about_packages, about_files, about_the_end):
            part(bench)
    print("all passed" if failed == 0 else f"{failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
