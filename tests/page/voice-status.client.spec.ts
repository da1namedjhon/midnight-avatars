// What the page knows of the host's speech engines: one answer shared for a while, and
// whether the host can hear that somebody has finished, which is answered without waiting.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** What the host says of the turn model; `old` for one that does not know it, `down` for none at all. */
let turn: boolean | 'old' | 'down' = true
/** How many times it was asked. */
let probes = 0

type Status = typeof import('../../page/voice-status.ts')

/** The module of a page that has just been loaded. */
async function page(): Promise<Status> {
  vi.resetModules()
  return import('../../page/voice-status.ts')
}

/** Let an answer arrive. */
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  turn = true
  probes = 0
  vi.stubGlobal('fetch', () => {
    probes += 1
    if (turn === 'down') return Promise.reject(new Error('refused'))
    return Promise.resolve(new Response(JSON.stringify({ stt: true, tts: true, voices: [], ttsVoice: '', ...turn === 'old' ? {} : { turn } })))
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('voiceStatus', () => {
  it('shares one answer for 30 s, unless it is forgotten', async () => {
    const { forgetVoiceStatus, voiceStatus } = await page()
    await voiceStatus()
    vi.advanceTimersByTime(29_999)
    expect(await voiceStatus()).toMatchObject({ stt: true, turn: true })
    expect(probes).toBe(1)
    vi.advanceTimersByTime(1)
    await voiceStatus()
    expect(probes).toBe(2)
    forgetVoiceStatus()
    await voiceStatus()
    expect(probes).toBe(3)
  })
})

describe('turnReady', () => {
  it('says what the last answer said, and asks nothing before there was one', async () => {
    const { turnReady, voiceStatus } = await page()
    expect([turnReady(), probes]).toEqual([false, 0])
    await voiceStatus()
    expect([turnReady(), probes]).toEqual([true, 1])
  })

  it('never asks a host again that does not know the model', async () => {
    turn = 'old'
    const { forgetVoiceStatus, turnReady, voiceStatus } = await page()
    await voiceStatus()
    vi.advanceTimersByTime(60_000)
    forgetVoiceStatus()
    expect([turnReady(), probes]).toEqual([false, 1])
  })

  it('looks once for a newer answer when the last one is old, and goes by that one the next time', async () => {
    turn = false
    const { turnReady, voiceStatus } = await page()
    await voiceStatus()
    turn = true
    vi.advanceTimersByTime(29_999)
    expect([turnReady(), probes]).toEqual([false, 1])
    vi.advanceTimersByTime(1)
    expect([turnReady(), turnReady(), probes]).toEqual([false, false, 2])
    await settle()
    expect([turnReady(), probes]).toEqual([true, 2])
    turn = false
    vi.advanceTimersByTime(30_000)
    expect(turnReady()).toBe(true)
    await settle()
    expect([turnReady(), probes]).toEqual([false, 3])
  })

  it('keeps what it knows when another engine has failed or the host does not answer, and tries again', async () => {
    const { forgetVoiceStatus, turnReady, voiceStatus } = await page()
    await voiceStatus()
    turn = 'down'
    forgetVoiceStatus()
    expect([turnReady(), probes]).toEqual([true, 2])
    await settle()
    expect([turnReady(), probes]).toEqual([true, 3])
    await settle()
    turn = false
    turnReady()
    await settle()
    expect([turnReady(), probes]).toEqual([false, 4])
  })

  it('says no in Light mode and looks for no newer answer, and yes again once that is off', async () => {
    const stored = { lightMode: true }
    vi.stubGlobal('location', { hostname: 'pc.example' })
    vi.stubGlobal('window', { localStorage: { getItem: () => JSON.stringify(stored) } })
    const { turnReady, voiceStatus } = await page()
    await voiceStatus()
    vi.advanceTimersByTime(60_000)
    expect([turnReady(), probes]).toEqual([false, 1])
    stored.lightMode = false
    expect([turnReady(), probes]).toEqual([true, 2])
  })
})
