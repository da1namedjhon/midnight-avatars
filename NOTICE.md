# Notices

What in this app is by others, where it comes from, and under which licence. "In this folder" means that the thing itself
is here. "Fetched" means that it is not: the installation fetches it from its source onto the user's PC, or the user installs
it. The licences are those the projects state. Where something is not clear, it says so.

The app itself is under the MIT License, see [LICENSE](LICENSE). That covers its own code, texts and pictures, not the parts below:
they keep their own licences. The code and the texts were written with Claude Code, the pictures of the avatars were generated.

## In this folder

| Part | Where | Source | Licence |
|---|---|---|---|
| Parts adapted from DeepSeek Harness | `server/host/platform.ts`, `server/app/programs.ts`, and other files that say so | https://github.com/deepseek-ai/deepseek-harness | MIT, Copyright (c) 2026 DeepSeek; text 1 below |
| The font Cinzel, bold, as data | `page/VoiceNameFont.css`, licence also in `page/fonts/OFL.txt` | https://github.com/NDISCOVER/Cinzel | SIL Open Font License 1.1; text 3 below |
| Depth Anything V2 Small, by Lihe Yang and others, for `avatar-engine/life/` | `files/depth.onnx`, in parts | https://huggingface.co/depth-anything/Depth-Anything-V2-Small-hf | Apache-2.0, its text in `files/depth-LICENSE.txt`. **Changed by us:** turned from its original format into ONNX with `avatar-engine/life/export.py`, and otherwise as it was. The larger models of that name are not free for every use and are not used |

The app began as an extension of DeepSeek Harness and became a program of its own. It is not made by, affiliated with or endorsed by
DeepSeek.

The preparation of sound for Smart Turn follows the numbers of `WhisperFeatureExtractor` in Hugging Face's transformers; its
code was not copied.

## Installed by the user

| Part | Source | Terms |
|---|---|---|
| Claude Code | Anthropic | Anthropic's own terms. The app starts it as it is, with the user's own login. |

This app is not affiliated with or endorsed by Anthropic.

## Fetched: packages for the server and the page

Named in `package.json`.

| Package | Version | Licence |
|---|---|---|
| kokoro-js, by hexgrad and Xenova | 1.2.1 | Apache-2.0 |
| @huggingface/transformers (Transformers.js), by Hugging Face | 3.8.1 | Apache-2.0 |
| node-pty | 1.2.0-beta.15 | MIT; has files of Microsoft's ConPTY in it, MIT |
| ws | 8.21.0 | MIT |
| schemastery | 3.18.0 | MIT, Copyright (c) 2021-present Shigma |
| react, react-dom | 18.3.1 | MIT |
| @xterm/xterm and its add-ons fit, unicode11, web-links | 6.0.0; 0.11.0, 0.9.0, 0.12.0 | MIT; text 2 below |
| vite, which makes the page on the user's PC | 6.4.3 | MIT |
| vitest, jsdom, @testing-library/react and dom, @types/* (only for the checks) | see `package.json` | MIT |
| typescript (only for the checks) | 6.0.3 | Apache-2.0 |

What these bring along, as far as it matters:

| Package | Licence |
|---|---|
| onnxruntime-node, onnxruntime-web, onnxruntime-common | MIT, Copyright (c) Microsoft Corporation |
| phonemizer 1.2.1 | states Apache-2.0, but **has eSpeak NG in it, which is GPL-3.0-or-later. Unclear** what follows for an app that is given out together with it; here it is only fetched. |
| sharp, with its build of libvips | Apache-2.0, and LGPL-3.0-or-later for libvips |
| all others | MIT, ISC, BSD-3-Clause, BlueOak-1.0.0 or Apache-2.0, as far as their package files say |

## Fetched: models and programs for the voice

| Part | Source | Licence |
|---|---|---|
| Kokoro-82M, the voice, by hexgrad; built as StyleTTS 2 by Yinghao Aaron Li and others, https://github.com/yl4579/StyleTTS2 | https://huggingface.co/hexgrad/Kokoro-82M, as ONNX from https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX | Apache-2.0; StyleTTS 2 is MIT, Copyright (c) 2023 Aaron (Yinghao) Li. Learned, among others, from Koniwa (`tnc`, CC BY 3.0, https://github.com/koniwa/koniwa) and SIWIS (CC BY 4.0, https://datashare.ed.ac.uk/handle/10283/2353), as its page says |
| Silero VAD 5, which finds speech | https://github.com/snakers4/silero-vad | MIT, Copyright (c) 2020-present Silero Team |
| Smart Turn 3.2, which hears the end of a sentence | https://huggingface.co/pipecat-ai/smart-turn-v3 | BSD-2-Clause, Copyright (c) 2024-2025, Daily |
| whisper.cpp, optional | https://github.com/ggml-org/whisper.cpp | MIT, Copyright (c) 2023-2026 The ggml authors |
| Whisper's models, optional | https://github.com/openai/whisper; in whisper.cpp's format from https://huggingface.co/ggerganov/whisper.cpp | MIT, code and weights, Copyright (c) 2022 OpenAI |
| FFmpeg, only for Light mode, which this version does not use | https://ffmpeg.org | LGPL or GPL, by build |

## Fetched: the avatar engine

By the setup, when the user asks for the face. Every file is listed with its address, size and SHA-256 in `avatar-engine/files.json`, and packages
with their version. Some have a second address, from which the same bytes come when the first does not answer.

### Sources and models

| Part | Source | Licence |
|---|---|---|
| Ditto, code, `c3e47eee2e626500017a0556b470d6d4182f85e8` | https://github.com/antgroup/ditto-talkinghead | Apache-2.0. By Tianqi Li, Ruobing Zheng, Minghui Yang, Jingdong Chen and Ming Yang, Ant Group; says of itself that it is based on S2G-MDDiffusion, https://github.com/thuhcsi/S2G-MDDiffusion, and LivePortrait |
| Ditto, weights, `e4a2f60328ee7c32af585ac4b3cce299e4c8e254` | https://huggingface.co/digital-avatar/ditto-talkinghead | Apache-2.0 |
| `landmark203.onnx`, which is among Ditto's weights | the same file, byte for byte, as `landmark.onnx` of LivePortrait, https://huggingface.co/KwaiVGI/LivePortrait | MIT, as LivePortrait; what it learned from is not stated |
| MediaPipe BlazeFace (short range) and FaceMesh V2, by Google, as ONNX from Ditto's weights | https://ai.google.dev/edge/mediapipe | Apache-2.0, as their model cards state. Google says that BlazeFace learned from pictures of people who had consented, taken with an AR app, and FaceMesh from pictures taken with such an app |
| `hubert_streaming_fix_kv.onnx`, which is among Ditto's weights | https://huggingface.co/digital-avatar/ditto-talkinghead | Given out there under Apache-2.0 with the rest. **Unclear:** which HuBERT it was made from is not named |
| LivePortrait, whose networks Ditto builds on | https://github.com/KwaiVGI/LivePortrait | MIT, Copyright (c) 2024 Kuaishou Visual Generation and Interaction Center |

InsightFace, which Ditto uses to find faces, is for non-commercial research only. It is neither used nor fetched.

### Python packages

| Package | Licence |
|---|---|
| Python 3.10.22, built to stand alone, https://github.com/astral-sh/python-build-standalone | PSF-2.0; the scripts that build it are MPL-2.0. It has libraries of others in it, such as OpenSSL (Apache-2.0) and SQLite (public domain), and pip (MIT) |
| PyTorch 2.7.1 | BSD-3-Clause |
| TensorRT 10.16.1.11, CUDA and cuDNN libraries (`nvidia-*`) | **NVIDIA's License Agreement for Software Development Kits, not open source,** with a supplement for [TensorRT](https://docs.nvidia.com/deeplearning/tensorrt/latest/reference/sla.html), [cuDNN](https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html) and [CUDA](https://docs.nvidia.com/cuda/eula/index.html). The setup names them before it fetches anything. Each user fetches them from NVIDIA or PyPI and agrees to them; they are not to be passed on from here. Of these, NCCL is BSD-3-Clause and NVTX Apache-2.0 |
| onnxruntime-gpu | MIT |
| av (PyAV) | BSD-3-Clause, but **its package has FFmpeg with x264 and x265 in it, which are GPL.** Only fetched; not to be passed on together with this app without looking into that |
| opencv-python-headless | Apache-2.0; has FFmpeg (LGPL) and others in it, see its `LICENSE-3RD-PARTY` |
| soundfile | BSD-3-Clause; has libsndfile in it, LGPL |
| soxr | LGPL-2.1-or-later |
| onnx, flatbuffers, ml_dtypes | Apache-2.0 |
| packaging | Apache-2.0 or BSD-2-Clause |
| pillow | MIT-CMU |
| numpy, scipy, protobuf, pycparser, fsspec, jinja2, markupsafe, mpmath, networkx, sympy | BSD |
| einops, coloredlogs, humanfriendly, filelock, triton | MIT |
| cffi | MIT-0 |
| typing-extensions | PSF-2.0 |

## Fetched or opened by the setup

| Part | Source | Terms |
|---|---|---|
| Node.js 24, which runs the server | https://nodejs.org | MIT; has npm and libraries of others in it, listed in its own licence file |
| CUDA libraries, in the build of whisper.cpp for a graphics card; only with the large model for listening | the release of whisper.cpp on GitHub | **NVIDIA's own licence, not open source,** https://docs.nvidia.com/cuda/eula/index.html. The setup names it before it fetches them |
| Claude Code, if it is not there and the user asks for it | Anthropic's own installer, https://claude.ai/install.ps1, in a window of its own | Anthropic's own terms |

## Needed by the avatar engine

| Part | Source | Terms |
|---|---|---|
| WSL 2, Linux inside Windows | Microsoft | comes with Windows, or from Microsoft, when the user asks for that |
| Ubuntu Base 24.04.5, the Linux of the app inside WSL | https://cdimage.ubuntu.com/ubuntu-base/releases/24.04.5/release/, or its mirror at https://mirrors.mit.edu | each package has its own licence, in `/usr/share/doc` in there. Canonical allows passing Ubuntu on only unchanged, https://canonical.com/legal/intellectual-property-policy, so each user fetches it from there and nothing of it is passed on from here |

## Used to make the avatars that come with the app

None of this is in this folder, and none of it is fetched. It is named so that everybody can see how the avatars were made. The
drawings are generated and show nobody real.

| Part | Used for | Source | What its licence or page says |
|---|---|---|---|
| WAI Illustrious SDXL v15.0, by WAI0731 | the pictures | https://civitai.com/models/827184 | pictures made with it may be used, also commercially, without credit |
| Illustrious XL, by OnomaAI, on which that model is based; itself continued from Kohaku XL Beta 5, by KBlueLeaf, https://huggingface.co/KBlueLeaf/kohaku-xl-beta5 | the pictures | https://huggingface.co/OnomaAIResearch/Illustrious-xl-early-release-v0 | Fair AI Public License 1.0-SD, which does not cover what is made with the model |
| People's Works v8, an add-on, by Dajiejiekong | the pictures | https://civitai.com/models/1400090 | pictures made with it may be used, also commercially, without credit |
| Niji semi realism, Illustrious version, an add-on, by Zoropaton | the pictures | https://civitai.com/models/534506 | the same |
| Openpose ControlNet for SDXL, by xinsir | the pose in some of the pictures | https://huggingface.co/xinsir/controlnet-openpose-sdxl-1.0 | Apache-2.0 |
| Real-ESRGAN, model x4plus, by Xintao Wang and others | enlarging some of the pictures | https://github.com/xinntao/Real-ESRGAN | BSD-3-Clause, Copyright (c) 2021, Xintao Wang |
| Stable Diffusion WebUI Forge, by lllyasviel, on top of Stable Diffusion WebUI by AUTOMATIC1111 | the program that drew the first pictures | https://github.com/lllyasviel/stable-diffusion-webui-forge, https://github.com/AUTOMATIC1111/stable-diffusion-webui | AGPL-3.0, for the programs |
| ADetailer, by Bing-su, with YOLOv8 by Ultralytics | finer faces and hands in the first pictures | https://github.com/Bing-su/adetailer, https://huggingface.co/Bingsu/adetailer | AGPL-3.0 for the program, Apache-2.0 stated for its models |
| Wan 2.1, image to video, 14B, 480P, by Alibaba's Wan team | the calm clips | https://huggingface.co/Wan-AI/Wan2.1-I2V-14B-480P | Apache-2.0; its makers claim no rights over what is made with it |
| ComfyUI, by comfyanonymous and others, the program that ran it | the calm clips, and some of the pictures | https://github.com/comfyanonymous/ComfyUI | GPL-3.0, for the program |
| A program of our own, with face-alignment | the moods, by bending the pictures of the calm clip | https://github.com/1adrianb/face-alignment | BSD-3-Clause for face-alignment |
| Ditto, as above, with the networks of LivePortrait | the mouth and brows while speaking; can also draw a mood | see "Sources and models" | Apache-2.0; MIT |
| `sharp.pt`, a small network of our own | the HD pictures, by enlarging those of the clips | see "Our own" | MIT |
| Chatterbox, by Resemble AI | the small sounds, such as a laugh or a sigh, from a voice of Kokoro | https://github.com/resemble-ai/chatterbox | MIT, Copyright (c) 2025 Resemble AI |

The still picture of each avatar (`samples/<name>/picture.jpg`), its films and its recorded sounds (`files/avatar-*.zip`) and the demo video say in their file, where
programs can read it, that they were made by AI, with the `DigitalSourceType` of the [IPTC](https://cv.iptc.org/newscodes/digitalsourcetype/): as XMP, and in a WebM as a
tag. So do the pictures, films and sounds that the app unpacks from them. The clips it draws from (`clip.npz`) have no such mark, nor has what it draws and speaks live, nor an
avatar that a user makes of a picture or clip of their own.

What is unclear about them:

- The drawing models learned from the works of many artists. Whether that was allowed is being argued in courts.
- The author of Niji semi realism used pictures in the style of Midjourney's Niji. Whether Midjourney's terms allowed that is not known.
- A generated picture may have little or no copyright, so others may be free to copy it.
- The moods were made with the help of face-alignment. Its face finder has weights whose licence is not stated. They are neither in this folder
  nor fetched.
- Kokoro's page does not say where each voice comes from, and says that some of the sound it was trained on came from closed speech services.

## Used in the demo video

What is real in it: the faces and voices were recorded live in the app, and Claude Code built the game in about two minutes. The avatars'
lines are scripted, and the person's voice is generated. The code is what Claude Code wrote, 5x as fast and drawn in a plain editor view. A
small program plays the game, and waits are cut out.

| What | Whose work |
|---|---|
| The game and its code | Claude, through Claude Code, by Anthropic |
| The moving faces | Ditto by Ant Group, on the networks of LivePortrait by Kuaishou, run with NVIDIA's TensorRT |
| The voices of the avatars, and that of the person | Kokoro by hexgrad |
| The pictures and clips of the avatars | generated, see "Used to make the avatars that come with the app" |

The music is "Acid Trumpet" by Kevin MacLeod, https://incompetech.com, licensed under Creative Commons Attribution 4.0,
https://creativecommons.org/licenses/by/4.0/. It was shortened and its volume changed to fit the video. The track keeps that
licence: it is not covered by the MIT License of the app.

## Our own

The two files in `avatar-engine/weights/`, `sharp.pt` and `mouth-lively.pt`, were trained for this app, on AI-generated drawings. They make
pictures sharper. They are small networks of a common kind, written in PyTorch; the kind is not our invention. Like the app itself they are under the MIT License.

## Text 1: MIT License, DeepSeek Harness

```
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Text 2: MIT License, xterm.js

```
Copyright (c) 2017-2019, The xterm.js authors (https://github.com/xtermjs/xterm.js)
Copyright (c) 2014-2016, SourceLair Private Company (https://www.sourcelair.com)
Copyright (c) 2012-2013, Christopher Jeffrey (https://github.com/chjj/)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Text 3: SIL Open Font License, Cinzel

```
Copyright 2020 The Cinzel Project Authors (https://github.com/NDISCOVER/Cinzel)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```
