/**
 * Scrolling a terminal with the thumb. xterm.js 6 does nothing with a touch, so a
 * swipe up or down is turned into lines here. In a shell they move the scrollback. A
 * full-screen program such as Claude Code leaves no scrollback and scrolls itself when
 * it is told of the mouse wheel; it is given wheel events, of which xterm.js makes the
 * reports it asked for (or arrow keys, for one that asked for none).
 *
 * The text goes with the finger, and on for a moment after a quick swipe. A tap, a
 * swipe to the side, two fingers and a long press are left as they are, and so are the
 * mouse and the pen.
 *
 * ## How fast Claude Code scrolls
 *
 * Measured with 2.1.358, by writing reports to it and reading its screen: a report moves
 * one line, but one that comes within about 40 ms of the last moves more and more, up to
 * six lines, and the count starts again after a pause. Up to four that come together
 * still move one line each. So they go in small lots with a pause between them
 * ({@link LOT}, {@link LOT_MS}): the text then follows the finger line for line, and there
 * is little to send. What a fast swipe has moved beyond that follows in the next lots.
 */
import type { Terminal } from '@xterm/xterm'

/** How far a finger moves before it is a swipe and no tap, in CSS pixels. */
const SLOP_PX = 8
/** After this long on one spot it is a long press, in milliseconds. */
const LONG_PRESS_MS = 500
/** The most wheel events at once. */
export const LOT = 4
/** The pause between two lots, in milliseconds. */
export const LOT_MS = 60
/** The end of a swipe its speed is taken from, in milliseconds. */
const SPEED_MS = 100
/** A finger that has not moved for this long before it lifts has stopped, in milliseconds. */
const STILL_MS = 50
/** The slowest and the fastest that text glides, in pixels per millisecond. */
const GLIDE_MIN = 0.1
const GLIDE_MAX = 3
/** How quickly a glide fades: it goes as far as this many milliseconds at its first speed. */
const GLIDE_MS = 325

/** The time and the frames, which a test has its own of. */
export interface TouchClock {
  /** Milliseconds from any start. */
  now(): number
  /** Run something at the next frame. @returns takes it back. */
  frame(run: () => void): () => void
}

const BROWSER_CLOCK: TouchClock = {
  now: () => performance.now(),
  frame: (run) => {
    const id = requestAnimationFrame(run)
    return () => { cancelAnimationFrame(id) }
  },
}

/** What is used of the emulator. */
export type TouchedTerminal = Pick<Terminal, 'element' | 'rows' | 'modes' | 'buffer' | 'scrollLines'>

/** The one finger on the screen. */
interface Finger {
  /** Where and when it came down. */
  readonly x: number
  readonly y: number
  readonly at: number
  /** It came down on gliding text, which it stopped. */
  readonly hasStopped: boolean
  /** It swipes up or down. */
  isSwiping: boolean
  /** Where it was lately, the newest last. */
  trail: { y: number; at: number }[]
}

/**
 * How fast a finger was as it lifted.
 * @param trail - where it was.
 * @param now - when it lifted.
 * @returns pixels per millisecond, positive downwards; 0 when it had stopped, or was too slow for a glide.
 */
function speedOf(trail: Finger['trail'], now: number): number {
  const lately = trail.filter(({ at }) => now - at <= SPEED_MS)
  const [first, last] = [lately[0], lately.at(-1)]
  if (first === undefined || last === undefined || now - last.at > STILL_MS || last.at <= first.at) return 0
  const speed = (last.y - first.y) / (last.at - first.at)
  return Math.abs(speed) < GLIDE_MIN ? 0 : Math.max(-GLIDE_MAX, Math.min(GLIDE_MAX, speed))
}

/**
 * Let a terminal be scrolled by touch.
 * @param term - the emulator, opened.
 * @param clock - the time and the frames.
 * @returns ends it.
 */
export function scrollByTouch(term: TouchedTerminal, clock: TouchClock = BROWSER_CLOCK): () => void {
  const { element } = term
  if (element === undefined) return () => undefined
  let finger: Finger | undefined
  /** What the finger came down on. It is sent the whole touch, even once the emulator has drawn that line anew without it. */
  let target: EventTarget | null = null
  /** The last event that was dealt with, because one can come by way of the target and of the element. */
  let seen: Event | undefined
  /** Pixels the text has yet to move, positive downwards. */
  let owed = 0
  /** Pixels per millisecond of the glide; 0 while there is none. */
  let speed = 0
  /** When the glide was last moved on. */
  let glidedAt = 0
  let sentAt = -Infinity
  /** Height of a line, in pixels. */
  let line = 0
  /** Where the wheel turns: a swipe belongs to what it began on. */
  let place = { clientX: 0, clientY: 0 }
  let cancelFrame: (() => void) | undefined

  const isMoving = (): boolean => speed !== 0 || (line > 0 && Math.abs(owed) >= line)

  /** Move the text by the whole lines that are owed, or by as many as may be sent now. */
  const move = (now: number): void => {
    const lines = Math.trunc(owed / line)
    if (lines === 0) return
    if (term.buffer.active.type === 'normal' && term.modes.mouseTrackingMode === 'none') {
      term.scrollLines(-lines)
      owed -= lines * line
      return
    }
    if (now - sentAt < LOT_MS) return
    sentAt = now
    const direction = Math.sign(lines)
    const count = Math.min(LOT, Math.abs(lines))
    // Counted in lines, each event makes exactly one report, however far it says.
    const wheel = { ...place, deltaY: -direction, deltaMode: WheelEvent.DOM_DELTA_LINE, cancelable: true }
    for (let sent = 0; sent < count; sent += 1) element.dispatchEvent(new WheelEvent('wheel', wheel))
    owed -= direction * count * line
  }

  const run = (): void => {
    cancelFrame ??= clock.frame(() => {
      cancelFrame = undefined
      const now = clock.now()
      if (speed !== 0) {
        const slower = speed * Math.exp((glidedAt - now) / GLIDE_MS)
        owed += (speed - slower) * GLIDE_MS
        speed = Math.abs(slower) < GLIDE_MIN ? 0 : slower
        glidedAt = now
      }
      move(now)
      if (isMoving()) run()
    })
  }

  const stop = (): void => {
    cancelFrame?.()
    cancelFrame = undefined
    speed = 0
    owed = 0
  }

  /** Keep the browser from doing anything of its own with a touch, such as a click. */
  const claim = (event: TouchEvent): void => { if (event.cancelable) event.preventDefault() }

  const onMove = (event: Event): void => {
    if (event === seen || finger === undefined) return
    seen = event
    const { touches } = event as TouchEvent
    const [touch] = touches
    if (touch === undefined || touches.length > 1) {
      release()
      stop()
      return
    }
    const now = clock.now()
    if (!finger.isSwiping) {
      const [across, along] = [Math.abs(touch.clientX - finger.x), Math.abs(touch.clientY - finger.y)]
      if (Math.max(across, along) < SLOP_PX) return
      if (across > along || (now - finger.at >= LONG_PRESS_MS && !finger.hasStopped)) {
        release()
        return
      }
      finger.isSwiping = true
    }
    claim(event as TouchEvent)
    owed += touch.clientY - (finger.trail.at(-1)?.y ?? finger.y)
    finger.trail = [...finger.trail.filter(({ at }) => now - at <= SPEED_MS), { y: touch.clientY, at: now }]
    run()
  }

  const onEnd = (event: Event): void => {
    if (event === seen || finger === undefined) return
    seen = event
    const { isSwiping, hasStopped, trail } = finger
    release()
    if (event.type === 'touchcancel') {
      stop()
      return
    }
    // Neither a swipe nor the touch that ends a glide is a click, which would bring up the keyboard.
    if (isSwiping || hasStopped) claim(event as TouchEvent)
    if (!isSwiping) return
    glidedAt = clock.now()
    speed = speedOf(trail, glidedAt)
    if (isMoving()) run()
  }

  /** Hear of the rest of a touch by way of an element. */
  const listen = (to: EventTarget): void => {
    // Not passive, or the browser takes the swipe for itself.
    to.addEventListener('touchmove', onMove, { passive: false })
    to.addEventListener('touchend', onEnd, { passive: false })
    to.addEventListener('touchcancel', onEnd)
  }
  const unlisten = (to: EventTarget): void => {
    to.removeEventListener('touchmove', onMove)
    to.removeEventListener('touchend', onEnd)
    to.removeEventListener('touchcancel', onEnd)
  }

  /** Have no more to do with the finger. */
  function release(): void {
    finger = undefined
    if (target !== null && target !== element) unlisten(target)
    target = null
  }

  const onStart = (event: TouchEvent): void => {
    const hasStopped = isMoving()
    release()
    stop()
    const [touch] = event.touches
    line = (element.querySelector('.xterm-screen')?.clientHeight ?? 0) / term.rows
    if (touch === undefined || event.touches.length > 1 || !(line > 0)) return
    const now = clock.now()
    const { clientX, clientY } = touch
    place = { clientX, clientY }
    finger = { x: clientX, y: clientY, at: now, hasStopped, isSwiping: false, trail: [{ y: clientY, at: now }] }
    target = event.target
    if (target !== null && target !== element) listen(target)
  }

  element.addEventListener('touchstart', onStart, { passive: true })
  // Here as well: Safari lets no listener that is added during a touch keep it from its own use.
  listen(element)
  return () => {
    release()
    stop()
    element.removeEventListener('touchstart', onStart)
    unlisten(element)
  }
}
