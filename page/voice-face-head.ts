/**
 * How the head of a face moves on the page: a slow, irregular drift and breathing while
 * nothing is said, a little more with the loudness of its own voice, and a nod when it is
 * asked for. It lies on top of what the clip does itself, so all of it is small.
 *
 * The face service says how the voice would turn the head ({@link HeadAsked.voice}). It goes along with a part of
 * that on top of the drift, for as long as it speaks; without it the drift is all there is. While it listens it is
 * held a little to one side ({@link HeadAsked.held}). Neither takes it further than the drift can.
 *
 * Every part goes through a damped spring or a soft curve, so nothing jumps, whatever
 * begins or ends. The clock and chance arrive from outside. No DOM.
 */

/** How the head is turned against the clip; angles in radians. */
export interface HeadPose {
  /** Above 0 it looks further to the right of the picture. */
  readonly yaw: number
  /** Above 0 it looks further down. */
  readonly pitch: number
  /** Above 0 it leans to the right of the picture. */
  readonly roll: number
  /** How far the chest has risen with a breath, 0 to about 1. */
  readonly breath: number
}

/** The head as the clip has it. */
export const LEVEL: HeadPose = { yaw: 0, pitch: 0, roll: 0, breath: 0 }

/** How the head is asked to be turned, in degrees and with the signs of {@link HeadPose}. */
export interface HeadAngles { readonly yaw: number; readonly pitch: number; readonly roll: number }

/** What the head goes along with, besides its own drift. */
export interface HeadAsked {
  /** How the voice would turn it, while it speaks. */
  readonly voice?: HeadAngles | undefined
  /** How it is held while the face listens. */
  readonly held?: HeadAngles | undefined
}

/** The head of one face, from moment to moment. */
export interface LiveHead {
  /**
   * Go on to a moment.
   * @param ms - a steady clock, which does not go back.
   * @param loud - how loud its voice is at this moment, 0 to 1; null while nothing is said.
   * @param asked - what else it goes along with; nothing when left out.
   * @returns how the head stands.
   */
  at(ms: number, loud: number | null, asked?: HeadAsked): HeadPose
  /**
   * Nod once, now, in another way than the last time. Nothing while it speaks or nods already, and nothing later when it is not
   * drawn now.
   */
  nod(): void
}

const DEGREE = Math.PI / 180
/** The furthest the drift aims for, by whether it speaks. */
const REST = { yaw: 1.2 * DEGREE, pitch: 0.7 * DEGREE, roll: 0.55 * DEGREE }
/** In speech as far as still looks natural on film: with less, a face that speaks looks as if only its mouth did. */
const TALK = { yaw: 2.4 * DEGREE, pitch: 1.2 * DEGREE, roll: 1.2 * DEGREE }
/** How long it goes for one place before it chooses another, in milliseconds: at least, and by chance so much longer. */
const REST_STAY = [2_600, 4_200] as const
const TALK_STAY = [700, 1_300] as const
/** How quickly it goes there, in radians a second of the spring. */
const REST_PULL = 1.5
const TALK_PULL = 4.2
/** How far a stressed syllable takes the head down, and how quickly it follows. */
const BEAT = 4.6 * DEGREE
const BEAT_PULL = 14
/** The share of that which a soft syllable takes it up at most. */
const LIFT = 0.15
/** A syllable stands out against what the voice was like over this time, in milliseconds. */
const SYLLABLE_MS = 70
const PHRASE_MS = 700
/**
 * What a voice is like before it was heard, and how loud it has to be to count for that. Both are about the pauses: if those
 * counted, or if it began at 0, the first syllable after each of them would stand out, and every phrase would begin with the
 * same dip of the head.
 */
const PHRASE_FROM = 0.45
const VOICED = 0.2
/** How long it takes to go over from rest into speech and back. */
const TURN_MS = 450
/** How much of what the voice would do the head does: all of it is that of an actor. */
const FOLLOWS = 1 / 3
/** How quickly it goes along with the voice, and how slowly it turns to somebody and back, in radians a second of the spring. */
const FOLLOW_PULL = 10
const HELD_PULL = 3.2
/**
 * The ways to nod: how far down, in degrees, at least and by chance so much further; how long it takes, in milliseconds; and how
 * deep a second nod right behind it is, as a part of the first. Slow and small: a quick, deep one agrees, and this one only says
 * that the face is with whoever speaks.
 */
const NODS = [
  { deep: [2.6, 0.8], ms: 780, second: 0 },
  { deep: [2.1, 0.6], ms: 980, second: 0 },
  { deep: [2.2, 0.5], ms: 1_150, second: 0.55 },
] as const
type Nod = typeof NODS[number]
/** One breath, in milliseconds: at least, and by chance so much longer. */
const BREATH_MS = [3_700, 1_700] as const
/** The largest step the springs take at once, and the longest gap that is caught up with; a longer one was a tab that was away. */
const STEP_MS = 16
const LONGEST_GAP_MS = 100
/** After a longer gap than this nobody was there to see a nod, and it is too late for it. */
const LATE_MS = 1_000

/** Something that is pulled to a place, and gets there without swinging. */
interface Spring { value: number; speed: number }

const pull = (spring: Spring, to: number, pulls: number, seconds: number): void => {
  spring.speed += (pulls * pulls * (to - spring.value) - 2 * pulls * spring.speed) * seconds
  spring.value += spring.speed * seconds
}

/** From 0 to 1 with a gentle start and end. */
const soft = (share: number): number => {
  const at = Math.min(1, Math.max(0, share))
  return at * at * (3 - 2 * at)
}

/** How far down one movement is at a part of it, 0 to 1. It goes down quicker than it comes up. */
const dip = (share: number): number => share < 0 || share >= 1 ? 0 : soft(share / 0.42) * (1 - soft((share - 0.42) / 0.58))

/** How far down a nod is at a time within it, 0 to 1. */
const nodding = ({ ms: takes, second }: Nod, ms: number): number =>
  second === 0 ? dip(ms / takes) : dip(ms / takes / 0.55) + second * dip((ms / takes - 0.5) / 0.5)

/** Go as far beyond the drift as there is room up to the furthest that would do, and slower the less there is left. */
const beyond = (drift: number, more: number, most: number): number => {
  const room = Math.max(1e-6, most - Math.sign(more) * drift)
  return drift + room * Math.tanh(more / room)
}

/**
 * Build the movement of one head.
 * @param random - a source of numbers from 0 to 1.
 * @returns the head, level.
 */
export function createLiveHead(random: () => number): LiveHead {
  const still = (): Spring => ({ value: 0, speed: 0 })
  const [yaw, pitch, roll, beat] = [still(), still(), still(), still()]
  /** What it goes along with, on top of those. */
  const along = { yaw: still(), pitch: still(), roll: still() }
  let last: number | null = null
  /** The place it goes for, as shares of the furthest, and how long it still does. */
  let aim = { yaw: 0, pitch: 0, roll: 0 }
  let stays = 0
  /** How much it speaks, 0 to 1, evened out. */
  let talk = 0
  let [syllable, phrase] = [0, PHRASE_FROM]
  /** Where it is within its breath, 0 to 1. */
  let breath = 0
  let breathMs: number = BREATH_MS[0]
  let depth = 1
  let asked = false
  let nodFor = Infinity
  let nod: Nod = NODS[0]
  let nodDeep = 0
  let speaks = false

  const between = ([least, more]: readonly [number, number]): number => least + more * random()
  const either = (): number => 2 * random() - 1

  const step = (ms: number, loud: number | null, { voice, held }: HeadAsked): void => {
    const seconds = ms / 1_000
    const near = (now: number, to: number, over: number): number => now + (to - now) * (1 - Math.exp(-ms / over))
    talk = near(talk, loud === null ? 0 : 1, TURN_MS)
    syllable = near(syllable, loud ?? 0, SYLLABLE_MS)
    if (loud !== null && loud > VOICED) phrase = near(phrase, loud, PHRASE_MS)
    stays -= ms
    // What was chosen at rest is too long for speech.
    if (loud !== null) stays = Math.min(stays, TALK_STAY[0] + TALK_STAY[1])
    if (stays <= 0) {
      // Not to the furthest in all three at once.
      const next = { yaw: either(), pitch: either(), roll: either() }
      const much = Math.max(1, Math.hypot(next.yaw, next.pitch, next.roll))
      aim = { yaw: next.yaw / much, pitch: next.pitch / much, roll: next.roll / much }
      stays = between(loud === null ? REST_STAY : TALK_STAY)
    }
    const pulls = REST_PULL + (TALK_PULL - REST_PULL) * talk
    const far = (one: 'yaw' | 'pitch' | 'roll'): number => aim[one] * (REST[one] + (TALK[one] - REST[one]) * talk)
    pull(yaw, far('yaw'), pulls, seconds)
    pull(pitch, far('pitch'), pulls, seconds)
    pull(roll, far('roll'), pulls, seconds)
    pull(beat, loud === null ? 0 : BEAT * Math.max(-LIFT, syllable - phrase), BEAT_PULL, seconds)
    for (const one of ['yaw', 'pitch', 'roll'] as const) {
      const to = (loud === null ? 0 : FOLLOWS * (voice?.[one] ?? 0)) + (held?.[one] ?? 0)
      pull(along[one], to * DEGREE, HELD_PULL + (FOLLOW_PULL - HELD_PULL) * talk, seconds)
    }
    breath += ms / breathMs
    if (breath >= 1) {
      breath %= 1
      breathMs = between(BREATH_MS)
      depth = 0.75 + 0.25 * random()
    }
  }

  return {
    at(ms: number, loud: number | null, asks: HeadAsked = {}): HeadPose {
      const since = last === null ? Infinity : ms - last
      const gap = last === null ? 0 : Math.min(LONGEST_GAP_MS, Math.max(0, since))
      last = ms
      speaks = loud !== null
      for (let left = gap; left > 0; left -= STEP_MS) step(Math.min(STEP_MS, left), loud, asks)
      nodFor += gap
      if (asked && since <= LATE_MS) {
        nodFor = 0
        const others = NODS.filter(one => one !== nod)
        nod = others[Math.min(others.length - 1, Math.floor(random() * others.length))] ?? nod
        nodDeep = between(nod.deep) * DEGREE
      }
      asked = false
      return {
        yaw: beyond(yaw.value, along.yaw.value, TALK.yaw),
        pitch: beyond(pitch.value, along.pitch.value, TALK.pitch) + beat.value + nodDeep * nodding(nod, nodFor),
        roll: beyond(roll.value, along.roll.value, TALK.roll),
        // In a little quicker than out.
        breath: depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * breath ** 0.85)),
      }
    },
    nod(): void {
      if (!speaks && nodFor >= nod.ms) asked = true
    },
  }
}
