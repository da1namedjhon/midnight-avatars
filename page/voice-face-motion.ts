/**
 * How a face made from one picture moves while it is shown: it blinks, and its head
 * and shoulders drift a little. Both depend on the time alone and never on whether
 * it speaks, so nothing jumps when speech starts or stops; the mouth's pictures are
 * simply drawn with the same movement. Everything here is arithmetic; the page's
 * painter applies it. No DOM.
 */

/** Where the head is relative to the picture, in parts of the picture's width; angles in radians. */
export interface FacePose {
  readonly x: number
  readonly y: number
  readonly turn: number
  /** How far the shoulders have risen with a breath. */
  readonly breath: number
}

/** The picture as it is. */
export const REST_POSE: FacePose = { x: 0, y: 0, turn: 0, breath: 0 }

const SWAY_X = 0.008
const SWAY_Y = 0.004
const TURN = 0.014
const BREATH = 0.0028
const BREATH_S = 4.6

/**
 * A slow wave that does not visibly repeat: two of different lengths, together within -1 and 1.
 * @param seconds - the time.
 * @param first - the longer length, in seconds.
 * @param second - the shorter one.
 */
function drift(seconds: number, first: number, second: number): number {
  return 0.65 * Math.sin(2 * Math.PI * seconds / first) + 0.35 * Math.sin(2 * Math.PI * seconds / second + 1.3)
}

/**
 * The head at one moment.
 * @param ms - any steady clock.
 * @returns its place.
 */
export function poseAt(ms: number): FacePose {
  const seconds = ms / 1000
  return {
    x: SWAY_X * drift(seconds, 13.7, 7.9),
    y: SWAY_Y * drift(seconds, 11.3, 6.1),
    turn: TURN * drift(seconds, 17.9, 9.7),
    breath: BREATH * (0.5 - 0.5 * Math.cos(2 * Math.PI * seconds / BREATH_S)),
  }
}

/** The parts of one blink. The eye closes faster than it opens. */
const CLOSE_MS = 90
const SHUT_MS = 50
const OPEN_MS = 170
const BLINK_MS = CLOSE_MS + SHUT_MS + OPEN_MS
/** The time from the end of one blink to the next. */
const MIN_GAP_MS = 1800
const MAX_GAP_MS = 6500
/** Now and then a second blink follows at once. */
const DOUBLE_CHANCE = 0.15
const DOUBLE_GAP_MS = 120

/**
 * How far the eyes are closed within one blink.
 * @param ms - the time since it began.
 * @returns 0 for open to 1 for shut.
 */
function closed(ms: number): number {
  if (ms < 0 || ms >= BLINK_MS) return 0
  const share = ms < CLOSE_MS ? ms / CLOSE_MS : ms < CLOSE_MS + SHUT_MS ? 1 : (BLINK_MS - ms) / OPEN_MS
  return share * share * (3 - 2 * share)
}

/**
 * Blinks at irregular times.
 * @param random - a source of numbers from 0 to 1.
 * @returns tells how far the eyes are closed at a time, 0 to 1. Call it with times that do not go back.
 */
export function createBlinks(random: () => number): (ms: number) => number {
  let next: number | null = null
  const gap = (): number => MIN_GAP_MS + (MAX_GAP_MS - MIN_GAP_MS) * random()
  return (ms: number): number => {
    next ??= ms + gap()
    if (ms >= next + BLINK_MS) {
      const again = next + BLINK_MS + DOUBLE_GAP_MS
      // Not when nobody looked for a while: the eyes would open on a blink half over.
      next = random() < DOUBLE_CHANCE && again > ms ? again : ms + gap()
    }
    return closed(ms - next)
  }
}
