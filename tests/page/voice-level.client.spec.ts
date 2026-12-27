// How loud the talk is right now: kept inside its range, and told to whoever listens for it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setVoiceLevel, subscribeVoiceLevel } from '../../page/voice-level.ts'

/** Every unsubscribe handed out by the test, released after it. */
const release: (() => void)[] = []

afterEach(() => {
  for (const off of release.splice(0)) off()
})

describe('the level channel', () => {
  it('delivers a level inside the range untouched', () => {
    const seen: number[] = []
    release.push(subscribeVoiceLevel(level => seen.push(level)))
    setVoiceLevel(0.42)
    expect(seen).toEqual([0.42])
  })

  it('clamps below zero and above one', () => {
    const seen: number[] = []
    release.push(subscribeVoiceLevel(level => seen.push(level)))
    setVoiceLevel(-3)
    setVoiceLevel(7)
    expect(seen).toEqual([0, 1])
  })

  it('reads a level that is not a number as silence', () => {
    const seen: number[] = []
    release.push(subscribeVoiceLevel(level => seen.push(level)))
    setVoiceLevel(Number.NaN)
    setVoiceLevel(Number.POSITIVE_INFINITY)
    expect(seen).toEqual([0, 0])
  })

  it('stops delivering to an unsubscribed listener', () => {
    const listener = vi.fn()
    const off = subscribeVoiceLevel(listener)
    off()
    setVoiceLevel(0.5)
    expect(listener).not.toHaveBeenCalled()
  })
})
