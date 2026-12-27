# The avatar engine

Draws the face that speaks along with the live voice. It takes the WAV of one piece of
speech and answers with numbered JPEG pictures, 25 for each second of sound. The sound
itself never passes through it: the page plays that, and shows each picture when its
moment on the audio clock comes. Two faces can be up at once and talk in turn, see "Two faces".

`server/avatar/voice-face.ts` starts it in WSL when a voice session runs and the face
is shown, and ends it when the face is hidden, the session ends, or nothing was said for
ten minutes. Nobody needs to start it by hand.

It draws with Ditto (`digital-avatar/ditto-talkinghead`), which moves the mouth of a clip as
well as that of a single picture. It opens no window and no port.

## Install

In the folder of the app, in a terminal of Windows:

    node server/setup/cli.ts check
    node server/setup/cli.ts install face

The setup on the page of the app does the same. Nothing has to be prepared in WSL. This brings in a small Linux of the app's own, called `MidnightAvatars`, whose
disk lies in the folder `linux` of the app's data. It fetches what `files.json` lists, 11 GB, puts it in there, makes the engines for the
card, and draws a few pictures as a test. It can be broken off with Ctrl+C at any moment, and the same command goes on from there.
Without WSL it says so, and `prepare-windows` in the place of `install face` has Windows set that up. `remove face` takes away the Linux with all
that is in it; the avatars stay. With `--verbose` it prints everything that is noted on the way.

It needs an RTX card with 8 GB, a driver from 572.61 on, Windows 11 or Windows 10 from version 21H2 on, a PC with 16 GB of memory, and for the
time of the install 17 GB free on the drive, of which it takes 14 in the end:

| Part | Version | To fetch | On disk |
|---|---|---|---|
| Ubuntu Base | 24.04.5 | 30 MB | 0.1 GB |
| Python, built to stand alone | 3.10.22 | 29 MB | 0.1 GB |
| PyTorch, TensorRT, CUDA libraries and the other packages | in `files.json` | 8.6 GB | 9.9 GB |
| Ditto and the models | fixed by SHA-256 | 2.4 GB | 2.4 GB |
| the engines | made here | | 0.4 GB |

Everything is fetched by Windows and checked there. `install.sh` puts it in, one file after the other, and needs neither a network nor root; its
head says how. What is in is deleted from the downloads. The 5.7 GB of TensorRT get by with 1.4 GB, because `wheel.py` leaves out what is for
building on Windows and for the cards of data centres (`leaveOut` in the list).

A file that lies in the folder `downloads` of the app's data under its name in the list, with the right checksum, is not fetched. One without an
address in the list, `depth.onnx`, comes along with the app in its folder `files`.

Whoever has the engine in a Linux of their own names that as `distro` under `parts`, `voice-face` in `settings.json`. The app then uses that one, and
its setup installs none.

In that Linux of the app the engine lies in `~/midnight-avatars/avatar-engine`. Of Windows it sees only the folder of the
avatars, in which it writes, and this one, which it cannot change; while it is installed also the downloads, to read. It can start no program of
Windows. Nothing is downloaded later: both scripts run without a network.

### The engines

The last step of the install turns Ditto's three heavy networks into TensorRT engines for this
graphics card. PyTorch alone is too slow for them: with it the first picture came after 0.6 s,
and pictures came too late. The step takes about two minutes on a fast PC, much longer on a laptop, and 8 GB of normal memory, and it
needs the card. Each of the three that is finished is kept when it is broken off. The engines are kept in
`~/midnight-avatars/avatar-engine/ditto/engines/<card>-trt<version>-r<recipe>` and are shared by all faces.

They have to be made again after a change of the graphics card or of the TensorRT version. The
service then says so instead of starting, and `install face`, run again, does it. A new graphics
driver alone does not need it.

## Files

| File | What it does |
|---|---|
| `files.json` | all that is fetched, with address, size and SHA-256; `server/setup/face.ts` works from it |
| `install.sh`, `wheel.py` | the part of the install that runs in the Linux of the app |
| `trial.py` | the test at its end: draws a face, makes it speak, and counts the pictures |
| `verify-engines.py` | checks that building goes on where it was broken off, with a stand-in for what builds; needs no card |
| `verify-install.py` | checks of these two with small files of its own; needs no card |
| `serve.py` | the service: takes sentences, sends pictures, and has one face up or two |
| `motion.py` | speech to the movement of the mouth, the brows and the head |
| `upper.py` | what of that the brows do, and which way the head would turn |
| `drawing.py` | mouth and brows onto the pictures of the face |
| `faces.py` | what Ditto measures in the pictures of a face, once for each face and mood |
| `engines.py` | makes and loads the TensorRT engines |
| `networks.py` | loads Ditto's networks |
| `prepare.py` | makes a face from one picture or a clip, and a mood of a face from a clip |
| `bring.py` | makes a face of a film file, and with `--hd` gives it its sharp version from an HD file, which is how the avatars that come with the app get theirs; needs no card |
| `pack.py` | makes such a film file, or with `--hd` such an HD file, of a face that was made from a clip |
| `made_by_ai.py` | the mark in a file that AI made it, which `pack.py` writes, and `bring.py` where a film has it |
| `verify-films.py` | checks of these three; needs no card |
| `finder.py` | finds the face in a picture and follows it through a clip |
| `upload.py` | checks an upload and cuts it to the head |
| `lids.py` | paints the closing eyelids of a face made from one picture, so that it can blink |
| `sharp.py`, `weights/` | the two small networks that make a picture larger; see "The sharp version" |
| `hd.py` | makes the sharp version of a clip or of a picture |
| `hd_live.py` | speaks in large pictures while someone wants them and the computer is fast enough |
| `light.py` | of each picture only the mouth, small, for a slow line (Light mode) |
| `card.py` | lets one of all these use the graphics card at a time, and within the service what speaks and what is loaded beside it take turns |
| `wire.py` | the records both sides speak over stdin and stdout |
| `life/` | what the page needs to move the head and the eyes of a face; see `life/README.md` |
| `verify.py` | checks of how a face is found and cut out, of its moods, its brows and its sharp version, and of two faces in one service; needs no card, except to speak with a given face |

The scripts open no port, and end when their stdin closes, whatever the server did.

## Faces

A face is made of one picture, or of a clip of up to 20 s in which it looks at the viewer and
says nothing. A clip is cut to 640 x 640 and plays forwards and backwards while nothing is said;
a sentence begins on the picture that is being shown. A picture is cut to 768 x 768, and the page
lets it sway and blink. Both speak the same way: only a soft oval over mouth and chin is drawn
anew, and the brows while they move; everything else stays the picture's own.

A picture may have up to 40 megapixels. `finder.py` looks for the face in a small copy of it, and then in
smaller and smaller parts; it is seen from 80 pixels on, brows to chin, and with the head leaning to a side by
35 degrees. Of several the largest is taken. The face is cut out of the picture itself. Three small networks do this
on the processor: BlazeFace says where a face may be, FaceMesh whether it is one, and `landmark203.onnx`, from Ditto's
own weights, puts 203 points on it. Everything else goes by these. Only while a clip is measured does the third one run on
the card.

Three things it cannot do by itself, and `prepare.py` has an option for two of them:

- **A face that is not found**, as some drawings are, can be shown to it: `--frame <x> <y> <width> <height>`, a frame
  from ear to ear and from the brows to the chin, in shares of the picture. It need not be exact. It also says which of two
  faces is meant.
- **Clear glasses** are not noticed, and the painted lids of a face made from one picture would lie over their rims. With
  `--no-lids` none are painted, and the face does not blink. Dark glasses, a patch or hair over an eye are noticed by their
  colours, and such a face gets none.
- When the head is turned so far that **the nose hides most of one eye**, there are no painted lids. A clip of such a face can
  blink, see `life/README.md`.

`prepare.py` measures the pictures of a face when it makes it. A face that only has its pictures, in
`baked/full_imgs`, is measured the first time the service starts with it, which takes about 8 s longer that once.

A further clip of a face lies exactly on the first when it is made with `--like <folder of the
face>`: each clip is cut around its own first picture, which would put two a few pixels apart.
Clips that were made from the face's own `picture.jpg` are cut already, stay whole, and lie on the
picture and on each other.

### Moods

A face that was made from a clip can also smile, think, and look concerned, surprised or amused. Each mood is the face's
own clip with another expression: the same pictures in the same order, changed a little, so that
pose, hair and blinks are the same in every picture.

This version does not make such clips. When you have one from elsewhere, `prepare.py` makes of it
what the service can use:

    ~/midnight-avatars/avatar-engine/ditto/env/bin/python -I avatar-engine/prepare.py --root ~/midnight-avatars/avatar-engine \
        --mood smile --source <clip> --like <folder of the face> --out <folder of the face>/moods/smile

`smile`, `thinking`, `concerned`, `surprised` and `amused` are the moods there are. The face has to be hidden meanwhile,
as this needs the card; it takes half a minute. The clip gets the cut of the face and Ditto's
squares from the neutral clip, so the drawn mouth does not move when the mood changes. A clip with
another number of pictures, or one that does not lie on the neutral one, is refused. A finished mood
is a folder with `idle.webm`, which the page plays, and `clip.npz`, which the service loads the next
time it starts.

Beside the files of a face, its folder has

| | |
|---|---|
| `moods/<mood>/` | the moods it has |
| `clip/` | for a face made from one picture: a calm clip of it, a whole face by itself with moods of its own. It is the face once the file `clip/used` is there; the picture stays beside it. |
| `large.png` | for a picture: the cut as it was uploaded, when it shows at least 960 pixels |
| `hd/` | the sharp version of the clip or picture beside it; also in `clip/` and in each folder of a mood |
| `light/` | the calm clip and the picture in the small copies of Light mode; also in `clip/` |

The page says with each sentence which mood it is spoken in, and which one it shows at that moment.
The first 8 pictures lead over from one to the other, and the first 16 when a smile, `smile` or `amused`,
comes or goes: one that is there at once looks put on. Between a smile and `surprised` it is 8, because surprise
is quick. The mouth moves with the sound from the first picture on either way. They are not two finished pictures laid over each other, which shows the corners of the
mouth twice: what Ditto draws the mouth from is mixed instead, and the mouth is drawn once. A mood the
face does not have is the neutral one, so a face without moods, one with some and one with all of them
work the same way.

A mood stays to the end of its sentence, unless that says `"ease": 0.35`. Then it is there in full until 1.8 s after the beginning, falls
softly within 1.5 s to 0.35 of it, and stays there; what is missing is the neutral mood. The next sentence can begin with what was left,
`"from": "smile", "fromLevel": 0.35`. On the way into a third mood a picture is then made of three, otherwise of two or one. `mixture` in
`serve.py` has it all. Without the two words nothing changes.

### Brows and head

Ditto works more out of a sentence than the mouth. The brows lift on stressed words and sink between them, and the head turns.

**The brows** are drawn with every sentence. Ditto moves them by a tenth of what they can do, so they are made three times larger, up to
a limit (`FURTHEST` in `upper.py`) at which every face that was tried still looks like itself. What counts is not where Ditto has them but how
far that is from their average, or a face would frown all the time. The average of a sentence is not known before its end, so it begins from
how Ditto's reference person holds the brows while speaking, which is the same for every voice (`HELD`), and follows what is heard, over 75
pictures. Against the average of the whole sentence, worked out for 36 sentences of 14 voices, that is the same course (correlation 0.99
on average, 0.90 in the worst) and as strong. The first and the last picture of a sentence have them as they were filmed.

What Ditto draws is a little softer than the clip, and that would be seen in the hair of a fringe. So its lines are made clearer (`crisper` in
`drawing.py`), and the drawn brows are laid on only where they move. That place is found once for each face and mood, when the face is loaded (`Painter.find_brows` in `drawing.py`): it is drawn with the brows at
their upper limit and at their lower one, and where those two differ they move. It is looked for from just above the upper lids up into the
forehead, so the eyes stay as they were filmed, and from the points Ditto has in the middle of the eyes, so it fits heads that lean or are
turned and goes along with the head through the clip. To compare each drawn picture with the clip instead was tried first: strands of hair
then went soft and sharp again within a few pictures. For the same reason the drawn brows are not taken off at once when they come to rest,
but within a second (`LINGER` in `upper.py`). The sharp version uses the same place, with a network of its own size on that part.

**The head** is not turned here. How the voice would turn it goes out with every picture, `pose`, in degrees against the clip and less its
average over 50 pictures, and it is for the page to turn the picture. So it is with the brows in Light mode, where only the mouth is sent. The header of
`serve.py` has all that is said with a picture.

`--brows off` leaves the brows as they were filmed. Every picture is then the same as before there were any, value for value.

### Two or three faces

When two or three avatars talk with the user, one process draws all of them. It starts with one, `--face`, as always. Then the server
says which faces are to be up, `{"type":"faces","asked":1,"faces":[{"id":"a","baked":<folder>},{"id":"b","baked":<folder>}]}`,
and names one with each sentence, `"face":"b"`. The service answers for each with `ready` or `failed`. The list can be sent again
at any time: a face that is in it stays as it is, one that is not is let go of with its sentences, and one that is new is
loaded. So changing one of them does not touch the others, and changing places loads nothing. The header of `serve.py`
has the records in full. Without such a list there is one face.

**What they share.** Ditto's networks, the engines, and what turns speech into movement (`Tools` in `serve.py`, `Brush` in
`drawing.py`) are there once. Each face has its own pictures, moods, size and mouth, and its own place in its clip. There is
one queue, and the sentences of all are drawn in the order they come.

**Loading beside a sentence.** The files are read and cut with four threads while the other face speaks. What needs the card is
done in pieces of at most five pictures, and `Turns` in `card.py` lets never more than one of them in between two batches of
the sentence. A face that is given up meanwhile stops at its next piece.

**Room.** The networks being shared, a further face keeps 7 MB on the card for itself. 1 GB has to be free there before it is
loaded (`FURTHER_GB` in `card.py`), with what PyTorch holds and does not use counted as free; that is worked out from the
sizes of the arrays, and not measured. In normal memory it takes what its pictures take, see the numbers below, which the
server checks. Without room it is `failed` with the reason, and the others go on. So it is with damaged files.

**What there is not.** No large pictures while more than one is up: those of the first are let go of when the second comes, and can be
had again when it goes. A face that was never measured is refused as the second, because measuring it takes
networks of its own, for which there is no room beside a face that speaks; used once alone it is measured, and can be the second
from then on.

### The sharp version (HD)

In full screen on the PC the face can be drawn in pictures of 1920 x 1920. Everywhere else, and
always until such pictures are there, it is drawn as described above. Every face can have a sharp
version; nothing is trained for it. It shows the same cut and the same pictures in the same order, so
that both sizes can take turns at any picture.

It is made with two small networks of our own, `weights/sharp.pt` and `weights/mouth-lively.pt`, trained on
AI-generated drawings. Should one be missing, the engine says so once in its log, `prepare.py --hd` for a clip is refused with the same sentence,
and a page that asks for large pictures is told that there are none. The face goes on in its normal pictures;
nothing else depends on them.

**The avatars that come with the app** have it ready-made. `files/avatar-<name>-hd.zip` has the large pictures of the calm clip and of every mood, packed as
films. The app unpacks it after the avatar itself. By hand:

    ~/midnight-avatars/avatar-engine/ditto/env/bin/python -I avatar-engine/bring.py \
        --hd --source <HD file> --out <folder of the face>

It needs no card and no network, and the face can speak meanwhile. The file belongs to the clips it was made for: with others it is refused, and the face
stays as it is. Broken off, it goes on with the clips that are missing. The pictures are the ones that were made here, on average 0.7 to 1.4 of 255 off, which is
mostly noise. The numbers are below, under "Measured". The same can be made for an avatar of your own, once it is in HD: see the head of `pack.py`.

**A clip of your own.** The app does it for the clip and all moods, with **Make HD** under **Edit avatars** in the voice settings. By hand, for one of them, with the
face hidden:

    ~/midnight-avatars/avatar-engine/ditto/env/bin/python -I avatar-engine/prepare.py --root ~/midnight-avatars/avatar-engine \
        --hd <folder with idle.webm: the face, its clip/, or one of its moods>

The noise of the clip is averaged out over seven pictures where nothing moves, `weights/sharp.pt` makes
each picture three times as large, and what the network took for noise, such as freckles, is put back
from the small one. `hd/` then has

| | |
|---|---|
| `clip.npz` | the large pictures, JPEG 92 |
| `idle.webm` | the film the page plays while nothing is said, VP9 |
| `picture.jpg` | the first one |
| `lids.png` | for a face made from one picture: the closed eyes, painted for the large one |
| `hd.json` | written last: without it, or when it names another clip than the one there now, there is no sharp version |

The large pictures are saved before the film is made of them. A step that was ended after that makes only
the film the next time; one that was ended earlier begins again.

**A single picture** is cut straight from the upload, in the same step that makes the face. When the cut
shows fewer than 960 pixels there is nothing to gain, and the face has no sharp version: a small picture
is never enlarged. Its face can get one all the same, through a calm clip.

**While it speaks.** The page says when it wants large pictures (`{"type":"hd","on":true}` on stdin), and
only then are they loaded. Ditto draws the mouth as always, `weights/mouth-lively.pt` makes that part four
times as large, and it is laid with the same soft oval onto the large picture of the clip. When
drawing or sending falls 0.3 s behind the sound, or less than 0.5 GB of the card is free, the next
pictures are small again, in the middle of a sentence too. It tries again after a minute, and after twice
as long each time, up to ten minutes. `hd_live.py` has these numbers at its top.

**Lips in time come first.** With `"pictures": "fewer"` a sentence has every second picture, in large ones too. Then, and on a computer that does not manage
all of the small ones, the service looks before each few pictures whether large ones would still be in time, going by how long the last ones took. If not,
they are small from there on. Where the computer is known to be too slow for the small ones already, it does not begin with large ones.

Both networks are small and the same for every face: in half precision they are 4 MB together. They make lines clean, and add nothing that the small
picture does not show.

### On a slower computer

25 pictures for each second of sound are more than every card manages, and a processor that is busy with the voice slows it down as well. So the
service measures how long five pictures take, from the moment it begins with them until they are sent, and where that is too long it draws
only every second one, every third or every fourth. It begins with the pictures it draws to warm up, goes on in every sentence, also in the
middle of one, and tries more again when there is much room for a while. The page shows each picture until the next one. Each change is said
once in the log.

The page tells it where the sound of a sentence is, and when that is over. Pictures that would come too late are not drawn: the service joins in where
the sound will be by then, and lets go of a sentence that nobody hears any more. Without that a slow card would fall further behind with each one.
Nothing of this changes anything where the pictures come in time.

A sentence can come with `"pictures": "all"`, and then every one is drawn whatever it takes, or with `"fewer"`, and then it is every second one
at most. The voice settings of the page have that as **Lip pictures**. When pictures in HD take too long they become small first, see above. None of this
has been measured on a slower card yet, only with a stand-in that takes its time.

### Light mode

A slow mobile line cannot take whole pictures: they are 15 to 20 Mbit/s. This version of the app answers only
the PC it runs on, so Light mode is not used yet. With `"light": true` a sentence is
drawn in every second picture only, and of each the box around mouth and chin is sent as a WebP of about 1.5 kB, with
`"at"` for where it belongs in the picture: 0.15 Mbit/s. The page lays it over the resting clip that it plays by itself.
There are no moods and no large pictures in it. `light.py` has the numbers at its top. Every other sentence is answered
as before.

The page then has a small copy of the calm clip too, of at most 370 kB. The server makes that one, with ffmpeg on the
processor (`../server/avatar/light-files.ts`), and keeps it in `light/` beside the clip; deleting that folder has it
made anew.

Prepared faces are kept in `.midnight-avatars\avatars` in your user folder, outside this one. The
picture that was uploaded is deleted once its face is made; the cut in `large.png` stays with the
face when it is large enough for a sharp version. Deleting a face deletes all that was made from it.
Only drawn or computer-generated faces are meant for this, and no real person's likeness without their consent.

## Measured on one 16 GB card

An NVIDIA card with 16 GB. Other cards were not measured.

| | a clip of 12 s, 640 x 640 | a picture, 768 x 768 |
|---|---|---|
| start until ready | 9 to 10 s | 6 to 8 s |
| sound in to first picture | median 118 ms, 95 % within 216 ms | median 114 ms, 95 % within 217 ms |
| pictures drawn per second (25 are needed) | 63, slowest sentence 54 | 65, slowest sentence 55 |
| five minutes in real time | 7575 pictures, none late | |
| an interruption is answered | after 2 ms at most, 20 of 20 clean | |
| graphics memory | 4.5 GB | 4.5 GB |
| normal memory | 4.5 GB | 2.7 GB |
| ended until the graphics memory is free | 0.5 s | 0.4 s |
| making the face | 32 s, 3.7 GB of normal memory | 12 s, 2.7 GB |

A picture of a clip takes 5.4 MB of normal memory while its face is loaded, a clip of 10 s 1.4 GB.
Three quarters of that is what Ditto draws the mouth from. For a face with moods it is calculated
when it is due, and a picture takes 1.4 MB in each mood; drawing five takes 62 ms then instead of 58.

The clip of 12 s with all three moods takes 4.4 GB of normal memory and is ready about 2 s later.
Measured beside a second loaded face, with every sentence in another mood than the one before: first
picture median 154 ms, 95 % within 271 ms (155 and 253 ms without moods); 53 pictures a second (56);
one minute in real time without a late picture; interruptions answered within 1 ms.

With five moods the service takes 5.2 GB of normal memory for a clip of 13.5 s
and 3.6 GB for one of 5.3 s, and 6.2 and 4.1 GB with the large pictures. Three moods are read at once, so the start hardly
takes longer than with three moods: 13.2 instead of 12.8 s for the clip of 13.5 s, on average of five starts of
each in turn, on a computer that had other work to do. The longer passage of a smile draws two more batches of five
pictures from two moods: about 4 ms more for each, and in large pictures 20 ms more of unpacking beside the drawing, of
the 200 ms there are. That is worked out, not measured in a conversation.

The numbers above are from before the brows were drawn too. On the processor, where five pictures take 6.1 s, the same five take as long with
them, within what that varies by; what is new, their place and their lines, is 5 to 40 ms of it. The card draws the five in 60 ms, so
that should be 1 ms more, and still some 60 pictures a second. When a mood fades into another there may be three looks to mix
instead of two, which is 4 ms more for those five. With large pictures a second small network runs, on the brows, as large as that on
the mouth: about 20 ms more for five, or some 40 pictures a second. Finding the place of the brows takes one batch for each mood when a
face is loaded, 0.4 s for six. None of this has been measured on a card.

### The sharp version

The clip of 13.5 s with all four moods, and a single picture, while the other programs on the card (4.5 GB) were idle:

| | small | large | a picture, large |
|---|---|---|---|
| pictures drawn per second (25 are needed) | 61, slowest sentence 55 | 48, slowest sentence 46 | 48, slowest sentence 44 |
| sound in to first picture, median and slowest | 136 and 163 ms | 154 and 179 ms | 136 and 251 ms |
| one picture | 68 kB | 374 kB | 434 kB |
| normal memory | 4.5 GB | 5.3 GB | 3.1 GB |
| graphics memory | 4.4 GB | 4.4 GB | |

The large pictures are ready 2.4 s after they were asked for, within a second for a single picture. A sentence from one mood
into another is drawn as fast. An interruption in large pictures was answered after 3 ms. When something else
begins to use the card, such as a second face that loads, the pictures become small.

The avatars that come with the app have it ready-made. To unpack that, on the processor alone, a fast PC took 35 to 48 s for one with clips of 132 pictures,
and 91 s for Vesper with 337. With only two of its cores it was 38 to 62 s, and 110 s. That took 1.0 to 1.25 GB of normal memory. The files have
9 to 45 MB, and Vesper's 72. Unpacked they take 0.3 to 0.6 GB, and Vesper's 0.9. A laptop was not measured.

Making it takes 69 to 77 s for a mood of that clip (337 pictures) and 25 to 42 s for one of 132 pictures, with
2.6 GB of normal and 0.7 GB of graphics memory at most, and 170 or 70 MB on disk.

The server does not load the face when the computer would then have more normal memory in use than its setting
`maxMemoryGb` allows, and says so.

### Two faces in one service

Not measured on a card yet. On the processor, with the real networks and two prepared faces: the pictures of the
first face are the same, value for value, before there could be two, alone, while the second is loaded, and with it there.

## Licences

The two files in `weights/` are our own. Nothing downloaded is in this repository. The licences are those the projects state; `../NOTICE.md` has the whole list.

| Part | Licence |
|---|---|
| Ditto, `c3e47eee` (code), and its weights, revision `e4a2f603` | Apache-2.0 |
| LivePortrait, whose networks Ditto builds on | MIT |
| HuBERT, `hubert_streaming_fix_kv.onnx`, the sound network inside Ditto's weights | not stated there; its origin is not named |
| TensorRT and the CUDA libraries | NVIDIA's own licences, which allow the use here |
| ONNX Runtime | MIT |
| MediaPipe BlazeFace and FaceMesh, as ONNX in Ditto's weights | Apache-2.0 |
| `landmark203.onnx`, in Ditto's weights, from LivePortrait | MIT; what it learned from is not stated |

Ditto itself finds the face with InsightFace, whose models are for non-commercial research only.
They are not used and not installed here: `finder.py` finds it instead, with the same result.
