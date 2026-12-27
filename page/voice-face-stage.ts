/**
 * The face from moment to moment: asks which speaking picture is due, how the head
 * stands and whether it blinks, and has that drawn.
 *
 * The movement is a function of the time and runs on under speech, so there is no
 * jump when a reply begins or ends; only the mouth is faded in and out. It is drawn
 * on the browser's animation frames, which stop by themselves in a tab nobody sees.
 * With reduced motion asked for there is no movement and no blinking, and nothing
 * runs between two replies.
 *
 * Where the clip under the speech has not got to the place the speech ended on, the
 * last speaking picture stays for a moment, {@link LONGEST_STAY_MS} at most: the
 * service closes the mouth in it, and what comes out from under it must not jump.
 *
 * The clock, the frames and the painter arrive as arguments; no DOM.
 */

import { FACE_FPS } from './voice-face-frames.ts'
import type { DueFrame, FacePicture } from './voice-face-frames.ts'
import { createBlinks, poseAt, REST_POSE } from './voice-face-motion.ts'
import type { FaceMoment } from './voice-face-paint.ts'

/** How long the mouth takes to go over into speech, and to close after it. */
const FADE_IN_MS = 80
export const FADE_OUT_MS = 140
/**
 * The least time between two drawings, while it speaks and while nothing is said. A
 * fast screen asks over two hundred times a second, and none of that would be seen;
 * a new picture of the mouth is drawn at once all the same.
 */
const SPEAKING_DRAW_MS = 15
const IDLE_DRAW_MS = 30
/** The same at any time where the computer is to be spared: as often as there are pictures of the mouth. */
const SPARE_DRAW_MS = 1_000 / FACE_FPS
/** A longer gap is a tab that was away, and no time for a fade. */
export const LONGEST_STEP_MS = 100
/** How long the last speaking picture may stay after the speech. */
const LONGEST_STAY_MS = 300

export interface FaceStageDeps<P extends FacePicture> {
  /** The speaking picture for this moment, or null. */
  due(): DueFrame<P> | null
  /** Whether speech is expected, or the clip is being changed, so that it is worth looking again. */
  busy(): boolean
  /** Whether the clip is being changed for another one, which is drawn as often as speech. */
  changing(): boolean
  /** Whether it is drawn no more often than there are pictures of the mouth, to spare a computer that does not keep up. */
  spares?(): boolean
  /** Whether what is under the speech is not ready to be seen yet. */
  late(): boolean
  /** Take the next speaking picture. */
  speech(frame: DueFrame<P>): void
  draw(moment: FaceMoment): void
  /**
   * The mouth is about to close.
   * @param base - the picture of the clip the last one was drawn on.
   */
  onRest(base: number): void
  /** Whether the user asked for less movement. */
  still(): boolean
  now(): number
  random(): number
  requestFrame(handler: () => void): number
  cancelFrame(id: number): void
}

export interface FaceStage {
  /** Look again: speech was announced, or something about the picture changed. */
  readonly wake: () => void
  /** Stop for good. */
  readonly stop: () => void
}

/**
 * Start drawing.
 * @param deps - the frames, the painter and the clocks.
 * @returns the stage, already running.
 */
export function startFaceStage<P extends FacePicture>(deps: FaceStageDeps<P>): FaceStage {
  const blinks = createBlinks(() => deps.random())
  let frame: number | undefined
  let stopped = false
  let last = deps.now()
  let drawnAt = -Infinity
  let speaking = 0
  let shown: DueFrame<P> | null = null
  /** The picture of the clip that the last speaking picture was drawn on, for as long as something of it shows. */
  let under: number | null = null
  /** When the speaking picture that is shown was taken. */
  let shownAt = 0
  /** When the speech ended whose last picture has stayed; null while none has. */
  let stayedAt: number | null = null

  /** The speaking picture for this moment; the last one stays while what is under it is late. */
  const next = (now: number): DueFrame<P> | null => {
    const due = deps.due()
    if (due !== null || shown === null || !deps.late()) {
      stayedAt = null
      return due
    }
    stayedAt ??= now
    return now - stayedAt < LONGEST_STAY_MS ? shown : null
  }

  const tick = (): void => {
    frame = undefined
    const now = deps.now()
    const step = Math.min(now - last, LONGEST_STEP_MS)
    last = now
    const due = next(now)
    const fresh = due !== null && (due.job !== shown?.job || due.n !== shown.n)
    if (fresh) {
      shownAt = now
      deps.speech(due)
    }
    if (due === null && shown !== null) deps.onRest(shown.base)
    shown = due
    const before = speaking
    speaking = due === null ? Math.max(0, speaking - step / FADE_OUT_MS) : Math.min(1, speaking + step / FADE_IN_MS)
    under = due?.base ?? (speaking > 0 ? under : null)
    const still = deps.still()
    const talking = due !== null || speaking > 0 || before > 0
    // The step that closes the mouth is always drawn: standing still, no other comes after it.
    const shut = before > 0 && speaking === 0
    const least = deps.spares?.() === true ? SPARE_DRAW_MS : talking || deps.changing() ? SPEAKING_DRAW_MS : IDLE_DRAW_MS
    if (fresh || shut || now - drawnAt >= least) {
      drawnAt = now
      deps.draw({
        pose: still ? REST_POSE : poseAt(now), closed: still ? 0 : blinks(now), speaking,
        base: due === null ? null : due.base + (due.mouth?.past ?? (now - shownAt) * FACE_FPS / 1_000),
        under,
      })
    }
    if (!still || talking || deps.busy()) request()
  }
  const request = (): void => {
    if (!stopped) frame ??= deps.requestFrame(tick)
  }
  request()

  return {
    wake(): void {
      drawnAt = -Infinity
      request()
    },
    stop(): void {
      stopped = true
      if (frame !== undefined) deps.cancelFrame(frame)
      frame = undefined
    },
  }
}
