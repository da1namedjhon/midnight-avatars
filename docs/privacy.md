# Privacy

The app has no server of its own on the internet, no account and no statistics that are sent anywhere. Some things leave your PC
all the same, because of what the app is made of.

## What leaves your PC

| What | Where to | When |
|---|---|---|
| The text of your talk | Anthropic, through your own Claude Code | always |
| What the worker reads: files, output of programs, web pages | the same | when it works on a task |
| An avatar's character, and passages of its story, its diary and what is noted about you | the same | when it talks, or when they fit what is said |
| The sound of your microphone | the maker of your browser; Google in Chrome | only with the browser's own speech recognition |
| What the avatar says, as text | the maker of your browser; Microsoft in Edge, Google in Chrome | only if you choose a browser's voice instead of Kokoro, and it is one that is made online |
| Searches and page requests | through Claude Code to the web | when Claude looks something up |
| The name of a site | the name server that Windows uses | before the Claude you talk to opens a page there |
| Requests for Node and the packages of the app | nodejs.org and npm | when the app is installed or updated |
| Requests for models, programs and the films of avatars | Hugging Face and GitHub; for the face also Canonical, PyPI, PyTorch and NVIDIA | only while something is installed |
| A request for Claude Code's installer | claude.ai | only when you have the setup install it |
| A request for WSL | Microsoft, by Windows itself | only when you have the setup set up WSL for the face |

Whoever is asked for a file sees the internet address of your PC, as with every website. The setup also starts your Claude Code, to
see whether it is signed in, and looks whether environment variables with a key of your own are there, by their names. "Check now" in
the setup, and the first talk after an update of Claude Code, give Claude two tiny made-up tasks.

What Anthropic does with your data depends on your plan and your settings there, and with a key of your own on the account it belongs to. If you
have set up your Claude Code for another provider, such as Amazon or Microsoft, what goes to Claude goes there. Claude Code also keeps its own record
of the worker's sessions on your PC.

## What stays on your PC

- The sound of your microphone, when Whisper does the listening.
- The sound of the voice, which Kokoro makes.
- The avatars: their pictures, clips and everything that is made from them.
- The files with an avatar's story and diary, apart from the passages above.
- A record of how long the steps of a turn took. It has numbers in it, no words and no sound.
- The lip report, which you can copy in the voice settings when the lips do not move: it holds numbers and the name of your graphics chip, no words
  that were said, and stays on your PC unless you paste it somewhere.
- Which conversation and which folder were last in use, and when you last spoke, so that a talk can go on later.
- When your Claude Code is in WSL: in which Linux, and where in there.
- Whether Claude Code may use a key of your own: yes or no. The key itself is in no file of the app.

All of it lies in the folder `.midnight-avatars` in your user folder. So does the Linux that draws the faces. Windows has a note of that Linux
elsewhere, so do not delete the folder by hand while the face is installed. [SETUP.md](../SETUP.md#removing-it) says how the app removes itself, with
or without your avatars. Your browser also keeps the settings of the page, until you clear its data for `127.0.0.1`.

While Claude Code works in the terminal of the app, some more lies in folders for temporary files:

| Folder | What is in it |
|---|---|
| `midnight-avatars-worker-…` in `%TEMP%`; in WSL `/tmp/midnight-avatars-worker.…` | the tasks of this talk, the requests of Claude Code and what it reports about its work, and the settings it was started with |
| `midnight-avatars-check` in `%TEMP%`, or `terminal-check` in `.midnight-avatars\talk` | an empty file or two, while the app tries out whether the terminal can be used |

They are removed when the talk or the trial ends. What is left when the app was killed is removed when it starts the next time, in WSL when the
next talk there begins; removing the app takes those in `%TEMP%` as well. Apart from administrators of the PC, only you can read them. Where
`%TEMP%` is set to a folder outside your user folder, which others may be able to read, they go into `.midnight-avatars\talk\temp` instead.

## What you should know

- **Listening is on while a talk is on.** The page then waits for speech, also from others in the room. Tell them.
- **You can have nobody listen, and type.** Switch off **Whisper, speech to text** in the voice settings, under **Microphone**. The microphone is closed
  at once, on every page of the app, and Whisper ends, which frees its memory. The avatars still speak. The browser's speech recognition does
  not take over then, and neither when Whisper does not run: it only listens if you choose it, there under **Speech engines** or in the setup.
- **The app looks at the list of running programs** on your PC, so that nothing it started stays behind when a talk ends. It
  looks at the command lines for those with `claude` in it, and at which programs have a window, not what is in it. It keeps none of that.
- **What an avatar writes down** about you is in `diary.md`, in the folder of that avatar. It is told not to write down passwords and
  keys, and lines that look like one are refused, but no such check catches everything.
- **Faces of real people.** Use drawn or generated faces. A picture of a real person needs that person's consent.
