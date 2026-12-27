/**
 * Which recorded sound of an avatar is heard, and when one is not: the front model may ask for one at any time
 * (`<sound is="..."/>`), and a sound that comes too often, or at the wrong moment, is worse than none.
 *
 * - A chuckle and a laugh count as one: at most one of the two in {@link LAUGHTER_MS}. Every other kind comes at
 *   most once in {@link SOUND_MS}.
 * - With news of a failure, and while the mood is concerned, there is none but those in {@link GRAVE}.
 * - While an answer takes long the host asks for a sound itself, a `hmm` or a `breath`. It gets one only every
 *   other time, by chance, and at most once in {@link THINKING_MS}.
 * - While the user is telling something the page may play a soft `mmhm` or `uhhuh`. It decides when, because only it hears
 *   them, and is told beforehand which recording that would be ({@link SoundLimits.murmur}). One that was played counts like any other of its kind.
 *
 * Which recording of a kind it is comes from a shuffled bag for each avatar and kind, so that all of them are
 * heard before one is again, and none twice in a row unless it is the only one.
 *
 * Pure: the caller passes the clock and the chance.
 *
 * @module talk/sounds
 */

import { SOUND_KINDS, soundKindOf } from '../avatar/voice-avatar.ts'
import type { SoundKind } from '../avatar/voice-avatar.ts'

/** How long after a chuckle or a laugh there is no other, in ms. */
export const LAUGHTER_MS = 30_000
/** The same for a sound of any other kind and the next of that kind. */
export const SOUND_MS = 30_000
/** The same for two sounds of thinking. */
export const THINKING_MS = 60_000

const LAUGHTER: readonly SoundKind[] = ['chuckle', 'laugh']
/** What a person may also do about something bad. */
const GRAVE: readonly SoundKind[] = ['sigh', 'aww', 'ohh']
const THINKING: readonly SoundKind[] = ['hmm', 'breath']
/** What somebody says who listens. */
const MURMURS: readonly SoundKind[] = ['mmhm', 'uhhuh']

/** The recordings an avatar has, by the names of the files. */
export interface Recordings {
  /** Tells one avatar from another. */
  readonly avatar: string
  readonly files: readonly string[]
}

/**
 * The kinds there are recordings of.
 * @param files - the names of the files.
 * @returns the kinds, always in the same order.
 */
export function kindsOf(files: readonly string[]): SoundKind[] {
  const there = new Set(files.map(soundKindOf))
  return SOUND_KINDS.filter(kind => there.has(kind))
}

/** The limits of one conversation. */
export class SoundLimits {
  private readonly now: () => number
  private readonly random: () => number
  /** When each kind was heard last; a chuckle and a laugh are one, and so is what was heard while thinking. */
  private readonly heardAt = new Map<SoundKind | 'laughter' | 'thinking', number>()
  /** What is left in each bag, the next one first, and what was taken out of it last. */
  private readonly bags = new Map<string, { left: string[]; last: string }>()

  /**
   * @param now - epoch ms.
   * @param random - a number from 0 up to 1.
   */
  constructor(now: () => number, random: () => number) {
    this.now = now
    this.random = random
  }

  /**
   * A sound that the front model asks for.
   * @param kind - what it asks for.
   * @param from - what the avatar has.
   * @param isGrave - whether it goes with news of a failure or a concerned mood.
   * @returns the recording to play, which counts as heard; undefined for none.
   */
  choose(kind: SoundKind, from: Recordings, isGrave: boolean): string | undefined {
    if ((isGrave && !GRAVE.includes(kind)) || !this.isDue(kind)) return undefined
    const file = this.draw(kind, from)
    if (file !== undefined) this.heardAt.set(LAUGHTER.includes(kind) ? 'laughter' : kind, this.now())
    return file
  }

  /**
   * A sound for an answer that takes long.
   * @param from - what the avatar has.
   * @returns as for {@link choose}.
   */
  whileThinking(from: Recordings): string | undefined {
    if (!this.isOver('thinking', THINKING_MS) || this.random() >= 0.5) return undefined
    const kinds = kindsOf(from.files).filter(kind => THINKING.includes(kind) && this.isDue(kind))
    const kind = kinds[Math.floor(this.random() * kinds.length)]
    const file = kind === undefined ? undefined : this.choose(kind, from, false)
    if (file !== undefined) this.heardAt.set('thinking', this.now())
    return file
  }

  /**
   * The recording to murmur with the next time the user pauses in the middle of what they are telling.
   * @param from - what the avatar has.
   * @returns the recording, which does not count as heard before {@link heard} says so; undefined for none.
   */
  murmur(from: Recordings): string | undefined {
    const kinds = kindsOf(from.files).filter(kind => MURMURS.includes(kind))
    const kind = kinds[Math.floor(this.random() * kinds.length)]
    return kind === undefined ? undefined : this.draw(kind, from)
  }

  /**
   * A recording was played that {@link murmur} had given.
   * @param file - the recording.
   */
  heard(file: string): void {
    const kind = soundKindOf(file)
    if (kind !== undefined) this.heardAt.set(kind, this.now())
  }

  private isDue(kind: SoundKind): boolean {
    return LAUGHTER.includes(kind) ? this.isOver('laughter', LAUGHTER_MS) : this.isOver(kind, SOUND_MS)
  }

  private isOver(what: SoundKind | 'laughter' | 'thinking', ms: number): boolean {
    return this.now() - (this.heardAt.get(what) ?? -Infinity) >= ms
  }

  /** Take the next recording of a kind out of its bag. */
  private draw(kind: SoundKind, { avatar, files }: Recordings): string | undefined {
    const there = files.filter(file => soundKindOf(file) === kind)
    const bag = this.bags.get(`${avatar}/${kind}`)
    let left = bag?.left.filter(file => there.includes(file)) ?? []
    if (left.length === 0) {
      left = this.shuffled(there)
      if (left[0] === bag?.last) left.push(...left.splice(0, 1))
    }
    const file = left.shift()
    if (file !== undefined) this.bags.set(`${avatar}/${kind}`, { left, last: file })
    return file
  }

  private shuffled(files: readonly string[]): string[] {
    const rest = [...files]
    return files.flatMap(() => rest.splice(Math.floor(this.random() * rest.length), 1))
  }
}
