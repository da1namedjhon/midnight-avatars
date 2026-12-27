/**
 * A face that is alive between the pictures of its clip: puts together how its head moves
 * (`voice-face-head.ts`), what its eyes do (`voice-face-eyes.ts`) and how it listens
 * (`voice-face-listener.ts`), for the picture that is shown. The eyes stay on what they look at while the head
 * turns under them. In Light mode the brows are lifted here as well, because only the mouth is sent there.
 * The clock and chance arrive from outside. No DOM.
 */

import { CLIP_EYES, createLiveEyes } from './voice-face-eyes.ts'
import type { EyesNow, FaceDoing, Side } from './voice-face-eyes.ts'
import type { FrameTold } from './voice-face-feelings.ts'
import { FACE_FPS } from './voice-face-frames.ts'
import { createLiveHead } from './voice-face-head.ts'
import type { HeadPose } from './voice-face-head.ts'
import type { FaceMood } from './voice-face-host.ts'
import type { FaceEyes, FaceLife } from './voice-face-life.ts'
import { createListener } from './voice-face-listener.ts'
import type { Listens } from './voice-face-listener.ts'
import { dissolveMs } from './voice-face-moods.ts'

/**
 * The moods in whose clips the irises stay where they are: one looks aside already, and in the others the lids
 * lie higher or lower than is known, and the iris would be drawn over them.
 */
export const OWN_EYES: readonly FaceMood[] = ['thinking', 'smile', 'amused', 'surprised']
/**
 * The mood in whose clip the lids lie higher than is known, so that a blink would leave a strip of the eye open, and how long it
 * holds blinks back at most, in milliseconds. A startled face does not blink either, and by then the surprise has eased.
 */
const WIDE: FaceMood = 'surprised'
const WIDE_MS = 4_000
/**
 * How far an iris goes in its eye for each radian that the head turns, in widths of the eye: the ball of the eye reaches about so far
 * out from the middle it turns on.
 */
const IRIS_ARM = 0.4
/** How long the brows take to follow what the voice does with them, in milliseconds: in Light mode only every second picture comes. */
const BROW_MS = 70
/** Nobody watched for longer than this, and the brows are where they belong at once. */
const LONGEST_GAP_MS = 1_000

/** The face at one moment, on top of what its picture shows. */
export interface LiveMoment {
  /** The picture of the clip that is shown, in the order it plays. */
  readonly n: number
  readonly head: HeadPose
  readonly eyes: EyesNow
  /** How far the brows are to be lifted over what the picture shows, -1 to 1; 0 where they are lifted in it already. */
  readonly brow: number
}

/** What is known of the moment. */
export interface LiveNow {
  /** As for {@link LiveMoment.n}. */
  readonly n: number
  readonly doing: FaceDoing
  /** How loud its voice is, 0 to 1; null while nothing sounds. */
  readonly loud: number | null
  /** The mood out of {@link OWN_EYES} whose clip is seen; null when none is. */
  readonly own: FaceMood | null
  /** What the face service says of the speaking picture; left out when there is none. */
  readonly told?: FrameTold | null
  /** Whom it listens to; nobody when left out. */
  readonly listens?: Listens
  /** Where the other avatar is on the screen; the right when left out. */
  readonly side?: Side
}

/** One face, from moment to moment. */
export interface LiveFace {
  /**
   * Go on to a moment.
   * @param ms - a steady clock.
   * @param now - what the face does then.
   */
  at(ms: number, now: LiveNow): LiveMoment
  /** Nod once; see {@link LiveHead.nod}. */
  nod(): void
  /** Wink once; see {@link LiveEyes.wink}. */
  wink(stands?: () => boolean): void
}

/** How far the irises have to go for the eyes to stay on what they look at while the head stands like this, as shares of a glance. */
function againstOf({ yaw, pitch }: HeadPose, { gaze }: FaceEyes): { x: number; y: number } {
  const [x, y] = [-IRIS_ARM * yaw, -IRIS_ARM * pitch]
  const across = x < 0 ? gaze.left : gaze.right
  return { x: across > 0 ? x / across : 0, y: gaze.y > 0 ? y / gaze.y : 0 }
}

/**
 * Bring a face to life.
 * @param life - what is known of it.
 * @param random - a source of numbers from 0 to 1.
 * @param isMouth - whether its speaking pictures are only the mouth, so that the brows are lifted here.
 * @returns the face, at first as its clip has it.
 */
export function createLiveFace(life: FaceLife, random: () => number, isMouth = false): LiveFace {
  const head = createLiveHead(random)
  const listener = createListener(random)
  let brow = 0
  let last = -Infinity
  const { eyes } = life
  const live = eyes === null ? null : createLiveEyes(random, {
    look: (['left', 'right'] as const).filter(side => eyes.gaze[side] > 0), blink: eyes.blink, wink: eyes.wink,
    slowWink: eyes.hidden !== null, baked: life.baked,
  })
  /** Until when something of such a mood can still be seen. */
  let ownUntil = -Infinity
  /** Since when the eyes are wide open; null while they are not. */
  let wideSince: number | null = null
  return {
    at(ms: number, { n, doing, loud, own, told = null, listens = null, side = 'right' }: LiveNow): LiveMoment {
      // The first pictures of an answer still lead out of that mood, after the clip has changed.
      if (own !== null) ownUntil = Math.max(ownUntil, ms + dissolveMs(own, 'neutral'))
      wideSince = own === WIDE ? wideSince ?? ms : null
      const shut = life.shut(n)
      const listening = listener.at(ms, doing === 'rest' ? listens : null, side)
      const stands = head.at(ms, loud, { voice: told?.pose, held: listening.pose })
      const raised = isMouth ? told?.brow ?? 0 : 0
      brow = ms - last > LONGEST_GAP_MS ? raised : brow + (raised - brow) * (1 - Math.exp((last - ms) / BROW_MS))
      if (raised === 0 && Math.abs(brow) < 0.005) brow = 0
      last = ms
      return {
        n, head: stands, brow,
        eyes: live?.at(ms, {
          doing, shutSince: shut.since * 1_000 / FACE_FPS, shutIn: shut.in * 1_000 / FACE_FPS,
          own: ms < ownUntil, wide: wideSince !== null && ms - wideSince < WIDE_MS,
          listens, aside: listening.aside, against: eyes === null ? undefined : againstOf(stands, eyes),
        }) ?? CLIP_EYES,
      }
    },
    nod: () => { head.nod() },
    wink: (stands) => { live?.wink(stands) },
  }
}
