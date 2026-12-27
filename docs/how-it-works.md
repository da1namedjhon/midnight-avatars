# How it works

Everything but Claude itself runs on your PC. You talk to a page in the browser; a small local server connects it with the
programs that do the work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/architecture-dark.svg">
  <img alt="Architecture: browser page, local server, voice, avatar engine and Claude Code on your PC; Claude at Anthropic." src="images/architecture-light.svg" width="100%">
</picture>

## Two Claudes, or up to four

**The front voice** is the Claude you talk to. It is there to answer at once, so it is kept small: it can search the web and
read web pages, and nothing else. It cannot open your files. When something needs work, it hands a task over.

**The background worker** is a full session of your own Claude Code in the folder you chose. It does the task while you go on
talking. When it is done, the front voice tells you the result, as soon as there is a pause.

With two or three avatars there is one front voice for each of them. They hear each other, take turns, and share one worker.

Both are the Claude Code that you installed and signed in to, on Windows or in WSL. The app starts it as a program and has no login of its own.
If you choose that on the setup page, Claude Code gets a key of your own that is set as an environment variable. No other program of the app does.

## A turn, step by step

1. **You speak.** The page has the microphone. A small model in the browser (Silero VAD) tells speech from noise.
2. **It becomes text.** Either the browser's own speech recognition does it, or Whisper on your PC.
3. **You stop.** A second model (Smart Turn) hears whether the sentence is finished. If so, the app waits 0.6 seconds, and up
   to 2 seconds if you may only be thinking.
4. **Claude answers.** The text goes to the front voice, and the answer comes back piece by piece.
5. **It is spoken.** Kokoro turns each sentence into sound on the processor, while the next is still being written.
6. **The face speaks along,** if you have the avatar engine. It gets the sound and sends 25 pictures for each second of it, or
   fewer when the PC does not keep up. The page plays the sound, and shows each picture at its moment. If the face fails, the voice goes on without it.

You can interrupt at any time. After a quarter of a second of your speech the avatar stops, and Claude is told how
much of the answer you had heard.

## Permissions

When the worker asks whether it may do something, the app itself tells you, in the avatar's voice and with exactly what is wanted:
"Claude Code wants to run a command: npm run build. Yes or no?" No Claude writes these words, and none can decide. Only you can: with
one of a few exact spoken phrases, a button or a key. Your "yes" counts when you have heard the request to its end and nothing has been
said since. Otherwise it is asked once more. What cannot be said in full, such as a long command, or could be heard as something else, needs a
button. What is allowed without asking is decided by Claude Code; see [SECURITY.md](../SECURITY.md).

## The face

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/voice-to-face-dark.svg">
  <img alt="Kokoro speaks a sentence. Ditto turns the sound into motion and draws the face in that motion, from the avatar's prepared picture or clip. Mouth and brows are put in place, and the browser shows each frame with its sound: 25 a second, none of them stored." src="images/voice-to-face-light.svg" width="100%">
</picture>

The avatar engine runs without a network, in a small Linux of the app's own inside Windows (WSL). [The setup](../SETUP.md#the-face) brings that, and
[Security](../SECURITY.md#the-linux-of-the-face) says what it can reach. The engine draws with
[Ditto](https://github.com/antgroup/ditto-talkinghead) by Ant Group, which builds on the networks of
[LivePortrait](https://github.com/KwaiVGI/LivePortrait) and is made fast with NVIDIA's TensorRT. Ditto hears from the sound how the
face has to move, and draws it at once, in memory. Only the mouth and the brows are drawn
anew; the rest is the picture or clip that you gave it. The page moves the head and the eyes a little, so that the face does not
stand still while it listens. [The engine's own README](../avatar-engine/README.md) has the details.

## Memory

An avatar can have a character, a story and a diary. These are plain text files on your PC that you can read, change
and delete. The avatar writes lines into its diary, and looks things up in it when they matter in a talk.

## Where things are

| Folder | What is in it |
|---|---|
| `server/` | the local server: the talk, the voice, the avatars; `server/app/main.ts` starts it |
| `page/` | what runs in the browser |
| `avatar-engine/` | what draws the face |
| `blank/` | the empty text files of a new avatar |
| `setup/` | the script that installs and starts the app on Windows; what the page of the setup does is in `server/setup/` |
| `.midnight-avatars` in your user folder | settings, avatars and models, once the app runs; in `linux` the Linux of the face |
