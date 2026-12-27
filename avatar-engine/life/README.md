# What the page moves a face by

The page moves the head and the eyes of a talking face on top of what its clip does: small movements and breathing, a
nod, looks aside, blinks and a wink. The shader that draws them needs to know how near everything on the face is, and
where its eyes are in every picture. `make.py` finds that out, once for each clip, on the processor. Nothing is
downloaded or sent anywhere.

The server runs it by itself, in the background, for a face that has nothing yet: `server/avatar/life.ts`. A face
without it, or a computer on which this is not installed, moves as its clip does.

## Install

It comes with the avatar engine: the part Face in the setup of the app. It uses the Python of that engine and one more
file, `depth.onnx`. This is how that one was made from Depth Anything V2 Small, for whoever wants to make it again:

1. Download `config.json`, `preprocessor_config.json` and `model.safetensors` (99 MB) of
   [depth-anything/Depth-Anything-V2-Small-hf](https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf) into a
   folder of their own. SHA-256 of `model.safetensors`:
   `3152477ce0d8d6978d76b995120de97cb5b928701fd0f817769f59e249a16b70`.
2. With a Python that has `torch`, `transformers` and `onnx` (tried with 2.6, 5.2 and 1.24; the versions for the
   processor will do):

       python -I avatar-engine/life/export.py --model <that folder> --out depth.onnx

In the Linux of the app it lies in `~/midnight-avatars/avatar-engine/life`. What was made for a face stays in the folder
`life` beside its clip, and can be deleted at any time.

| Part | Licence |
|---|---|
| Depth Anything V2 Small | Apache-2.0 (only the small one is; the larger ones are not free for every use) |

What finds the face and its eyes comes with the avatar engine.

## The command

    ~/midnight-avatars/avatar-engine/ditto/env/bin/python -I -u avatar-engine/life/make.py \
        --root ~/midnight-avatars/avatar-engine --face <the folder that idle.webm lies in>

A few seconds for a clip of 132 pictures, on four threads and with half a gigabyte of memory. It ends when its stdin
closes, so it needs one that stays open. The
last line on stdout says what became of it; exit codes are 0 done, 1 failed, 47 not installed. A failure with
`"about":"clip"` is because of the clip, such as one in which no face is found, and would be the same again. One without may
pass, as when there is too little memory.

## What it makes

A folder `life`, whole or not at all. When it cannot be made because of the clip, the server puts only a `failed.json` with
the reason in it, and does not try that clip again; delete the file to have it tried once more. After any other failure it
is tried again by itself, after the next start of the app.

`depth.png`, 192 x 192, made from the first picture of the clip:

| Colour | What it says |
|---|---|
| red | how near the face is, before the axis that a head turns on |
| green | what goes along with the head: hair, hats and horns too, less and less below the chin |
| blue | what rises with a breath |

Each fades out in the background and not on the person, and none is so steep that a nod could fold one part over another.
Where the network sees no head, a dome over the points of the face takes the place of its depth.

`life.json` begins with `{"format":1,"clip":<size of baked/clip.npz>,`. It counts only for the clip of that size, so
nothing old is used after a clip was replaced. All its numbers are whole, ten thousand to one:

| Field | What it is |
|---|---|
| `frames` | the pictures of the clip, counted once |
| `reach`, `neck` | how far the nearest point lies before the axis, and where the neck is |
| `stands` | four numbers a picture: the matrix that leads from there to the first one |
| `shut` | for each picture, how far the clip itself has the eyes shut, in percent |
| `eyes` | `null` when they are to stay as they are, or else: |
| `eyes.rows` | 18 numbers for each eye in each picture, see `EyePlace` in `page/voice-face-life.ts` |
| `eyes.gaze` | how far the irises can go to the left, to the right, and up or down |
| `eyes.blink`, `eyes.wink` | whether the page can shut them, and which one can wink; `null` when none can |
| `eyes.hidden` | only there for a face that is seen almost from the side: which eye the nose hides for the most part; that one only blinks |
| `why` | what is missing, in words |

One set does for all moods of a face, because their clips have the head in the same place, picture by picture, and the lids
nearly so. In a smile, an amused and a thinking face the irises or the lids around them are elsewhere: there the page does
not move the irises.

## The eyes

`sight.py` takes the lids from the points of the face (`../finder.py`) and the irises from what is not white between them. The
eyes stay as the clip has them when one of the two is shut all the time or covered by hair, a patch or dark glasses, which
its colours say, or when no iris can be told from the white. When that is so for one of them, as with a cloudy eye, the
middle of its opening is moved
instead, and the other one winks. An iris that lies in its corner cannot go further that way, and only half as far the other
way, where it would uncover a place without any white to fill it with.

A head can be turned so far that the nose hides most of the far eye. The points around it then lie on the lashes as much as on
the eye, but what is in the middle of them is surely eye. The colours of that spot and of what lies around it say how far
the rest goes, in every picture. `eyes.hidden` names that eye. In a blink its lid comes down behind the nose, at the same time
as the other one, and that is all it does, because too little of it is seen. The other eye alone looks aside and winks:

- It looks only away from the corner that its iris lies towards. The eyes of such a face look back from where the head is
  turned to, and further that way no eye goes. It goes as far as what lies beside the iris there can fill the place, stretched
  to twice its width at most, and not up or down, where the lashes before it would go along. When the iris cannot be told from
  the white, or there is less room than is worth it, nothing looks aside.
- It winks as slowly as in a long blink, because what is seen of the hidden eye has to be noticed as open. On a small picture
  of the face it still looks much like a blink.

That is asked for: the points of that eye are less than half as wide as those of the other one, or at most three quarters
when it is not seen well. The other one is seen as well as ever, and the colours of the far one differ from those around it.
Otherwise neither eye does anything, because the near
one alone would wink at every blink.

## Checks

    ~/midnight-avatars/avatar-engine/ditto/env/bin/python -I -u avatar-engine/life/verify.py [--face <prepared face>]

`tests/server/verify-voice-face-life.mjs` checks the part in the server.
