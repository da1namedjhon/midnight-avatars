/**
 * The idle clips of a face with moods, and going over from one to another.
 *
 * Every mood of a face is the same clip with only the expression changed: under each
 * picture number the head, the hair and the eyelids are where they are in the others.
 * Two of them can therefore be laid over each other wherever both show the same number.
 * Anywhere else the head would be there twice, so nothing here goes by what a clip was
 * asked to do: a picture is taken out of it together with its number, and two are only
 * shown in one drawing when the numbers agree.
 *
 * In silence the face wears one clip, and no other plays. For another mood that one is
 * brought to where the first is, by a seek and then by playing a little faster or
 * slower, which nobody sees. When both show the same picture it is faded in. A change
 * that is no longer wanted by then never begins, and one that has begun goes back.
 *
 * A mood is worn whole or not at all. Two pictures of a face laid over each other are not a face
 * that feels half as much: where the moods differ they have two mouths, and doubled brows and
 * hair. So a change never stops on the way, and it is so short ({@link CHANGE_MS}) that this is
 * not seen. A smile that comes slowly needs a mouth that is drawn anew for it, as the face
 * service does under speech.
 *
 * A mood that will be wanted soon ({@link MoodStep.next}) already plays where the first is,
 * unseen, so that the change can begin at once.
 *
 * While speech covers the clip altogether, it is brought in line with the pictures of
 * the speech instead, and another mood is put in its place without a fade. When the
 * mouth closes, the clip goes on from the last of those pictures.
 *
 * A clip can be replaced by the same one in another size, as it is on the way into
 * desktop full screen and out of it. That is a change like any other: the one before goes
 * on until the new one shows the same picture, and is let go of when it is not seen any
 * more. A face made from one picture is a clip of that one picture here.
 *
 * The clips, the place to draw on and the clock arrive as arguments; no DOM.
 */

import { FACE_FPS } from './voice-face-frames.ts'
import type { FaceMood } from './voice-face-host.ts'
import { LONGEST_STEP_MS } from './voice-face-stage.ts'

/**
 * How long one clip takes to go over into another. Longer, and two mouths are seen in the middle of it; much shorter, and the
 * face jumps. Both are plainly there for about three pictures of the clip.
 */
export const CHANGE_MS = 200
/** For how long the face service passes from one mood into another under speech, at most, and so with a smile that comes or goes. */
const PASSES_MS = 400
const SMILE_PASSES_MS = 800
const SMILES: readonly FaceMood[] = ['smile', 'amused']
/** A clip further behind than this is sought; it catches up from less by itself, sooner than a seek takes. */
const BEHIND = 5
/** The same for one that is ahead, which only has to wait. */
const AHEAD = 10
/** What a seek takes at first, in pictures; afterwards it is known from the one before. */
const FIRST_LEAD = 3
/** A clip whose seeks take longer than this would never arrive. An HD one can take a second while the computer is busy. */
const LONGEST_LEAD = 75
/** How long two clips are waited for to show the very same picture, before a neighbouring one will do. */
const PATIENCE_MS = 500
/** The same once the change has begun, when the picture stands still meanwhile. */
const STANDSTILL_MS = 120
/**
 * For how long the pictures of speech can still show something of a mood after they have begun to pass into another. A smile
 * comes and goes slowly there, but nobody is surprised slowly (`lead` in the `serve.py` of the face service).
 * @param one - either of the two.
 * @param other - the other one.
 * @returns milliseconds, rather a few too many.
 */
export function dissolveMs(one: FaceMood, other: FaceMood): number {
  const both = [one, other]
  return one !== other && !both.includes('surprised') && both.some(mood => SMILES.includes(mood)) ? SMILE_PASSES_MS : PASSES_MS
}

/** A picture out of a clip. Whoever took it closes it. */
export interface MoodPicture<I> {
  /** Its number in the clip. */
  readonly n: number
  readonly image: I
  close(): void
}

/** One clip, going round and round. */
export interface MoodClip<I> {
  /** Where it is, in pictures from its beginning, also between two of them. */
  at(): number
  /** Whether it is still on its way to where it was sent. */
  seeking(): boolean
  seek(to: number): void
  /** Play it, at this many times its speed. */
  play(rate: number): void
  pause(): void
  /** The picture it shows; null while it has none to give. */
  grab(): MoodPicture<I> | null
  /** Give back what it holds: another clip has taken its place, and it is not seen any more. Called once, if at all. */
  release?(): void
}

/** What is asked of the face at one moment. */
export interface MoodStep {
  /** What it is to wear; a mood without a clip counts as neutral. */
  readonly mood: FaceMood
  /** What it will wear soon, so that its clip can be brought to where the others are. */
  readonly next?: FaceMood | undefined
  /** The picture of the clip that the speech over it is at, also between two; null in silence. */
  readonly speech: number | null
  /** Whether the speech covers the clip altogether. */
  readonly covered: boolean
}

export interface MoodClips<I> {
  /**
   * Take a further clip, or another one for a mood that has one.
   * @param mood - its mood.
   * @param clip - the clip. One that was replaced can be given again, unless it was released.
   */
  add(mood: FaceMood, clip: MoodClip<I>): void
  /** The moods that can be worn, besides neutral. */
  moods(): readonly FaceMood[]
  /** What the face wears, or is going over into. */
  wears(): FaceMood
  /** Whether the change to a mood would begin at once, because its clip is worn or shows the same picture as the one that is. */
  ready(mood: FaceMood): boolean
  /** Where the clip it wears is. */
  at(): number
  /** The number of the picture that was put in its place last, of the clip it wears; null before the first. */
  shown(): number | null
  /** Whether anything of the clip of this mood is seen. */
  sees(mood: FaceMood): boolean
  /** Go on to this moment, and put the pictures for it in their places. */
  step(step: MoodStep): void
  /** How much shows of the picture in the second place, 0 to 1. */
  share(): number
  /** Whether a change is wanted or under way. */
  changing(): boolean
  /**
   * Whether the clip is not yet where the speech over it has got to, so that the speech had better stay a little.
   * @param mood - what the face is to wear once the speech is over.
   */
  late(mood: FaceMood): boolean
}

export interface MoodClipsDeps<I> {
  /** The clip the face wears; it plays already. */
  readonly neutral: MoodClip<I>
  /** How many pictures each clip has. */
  readonly length: number
  /** Put a picture in one of the two places to draw from. */
  put(place: 0 | 1, image: I): void
  /** Nothing is shown from this place for now, and the clip its picture came from has been released. */
  empty(place: 0 | 1): void
  now(): number
}

/** A clip with its mood. */
interface Dress<I> {
  readonly mood: FaceMood
  readonly clip: MoodClip<I>
  /** When it was sent somewhere, until it is there. */
  sentAt: number | null
}

/** A picture in one of the places. */
interface Placed<I> {
  readonly dress: Dress<I>
  readonly n: number
}

/** A change to another clip. */
interface Change<I> {
  readonly to: Dress<I>
  /** When the clip was on its way last, and once it is seen when two pictures last agreed. */
  since: number
  /** Whether both are in their places and it can be seen. */
  begun: boolean
  /** How far it is, 0 to 1. */
  share: number
}

/**
 * Build the clips of one face.
 * @param deps - its neutral clip, the places to draw from and a clock.
 * @returns the clips, wearing the neutral one.
 */
export function createMoodClips<I>(deps: MoodClipsDeps<I>): MoodClips<I> {
  const { length } = deps
  const neutral: Dress<I> = { mood: 'neutral', clip: deps.neutral, sentAt: null }
  const dresses = new Map<FaceMood, Dress<I>>([['neutral', neutral]])
  /** The clip for a mood, which is the neutral one where there is none. */
  const dressFor = (mood: FaceMood): Dress<I> => dresses.get(mood) ?? dresses.get('neutral') ?? neutral
  let worn = neutral
  let change: Change<I> | null = null
  /** The place the worn clip's pictures go to; those of the next one go to the other. */
  let place: 0 | 1 = 0
  /** The pictures in the two places: which clip each is out of, and its number there. */
  const placed: [Placed<I> | null, Placed<I> | null] = [null, null]
  let wanted: Dress<I> = neutral
  /** The clip that plays unseen because it is wanted soon. */
  let waits: Dress<I> | null = null
  /** Whether the clip was in line with the speech over it at the last step. */
  let inLine = true
  let lead = FIRST_LEAD
  let steppedAt = deps.now()

  /** How far one place in the clip is ahead of another, the short way round. */
  const ahead = (one: number, other: number): number => {
    const around = ((one - other) % length + length) % length
    return around > length / 2 ? around - length : around
  }

  /** Have a clip play where the leader is. Returns how far ahead of it it is; undefined while that is not known. */
  const steer = (dress: Dress<I>, leader: number): number | undefined => {
    const { clip } = dress
    if (clip.seeking()) return undefined
    if (dress.sentAt !== null) {
      lead = Math.min(LONGEST_LEAD, (deps.now() - dress.sentAt) * FACE_FPS / 1_000)
      dress.sentAt = null
    }
    const off = ahead(clip.at(), leader)
    if (off < -BEHIND || off > AHEAD) {
      dress.sentAt = deps.now()
      clip.play(1)
      clip.seek((leader + lead) % length)
      return undefined
    }
    if (off < -1) clip.play(2)
    else if (off < -0.2) clip.play(1.25)
    else if (off > 1) clip.play(0.25)
    else if (off > 0.2) clip.play(0.75)
    else clip.play(1)
    return off
  }

  const put = (at: 0 | 1, dress: Dress<I>, picture: MoodPicture<I>): void => {
    if (placed[at]?.dress === dress && placed[at].n === picture.n) return
    deps.put(at, picture.image)
    placed[at] = { dress, n: picture.n }
  }

  /** The place the worn clip's pictures do not go to. */
  const otherPlace = (): 0 | 1 => place === 0 ? 1 : 0

  /** A clip is not seen any more. It stands still, and is released if another one has its mood. */
  const retire = (dress: Dress<I>): void => {
    dress.clip.pause()
    if (dresses.get(dress.mood) === dress) return
    const other = otherPlace()
    if (placed[other]?.dress === dress) {
      deps.empty(other)
      placed[other] = null
    }
    dress.clip.release?.()
  }

  /** Give up the change under way. */
  const giveUp = ({ to }: Change<I>): void => {
    change = null
    retire(to)
  }

  /** Have a clip play where the worn one is, though nothing of it is seen, and no other one any more. */
  const prepare = (dress: Dress<I> | null): void => {
    const next = dress === worn || dress === change?.to ? null : dress
    if (waits !== null && waits !== next && waits !== worn && waits !== change?.to) retire(waits)
    waits = next
    if (next !== null) steer(next, worn.clip.at())
  }

  /** The other clip has taken the place of the one that was worn. */
  const wear = (dress: Dress<I>): void => {
    const before = worn
    worn = dress
    place = otherPlace()
    change = null
    retire(before)
  }

  /** See to a change under speech that hides it: the clip only has to be in line. */
  const swap = ({ to }: Change<I>, leader: number): void => {
    const off = steer(to, leader)
    const picture = off === undefined || Math.abs(off) > 1 ? null : to.clip.grab()
    if (picture === null) return
    put(otherPlace(), to, picture)
    picture.close()
    wear(to)
  }

  /** See to a change that can be seen. */
  const dissolve = (going: Change<I>, passed: number): void => {
    const off = steer(going.to, worn.clip.at())
    const now = deps.now()
    if (off === undefined && !going.begun) going.since = now
    const [mine, other] = [worn.clip.grab(), off === undefined ? null : going.to.clip.grab()]
    const apart = mine === null || other === null ? Infinity : Math.abs(ahead(other.n, mine.n))
    if (mine !== null && other !== null && apart <= (now - going.since > (going.begun ? STANDSTILL_MS : PATIENCE_MS) ? 1 : 0)) {
      put(place, worn, mine)
      put(otherPlace(), going.to, other)
      going.begun = true
      going.since = now
    } else if (!going.begun && mine !== null) {
      put(place, worn, mine)
    }
    mine?.close()
    other?.close()
    if (!going.begun) return
    going.share += (wanted === worn ? -passed : passed) / CHANGE_MS
    if (going.share >= 1) wear(going.to)
    else if (going.share <= 0 && wanted === worn) giveUp(going)
  }

  const wears = (): FaceMood => change?.begun === true && wanted !== worn ? change.to.mood : worn.mood

  return {
    add(mood: FaceMood, clip: MoodClip<I>): void {
      const before = dresses.get(mood)
      if (before?.clip === clip) return
      // One that is still seen is put on again as it is.
      const seen = [worn, change?.to].find(dress => dress?.clip === clip)
      dresses.set(mood, seen ?? { mood, clip, sentAt: null })
      if (before === undefined || before === worn || before === change?.to) return
      if (waits === before) waits = null
      retire(before)
    },
    moods: () => [...dresses.keys()].filter(mood => mood !== 'neutral'),
    wears,
    ready: (mood) => {
      const dress = dressFor(mood)
      if (dress === worn || (dress === change?.to && change.begun)) return true
      return dress === waits && !dress.clip.seeking() && Math.abs(ahead(dress.clip.at(), worn.clip.at())) <= 1
    },
    at: () => worn.clip.at(),
    shown: () => placed[place]?.n ?? null,
    sees: mood => worn.mood === mood || (change?.begun === true && change.to.mood === mood),
    step({ mood, next, speech, covered }: MoodStep): void {
      const now = deps.now()
      const passed = Math.min(now - steppedAt, LONGEST_STEP_MS)
      steppedAt = now
      wanted = dressFor(mood)
      const hidden = covered && speech !== null
      if (change !== null && change.to !== wanted && (!change.begun || hidden)) giveUp(change)
      // Not while the mouth is opening: that is short, and then the change needs no fade.
      if (change === null && wanted !== worn && (speech === null || hidden)) change = { to: wanted, since: now, begun: false, share: 0 }
      prepare(speech === null && next !== undefined ? dressFor(next) : null)
      if (hidden) {
        if (change !== null) swap(change, speech)
        // One that only changes its size goes on being right until the other one is there.
        if (wanted.mood === worn.mood) {
          const off = steer(worn, speech)
          inLine = off !== undefined && Math.abs(off) <= 1.5
        } else {
          worn.clip.play(1)
          inLine = false
        }
      } else {
        inLine = true
        worn.clip.play(1)
        if (change !== null) {
          dissolve(change, passed)
          return
        }
      }
      const picture = worn.clip.grab()
      if (picture === null) return
      put(place, worn, picture)
      picture.close()
    },
    share(): number {
      const share = change?.begun === true ? Math.min(1, Math.max(0, change.share)) : 0
      // It begins and ends gently, and is quickest where both would be seen alike.
      const eased = share * share * (3 - 2 * share)
      return place === 0 ? eased : 1 - eased
    },
    changing: () => change !== null,
    late: mood => worn.clip.seeking() || (!inLine && dressFor(mood) === wanted),
  }
}
