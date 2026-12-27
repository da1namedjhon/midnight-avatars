<h1 align="center">Midnight Avatars</h1>
<p align="center"><b>Avatars you talk to in real time while your code gets done.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="Licence: MIT" src="docs/images/badge-licence.svg"></a>
  <a href="#requirements"><img alt="Windows 10 and 11" src="docs/images/badge-windows.svg"></a>
  <a href="#requirements"><img alt="The avatars need an NVIDIA RTX card with 8 GB or more" src="docs/images/badge-avatars.svg"></a>
  <a href="#install"><img alt="Status: early version" src="docs/images/badge-status.svg"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#meet-the-avatars">Avatars</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#requirements">Requirements</a> ·
  <a href="#built-with">Built with</a> ·
  <a href="docs/">Docs</a>
</p>

<p align="center">
  <a href="https://github.com/da1namedjhon/midnight-avatars/raw/main/docs/demo.mp4"><img src="docs/images/demo.jpg" width="100%" alt="The demo video: an avatar talks with the user while Claude Code builds a small game"></a>
</p>
<p align="center"><b><a href="https://github.com/da1namedjhon/midnight-avatars/raw/main/docs/demo.mp4">Watch the demo</a></b> (video with sound, 9 MB)</p>

<p align="center"><sub>Faces and voices recorded live in the app, and the game built by Claude Code in about two minutes. Waits are cut, the code runs 5x as
fast, the avatars' lines are scripted, and the person's voice is generated. <a href="NOTICE.md#used-in-the-demo-video">More on the video</a><br>
Music: <a href="https://incompetech.com">"Acid Trumpet" by Kevin MacLeod</a>, shortened,
<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a></sub></p>

You talk, an avatar answers at once, and [Claude Code](https://claude.com/claude-code) does the work in the background. The voice and the face are made
live, on your own PC. Free and open source, and built primarily for Claude Code.

It stands on the work of others, such as Ditto for the faces, Kokoro for the voices and Whisper for listening: see [Built with](#built-with). This is an
independent project, not made, endorsed or supported by Anthropic.

> [!IMPORTANT]
> **The avatars need an NVIDIA RTX card with at least 8 GB.** On AMD or Intel graphics you can talk with the app, but no avatar is shown. The setup
> checks your card first and tells you.

## Features

- **Talks while it works.** One Claude answers at once, another does the task in the background.
- **Faces that speak.** Mouth and brows move with the voice, drawn live on your graphics card.
- **Interrupt at any time,** simply by speaking.
- **Up to three avatars at once,** which talk with you and with each other.
- **13 avatars in HD, ready-made,** each with moods, a voice, a character and a memory. Or make your own from a single picture.
- **Private listening,** if you like: Whisper turns your speech into text on your PC.
- **Your PC, your account.** It runs the Claude Code that you installed and signed in to.

## Meet the avatars

<p align="center">
  <img src="samples/vesper/picture.jpg" width="13%" alt="Vesper" title="Vesper">
  <img src="samples/seraphine/picture.jpg" width="13%" alt="Seraphine" title="Seraphine">
  <img src="samples/valerian/picture.jpg" width="13%" alt="Valerian" title="Valerian">
  <img src="samples/jade/picture.jpg" width="13%" alt="Jade" title="Jade">
  <img src="samples/zed/picture.jpg" width="13%" alt="Zed" title="Zed">
  <img src="samples/hel/picture.jpg" width="13%" alt="Hel" title="Hel">
  <img src="samples/jackson/picture.jpg" width="13%" alt="Jackson" title="Jackson">
</p>
<p align="center">
  <img src="samples/persephone/picture.jpg" width="13%" alt="Persephone" title="Persephone">
  <img src="samples/vargan/picture.jpg" width="13%" alt="Vargan" title="Vargan">
  <img src="samples/lin/picture.jpg" width="13%" alt="Lin" title="Lin">
  <img src="samples/morrow/picture.jpg" width="13%" alt="Morrow" title="Morrow">
  <img src="samples/tinker/picture.jpg" width="13%" alt="Tinker" title="Tinker">
  <img src="samples/barnaby/picture.jpg" width="13%" alt="Barnaby" title="Barnaby">
</p>

**Vesper** is there from the start. Pick any of the others in the setup. They are AI-generated drawings of made-up characters.

**Add your own** from one drawn or generated portrait: it blinks, sways, talks, and can chat with the others. Use no real person's likeness without
their consent. How to do it, with moods, clips and HD: [Avatars](docs/avatars.md).

## Install

Open **PowerShell** from the start menu, not as administrator, and paste this line:

```powershell
irm https://github.com/da1namedjhon/midnight-avatars/releases/latest/download/start-app.ps1 | iex
```

It fetches the app, about 960 MB with all the avatars in it, checks it, and starts it. Say yes to the entry in the start menu: that starts it the next
time. The same line does so too, and brings a newer version when there is one.

<details>
<summary><b>Or without PowerShell</b></summary>

1. Press **Code**, then **Download ZIP** at the top of this page.
2. Extract it into your own user folder, for example `C:\Users\you\Midnight Avatars`.
3. Double-click **Start Midnight Avatars**. Windows may ask first, because the file comes from the internet.

</details>

A setup page opens in your browser. It checks your PC, installs what your PC can run with one press, and opens Claude Code for you to sign in there.
Then you talk.

| Part | What you get | Size |
|---|---|---|
| **Talk** | the voice, and Claude Code doing the work | about 1.5 GB |
| **Private listening** | speech recognition on your PC, by Whisper | 3 GB, or 0.5 GB for the small model, English only |
| **Face** | the avatars that move and speak | 14 GB, and about 1 GB for each avatar |

> [!NOTE]
> **The face takes a while to install, once.** After the download it is fitted to your card: about 3 minutes on a fast PC, 15 to 30 minutes or more
> on a laptop. The bar can stand still for 10 minutes meanwhile. Leave the window open and the PC plugged in.

**To remove it all,** end the app and double-click **Remove Midnight Avatars**, in `%USERPROFILE%\.midnight-avatars\app` or in the folder you extracted.
It says what goes, and asks first. What is downloaded from where, what is
checked, and what to do when something fails: [SETUP.md](SETUP.md).

## Requirements

| | Talk only | With avatars |
|---|---|---|
| **System** | Windows 10 or 11 | Windows 11, or 10 from version 21H2 on, with WSL 2 |
| **Graphics card** | any | **NVIDIA RTX** 20 series or newer with 8 GB; 12 GB or more is better * |
| **NVIDIA driver** | not needed | 572.61 or newer |
| **Memory** | 8 GB * | 16 GB; 32 GB is better * |
| **Free drive space** | 5 GB * | 25 GB, and about 1 GB for each further avatar * |
| **Claude Code** | signed in to a Claude plan or a Console account, or with a key of your own | the same |

- **Claude Code** can be on Windows or in WSL. The extension for VS Code is not enough by itself. Sign in once by running `claude`, best to a Claude
  plan: the app is made for that.
- **A key of your own** is the other way: an Anthropic API key, or another sign-in of Claude Code, that is set as an environment variable. It is used
  only when you tick **Use my own key** on the setup page. More in [Setup](SETUP.md#a-key-of-your-own).
- **The talk and the work both use your own Claude plan,** or are billed to your own Console account or key.
- **WSL** is Linux inside Windows, by Microsoft. When it is missing, the setup has Windows install it. That needs an administrator and a restart.
- There is no version for Mac or Linux.

\* Estimated. Most numbers come from one PC with a 16 GB RTX 50-series card, where the lips move smoothly. On a laptop with an
8 GB RTX 4070 they move too, but lag a little. More in [Hardware](docs/hardware.md).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg">
  <img alt="Architecture: a browser page talks to a local server on your PC. The server connects the voice (Whisper, Kokoro), the avatar engine (Ditto on NVIDIA TensorRT) and your own Claude Code (front voice, background worker). Only Claude itself is outside your PC." src="docs/images/architecture-light.svg" width="100%">
</picture>

- **Front voice:** a Claude session of its own, set to answer quickly, that talks with you. It can search the web, but not open your files.
- **Background worker:** a full Claude Code session in the folder you choose. It does the task and reports back.
- **[Ditto](https://github.com/antgroup/ditto-talkinghead)** turns the sound of the voice into the motion of the face, in memory and in real time. No
  video is stored.
- **[Kokoro](https://github.com/hexgrad/kokoro)** speaks, and **[Whisper](https://github.com/openai/whisper)** listens. Without Whisper, the
  browser's own recognition is used.

**Which models?** The Claude models that your Claude Code offers, chosen separately for the talk and the work. Other models through an
API are not part of this version.

You can go on talking while the work is done:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/talking-while-it-works-dark.svg">
  <img alt="You ask for a small game. The avatar says: on it. While the worker writes the game, you ask how far away the moon is and get an answer. Then the avatar says that your game is ready." src="docs/images/talking-while-it-works-light.svg" width="100%">
</picture>

More in [How it works](docs/how-it-works.md).

## Privacy and safety

- What you say, as text, and what the worker reads go to Anthropic, through your own Claude Code.
- The browser's own speech recognition sends your voice to its maker, Google in Chrome. Whisper keeps it on your PC.
- **The background worker can change files and run programs on your PC.** Read [Security](SECURITY.md) first.
- Your login stays with Claude Code; this app never sees it. More in [Privacy](docs/privacy.md).
- You talk to an AI, and it can be wrong. Voices, faces and answers are all generated. For people of 18 or older.

## Documentation

[How it works](docs/how-it-works.md) · [Avatars](docs/avatars.md) · [Hardware](docs/hardware.md) · [Privacy](docs/privacy.md) ·
[Security](SECURITY.md) · [Setup, also for agents](SETUP.md) · [The avatar engine](avatar-engine/README.md)

## Contributing

Issues and pull requests are welcome. Every change is read before it runs anywhere, and nothing gets in without the owner's approval:
see [Contributing](CONTRIBUTING.md).

## Built with

Made for this app is what holds the parts together: the talk with its turns and interruptions, several avatars in one conversation,
their moods and memory, the page and the setup. **The models and engines below are the work of others,** and without them there would be
no app.

| Project | What it does here | By | Licence |
|---|---|---|---|
| [Claude Code](https://claude.com/claude-code) | the talk and the work | Anthropic | Anthropic's terms |
| [Ditto](https://github.com/antgroup/ditto-talkinghead) | moves the face from the sound, in real time | Tianqi Li, Ruobing Zheng and others, Ant Group | Apache-2.0 |
| [LivePortrait](https://github.com/KwaiVGI/LivePortrait) | the networks that Ditto builds on | Kuaishou | MIT |
| [TensorRT](https://developer.nvidia.com/tensorrt) and CUDA | make Ditto fast enough for real time | NVIDIA | NVIDIA's own, not open source |
| [MediaPipe](https://ai.google.dev/edge/mediapipe) BlazeFace and FaceMesh | find the face in a picture | Google | Apache-2.0 |
| [Depth Anything V2 Small](https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf) | the depth of a face, so that it can turn | Lihe Yang and others | Apache-2.0 |
| [Kokoro](https://github.com/hexgrad/kokoro) | speaks | hexgrad, on [StyleTTS 2](https://github.com/yl4579/StyleTTS2) by Yinghao Aaron Li and others | Apache-2.0 |
| [kokoro-js](https://www.npmjs.com/package/kokoro-js), [Transformers.js](https://github.com/huggingface/transformers.js), [ONNX Runtime](https://github.com/microsoft/onnxruntime) | run Kokoro and the small models on your PC | hexgrad and Xenova, Hugging Face, Microsoft | Apache-2.0, Apache-2.0, MIT |
| [eSpeak NG](https://github.com/espeak-ng/espeak-ng) | turns words into sounds for Kokoro | its contributors, after Jonathan Duddington's eSpeak | GPL-3.0 |
| [Whisper](https://github.com/openai/whisper), [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | listen on your PC | OpenAI; Georgi Gerganov and the ggml authors | MIT |
| [Silero VAD](https://github.com/snakers4/silero-vad) | notices that you speak | Silero Team | MIT |
| [Smart Turn](https://huggingface.co/pipecat-ai/smart-turn-v3) | notices that your sentence is finished | Daily and the Pipecat community | BSD-2-Clause |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | parts of the server are adapted from it, and the app began as an extension of it | DeepSeek | MIT |
| [xterm.js](https://github.com/xtermjs/xterm.js), [node-pty](https://github.com/microsoft/node-pty), [React](https://react.dev), [Vite](https://vite.dev), [PyTorch](https://pytorch.org) | the terminal, the page and the engine stand on them | their authors | MIT; PyTorch BSD-3-Clause |

**The avatars** were generated with WAI Illustrious by WAI0731, which is based on Illustrious XL by OnomaAI, and set in motion with
Wan 2.1 by Alibaba's Wan team. **The code** was written with Claude Code.

Everything that is used, with licences, open questions and all that helped to make the avatars, is in [NOTICE.md](NOTICE.md). This app is not
affiliated with or endorsed by Anthropic or any of the others.

## Licence

Free, under the [MIT License](LICENSE), without any warranty. The parts of others keep their own licences, see [NOTICE.md](NOTICE.md).
The face part fetches libraries by NVIDIA, which are not open source and have terms of their own. All its models are given out under free
licences; for some of them their makers do not say what they learned from.

Put together by [da1namedjhon](https://github.com/da1namedjhon), one person working with Claude Code, from the work of all those named
under [Built with](#built-with). Also by da1namedjhon:
[Requiem of Realms](https://requiemofrealms.com/?utm_source=github&utm_medium=readme&utm_campaign=midnight-avatars), a fantasy RPG for phones with an AI
storyteller.
