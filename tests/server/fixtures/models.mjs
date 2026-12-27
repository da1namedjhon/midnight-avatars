// What some checks need that is not in the repository: the models, where the app looks for them, and ffmpeg.
// No check fetches any of it. One that needs something that is not there is skipped, and says so.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { KOKORO_DIR, TURN_MODEL_PATH } from '../../../server/host/places.ts'

const WEIGHTS = { fp32: 'model.onnx', q8: 'model_quantized.onnx' }
const dtype = Object.keys(WEIGHTS).find(one => existsSync(join(KOKORO_DIR, 'onnx-community', 'Kokoro-82M-v1.0-ONNX', 'onnx', WEIGHTS[one])))

/** Where Kokoro is, and in which precision; undefined without it. */
export const kokoro = dtype === undefined ? undefined : { modelDir: KOKORO_DIR, dtype }

/** The path of the Smart Turn model; undefined without it. */
export const turnModel = existsSync(TURN_MODEL_PATH) ? TURN_MODEL_PATH : undefined

/** What starts ffmpeg; undefined without it. */
export const ffmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0 ? 'ffmpeg' : undefined
