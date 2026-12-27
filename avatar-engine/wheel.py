"""Put one package into the Python that runs this, from its finished wheel, and print where its dist-info is.

  wheel.py <wheel> <sha256> [<name>...]

pip does it, by checksum, without an index, without looking for other packages and without building anything. Only a wheel of which some
files are to be left out is unpacked here, because pip cannot do that, and deleting them afterwards would not make the disk of the Linux
any smaller. A <name> is that of a file in the wheel, in which * stands for anything. Such a package gets the same record of its files as from
pip, without those that are not there.

An earlier version is taken out first, and so is what a break has left of this one.
"""
import csv
import fnmatch
import hashlib
import io
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import sysconfig
import tempfile
import zipfile

SITE = sysconfig.get_path("purelib")
# What is not finished yet lies here.
WORK = os.path.join(SITE, ".unpacking")
WRONG = 3


def refuse(message):
    """End with a sentence for the user."""
    print(message, file=sys.stderr)
    sys.exit(WRONG)


def plain(name):
    """The name of a package as all its spellings have it."""
    return re.sub(r"[-_.]+", "-", name).lower()


def remove(package):
    """Take out what is there of a package, as far as its record says, and the record last."""
    for info in sorted(os.listdir(SITE)):
        if not info.endswith(".dist-info") or plain(info.removesuffix(".dist-info").rsplit("-", 1)[0]) != package:
            continue
        record = os.path.join(SITE, info, "RECORD")
        if os.path.exists(record):
            with open(record, newline="") as rows:
                names = [row[0] for row in csv.reader(rows) if row]
            for name in names:
                path = os.path.normpath(os.path.join(SITE, name))
                # Programs lie beside the packages, but nothing lies outside of this Python.
                if path.startswith(os.path.join(sys.prefix, "")) and os.path.basename(path) != "RECORD" and os.path.lexists(path):
                    os.remove(path)
        shutil.rmtree(os.path.join(SITE, info))


def with_pip(wheel, checksum, package):
    """Have pip install it."""
    with tempfile.NamedTemporaryFile("w", suffix=".txt") as wanted:
        wanted.write(f"{package} @ {pathlib.Path(wheel).as_uri()} --hash=sha256:{checksum}\n")
        wanted.flush()
        # Its own words go to stderr: stdout has the answer.
        subprocess.run([sys.executable, "-I", "-B", "-m", "pip", "install", "--quiet", "--no-input", "--disable-pip-version-check", "--no-cache-dir",
                        "--no-index", "--no-deps", "--only-binary=:all:", "--require-hashes", "--ignore-installed", "--no-compile",
                        "--no-warn-script-location", "-r", wanted.name], check=True, stdout=sys.stderr)


def folder_of(entry, name):
    """The folder at the top that a file of a wheel is in. Refuses names that lead elsewhere, and what is no plain file."""
    parts = entry.filename.split("/")
    kind = stat.S_IFMT(entry.external_attr >> 16)
    if ("\\" in entry.filename or ":" in entry.filename or len(parts) < 2 or any(part in ("", ".", "..") for part in parts)
            or parts[0].endswith(".data") or kind not in (0, stat.S_IFREG)):
        refuse(f"{name} has something in it that does not belong there, so nothing of it was used.")
    return parts[0]


def without(wheel, checksum, info, left_out):
    """Unpack it here, without the files that nobody needs."""
    name = os.path.basename(wheel)
    with open(wheel, "rb") as file:
        # Python 3.10 has no `hashlib.file_digest` yet.
        found = hashlib.sha256()
        while part := file.read(1 << 20):
            found.update(part)
    if found.hexdigest() != checksum:
        refuse(f"{name} is not the file that this app expects, so it was not used.")
    shutil.rmtree(WORK, ignore_errors=True)
    with zipfile.ZipFile(wheel) as archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        folders = {folder_of(entry, name) for entry in entries}
        kept = [entry for entry in entries if not any(fnmatch.fnmatchcase(entry.filename, one) for one in left_out)]
        if f"{info}/RECORD" not in {entry.filename for entry in kept}:
            refuse(f"{name} is no finished package.")
        for entry in kept:
            target = os.path.join(WORK, entry.filename)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with archive.open(entry) as source, open(target, "xb") as file:
                shutil.copyfileobj(source, file, 1 << 20)
            os.chmod(target, 0o755 if entry.external_attr >> 16 & 0o111 else 0o644)
        rows = list(csv.reader(io.TextIOWrapper(archive.open(f"{info}/RECORD"), "utf-8", newline="")))
    there = {entry.filename for entry in kept}
    with open(os.path.join(WORK, info, "INSTALLER"), "w") as file:
        file.write("midnight-avatars\n")
    with open(os.path.join(WORK, info, "RECORD"), "w", newline="") as file:
        csv.writer(file, lineterminator="\n").writerows([*(row for row in rows if row and row[0] in there), (f"{info}/INSTALLER", "", "")])
    # The dist-info last: only with that is the package there.
    for folder in sorted(folders, key=lambda one: one == info):
        shutil.rmtree(os.path.join(SITE, folder), ignore_errors=True)
        if os.path.isdir(os.path.join(WORK, folder)):
            os.replace(os.path.join(WORK, folder), os.path.join(SITE, folder))
    shutil.rmtree(WORK)


def main():
    wheel, checksum, *left_out = sys.argv[1:]
    distribution, version = os.path.basename(wheel).split("-")[:2]
    info = f"{distribution}-{version}.dist-info"
    remove(plain(distribution))
    if left_out:
        without(wheel, checksum, info, left_out)
    else:
        with_pip(wheel, checksum, plain(distribution))
    print(os.path.join(SITE, info, "RECORD"))


if __name__ == "__main__":
    main()
