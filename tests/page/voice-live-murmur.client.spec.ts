// The avatar's soft "mm-hm" by itself: what is played, how loud, and when nothing is.
import { describe, expect, it } from 'vitest'
import { createMurmur, MURMUR_SHARE } from '../../page/voice-live-murmur.ts'

const mark = { avatar: 'mira', file: 'mmhm-1.wav' }

function start({ volume = 0.9, avatar = 'mira', readyState = 4, keepsVolume = false } = {}) {
  const loaded: { url: string; volume: number; readyState: number; played: number; paused: number }[] = []
  const murmur = createMurmur({
    load: (url) => {
      const one = { url, volume: 1, readyState, played: 0, paused: 0 }
      loaded.push(one)
      return {
        readyState,
        get volume() { return one.volume },
        set volume(value: number) { if (!keepsVolume) one.volume = value },
        play: () => {
          one.played += 1
          return Promise.reject(new Error('refused'))
        },
        pause: () => { one.paused += 1 },
      }
    },
    volume: () => volume,
    avatar: () => avatar,
  })
  return { murmur, loaded }
}

describe('the murmur', () => {
  it('is loaded beforehand and played once, far softer than speech', () => {
    const { murmur, loaded } = start()
    expect(murmur.play()).toBe(false)
    murmur.take(mark)
    expect(loaded).toMatchObject([{ url: '/voice-face/file?id=mira&name=mmhm-1.wav', played: 0 }])
    expect(murmur.play()).toBe(true)
    expect(loaded[0]).toMatchObject({ played: 1, volume: 0.9 * MURMUR_SHARE })
    expect(murmur.play()).toBe(false)
  })

  it('stops when it is hushed, and only while it is on', () => {
    const { murmur, loaded } = start()
    murmur.take(mark)
    murmur.hush()
    expect(loaded[0]?.paused).toBe(0)
    murmur.play()
    murmur.hush()
    murmur.hush()
    expect(loaded[0]?.paused).toBe(1)
  })

  it.each([
    ['it is not there yet', { readyState: 1 }],
    ['another avatar is chosen by now', { avatar: 'otto' }],
    ['speech is silent', { volume: 0 }],
    ['the device keeps its own volume', { keepsVolume: true }],
  ])('is not played when %s', (_name, options) => {
    const { murmur, loaded } = start(options)
    murmur.take(mark)
    expect(murmur.play()).toBe(false)
    expect(loaded[0]?.played).toBe(0)
  })

  it('is played while no face is known, and not once there is none for it', () => {
    const { murmur } = start({ avatar: '' })
    murmur.take(mark)
    murmur.take(null)
    expect(murmur.play()).toBe(false)
    murmur.take(mark)
    expect(murmur.play()).toBe(true)
  })
})
