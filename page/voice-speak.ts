/**
 * The one speaker of the page: the WAV player that the local voice plays through, which is built when it is first used, and
 * the page's `speechSynthesis`. What is to be said is cut into pieces and put in order elsewhere (`voice-live-output.ts`);
 * here is what both engines have in common.
 *
 * The voice's own volume and the lowering of the music belong to whatever is sounding, so every sound gets them here
 * ({@link prepareSpeech}): `settings.volume` on both engines, and the duck (`voice-duck.ts`), which is held for exactly as
 * long as it sounds, by the edges of the player's runs on the local side and by the utterance's own events on the browser's.
 * What the player measured of each piece goes to the live session's record.
 *
 * Every browser dependency arrives through {@link SpeechBindings}, so the
 * whole module loads without a page; {@link browserSpeech} holds the real
 * ones and is what {@link configureSpeech} restores.
 */

import { appFetch } from './app-requests.ts'
import { createDuck } from './voice-duck.ts'
import type { Duck } from './voice-duck.ts'
import { isRemotePage } from './remote-page.ts'
import { cancelFace } from './voice-face.ts'
import { recordPiece } from './voice-live-host.ts'
import { createWavPlayer } from './voice-player.ts'
import type { WavPlayer, WavPlayerOptions } from './voice-player.ts'
import { setVoiceLevel } from './voice-level.ts'
import { DEFAULT_VOICE_SETTINGS } from './voice-settings.ts'
import type { VoiceSettings } from './voice-settings.ts'
import { splitUtterances } from './voice-text.ts'

/** Chrome truncates a long single utterance; a reply is queued in chunks of this size instead. */
export const UTTERANCE_MAX_CHARS = 200
/** Kokoro synthesizes a whole chunk before a byte plays, so its chunks buy latency, not safety. */
export const LOCAL_UTTERANCE_MAX_CHARS = 300
/**
 * The first local chunk alone is cut this short. Nothing sounds until Kokoro
 * has synthesized a whole chunk, so the wait before the first byte is the
 * length of that chunk — a sentence at ~0.9 s rather than a paragraph at ~3 s.
 * Only the first: every later chunk is already synthesizing behind playback,
 * so shortening those buys no time and costs a round trip each.
 */
const FIRST_LOCAL_UTTERANCE_MAX_CHARS = 80
/** Synthesis runs ahead of playback, but only this far: the rest of the reply may never be heard. */
export const MAX_SYNTH_IN_FLIGHT = 2

/** Everything the speaker needs from the browser, replaceable so tests can drive it. */
export interface SpeechBindings {
  /**
   * The page's speech synthesizer.
   * @returns the synthesizer, or undefined in a browser without the API.
   */
  synthesis(): SpeechSynthesis | undefined
  /**
   * Build the shared WAV player.
   * @param options - what is told of the sound.
   * @returns the player.
   */
  createPlayer(options: WavPlayerOptions): WavPlayer
  /**
   * The music duck that is held while anything sounds. Optional: a test that
   * only cares about what reaches the engines leaves it out, and nothing is
   * ducked then.
   */
  duck?: Duck | undefined
}

/**
 * The preferences that what sounds now was begun with. The duck reads its level and its
 * exclusions from here rather than from storage, so the sound and the duck
 * that goes with it can never disagree; before anything has been spoken
 * nothing can be holding the duck either, which is why the defaults do.
 */
let spoken: VoiceSettings = DEFAULT_VOICE_SETTINGS

/** The page's own bindings; every one of them reaches `window`. */
export const browserSpeech: SpeechBindings = {
  synthesis: () => (window as Partial<Window>).speechSynthesis,
  createPlayer: createWavPlayer,
  duck: createDuck({
    fetchFn: appFetch,
    settings: () => spoken,
    // The only binding read at module load rather than through a closure, so
    // it is the only one that has to survive an import with no browser around it.
    userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent,
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (handle) => { window.clearTimeout(handle) },
  }),
}

let bindings: SpeechBindings = browserSpeech
let player: WavPlayer | null = null
/** How many sounds are holding the duck through THIS module, so a cancel can release them all. */
let ducked = 0

/** One more sound is starting. On the phone it is not heard at the PC, whose music is left alone. */
function duckBegin(): void {
  if (isRemotePage()) return
  ducked += 1
  bindings.duck?.begin()
}

/** One sound has stopped; a stopped sound that was never counted releases nothing. */
function duckEnd(): void {
  if (ducked === 0) return
  ducked -= 1
  bindings.duck?.end()
}

/**
 * Release every duck this module still holds. A cancelled utterance may report
 * its end later, never, or twice depending on the engine, so the cancel itself
 * is what has to balance the books.
 */
function duckEndAll(): void {
  while (ducked > 0) duckEnd()
}

/**
 * Hold the duck for as long as one browser utterance sounds. Listeners, not
 * the `on*` properties, which are for whoever has made the utterance.
 * @param utterance - the utterance about to be spoken.
 */
function duckUtterance(utterance: SpeechSynthesisUtterance): void {
  utterance.addEventListener('start', duckBegin)
  utterance.addEventListener('end', duckEnd)
  utterance.addEventListener('error', duckEnd)
}

/**
 * Replace the browser bindings. The shared player belongs to the bindings it
 * was built from, so it is silenced and dropped; the next sound builds another.
 * @param next - the bindings to use; the page's own when omitted.
 */
export function configureSpeech(next: SpeechBindings = browserSpeech): void {
  player?.cancel()
  player = null
  // Released against the OUTGOING bindings, so the music the old duck lowered
  // is what comes back up.
  duckEndAll()
  bindings = next
}

/**
 * The one player that everything local plays through, built on first use so an
 * unused speaker costs no audio hardware.
 * @returns the shared player.
 */
export function sharedPlayer(): WavPlayer {
  return player ??= bindings.createPlayer({
    onLevel: setVoiceLevel,
    // Run edges, not chunk edges: the music stays down across the gaps
    // between the sentences of one reply.
    onPlaybackStart: duckBegin,
    onIdle: duckEnd,
    onPiece: recordPiece,
  })
}

/**
 * The shared player at the saved volume, and the same volume and duck edges on
 * a browser utterance when one is given.
 * @param settings - the saved preferences; the volume and the duck are read.
 * @param utterance - the browser utterance about to be spoken, if any.
 * @returns the shared player, ready to enqueue into.
 */
export function prepareSpeech(settings: VoiceSettings, utterance?: SpeechSynthesisUtterance): WavPlayer {
  spoken = settings
  const play = sharedPlayer()
  play.setVolume(settings.volume)
  if (utterance !== undefined) {
    utterance.volume = settings.volume
    duckUtterance(utterance)
  }
  return play
}

/**
 * Open the shared player's audio output from inside a user gesture, for a
 * session whose first sound arrives long after the press that asked for it.
 * @returns settles once it is open; see {@link WavPlayer.unlock} for a call without a gesture.
 */
export function unlockSpeaker(): Promise<void> {
  return sharedPlayer().unlock()
}

/** Silence the shared player and give its audio output back; the next sound opens it again. */
export function releaseSpeaker(): void {
  player?.release()
}

/** Silence both engines: whichever is playing, and whichever was playing before a switch. */
export function cancelSpeech(): void {
  bindings.synthesis()?.cancel()
  player?.cancel()
  cancelFace()
  duckEndAll()
}

/**
 * What to show for a browser utterance the synthesizer refused or dropped — an
 * autoplay-blocked `not-allowed` is otherwise indistinguishable from silence.
 * @param error - the `SpeechSynthesisErrorEvent.error` code.
 * @returns the title, or undefined for the two codes our own cancel produces.
 */
export function utteranceErrorTitle(error: string): string | undefined {
  if (error === 'interrupted' || error === 'canceled') return undefined
  return `Speech error: ${error}`
}

/**
 * Picker order for the browser voices: Edge's "Natural" voices first (they are
 * the reason this picker exists), then the voices in the page's own language,
 * then the rest. Ties keep the engine's order, so the unset default is the
 * best voice the browser offers.
 * @param voices - whatever `speechSynthesis.getVoices()` returned.
 * @param language - `navigator.language`.
 * @returns the voices in picker order.
 */
export function orderBrowserVoices(
  voices: readonly SpeechSynthesisVoice[],
  language: string,
): SpeechSynthesisVoice[] {
  const tag = language.toLowerCase()
  const rank = (voice: SpeechSynthesisVoice): number => {
    if (voice.name.includes('Natural')) return 0
    return voice.lang.replace('_', '-').toLowerCase() === tag ? 1 : 2
  }
  return [...voices].sort((left, right) => rank(left) - rank(right))
}

/**
 * The voice a saved name selects out of an ordered list.
 * @param voices - the voices in picker order, from {@link orderBrowserVoices}.
 * @param settings - the saved preferences; an unset name takes the first voice.
 * @returns the voice, or undefined when the list is empty.
 */
export function pickBrowserVoice(
  voices: readonly SpeechSynthesisVoice[],
  settings: VoiceSettings,
): SpeechSynthesisVoice | undefined {
  return voices.find(voice => voice.name === settings.browserVoice) ?? voices[0]
}

/**
 * The voice the gear names, resolved against the page's own voice list.
 * @param settings - the saved preferences.
 * @param language - `navigator.language`, which decides the unset default.
 * @returns the voice, or undefined when the browser offers none.
 */
export function browserVoiceFor(settings: VoiceSettings, language: string): SpeechSynthesisVoice | undefined {
  const synthesis = bindings.synthesis()
  if (synthesis === undefined) return undefined
  return pickBrowserVoice(orderBrowserVoices(synthesis.getVoices(), language), settings)
}

/**
 * Cut a reply into local chunks, with the first one held to
 * {@link FIRST_LOCAL_UTTERANCE_MAX_CHARS}. The lead is taken by re-cutting the
 * opening chunk under the shorter ceiling, so it ends at a sentence boundary
 * where one falls inside it and at a word boundary otherwise — the same rule
 * every other chunk is cut by; what the lead leaves behind is re-packed at the
 * full ceiling rather than carried at the short one.
 * @param text - the speakable text.
 * @returns the chunks in reading order; empty for blank text.
 */
export function localChunks(text: string): string[] {
  const chunks = splitUtterances(text, LOCAL_UTTERANCE_MAX_CHARS)
  const opening = chunks[0]
  if (opening === undefined || opening.length <= FIRST_LOCAL_UTTERANCE_MAX_CHARS) return chunks
  const [lead, ...held] = splitUtterances(opening, FIRST_LOCAL_UTTERANCE_MAX_CHARS)
  // Only a chunk that is one word longer than the short ceiling, which the
  // word split cannot shorten and so hands back whole.
  if (lead === undefined || held.length === 0) return chunks
  return [lead, ...splitUtterances(held.join(' '), LOCAL_UTTERANCE_MAX_CHARS), ...chunks.slice(1)]
}
