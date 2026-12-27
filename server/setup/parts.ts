/**
 * The parts of the app that can be installed: what each adds, what it brings along, and how it stands on this PC.
 * @module setup/parts
 */

import type { ModelState } from '../voice/model-fetch.ts'
import type { Model, ModelId } from '../voice/models.ts'
import type { FacePart } from './face.ts'
import { whyNoLargeModel } from './pc.ts'
import type { Pc } from './pc.ts'
import type { Part, PartId } from './state.ts'

/** What is always so of a part. */
interface PartText extends Pick<Part, 'title' | 'does' | 'needs' | 'licences'> {
  /** What is fetched for it, by the names of `voice/models.ts`. */
  models: readonly ModelId[]
}

const WHISPER_LICENCES = [
  { name: 'whisper.cpp', licence: 'MIT', url: 'https://github.com/ggml-org/whisper.cpp' },
  { name: 'Whisper', licence: 'MIT', url: 'https://github.com/openai/whisper' },
]

/** What NVIDIA calls the terms of TensorRT, cuDNN and CUDA, each with a supplement of its own. */
const NVIDIA = 'NVIDIA’s License Agreement for Software Development Kits, not open source'

export const PARTS: Readonly<Record<PartId, PartText>> = {
  'talk': {
    title: 'Talk',
    does: 'The voice that speaks to you, and two small models that hear when you speak and when you have finished.',
    models: ['kokoro', 'turn', 'vad'],
    licences: [
      { name: 'Kokoro', licence: 'Apache-2.0', url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX' },
      { name: 'Smart Turn', licence: 'BSD-2-Clause', url: 'https://huggingface.co/pipecat-ai/smart-turn-v3' },
      { name: 'Silero VAD', licence: 'MIT', url: 'https://github.com/snakers4/silero-vad' },
    ],
  },
  'listening': {
    title: 'Private listening with the small model',
    does: 'Whisper turns what you say into text on this PC, in English and without the graphics card. Without it the browser does that, and sends your voice to its maker.',
    models: ['listening'],
    licences: WHISPER_LICENCES,
  },
  'listening-large': {
    title: 'Private listening',
    does: 'Whisper turns what you say into text on the graphics card of this PC, in English and many other languages. Without it the browser does that, and sends your voice to its maker.',
    models: ['listening-large'],
    licences: [...WHISPER_LICENCES, { name: 'CUDA libraries', licence: NVIDIA, url: 'https://docs.nvidia.com/cuda/eula/index.html' }],
  },
  'face': {
    title: 'Face',
    does: 'Avatars that are drawn live and move with the voice.',
    needs: 'It needs an NVIDIA RTX card with at least 8 GB, Windows 11, or Windows 10 from version 21H2 on, and 16 GB of memory in the PC. '
      + 'It brings a small Linux of its own into Windows, and installing it takes a while: half an hour or more on a laptop, and longer on a slow connection.',
    // It has a list of its own, see `face-files.ts`.
    models: [],
    licences: [
      { name: 'Ditto', licence: 'Apache-2.0', url: 'https://github.com/antgroup/ditto-talkinghead' },
      { name: 'LivePortrait', licence: 'MIT', url: 'https://github.com/KwaiVGI/LivePortrait' },
      { name: 'Ubuntu', licence: 'each package its own', url: 'https://ubuntu.com/legal' },
      { name: 'TensorRT', licence: NVIDIA, url: 'https://docs.nvidia.com/deeplearning/tensorrt/latest/reference/sla.html' },
      { name: 'cuDNN', licence: NVIDIA, url: 'https://docs.nvidia.com/deeplearning/cudnn/latest/reference/eula.html' },
      { name: 'CUDA libraries', licence: NVIDIA, url: 'https://docs.nvidia.com/cuda/eula/index.html' },
    ],
  },
}

/** What the parts are judged by. */
export interface PartsView {
  pc: Pc
  /** Free on the drive; undefined when that is not known. */
  free: number | undefined
  /** How the face stands, which is not fetched like the others. */
  face: FacePart
  models: readonly Model[]
  /** How each of them stands. */
  states: readonly ModelState[]
  /** Parts that are there in another way, because the user has brought them along. */
  brought: ReadonlySet<PartId>
  /** Why Whisper is not the setup's business, when the settings name another one. */
  otherWhisper: string | undefined
}

/** How the models of a part stand together. */
function together(states: readonly ModelState[]): Pick<Part, 'state' | 'error'> {
  const is = (state: ModelState['state']): boolean => states.some(one => one.state === state)
  if (states.every(({ state }) => state === 'there')) return { state: 'there' }
  if (is('unpacking')) return { state: 'unpacking' }
  if (is('fetching')) return { state: 'fetching' }
  if (is('waiting')) return { state: 'waiting' }
  const error = states.find(one => one.error !== undefined)?.error
  return error === undefined ? { state: 'missing' } : { state: 'failed', error }
}

function fetchedPart(id: PartId, { pc, models, states, brought, otherWhisper }: PartsView): Pick<Part, 'state' | 'why' | 'error' | 'bytes' | 'got' | 'diskBytes'> {
  const own = states.filter(state => PARTS[id].models.includes(state.id))
  const bytes = own.reduce((sum, state) => sum + state.bytes, 0)
  const files = models.filter(model => PARTS[id].models.includes(model.id)).flatMap(model => model.files)
  const sizes = { bytes, diskBytes: files.reduce((sum, file) => sum + (file.unpacked?.bytes ?? file.bytes), 0) }
  if (brought.has(id)) return { state: 'there', ...sizes, got: bytes }
  const how = { ...together(own), ...sizes, got: own.reduce((sum, state) => sum + state.got, 0) }
  if (how.state !== 'missing' && how.state !== 'failed') return how
  const why = id === 'talk' ? undefined : otherWhisper ?? (id === 'listening-large' ? whyNoLargeModel(pc) : undefined)
  return why === undefined ? how : { state: 'impossible', why, ...sizes, got: how.got }
}

/** What the small model for listening adds, and that the large one goes first. */
function ofSmall({ states, brought }: PartsView): Pick<Part, 'does'> {
  const large = states.filter(({ id }) => PARTS['listening-large'].models.includes(id))
  const { does } = PARTS.listening
  if (brought.has('listening-large') || (large.length > 0 && large.every(({ state }) => state === 'there'))) {
    return { does: `${does} While the large model is installed, that one is used: remove it to use this one.` }
  }
  return { does }
}

/**
 * Say how a part stands.
 * @param id - which.
 * @param view - what it is judged by.
 * @returns it, for the page.
 */
export function partOf(id: PartId, view: PartsView): Part {
  const { title, does, needs, licences } = PARTS[id]
  return { id, title, does, ...needs === undefined ? {} : { needs }, ...id === 'face' ? view.face : fetchedPart(id, view), isNeeded: id === 'talk', licences: [...licences], ...id === 'listening' ? ofSmall(view) : {} }
}
