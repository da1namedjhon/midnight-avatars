// What a face makes of a feeling beside the words, by numbers alone: that it turns to a mood in the silence before a sentence when
// there is time for the whole change and its clip is there, and stays as it is otherwise, with nothing in between; and what is
// taken of what the face service says with a picture.
import { describe, expect, it } from 'vitest'
import { toldOf, turned } from '../../page/voice-face-feelings.ts'
import { CHANGE_MS } from '../../page/voice-face-moods.ts'

describe('the silence before a sentence', () => {
  it('has the face turn to its mood, whatever it wears, when there is time for all of it', () => {
    expect(turned('neutral', 'concerned', CHANGE_MS, true)).toBe('concerned')
    expect(turned('smile', 'concerned', 5_000, true)).toBe('concerned')
    expect(turned('smile', 'neutral', CHANGE_MS, true)).toBe('neutral')
    expect(turned('smile', 'smile', 0, false)).toBe('smile')
  })

  it('leaves it as it is when it is too short, or the clip is not there', () => {
    expect(turned('neutral', 'smile', CHANGE_MS - 1, true)).toBe('neutral')
    expect(turned('thinking', 'smile', 5_000, false)).toBe('thinking')
  })
})

describe('what comes with a picture', () => {
  it('is taken as far as it is known and can be meant', () => {
    expect(toldOf({ brow: 0.2, pose: [1, -2, 3], level: 0.5, other: 1 })).toEqual({ brow: 0.2, pose: { pitch: 1, yaw: -2, roll: 3 } })
    expect(toldOf({ brow: -4, pose: [90, 0, -90] })).toEqual({ brow: -1, pose: { pitch: 20, yaw: 0, roll: -20 } })
    expect(toldOf({ brow: 'up', pose: [1, 2] })).toEqual({})
    expect(toldOf({ pose: [1, Number.NaN, 2] })).toEqual({})
    expect(toldOf(undefined)).toEqual({})
  })
})
