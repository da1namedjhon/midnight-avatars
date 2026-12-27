/**
 * Where the eyes of a face look, and when they blink, on top of what its clip does.
 *
 * People look at the other most of the time while they listen, and less than half of it
 * while they speak; they look away as they begin to think and as they begin an answer, and
 * back at its end. A glance jumps and is not faded. The clip has blinks of its own, always
 * at the same places, and those cannot be left out: further ones come at irregular times in
 * between, never close to one of them, and fewer the more there are. A wink is asked for and
 * belongs to a sentence, so it comes as soon as there is room for it, or not at all.
 *
 * Eyes that look at somebody are never quite still: they shift by a trace every second or two. They stay on what they look at
 * while the head turns, so the irises go against it ({@link EyesMoment.against}), and the upper lids go down with them. While
 * the face listens it blinks less, and once as the user has finished; while another avatar talks it looks over
 * there when it is told to ({@link EyesMoment.aside}).
 *
 * What is decided here is drawn by `voice-face-paint-live.ts`. The clock and chance arrive from
 * outside. No DOM.
 */

import type { Listens } from './voice-face-listener.ts'

/** What the face is doing. `rest`: it listens, or nobody says anything. */
export type FaceDoing = 'rest' | 'thinking' | 'speaking'

/** Which of the two eyes, as they lie in the picture. */
export type Side = 'left' | 'right'

/** The eyes at one moment. */
export interface EyesNow {
  /** How far the irises are from where the clip has them, both the same: right and down, -1 to 1 of what the face allows. */
  readonly x: number
  readonly y: number
  /** How far each eye is closed over what the clip does, 0 to 1. */
  readonly left: number
  readonly right: number
  /** How far both upper lids have gone down with the irises, 0 to 1, where they are not further down already. */
  readonly lids: number
}

/** The eyes as the clip has them. */
export const CLIP_EYES: EyesNow = { x: 0, y: 0, left: 0, right: 0, lids: 0 }

/** For eyes that need not go against anything. */
const NOWHERE = { x: 0, y: 0 }

/** What is known of the moment. */
export interface EyesMoment {
  readonly doing: FaceDoing
  /** How long ago the clip had its eyes shut, and how soon it will again, in milliseconds; 0 while it does. */
  readonly shutSince: number
  readonly shutIn: number
  /** Whether the irises have to stay where the clip that is shown has them, see `OWN_EYES` in `voice-face-live.ts`. */
  readonly own: boolean
  /** Whether the lids lie so high that they would not come down over the whole eye: then no blink and no wink begins. */
  readonly wide?: boolean
  /** Whom the face listens to; nobody when left out. */
  readonly listens?: Listens
  /** The side to look to because the other avatar is there; null or left out for looking where they like. */
  readonly aside?: Side | null
  /** How far the irises have to go for the eyes to stay where they look while the head turns, as {@link EyesNow.x}. */
  readonly against?: { readonly x: number; readonly y: number } | undefined
}

/** What the eyes of a face can do. */
export interface EyesAble {
  /** The sides it can look to; none where its irises cannot be moved. */
  readonly look: readonly Side[]
  readonly blink: boolean
  /** The one that winks: the better visible one; null when it cannot. */
  readonly wink: Side | null
  /** Whether it winks as slowly as in a long blink: the other eye, which tells the two apart, is hardly seen. */
  readonly slowWink: boolean
  /** How often a minute the clip blinks by itself. */
  readonly baked: number
}

/** The eyes of one face, from moment to moment. */
export interface LiveEyes {
  /**
   * Go on to a moment.
   * @param ms - a steady clock, which does not go back.
   * @param moment - what the face does then.
   */
  at(ms: number, moment: EyesMoment): EyesNow
  /**
   * Wink once, as soon as no other blink is near ({@link WINK_APART_MS}); nothing for a face that cannot.
   * @param stands - whether there is still a reason for it. It is asked until the wink begins, which does not when there is none.
   */
  wink(stands?: () => boolean): void
}

type Range = readonly [least: number, more: number]

/** The ways to look about: by what the face does, and one for a face that listens. */
type Manner = FaceDoing | 'listening'

/** How long it looks at the user and how long away, in milliseconds: at least, and by chance so much longer. */
const STAYS: Readonly<Record<Manner, { readonly there: Range; readonly away: Range }>> = {
  rest: { there: [3_600, 5_200], away: [900, 3_200] },
  listening: { there: [5_500, 6_500], away: [500, 800] },
  thinking: { there: [500, 900], away: [1_300, 1_900] },
  speaking: { there: [900, 1_700], away: [1_300, 2_600] },
}
/** How far it looks away: at least, and by chance so much further. Sideways, of what the face allows. */
const FAR: Readonly<Record<Manner, Range>> = { rest: [0.45, 0.3], listening: [0.35, 0.2], thinking: [0.75, 0.25], speaking: [0.55, 0.35] }
/** How often it looks up rather than down. */
const UP: Readonly<Record<Manner, number>> = { rest: 0.35, listening: 0.35, thinking: 0.8, speaking: 0.45 }
/** Back from an answer, it looks at the user for at least this long. */
const BACK_MS = 2_500
/** How long the jump itself takes. */
const JUMP_MS = 45
/** The look over to the other avatar: how far, and how far down at most. */
const OVER: Range = [0.6, 0.25]
const OVER_DOWN = 0.2
/** The shifts of eyes that stay on something: how far at most, and how long they stay so, in milliseconds. */
const SHIFT = 0.1
const SHIFTS: Range = [1_000, 2_000]
/** How far the upper lids go down with irises that look down as far as they can: about as far as those do. */
const LIDS_FOLLOW = 0.15

/** The parts of a blink, of a long one, and of a wink: closing, shut, and opening. */
const BLINK = [80, 50, 160] as const
const LONG_BLINK = [120, 230, 190] as const
const WINK = [90, 130, 130] as const
const lengthOf = ([close, shut, open]: typeof BLINK | typeof LONG_BLINK | typeof WINK): number => close + shut + open
/** How many blinks a minute there are in all, and at least on top of those of the clip, which would be a beat without. */
const PER_MINUTE = 15
/** The same while it listens to the user, and how long after they have begun the first of them comes at the earliest, in milliseconds. */
const PER_MINUTE_LISTENING = 10
const LISTENS_FIRST_MS = 1_500
const LEAST_OWN = 3
/** The shortest time between two blinks that are no double one. */
const LEAST_GAP_MS = 1_700
/** How often a second one follows at once, and after what time. */
const DOUBLE_CHANCE = 0.15
const DOUBLE_GAP_MS = 130
/** How often a long blink says that the user was heard; otherwise it is one like any other. */
const HEARD_CHANCE = 0.35
/** Not when there was one so shortly before, in milliseconds. */
const HEARD_APART_MS = 1_500
/** How far a blink stays away from one of the clip. */
export const APART_MS = 800
/**
 * How far a wink stays away from any other blink. It cannot wait for as much room as a blink takes, or its sentence would be
 * over; any closer, and the two together look like a stutter of the lids.
 */
export const WINK_APART_MS = 350
/** A longer gap is a tab that was away. */
const LONGEST_GAP_MS = 1_000

type Kind = 'blink' | 'long' | 'wink'
const PARTS: Readonly<Record<Kind, typeof BLINK | typeof LONG_BLINK | typeof WINK>> = { blink: BLINK, long: LONG_BLINK, wink: WINK }

/** How far an eye is closed at a time within a blink, 0 to 1. */
function closed([close, shut, open]: typeof BLINK | typeof LONG_BLINK | typeof WINK, ms: number): number {
  if (ms < 0 || ms >= close + shut + open) return 0
  const share = ms < close ? ms / close : ms < close + shut ? 1 : (close + shut + open - ms) / open
  return share * share * (3 - 2 * share)
}

/**
 * Build the eyes of one face.
 * @param random - a source of numbers from 0 to 1.
 * @param able - what they can do.
 * @returns the eyes, looking at the user.
 */
export function createLiveEyes(random: () => number, able: EyesAble): LiveEyes {
  let last: number | null = null
  let doing: FaceDoing = 'rest'
  /** Where they look, where they looked before, and when they jumped. */
  let [to, from] = [{ x: 0, y: 0 }, { x: 0, y: 0 }]
  let jumpedAt = -Infinity
  /** Until when they look there. */
  let until = 0
  /** The blink under way, and when the next one is due. */
  let going: { readonly kind: Kind; readonly at: number } | null = null
  let due = Infinity
  /** Whether the blink that is due follows on another one. */
  let double = false
  /** What is asked for and comes before any other. */
  let asked: Kind | null = null
  /** Whether there is still a reason for the wink that is asked for. */
  let reason = (): boolean => true
  /** When the last blink of its own was over. */
  let openSince = -Infinity
  let listens: Listens = null
  /** Whether they look over to the other avatar. */
  let over = false
  /** How far they have shifted from what they look at, and until when they stay so. */
  let shift = { x: 0, y: 0 }
  let shiftUntil = 0

  const partsOf = (kind: Kind): typeof BLINK | typeof LONG_BLINK | typeof WINK => PARTS[kind === 'wink' && able.slowWink ? 'long' : kind]
  const between = ([least, more]: Range): number => least + more * random()
  const either = (): number => 2 * random() - 1
  const manner = (): Manner => doing === 'rest' && listens !== null ? 'listening' : doing
  /** Time to the next blink of its own. Chance has no memory, so most come soon and some late. */
  const gap = (): number => {
    const mean = 60_000 / Math.max(LEAST_OWN, (listens === 'user' ? PER_MINUTE_LISTENING : PER_MINUTE) - able.baked)
    return LEAST_GAP_MS + Math.min(3 * mean, -Math.log(1 - 0.999 * random()) * Math.max(0, mean - LEAST_GAP_MS))
  }

  const jump = (ms: number, x: number, y: number): void => {
    from = to
    to = { x, y }
    jumpedAt = ms
  }
  const away = (ms: number): void => {
    const side = (able.look[Math.floor(random() * able.look.length)] ?? 'left') === 'left' ? -1 : 1
    const how = manner()
    jump(ms, side * between(FAR[how]), (random() < UP[how] ? -1 : 1) * (0.4 + 0.6 * random()))
    until = ms + between(STAYS[how].away)
  }
  const back = (ms: number, least = 0): void => {
    if (to.x !== 0 || to.y !== 0) jump(ms, 0, 0)
    until = ms + Math.max(least, between(STAYS[manner()].there))
  }

  const look = (ms: number, aside: Side | null): void => {
    if (aside !== null && able.look.includes(aside)) {
      if (!over) jump(ms, (aside === 'left' ? -1 : 1) * between(OVER), OVER_DOWN * random())
      over = true
      return
    }
    if (over) {
      over = false
      back(ms, BACK_MS)
      return
    }
    if (ms < until) return
    if (to.x !== 0 || to.y !== 0) back(ms)
    // Whoever listens to the other avatar looks at that one or at the user, and not at nothing in between.
    else if (listens !== 'other') away(ms)
  }

  /**
   * Whether a blink of this kind can close the eye, and begin without coming near another one. Blinks of its own keep their
   * distance by {@link gap}.
   */
  const free = (kind: Kind, ms: number, { shutSince, shutIn, wide = false }: EyesMoment): boolean => {
    if (wide) return false
    const apart = kind === 'wink' ? WINK_APART_MS : APART_MS
    return shutSince >= apart && shutIn >= lengthOf(partsOf(kind)) + apart && (kind !== 'wink' || ms - openSince >= apart)
  }

  const blink = (ms: number, moment: EyesMoment): void => {
    if (going !== null && ms - going.at >= lengthOf(partsOf(going.kind))) {
      const { kind } = going
      going = null
      openSince = ms
      double = kind === 'blink' && !double && random() < DOUBLE_CHANCE
      due = ms + (double ? DOUBLE_GAP_MS : gap())
    }
    if (asked === 'wink' && !reason()) asked = null
    if (going !== null) return
    const kind = asked ?? (able.blink && ms >= due ? 'blink' : null)
    if (kind === null) return
    if (free(kind, ms, moment)) {
      going = { kind, at: ms }
      asked = null
    } else if (asked === 'long' || asked === 'blink') {
      // It would come too late to say anything.
      asked = null
    } else if (asked === null) {
      double = false
      due = ms + 300 + 1_500 * random()
    }
  }

  /** The user has finished: a blink says so, unless there has just been one. */
  const heard = (ms: number, kind: Kind | null): void => {
    if (kind !== null && able.blink && asked === null && going === null && ms - openSince >= HEARD_APART_MS) asked = kind
  }

  return {
    at(ms: number, moment: EyesMoment): EyesNow {
      if (last === null || ms - last > LONGEST_GAP_MS) {
        due = ms + gap()
        going = null
        // Nothing was drawn meanwhile, and what was asked for then would come without a reason now.
        asked = null
        until = Math.max(until, ms + 1_000)
      }
      last = ms
      if (moment.doing !== doing) {
        const before = doing
        doing = moment.doing
        if (doing === 'rest') back(ms, BACK_MS)
        else away(ms)
        if (doing === 'thinking' && before === 'rest') heard(ms, random() < HEARD_CHANCE ? 'long' : null)
      }
      const { listens: whom = null, aside = null, against = NOWHERE } = moment
      if (whom !== listens) {
        if (listens === 'user') heard(ms, random() < HEARD_CHANCE ? 'long' : 'blink')
        listens = whom
        if (listens === 'user') {
          due = Math.max(due, ms + LISTENS_FIRST_MS)
          if (doing === 'rest') back(ms)
        }
      }
      look(ms, aside)
      blink(ms, moment)
      if (ms >= shiftUntil) {
        shift = { x: SHIFT * either(), y: SHIFT * either() }
        shiftUntil = ms + between(SHIFTS)
      }
      const share = Math.min(1, (ms - jumpedAt) / JUMP_MS)
      // Under a blink of the clip the eyes are back where the clip has them, and so they are in a mood with eyes of its own.
      const free = able.look.length > 0 && !moment.own && moment.shutSince > 0 && moment.shutIn > 0
      const shut = going === null ? 0 : closed(partsOf(going.kind), ms - going.at)
      const [both, one] = going?.kind === 'wink' ? [0, shut] : [shut, 0]
      const [least, most] = [able.look.includes('left') ? -1 : 0, able.look.includes('right') ? 1 : 0]
      const x = free ? Math.min(most, Math.max(least, from.x + (to.x - from.x) * share + shift.x + against.x)) : 0
      const y = free ? Math.min(1, Math.max(-1, from.y + (to.y - from.y) * share + shift.y + against.y)) : 0
      return {
        x, y, lids: able.blink ? LIDS_FOLLOW * Math.max(0, y) : 0,
        left: Math.max(both, able.wink === 'left' ? one : 0),
        right: Math.max(both, able.wink === 'right' ? one : 0),
      }
    },
    wink(stands: () => boolean = () => true): void {
      if (able.wink === null || going?.kind === 'wink') return
      asked = 'wink'
      reason = stands
    },
  }
}
