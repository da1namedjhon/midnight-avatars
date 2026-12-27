/**
 * How loud a piece of speech is from moment to moment, out of its WAV. The page plays the
 * sound through an element of the browser that does not say so, and the file is here anyway.
 * No DOM.
 */

/** How many times a second it is measured. */
const RATE = 50
/** Samples looked at for each; all of them would tell no more. */
const LOOKS = 60
/** This share of the moments is softer than what counts as loud. */
const LOUD = 0.9
/** The two kinds of samples there are here: the voices send numbers of 32 bits, the recorded sounds whole ones of 16. */
const PCM = 1
const FLOAT = 3

/** What a WAV says about itself, as far as it is needed here. */
interface Sound {
  /** Bytes a second. */
  readonly rate: number
  readonly format: number
  readonly bits: number
  /** Bytes of one sample, all channels together. */
  readonly block: number
  readonly from: number
  readonly length: number
}

/** Find the sound in a WAV; null when it is none. */
function read(view: DataView): Sound | null {
  let about = { rate: 0, format: 0, bits: 0, block: 0 }
  // Chunks of a four-letter name, a length and that many bytes, padded to an even count.
  for (let at = 12; at + 8 <= view.byteLength;) {
    const name = view.getUint32(at)
    const length = view.getUint32(at + 4, true)
    if (name === 0x666d7420 && at + 24 <= view.byteLength) {
      about = {
        format: view.getUint16(at + 8, true), rate: view.getUint32(at + 16, true),
        block: view.getUint16(at + 20, true), bits: view.getUint16(at + 22, true),
      }
    }
    // A stream of unknown length says so with a number larger than the file.
    if (name === 0x64617461) return about.rate === 0 ? null : { ...about, from: at + 8, length: Math.min(length, view.byteLength - at - 8) }
    at += 8 + length + length % 2
  }
  return null
}

/** How a sample is read out of a WAV at a byte, -1 to 1; null for a form that nothing here has. */
function reader(view: DataView, { format, bits, block }: Sound): ((at: number) => number) | null {
  if (block < bits / 8) return null
  if (format === PCM && bits === 16) return at => view.getInt16(at, true) / 32_768
  return format === FLOAT && bits === 32 ? at => view.getFloat32(at, true) : null
}

/**
 * Read a WAV.
 * @param wav - the file, as {@link loudnessOf} takes it.
 * @returns its samples, -1 to 1, and how many there are in a second; null for any other file.
 */
export function samplesOf(wav: ArrayBuffer): { readonly samples: Float32Array; readonly rate: number } | null {
  const view = new DataView(wav)
  const sound = read(view)
  const sampleAt = sound === null ? null : reader(view, sound)
  if (sound === null || sampleAt === null) return null
  const { rate, block, from, length } = sound
  return { samples: Float32Array.from({ length: Math.floor(length / block) }, (_, at) => sampleAt(from + at * block)), rate: rate / block }
}

/**
 * How long a WAV sounds.
 * @param wav - the file.
 * @returns seconds; 0 when it cannot be told.
 */
export function wavSeconds(wav: ArrayBuffer): number {
  const sound = read(new DataView(wav))
  return sound === null ? 0 : sound.length / sound.rate
}

/**
 * Measure a WAV.
 * @param wav - the file, with samples of 16 bits, or of 32 bits as the voices write them. Of several channels the first counts.
 * @returns tells how loud it is at a time in it, in seconds: 0 for silence to 1 for its loud moments; null for any other file.
 */
export function loudnessOf(wav: ArrayBuffer): ((seconds: number) => number) | null {
  const view = new DataView(wav)
  const sound = read(view)
  const sampleAt = sound === null ? null : reader(view, sound)
  if (sound === null || sampleAt === null) return null
  const { rate, block, from, length } = sound
  const each = Math.floor(rate / RATE / block)
  const stride = Math.max(1, Math.floor(each / LOOKS))
  const moments = new Float32Array(Math.floor(length / block / Math.max(1, each)))
  for (let moment = 0; moment < moments.length; moment += 1) {
    let sum = 0
    let count = 0
    for (let at = 0; at < each; at += stride) {
      const sample = sampleAt(from + (moment * each + at) * block)
      sum += sample * sample
      count += 1
    }
    // One of 32 bits need not be a number, and the head would never get over that.
    moments[moment] = Number.isFinite(sum) ? Math.sqrt(sum / Math.max(1, count)) : 0
  }
  const loud = Float32Array.from(moments).sort()[Math.floor(moments.length * LOUD)] ?? 0
  // Silence, or a noise nobody hears, is not loud however even it is.
  if (loud < 0.003) return () => 0
  return seconds => Math.min(1, (moments[Math.floor(seconds * RATE)] ?? 0) / loud)
}
