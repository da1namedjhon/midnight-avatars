/**
 * What the page needs to know of a face to move it live: how near everything on it is, and
 * where its eyes are in every picture of its clip. The server makes it once for each face,
 * out of the clip (`avatar-engine/`), and a face without it stays as its
 * clip has it.
 *
 * Lengths are parts of the picture's width and count from its upper left corner; those of
 * an eye are widths of that eye, from its middle, along the line through both eyes.
 *
 * What the server sends is read field by field here. No DOM.
 */

import type { Side } from './voice-face-eyes.ts'

/** The version of the file this page can read. */
const FORMAT = 1
/** The numbers in the file are whole, so many to one. */
const SCALE = 10_000
/** How many numbers there are for where the head is in one picture, and for one eye in it. */
const STANDS = 4
const EYE = 18

/** Where the head is in one picture, against the first one. */
export interface HeadPlace {
  /** The matrix that leads from a place in this picture to the same place of the first: (a, -b, x; b, a, y). */
  readonly a: number
  readonly b: number
  readonly x: number
  readonly y: number
}

/** One eye in one picture. */
export interface EyePlace {
  /** Its middle, the tilt of the head as an angle, and its width. */
  readonly x: number
  readonly y: number
  readonly tilt: number
  readonly wide: number
  /** Both corners: across and down, the left one first. */
  readonly corners: readonly [number, number, number, number]
  /** Three heights of the upper lid over the line between the corners, and three depths of the lower one. */
  readonly upper: readonly [number, number, number]
  readonly lower: readonly [number, number, number]
  /** The middle and the radius of the iris. */
  readonly iris: readonly [number, number, number]
  /** How far up the skin goes that can be pulled over it, from the upper lid to the brow. */
  readonly lid: number
}

/** What is known of the eyes. */
export interface FaceEyes {
  /** How far the irises can go to the left, to the right, and up or down; 0 where they cannot. */
  readonly gaze: { readonly left: number; readonly right: number; readonly y: number }
  readonly blink: boolean
  readonly wink: Side | null
  /**
   * The eye of which the nose hides the most, on a face that is seen almost from the side; null for one that shows both.
   * It shuts in a blink, and that is all it does: too little of its iris is seen to be moved, and it never winks.
   */
  readonly hidden: Side | null
  /**
   * The two eyes in one picture of the clip, as they lie in it.
   * @param n - the picture's number in the clip, which plays forwards and backwards.
   */
  at(n: number): readonly [EyePlace, EyePlace]
}

/** What is known of a face. */
export interface FaceLife {
  /** How far the nearest point of the face lies before the axis that the head turns on. */
  readonly reach: number
  /** Where the neck carries the head. */
  readonly neck: { readonly x: number; readonly y: number }
  /**
   * Where the head is in one picture of the clip.
   * @param n - as for {@link FaceEyes.at}.
   */
  head(n: number): HeadPlace
  /** Null for a face whose eyes were not found. */
  readonly eyes: FaceEyes | null
  /** How often a minute the clip shuts its eyes. */
  readonly baked: number
  /**
   * How far the clip is from having its eyes shut, in pictures.
   * @param n - as above; the clip goes on from there.
   * @returns since when, and in how many; both 0 while they are, and Infinity where they never are.
   */
  shut(n: number): { readonly since: number; readonly in: number }
}

const asObject = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
const asNumber = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined

const asSide = (value: unknown): Side | null => value === 'left' || value === 'right' ? value : null

/** So many numbers; undefined when they are anything else. */
function asNumbers(value: unknown, count: number): readonly number[] | undefined {
  return Array.isArray(value) && value.length === count && value.every(one => asNumber(one) !== undefined) ? value as number[] : undefined
}

/**
 * Read what the server knows of a face.
 * @param value - the parsed file.
 * @param frames - how many pictures the clip has, counted once.
 * @returns that, or null when it is of another version, of another clip, or not whole.
 */
export function parseLife(value: unknown, frames: number): FaceLife | null {
  const life = asObject(value)
  if (life['format'] !== FORMAT || life['frames'] !== frames || frames < 1) return null
  const [reach, neck] = [asNumber(life['reach']), asNumbers(life['neck'], 2)]
  const stands = asNumbers(life['stands'], STANDS * frames)
  const shutIn = asNumbers(life['shut'], frames)
  if (reach === undefined || neck === undefined || stands === undefined || shutIn === undefined) return null

  const around = 2 * frames
  /** The prepared picture that is shown at a place of the clip. */
  const which = (n: number): number => {
    const at = ((Math.round(n) % around) + around) % around
    return at < frames ? at : around - 1 - at
  }
  const isShut = Array.from({ length: around }, (_, n) => (shutIn[which(n)] ?? 0) > 0)
  /** How many pictures from each it is to a shut one, going on in one direction. */
  const reaching = (way: 1 | -1): readonly number[] => isShut.map((_, n) => {
    for (let off = 0; off < around; off += 1) if (isShut[(n + way * off + around * 2) % around] === true) return off
    return Infinity
  })
  const [next, before] = [reaching(1), reaching(-1)]
  const blinks = isShut.filter((shut, n) => shut && isShut[(n + around - 1) % around] !== true).length

  return {
    reach: reach / SCALE,
    neck: { x: (neck[0] ?? 0) / SCALE, y: (neck[1] ?? 0) / SCALE },
    head(n: number): HeadPlace {
      const [a = SCALE, b = 0, x = 0, y = 0] = stands.slice(STANDS * which(n), STANDS * (which(n) + 1))
      return { a: a / SCALE, b: b / SCALE, x: x / SCALE, y: y / SCALE }
    },
    eyes: parseEyes(life['eyes'], frames, which),
    baked: blinks * 60 * 25 / around,
    shut(n: number): { since: number; in: number } {
      const at = ((Math.round(n) % around) + around) % around
      return { since: before[at] ?? Infinity, in: next[at] ?? Infinity }
    },
  }
}

function parseEyes(value: unknown, frames: number, which: (n: number) => number): FaceEyes | null {
  const eyes = asObject(value)
  const rows = asNumbers(eyes['rows'], 2 * EYE * frames)
  if (rows === undefined) return null
  const [left = 0, right = 0, y = 0] = asNumbers(eyes['gaze'], 3) ?? []
  const [wink, hidden] = [asSide(eyes['wink']), asSide(eyes['hidden'])]
  const place = (from: number): EyePlace => {
    const at = (index: number): number => (rows[from + index] ?? 0) / SCALE
    return {
      x: at(0), y: at(1), tilt: at(2), wide: at(3),
      corners: [at(4), at(5), at(6), at(7)],
      upper: [at(8), at(9), at(10)], lower: [at(11), at(12), at(13)],
      iris: [at(14), at(15), at(16)],
      lid: at(17),
    }
  }
  return {
    gaze: { left: left / SCALE, right: right / SCALE, y: y / SCALE },
    blink: eyes['blink'] === true,
    wink: wink === hidden ? null : wink,
    hidden,
    at: (n) => {
      const from = 2 * EYE * which(n)
      return [place(from), place(from + EYE)]
    },
  }
}
