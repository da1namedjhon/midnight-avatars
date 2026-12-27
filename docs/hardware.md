# Hardware

There are few numbers yet, and unless it says otherwise they come from one PC, with an NVIDIA card of the RTX 50 series with 16 GB. Everything else on this page is worked
out or guessed, and marked so.

## What fits on which PC

| | Talk only | With the face: minimum | With the face: recommended |
|---|---|---|---|
| **Graphics card** | none | NVIDIA RTX 20 series or newer, 8 GB (est.) | NVIDIA RTX, 12 GB or more (est.) |
| **Driver** | any | from version 572.61 on | the same |
| **Memory** | 8 GB (est.) | 16 GB (est.) | 32 GB (est.) |
| **Free drive space** | about 1.5 GB | about 20 GB to install all, the first avatar included, about 18 GB in the end (est.) | the same, plus 0.7 to 1.2 GB for each further avatar of ours, with its HD |
| **System** | Windows 10 or 11 | Windows 11, or 10 from version 21H2 on, x64, with WSL 2 and virtualisation switched on | the same |
| **AMD or Intel graphics** | works | no face | no face |
| **Mac** | no | no | no |

- **Only NVIDIA** can draw the face, because the engine is built on NVIDIA's TensorRT.
- **With less than 16 GB of memory** the setup does not install the face. Building the engines once takes about 8 GB, and WSL by default gets half
  of what the PC has, and a quarter of that as swap, shared by every Linux in it. On a PC with 16 GB it was not tried yet.
- **WSL** is Linux inside Windows, by Microsoft. When it is missing, the setup has Windows set it up. That needs an administrator and a restart.
- **A card that should do and does not:** [SETUP.md](../SETUP.md#when-it-does-not-work) has the usual reasons.
- **On a card with 8 GB or more** the large model for listening has room beside the face, and the setup proposes it. The small one takes nothing of the
  card, but it runs on the processor, which on a laptop has the least to spare, so the answer comes later. It also knows English only.
- **On a slower card** the lips get fewer pictures by themselves: every second, third or fourth, so that they keep up with the voice. That is less smooth.
  How slow a card may be is not measured yet; the one in the table below draws more than twice the pictures that are needed. You can also choose
  it yourself, in the voice settings under **Lip pictures**.
- **A laptop with two graphics chips** often lets the browser use the slow one, which then has to draw the page. In Windows, under **Settings, System,
  Display, Graphics**, you can give your browser the fast one.

## Balanced or Full

The setup asks how much your PC should do, and has answered already with what fits. **Balanced** draws fewer pictures of the lips.
**Full** draws all of them for as long as the PC keeps up. It is the same setting as **Lip pictures** in the voice settings. The avatars are in HD with both.
When a PC cannot keep up with HD, the app shows the normal picture by itself. The setup proposes Full where all three of these are there, and Balanced
everywhere else:

| For Full | Why |
|---|---|
| 12 GB or more on the graphics card (est.) | three avatars and the large listening model take up to 6.5 GB, beside Windows, the browser and a game, and these cards are as a rule faster |
| 16 or more logical processors (est.) | the voice is computed on them while the page is drawn, and on the laptop below they were what ran short |
| 32 GB of memory (est.) | a face takes up to 6.2 GB, in a Linux that gets half of the memory, beside Windows, the browser and a game |

These limits are estimates, with one measured case. On a laptop with an RTX 4070 Laptop with 8 GB and 32 GB of memory, the lips could not keep up with the
voice when all pictures were drawn. Since the app draws fewer by itself they move with it there, a little less smoothly than on a fast PC.

## Measured: the face

| | |
|---|---|
| Graphics memory | about 4.5 GB, HD included; 5 GB have to be free to start |
| Normal memory | 2.7 GB with one picture, 4.5 GB with a clip of 12 seconds, up to 6.2 GB with five moods and HD |
| Speed | 60 to 65 pictures a second, 48 in HD; 25 are needed |
| From sound to the first picture | about 0.12 seconds; 95 of 100 within 0.22 seconds |
| Until the face is ready | 6 to 10 seconds |
| Building the engines, once for each card | about 2 minutes and 8 GB of normal memory; about 15 minutes, the test included, on a laptop with an 8 GB card |

The speeds are from before the engine also drew the brows. That should cost about 1 millisecond for five pictures, and in HD bring
the 48 down to about 40. Both are worked out, not measured.

With a second and third avatar the networks are shared, so little more graphics memory is needed. On the laptop with 8 GB, the face with three avatars
and the large listening model took 6.3 to 6.5 GB together.

## Measured: the voice

| | |
|---|---|
| Kokoro, on the processor | 0.4 seconds for a sentence of 50 characters, 2.3 seconds for 300 |
| Whisper, large model | about 2.2 GB of graphics memory, beside the face |
| Whisper, small model, on 8 logical processors of a fast PC | 1.9 to 2.7 seconds for a sentence; probably seconds more on a laptop (est.) |

## On the drive

| Part | Size |
|---|---|
| Talk | about 1.5 GB, Claude Code included; a rough sum |
| Private listening | about 0.5 GB with the small model on the processor, 2.8 GB with the large one on the card |
| Face | about 14 GB (est.): the packages for Python 10, the models 2.4, Linux, Python and the engines the rest |
| HD of one film | 70 to 170 MB |
| One avatar with a clip and all moods | 0.4 to 1.2 GB, and with its HD 0.7 to 2.1 GB |
| The app itself, with the files of all its avatars | about 1 GB |

To install the face with its first avatar, about 19 GB have to be free: about 11 GB are fetched, and each file is there twice until it is in its
place. These sums are worked out from the sizes of the files.

HD is drawn for one avatar at a time, not for two or three. That of our avatars comes ready-made with the app. It is unpacked on the processor, about a
minute or two for each avatar on a fast PC and longer on a laptop, and the graphics card has nothing to do with it.
