# The avatars that come with the app

Thirteen avatars, each in a folder of its own. They are generated drawings of nobody real, and their characters are made up.

| File | What it is |
|---|---|
| `about.json` | its place in the list (the first is the default), its name, its voice (one of Kokoro's), what drifts over the picture, the colour its name is written in, and a line for choosing. `film` is the film file that belongs to it: its name, its bytes and SHA-256, the pictures in its clip, and in `unpacked` the bytes of the folder that is made of it. `hd` says the same of the file with its HD |
| `picture.jpg` | the picture for choosing, 512 x 512. In the file stands that it was made by AI, as XMP (`DigitalSourceType`): a new one needs that too |
| `persona.txt` | who it is and how it talks. The model reads this with every reply, so it has at most 600 characters. |
| `story.md` | more about it, in parts with a heading, which it looks up when the talk comes to it. A talk begins with the part about greeting. |

These folders are the list: there is no other one. What a user changes later is changed in their own copy, never here.

## Their films

The films are not in here, but in the folder `files` of the app, as `avatar-<name>.zip`. GitHub takes no file of more than 100 MB, so the large ones
lie there in parts, `avatar-vesper.zip.1` and so on.
`avatar-engine/bring.py` makes a face of such a file and says in its head what is in it. An avatar needs its films: none of them can be used from
`picture.jpg` alone.

Beside each lies `avatar-<name>-hd.zip`, in parts as well where it is large. It has the same clips as sharp pictures for full screen. The app unpacks it
with `bring.py --hd` once the avatar is there, and the avatar can be used without it.

## How they were made

The pictures were drawn by an image model, and a video model made a calm clip of each, in which it moves a little. A program of our own
bent the pictures of that clip into the moods, and Ditto measured the face in all of them. The small sounds, such as a laugh or a sigh,
were made with Chatterbox from a voice of Kokoro. [NOTICE.md](../NOTICE.md#used-to-make-the-avatars-that-come-with-the-app) names every model and
its maker.

`avatar-engine/pack.py` made the film files from the lossless pictures, and `picture.jpg` is the first of those. The personas and stories were written
for this app by Claude.

All of them were made in the same way. These differ in something:

| | |
|---|---|
| Vesper | The default. Her clip has 337 pictures (13.5 s), those of the others 132 (5.3 s), so her file is much larger. |
| Seraphine | Has no `thinking` mood and stays calm instead. She looks to the side, so one eye is partly hidden. |
| Jade | Has no `thinking` mood and stays calm instead. |
| Zed | Nothing drifts over his picture. |
| Morrow | Has no `thinking` mood and stays calm instead. Nothing drifts over his picture. |

## Adding or changing one

Change the files here, then run `avatar-engine/verify-films.py` with the Python of the engine. It looks whether everything is there and within its
limits, and with `--films <folder>` whether the film files are the ones named here.
