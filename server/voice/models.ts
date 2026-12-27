/**
 * What talking and listening need besides this folder: the models, and Whisper with its program. Which files, from where, how
 * large, and what must be in them.
 *
 * Each is named here at one fixed revision with its size and SHA-256, so what is fetched is what the app was tried with, and a
 * file that was changed on its way is not used (`model-fetch.ts`).
 * @module voice/models
 */

import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { KokoroDtype } from './kokoro-process.ts'

/**
 * Hugging Face repository the ONNX weights come from. An external identifier
 * rather than a tunable: `kokoro-js` reads its bundled voice embeddings against
 * this exact repository's tensor layout and no other repo substitutes.
 */
export const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX'

/** Weight precision used when the settings name none: the largest, and on a processor by far the fastest. */
export const VOICE_DEFAULT_DTYPE: KokoroDtype = 'fp32'

/** The models that the app itself fetches for Whisper: a small one for the processor, English only, and a large one for a graphics card. */
export const [WHISPER_SMALL, WHISPER_LARGE] = ['ggml-small.en.bin', 'ggml-large-v3-turbo.bin'] as const

/** One file of a model. */
export interface ModelFile {
  /** Where it is fetched from, at a fixed revision. */
  url: string
  /** Where it has to lie on this PC. An archive only passes through there. */
  path: string
  bytes: number
  /** SHA-256 in hexadecimal digits. */
  sha256: string
  /** What is in it, when it is an archive with a program. */
  unpacked?: {
    /** Where the program has to lie, in a folder of its own that gets the rest of the archive as well. */
    program: string
    /** How much room all of it takes, about. */
    bytes: number
  }
}

export type TalkModelId = 'kokoro' | 'turn' | 'vad'
export type ModelId = TalkModelId | 'listening' | 'listening-large'

/** One model with everything it needs. What it means to the user is in `setup/parts.ts`. */
export interface Model {
  id: ModelId
  /** What it is, for the log. */
  title: string
  files: readonly ModelFile[]
}

/** Where the models lie, and which Kokoro it is to be. */
export interface ModelPlaces {
  /** The folder of the Hugging Face cache for Kokoro. */
  kokoroModelDir: string
  kokoroDtype: KokoroDtype
  /** The Smart Turn file; empty when it is switched off. */
  turnModelPath: string
  /** The Silero VAD file. */
  vadModelPath: string
}

const KOKORO_AT = `https://huggingface.co/${KOKORO_MODEL_ID}/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/`

/** What Kokoro needs besides its weights: name, size, SHA-256. */
const KOKORO_FILES: readonly (readonly [string, number, string])[] = [
  ['config.json', 44, 'df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f'],
  ['tokenizer.json', 3497, '77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34'],
  ['tokenizer_config.json', 113, 'be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20'],
]

/** Its weights in each precision. The voices themselves come with the package `kokoro-js`. */
const KOKORO_WEIGHTS: Readonly<Record<KokoroDtype, readonly [string, number, string]>> = {
  fp32: ['onnx/model.onnx', 325_532_232, '8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb'],
  fp16: ['onnx/model_fp16.onnx', 163_234_740, 'ba4527a874b42b21e35f468c10d326fdff3c7fc8cac1f85e9eb6c0dfc35c334a'],
  q8: ['onnx/model_quantized.onnx', 92_361_116, 'fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478'],
  q4: ['onnx/model_q4.onnx', 305_215_966, '04cf570cf9c4153694f76347ed4b9a48c1b59ff1de0999e6605d123966b197c7'],
  q4f16: ['onnx/model_q4f16.onnx', 154_586_422, 'd1a508a6a29671ead84fac99c7401fbd3c21a583fc6ed1406d1ec974d53bf45f'],
}

const WHISPER_AT = 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/'
const WHISPER_MODELS_AT = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/'

/** Where Whisper lies. */
export interface WhisperPlaces {
  /** The `whisper-server.exe` that computes on the processor. */
  program: string
  /** The one that computes on an NVIDIA card. */
  cudaProgram: string
  /** The folder of its models. */
  modelsDir: string
  /** Where its archives lie until they are unpacked. */
  downloadsDir: string
}

/**
 * List the models of the talk.
 * @param places - where they are to lie.
 * @returns them, without one that is switched off.
 */
export function talkModels({ kokoroModelDir, kokoroDtype, turnModelPath, vadModelPath }: ModelPlaces): (Model & { id: TalkModelId })[] {
  const kokoro = {
    id: 'kokoro' as const,
    title: 'Kokoro, the voice',
    files: [...KOKORO_FILES, KOKORO_WEIGHTS[kokoroDtype]].map(([name, bytes, sha256]) => (
      { url: KOKORO_AT + name, path: join(kokoroModelDir, KOKORO_MODEL_ID, name), bytes, sha256 }
    )),
  }
  const turn = {
    id: 'turn' as const,
    title: 'Smart Turn, which hears that a sentence is finished',
    files: [{
      url: 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx',
      path: turnModelPath,
      bytes: 8_679_182,
      sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f',
    }],
  }
  const vad = {
    id: 'vad' as const,
    title: 'Silero VAD, which hears that somebody speaks',
    files: [{
      url: 'https://raw.githubusercontent.com/snakers4/silero-vad/6478567951ae5c9979ad7b234185b5515f4be7a1/src/silero_vad/data/silero_vad.onnx',
      path: vadModelPath,
      bytes: 2_327_524,
      sha256: '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f',
    }],
  }
  return [kokoro, ...turnModelPath === '' ? [] : [turn], vad]
}

/**
 * List what Whisper needs, each time its program and one model.
 * @param places - where it is to lie.
 * @returns the one for the processor, and the one for an NVIDIA card.
 */
export function whisperModels({ program, cudaProgram, modelsDir, downloadsDir }: WhisperPlaces): Model[] {
  return [
    {
      id: 'listening',
      title: 'Whisper with its small model',
      files: [
        {
          url: `${WHISPER_AT}whisper-bin-x64.zip`,
          path: join(downloadsDir, 'whisper-bin-x64.zip'),
          bytes: 9_168_428,
          sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
          unpacked: { program, bytes: 25_000_000 },
        },
        {
          url: WHISPER_MODELS_AT + WHISPER_SMALL,
          path: join(modelsDir, WHISPER_SMALL),
          bytes: 487_614_201,
          sha256: 'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d',
        },
      ],
    },
    {
      id: 'listening-large',
      title: 'Whisper with its large model',
      files: [
        {
          url: `${WHISPER_AT}whisper-bin-win-cuda-12.4.0-x64.zip`,
          path: join(downloadsDir, 'whisper-bin-win-cuda-12.4.0-x64.zip'),
          bytes: 735_571_214,
          sha256: '34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039',
          unpacked: { program: cudaProgram, bytes: 1_330_000_000 },
        },
        {
          url: WHISPER_MODELS_AT + WHISPER_LARGE,
          path: join(modelsDir, WHISPER_LARGE),
          bytes: 1_624_555_275,
          sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
        },
      ],
    },
  ]
}

/**
 * Say what has to get its name on this PC in the end.
 * @param file - the file.
 * @returns its path, or for an archive the folder of its program.
 */
export function placeOf({ path, unpacked }: Pick<ModelFile, 'path' | 'unpacked'>): string {
  return unpacked === undefined ? path : dirname(unpacked.program)
}

/**
 * Whether a file is there, or what was in it. One that the app has fetched gets its name only once it is whole and right, so its name is enough. One
 * that the user has put there themselves counts as well, and is used as it is.
 * @param file - the file.
 * @returns true when it need not be fetched.
 */
export function isFileThere({ path, unpacked }: Pick<ModelFile, 'path' | 'unpacked'>): boolean {
  return existsSync(unpacked?.program ?? path)
}

/**
 * Whether all files of a model are there.
 * @param model - the model.
 * @returns true when nothing of it has to be fetched.
 */
export function isModelThere({ files }: Pick<Model, 'files'>): boolean {
  return files.every(isFileThere)
}
