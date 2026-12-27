/**
 * Kokoro's speech as MP3, for a page on a slow line: a twentieth of its size, and well under half of what
 * `adpcm.ts` makes of it. The ffmpeg of this PC does it, in a process of its own that takes 30 to 70 ms for a sentence.
 *
 * An MP3 begins with some silence and ends with more, and the file is bare, without a tag that some readers go by and
 * others do not. So how many samples there are in truth goes along beside it, and the page cuts the rest off.
 *
 * @module voice/mp3
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { scrubbedParentEnv } from '../host/platform.ts'

/** What sound in this form is announced as. */
export const MP3_MEDIA_TYPE = 'audio/mpeg'

/** The header that says how many samples the sound has. */
export const SAMPLES_HEADER = 'X-Sound-Samples'

/** From 40 kbit/s on the sharp sounds between 8 and 12 kHz stay; at 32 they lose 15 dB. */
const BIT_RATE = '40k'

/** After this long the sentence goes out in another form. */
const PATIENCE_MS = 1_500

const HEADER_BYTES = 44
const ARGUMENTS = [
  '-hide_banner', '-loglevel', 'error', '-f', 'wav', '-i', 'pipe:0',
  '-c:a', 'libmp3lame', '-b:a', BIT_RATE, '-write_xing', '0', '-id3v2_version', '0', '-f', 'mp3', 'pipe:1',
]

/** A sentence as MP3. */
export interface Mp3 {
  bytes: Buffer
  /** How many samples it was made of. */
  samples: number
}

/**
 * Make an MP3 of a sentence.
 * @param ffmpeg - the path of the program.
 * @param wav - the sentence as Kokoro writes it, with the plain header of 44 bytes.
 * @returns the MP3; rejects when the program is not there, fails or takes too long.
 */
export async function mp3Of(ffmpeg: string, wav: Buffer): Promise<Mp3> {
  const making = promisify(execFile)(ffmpeg, ARGUMENTS, {
    encoding: 'buffer', env: scrubbedParentEnv(), timeout: PATIENCE_MS, windowsHide: true, maxBuffer: wav.length,
  })
  // A program that ends early leaves the rest unread, and says itself why.
  making.child.stdin?.on('error', () => undefined)
  making.child.stdin?.end(wav)
  const { stdout } = await making
  if (stdout.length === 0) throw new Error('it made nothing')
  return { bytes: stdout, samples: (wav.length - HEADER_BYTES) / wav.readUInt16LE(32) }
}
