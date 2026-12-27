/**
 * The host's speech as MP3, back into samples. The browser's own decoder does it, away from any speaker, so it
 * needs no press and leaves the sound that is playing alone.
 *
 * An MP3 begins with some silence and ends with more, which some browsers cut off and others do not. The host says how
 * many samples there are in truth, and what goes beyond that is cut off here.
 */

/** What sound in this form is announced as. */
export const MP3_MEDIA_TYPE = 'audio/mpeg'

/** The header in which the host says how many samples the sound has. */
export const SAMPLES_HEADER = 'x-sound-samples'

/** The rate the host's voices are made at; at any other the browser would convert them. */
export const SPEECH_RATE = 24_000

/** The silence at the beginning: 576 samples from the encoder and 529 from the decoder. */
const LATE_BY = 1_105

let decoder: OfflineAudioContext | undefined
/** Whether this browser has failed at one, and is not given another. */
let hasFailed = false

/**
 * Whether the host may send an MP3.
 * @returns false where there is no decoder, and once it has failed.
 */
export function readsMp3(): boolean {
  return !hasFailed && typeof OfflineAudioContext !== 'undefined'
}

/**
 * Decode an MP3.
 * @param mp3 - the file.
 * @param count - how many samples it has in truth; 0 when that is not known, and nothing is cut off then.
 * @returns the samples, at {@link SPEECH_RATE}; null when the browser cannot read it, and {@link readsMp3} says so from then on.
 */
export async function decodeMp3(mp3: ArrayBuffer, count: number): Promise<Float32Array | null> {
  try {
    decoder ??= new OfflineAudioContext(1, 1, SPEECH_RATE)
    const raw = (await decoder.decodeAudioData(mp3)).getChannelData(0)
    if (!(count > 0)) return raw
    const from = Math.max(0, Math.min(LATE_BY, raw.length - count))
    const samples = new Float32Array(count)
    samples.set(raw.subarray(from, from + count))
    return samples
  } catch {
    hasFailed = true
    return null
  }
}
