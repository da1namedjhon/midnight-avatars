// How the chat on the PC shares its room between the faces and the conversation.
import { describe, expect, it } from 'vitest'
import { deskRoom, stripFrom } from '../../page/voice-desk-room.ts'

/** The chat in a window of 1600 x 950, of 1000 x 760 and of 620 x 800. */
const WIDE = [1570, 860] as const
const NARROW = [970, 670] as const
const STACKED = [590, 710] as const

describe('the room of the faces', () => {
  it.each([WIDE, NARROW, STACKED])('is never more than there is, with one, two or three of them in %i x %i', (width, height) => {
    for (const seats of [1, 2, 3]) {
      const room = deskRoom(width, height, seats)
      expect(room.width).toBeLessThanOrEqual(width)
      expect(room.large).toBeLessThan(height)
      expect(room.width).toBe(seats === 1 ? room.large : room.large + room.gap + room.small)
      // Two squares, one above the other, are as high as the large one.
      expect(room.large - 2 * room.small - room.gap).toBeGreaterThanOrEqual(0)
      expect(room.large - 2 * room.small - room.gap).toBeLessThan(2)
    }
  })

  it('leaves the conversation a line that can be read beside them', () => {
    for (const [width, height] of [WIDE, NARROW]) {
      for (const seats of [1, 2, 3]) expect(width - deskRoom(width, height, seats).width).toBeGreaterThanOrEqual(300)
    }
  })

  it('has the arrangement that fits the width', () => {
    expect([WIDE, NARROW, STACKED].map(([width, height]) => deskRoom(width, height, 2).size)).toEqual(['wide', 'narrow', 'stacked'])
    expect([1081, 1080, 640, 639].map(width => deskRoom(width, 700, 1).size)).toEqual(['wide', 'narrow', 'narrow', 'stacked'])
  })

  it('keeps a face a face in a window that is far too small, and before anything has been measured', () => {
    expect(deskRoom(700, 200, 3).large).toBe(110)
    expect(deskRoom(0, 0, 3)).toMatchObject({ size: 'stacked', large: 110 })
  })
})

describe('the strip of the second face', () => {
  const room = deskRoom(...WIDE, 2)

  it('has the middle of the face in its own middle', () => {
    const from = stripFrom(0.5, room)
    expect(from + room.small / 2).toBeCloseTo(room.large / 2, -0.5)
    expect(stripFrom(0.6, room)).toBeGreaterThan(from)
  })

  it('never shows more than the picture has', () => {
    expect(stripFrom(0.02, room)).toBe(0)
    expect(stripFrom(0.98, room)).toBe(room.large - room.small)
  })
})
