/**
 * The soft "mm-hm" of the avatar while the user is telling something.
 *
 * It is no reply and has nothing to do with the queue of `voice-live-output.ts`: it is played beside it, in a pause
 * in which nothing else sounds, and nobody is told of it as said or heard. The host has named the recording
 * beforehand, and it is loaded by then, so nothing is waited for: one that is not there in time is not played.
 *
 * Three things keep it out of what the user says. It is as soft as {@link MURMUR_SHARE} of the speech, which the echo canceller
 * of the microphone takes out anyway. It stops as soon as the user goes on. And if the recognizer writes it down
 * all the same, the session takes those words out again (`voice-live-listening.ts`). The session does not ask for it where the
 * microphone hears the speaker.
 */

import { faceSound } from './voice-face-host.ts'

/** How loud it is, as a share of the volume of speech. */
export const MURMUR_SHARE = 1 / 3
/** How far the volume may be from what was asked for. A phone that keeps its own would play it as loud as speech. */
const VOLUME_SLACK = 0.02

/** The recording to murmur with next. */
export interface MurmurMark {
  /** The avatar whose it is. */
  readonly avatar: string
  readonly file: string
}

/** The members of an audio element this drives. */
export type MurmurAudio = Pick<HTMLAudioElement, 'volume' | 'readyState' | 'play' | 'pause'>

export interface MurmurDeps {
  /** Begin to load a recording. */
  load(url: string): MurmurAudio
  /** The volume of speech, 0 to 1. */
  volume(): number
  /** The avatar that is chosen now; '' when that is not known. */
  avatar(): string
  /** Those who talk along with that one, by their ids: the host names a recording of whichever would answer next. */
  others?(): readonly string[]
}

export interface Murmur {
  /**
   * Take the recording for the next time. Each is played once.
   * @param mark - the recording; null for none.
   */
  take(mark: MurmurMark | null): void
  /**
   * Murmur now.
   * @returns whether anything is heard.
   */
  play(): boolean
  /** Be quiet at once. */
  hush(): void
}

/** `HTMLMediaElement.HAVE_FUTURE_DATA`, spelled out so that a test needs no global: it can begin at once. */
const CAN_BEGIN = 3

/**
 * Make the murmur of one session.
 * @param deps - the page.
 * @returns the murmur, with nothing to play yet.
 */
export function createMurmur(deps: MurmurDeps): Murmur {
  let next: { readonly avatar: string; readonly audio: MurmurAudio } | null = null
  let sounding: MurmurAudio | null = null
  return {
    take(mark: MurmurMark | null): void {
      next = mark === null ? null : { avatar: mark.avatar, audio: deps.load(faceSound(mark.avatar, mark.file)) }
    },
    play(): boolean {
      if (next === null || next.audio.readyState < CAN_BEGIN) return false
      const [{ avatar, audio }, chosen, volume] = [next, deps.avatar(), deps.volume() * MURMUR_SHARE]
      if (volume === 0 || (chosen !== '' && chosen !== avatar && deps.others?.().includes(avatar) !== true)) return false
      audio.volume = volume
      if (Math.abs(audio.volume - volume) > VOLUME_SLACK) return false
      next = null
      sounding = audio
      // A browser that will not play it leaves the user without it.
      audio.play().catch(() => undefined)
      return true
    },
    hush(): void {
      sounding?.pause()
      sounding = null
    },
  }
}
