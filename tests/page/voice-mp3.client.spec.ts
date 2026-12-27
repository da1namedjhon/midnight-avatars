// The host's MP3 back into samples. The browser's decoder is a stand-in here: some cut the silence at the beginning
// off and some do not, and one may fail.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** What the stand-in makes of a file; it fails without. */
let decoded: Float32Array | undefined
let opened: unknown[][] = []

type Mp3 = typeof import('../../page/voice-mp3.ts')
/** The module of a page that has just been loaded. */
async function page(): Promise<Mp3> {
  vi.resetModules()
  return import('../../page/voice-mp3.ts')
}
/** 1, 2, 3 and so on, with silence on both sides. */
const counted = (before: number, count: number, after: number): Float32Array =>
  Float32Array.from({ length: before + count + after }, (_, at) => at < before || at >= before + count ? 0 : at - before + 1)

beforeEach(() => {
  decoded = undefined
  opened = []
  vi.stubGlobal('OfflineAudioContext', class {
    constructor(...how: unknown[]) { opened.push(how) }
    decodeAudioData(): Promise<{ getChannelData: () => Float32Array }> {
      const samples = decoded
      return samples === undefined ? Promise.reject(new DOMException('no', 'EncodingError')) : Promise.resolve({ getChannelData: () => samples })
    }
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('decodeMp3', () => {
  it.each([
    ['cuts nothing off', counted(1_105, 5_000, 167)],
    ['has cut the beginning off', counted(0, 5_000, 167)],
    ['has cut both ends off', counted(0, 5_000, 0)],
  ])('gives the samples there were, from a browser that %s', async (_name, raw) => {
    const { decodeMp3 } = await page()
    decoded = raw
    const samples = await decodeMp3(new ArrayBuffer(8), 5_000)
    expect(samples).toHaveLength(5_000)
    // Without both ends told apart it may be off by what is at the end, which is 7 ms here.
    expect(Math.abs((samples?.[2_000] ?? 0) - 2_001)).toBeLessThanOrEqual(167)
  })

  it('is as long as the sound was when the browser gives less, and as it comes when nobody says how long that was', async () => {
    const { decodeMp3 } = await page()
    decoded = counted(0, 90, 0)
    expect(await decodeMp3(new ArrayBuffer(8), 100)).toEqual(counted(0, 90, 10))
    expect(await decodeMp3(new ArrayBuffer(8), 0)).toEqual(decoded)
    expect(await decodeMp3(new ArrayBuffer(8), NaN)).toEqual(decoded)
  })

  it('decodes at the rate of the voices, on one context', async () => {
    const { decodeMp3 } = await page()
    decoded = counted(0, 9, 0)
    await decodeMp3(new ArrayBuffer(8), 9)
    await decodeMp3(new ArrayBuffer(8), 9)
    expect(opened).toEqual([[1, 1, 24_000]])
  })
})

describe('readsMp3', () => {
  it('says no once one could not be read, and where there is no decoder', async () => {
    const { decodeMp3, readsMp3 } = await page()
    expect(readsMp3()).toBe(true)
    expect(await decodeMp3(new ArrayBuffer(8), 9)).toBeNull()
    expect(readsMp3()).toBe(false)
    vi.stubGlobal('OfflineAudioContext', undefined)
    expect((await page()).readsMp3()).toBe(false)
  })
})
