/**
 * Whether the server's local speech engines are up, asked once for everyone. The live
 * voice session and its settings each check before they use one, and within
 * {@link VOICE_STATUS_TTL_MS} they share one answer. The live session also asks, each time
 * the user pauses, whether the server can hear if they are done ({@link turnReady}).
 * No React and no DOM import.
 */

import { appFetch } from './app-requests.ts'
import { fetchVoiceStatus } from './voice-local.ts'
import type { Fetch, VoiceStatus } from './voice-local.ts'
import { isLightMode } from './voice-settings.ts'

/** What the page says when an engine its settings name cannot be used. */
export const MIC_UNSUPPORTED_TITLE = 'Speech recognition needs Chrome or Edge'
export const MIC_LOCAL_UNREADY_TITLE = 'Local speech-to-text is not running'
export const SPEAK_LOCAL_UNREADY_TITLE = 'Local text-to-speech is not ready'
export const SPEAK_UNSUPPORTED_TITLE = 'Speech synthesis needs Chrome or Edge'
/** The same on a phone, which has no other engines to choose from. */
export const PHONE_NO_ANSWER = 'The PC does not answer. Check the connection between the two.'
export const PHONE_NO_HEARING = 'The phone listens through Whisper on the PC, and that is not running there.'
export const PHONE_NO_SPEECH = 'The phone speaks with the PC’s local voice, and that is not ready there.'

/** The page's way to the app, for the modules that are given one. */
export const voiceFetch: Fetch = appFetch

/**
 * How long one `/voice/status` answer stands in for the next round trip. Whisper
 * and Kokoro are processes of the server that come up once and stay up, so within a
 * window this short the answer cannot have changed on its own — and every way it CAN
 * change while the window is open surfaces as a failure, which drops the answer.
 */
const VOICE_STATUS_TTL_MS = 30_000

/** The last answer and when it landed; module scope, because the probe is one page-wide fact. */
let voiceStatusSeen: { status: VoiceStatus; atMs: number } | null = null

/**
 * What the last answer said of the turn model; undefined before the first one, and from
 * a host that knows no such model. It outlives {@link forgetVoiceStatus}, because an
 * engine that has just failed says nothing about this one.
 */
let turnSeen: boolean | undefined
/** Whether {@link turnReady} is waiting for a newer answer. */
let isRefreshing = false

/** Forget the last answer, so the next press probes the host again. */
export function forgetVoiceStatus(): void {
  voiceStatusSeen = null
}

/**
 * Which local engines are ready, from the last answer while it is still inside
 * {@link VOICE_STATUS_TTL_MS} and from the host otherwise.
 * @param isPatient - whether it waits for the voice, when that is still being loaded.
 * @returns the status; a refused probe rejects, as {@link fetchVoiceStatus} does.
 */
export async function voiceStatus(isPatient = false): Promise<VoiceStatus> {
  const seen = voiceStatusSeen
  if (seen !== null && (seen.status.tts || !isPatient) && Date.now() - seen.atMs < VOICE_STATUS_TTL_MS) return seen.status
  // Cleared BEFORE the await: a probe that rejects must leave nothing behind,
  // and a second press landing while this one is open should probe rather than
  // read an answer this one is about to replace.
  forgetVoiceStatus()
  const status = await fetchVoiceStatus(voiceFetch, isPatient)
  voiceStatusSeen = { status, atMs: Date.now() }
  turnSeen = status.turn
  return status
}

/**
 * Whether the host can be asked if the user has finished. It answers at once, from what
 * was last heard, because nobody can wait here; what is older than
 * {@link VOICE_STATUS_TTL_MS} is asked for again in passing, for the next time. A host
 * that said nothing of it is an older one, and is not asked again on this account.
 *
 * In Light mode the host is not asked, because each question sends up to 8 s of sound, and what
 * it leads to sends all that was said once more, before the user is done. The utterance then goes
 * out once, after the saved pause.
 * @returns true when the last answer said so.
 */
export function turnReady(): boolean {
  if (isLightMode()) return false
  const isOld = voiceStatusSeen === null || Date.now() - voiceStatusSeen.atMs >= VOICE_STATUS_TTL_MS
  if (isOld && turnSeen !== undefined && !isRefreshing) {
    isRefreshing = true
    void voiceStatus().catch(() => undefined).finally(() => { isRefreshing = false })
  }
  return turnSeen === true
}
