# Avatars

The app comes with avatars, and you can add your own. Everything here needs the face part of the app; without it there is the
voice alone.

## What an avatar can do

| What it has | What that adds | How to get it | In this version |
|---|---|---|---|
| **A picture** | It blinks, sways gently, moves its mouth and talks. | in the settings | yes |
| **A calm clip** | Real movement, such as hair. After some minutes in the background also a head and eyes that react: nods, looks aside, a wink. | in the settings; our avatars have one | yes; the head and the eyes need one more file, see [life](../avatar-engine/life/README.md) |
| **Moods** | It smiles, thinks, and looks concerned, surprised or amused, as the talk goes. | our avatars have them; otherwise by hand | yes; the app does not make them |
| **HD** | A sharp picture in full screen on the PC, for one avatar at a time. | our avatars have it; by itself from a large picture; for clips of your own it is made on your PC | yes; for clips of your own with a button |

Voice, character, story and diary have nothing to do with the pictures. Every avatar has them, and up to three can talk with you
and with each other.

## The avatars that come with the app

![Three of them: Valerian, Vesper and Seraphine](images/avatars.jpg)

Thirteen avatars in the style of drawings: Vesper, Valerian, Seraphine, Jade, Jackson, Vargan, Tinker, Zed, Barnaby, Morrow, Hel, Persephone and
Lin. Nobody drew them by hand: AI models generated the pictures and the clips, and
[NOTICE.md](../NOTICE.md#used-to-make-the-avatars-that-come-with-the-app) names these models and their makers. Each has a voice, a persona and
a story of its own, which you can change. Their texts and the picture for choosing are in [samples](../samples/README.md).

**Their films** come along with the app, in its folder `files`. There is one file for each avatar, with its calm clip, its moods and its small
sounds, and a second one with its HD. An avatar can only be used with its films; there is no smaller version of it from the picture alone.

| | The films | HD |
|---|---|---|
| Size of a file | 17 to 44 MB; Vesper 116 MB | 9 to 45 MB; Vesper 72 MB |
| Unpacking it, on a fast PC | half a minute to a minute; Vesper about a minute and a half | about a minute or two, longer on a laptop |
| On the drive afterwards | 0.4 to 0.6 GB for each avatar; Vesper 1.2 GB | 0.3 to 0.6 GB more; Vesper 0.9 GB more |

What the graphics card would have to find, measure and draw is in the files already, so the card is not needed for this.

**They come in HD,** a sharp picture in full screen on the PC, while a single avatar talks. An avatar is unpacked in its normal picture first, so that you
can talk with it as soon as possible. Its HD follows by itself, one avatar after the other, and you can talk meanwhile: each begins in a pause of the talk. When you close the app, it goes on at
the next start. An avatar that you have from an earlier version of the app gets its HD in the same way. If HD cannot be unpacked, for example because the
drive is full, the avatar keeps its normal picture. The setup page and **Edit avatars** say why, and have a button **Try again**.

When your PC cannot keep up with HD, the app shows the normal picture by itself. The lips in time with the voice always come first.

- **Vesper** is the default. Her films come with the face part.
- **For the others,** tick the ones you want on the setup page. **Choose an avatar…** in the voice settings leads there. The setup checks their films and unpacks them.
- **Moods:** ten of the avatars have all five. Seraphine, Jade and Morrow have no thoughtful look, and stay calm instead.
- **To remove one,** delete it like any other avatar, see [below](#where-an-avatar-is-kept). Its HD goes with it.

To pass on an avatar of your own, made from a clip, `avatar-engine/pack.py` makes such a file of it, with its films, its sounds and its name, and with `--hd` a second one with its HD, but
without its persona, its story and its diary. It writes into the films and sounds, where programs can read it, that AI made them. For an avatar that was drawn by
hand, or whose clip is from a camera, add `--not-ai`. How to use it is at the top of that file.

## Your own avatar

Use drawn or generated faces only, and no real person's likeness without their consent.

### From a picture or a clip

1. In the voice settings, under **Avatar**, open **Add an avatar**.
2. Tick that the face is computer-generated or drawn, and press **Add a face…**.
3. Choose the file. It is ready in about half a minute, a clip a little later.
4. Open **Edit avatars** and its name there. Give it a **Name**, a **Voice** and a **Persona**, which is who it is and how it talks.
   **Story** is for more about it, and **Diary** is what it writes down by itself.

**A good picture** shows one face looking straight ahead with the mouth closed. It is sharp and at least 720 pixels wide.

**A good clip** shows the same, for up to 20 seconds; what is longer is cut off. The face looks at the viewer and says nothing. It may blink and
move a little. The clip plays forwards and backwards, so nothing in it should have a direction, such as falling rain.

### Moods

The app does not make moods. If you have clips of the same face with another expression, made elsewhere from the calm clip and with the same
number of pictures, `prepare.py` turns each into a mood. The commands are in [the engine's README](../avatar-engine/README.md#moods). A
face with a picture only cannot have moods.

### HD

A sharp picture in full screen on the PC, while a single avatar talks. With two or three there is none. The avatars that come with the app have it already, so
this is for your own:

- **From a picture** it comes by itself, when the part of the picture that is cut out around the head has at least 960 pixels on each side.
- **For a clip and each of its moods** press **Make HD** under **Edit avatars**. Your graphics card then works on it for some minutes, and no avatar is
  drawn meanwhile. It says first what it takes for this avatar. It can be stopped and gone on with later, and **Delete HD** removes it.

## Where an avatar is kept

Each avatar is a folder in `.midnight-avatars\avatars` in your user folder, with its pictures, its story and its diary. The picture or clip you
chose is not kept in its original form once the avatar is ready, apart from a cut of a large picture. Pictures and clips do not leave your PC. What
Claude gets to read of an avatar is in [privacy.md](privacy.md).

**To delete one:** **Edit avatars**, its name, **Delete face**, then **Delete for good, with its story and its diary**. Nothing of it is left
then. A single mood goes under **Delete a mood**.
