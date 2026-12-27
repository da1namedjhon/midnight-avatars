# Files that come along with the app

Films of the avatars, `avatar-<name>.zip`, their pictures in HD, `avatar-<name>-hd.zip`, and `depth.onnx`, which the face needs for a clip that reacts. The
setup copies them from here, checks each by its size and SHA-256, and fetches none of them. Where they come from and under which licence they stand is in
[NOTICE.md](../NOTICE.md). `depth-LICENSE.txt` is the licence of `depth.onnx`.

Every film and every sound in the files of the avatars says, where programs can read it, that AI made it.

The HD files are for full screen on the PC. They can be left out: an avatar works without its own, only not in HD.

A file of more than 45 MB lies here in parts, `.1`, `.2` and so on, because GitHub takes no file of more than 100 MB. One after the other they are the whole
file. The checksums are in `samples/<name>/about.json` and in [avatar-engine/files.json](../avatar-engine/files.json).
