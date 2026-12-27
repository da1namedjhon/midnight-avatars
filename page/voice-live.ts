/**
 * The page's one live voice session: it opens the microphone, the speech
 * detector, the recognizer, the speaker and the host, wires them to the
 * controller in `voice-live-session.ts`, and takes all of them down again
 * however the session ends.
 *
 * The session belongs to the page rather than to a component: switching views leaves it
 * running. Whatever shows it reads it through {@link getLiveVoice}.
 *
 * **Ending it.** On the host the conversation and the worker run on without a page, and
 * only a new session in their place ends them there ({@link renewLiveVoice}). Every other
 * way out ends this page's part and nothing else ({@link Parting}): "End voice"
 * ({@link stopLiveVoice}), and whatever goes wrong here. The next start on any page takes
 * the session up again. A page that is loaded anew does so without being asked
 * ({@link keepLiveVoice}).
 *
 * **Starting it.** The user presses the headset button, or the page does it as it is
 * loaded and comes on show (`voice-with-page.ts`), unless the user has turned that off
 * ({@link startByItself}). It leaves voice alone that another tab has, or a page that has
 * taken it from this one. A server that has just been started may need a while, which such a start waits for quietly ({@link patiently});
 * otherwise it is and fails like one that was pressed.
 *
 * **On the phone** ({@link isRemotePage}) voice begins with a press, because it takes the
 * session away from the PC. The session changes hands only once the
 * phone has all that it can start with, which is its microphone, unless there is nothing
 * to hear with, and the PC's voice, so that a start that cannot work leaves it where it
 * is. Out of view the microphone is closed. What the phone had by then is the only thing it
 * goes on with by itself: it may have missed what was said, so a page that comes back into
 * view takes its session up anew, as after a reload, and so does one that is loaded because
 * the phone has thrown the one before away, unless another page has taken it since
 * ({@link keepLiveVoice}). Such a start cannot count on the microphone, which the phone may
 * not give back yet or not without a touch. It does without until it is there
 * ({@link awaitMic}).
 *
 * **Sound.** A page nobody has clicked since it was loaded may be refused any sound,
 * though not for as long as it has the microphone open. What there is to say waits
 * until the browser gives in ({@link openSoundGate}).
 *
 * Losing the microphone does not end it: replies and the worker go on, what the
 * user types to the voice is answered ({@link sayToLiveVoice}), and it listens again
 * once the microphone is back ({@link micLost}). A start that finds none connected begins
 * like that ({@link openFirstMic}). One that is still there but that the
 * browser has silenced, as the iPhone does, is noticed, made to go on and, when that does
 * not help, opened again ({@link guardMic}).
 *
 * Whisper, which reads what the user says when they have chosen it, need not run either.
 * Without it the session begins and goes on in the same way, whether it was never started
 * or goes away later ({@link whisperLost}). The microphone is closed all that time and not
 * even asked for, because nobody could read what it hears. The session listens by itself
 * once Whisper runs, or once the user has chosen the browser's recognizer
 * ({@link hearAgain}).
 *
 * The user can also have nobody listen (`who-listens.ts`), and only type. The microphone and the browser's
 * recognizer are let go of at once then, and not at the end of a turn ({@link stopHearing}). They are as well
 * when Whisper is chosen while it does not run yet: nobody else listens in its place until it does.
 *
 * **Several avatars.** The page can always play three, and says so with every start; how many talk is chosen elsewhere and may
 * change while the session runs. Who they are is in `voice-face-pair.ts`. The stream of the talk may know better, because
 * another page can have chosen others, and so may the stream of the faces: their status is asked for again then
 * ({@link followAvatars}). Who of them answers next is told as soon as it is known ({@link LiveVoice.next}): from a sentence
 * that has arrived and does not sound yet, or from what the host says of the reply it is at work on.
 *
 * A running session follows the saved preferences. Voice, volume and pause are
 * read afresh wherever they are used. Another microphone is opened beside the one
 * in use and takes over at once ({@link followMic}); another speech engine takes
 * over between two turns ({@link followEngines}). Whichever cannot be had leaves
 * what was there running, and is taken back out of the preferences, so every
 * surface that shows them shows what is really in use.
 *
 * **A mobile line.** In Light mode what the user says goes to the host again and again when the line loses it (`voice-line.ts`), and
 * the page says so meanwhile. The end of voice ends that. A page that comes back into view hands what was still on its way on to the
 * session it takes up, unless that is too long ago ({@link sendRest}).
 */

import { appEvents } from './app-requests.ts'
import { pageStorage } from './shell.tsx'
import { openLiveMic } from './voice-capture.ts'
import type { LiveMic } from './voice-capture.ts'
import { browserRecognizerConstructor } from './voice-browser-recognizer.ts'
import { faceExpected, faceNods, faceThinks, openFace, pageFace } from './voice-face.ts'
import { speakerOf } from './voice-face-name.ts'
import { chosenBeside, getAvatars, isInPlace, speakersOf, speakerWith } from './voice-face-pair.ts'
import { largeFace } from './voice-face-view.ts'
import { beginLiveAgents, endLiveAgents, noteLiveAgents } from './voice-live-agents.ts'
import { createVoiceHost, recordLine, UNREACHABLE, VoiceHostError } from './voice-live-host.ts'
import type { AgentLogPage, AskAnswer, HostEvent, LeftOff, StartRequest } from './voice-live-host.ts'
import { isLineSlow, LineError, SLOW_LINE, subscribeLine } from './voice-line.ts'
import { addWorkerLog, beginWorkerLog, endWorkerLog } from './voice-live-log.ts'
import { createBrowserVoice, createKokoroVoice, createLiveOutput } from './voice-live-output.ts'
import { clearLiveMarker, deviceStorage, tabStorage, takeLiveMarker, writeLiveMarker } from './voice-live-marker.ts'
import type { MarkerStorage } from './voice-live-marker.ts'
import type { LiveOutput, SentenceVoice } from './voice-live-output.ts'
import { askForMic, watchForMic } from './voice-live-mic-return.ts'
import { MIC_HOW, MIC_WHY, watchMic } from './voice-live-mic-watch.ts'
import type { MicSign, MicWatch } from './voice-live-mic-watch.ts'
import { createMurmur } from './voice-live-murmur.ts'
import { startLiveRecognizer } from './voice-live-recognizer.ts'
import type { LiveRecognizer } from './voice-live-recognizer.ts'
import { INITIAL_VIEW, startLiveSession } from './voice-live-session.ts'
import type { LiveEar, LiveSession, LiveView, Unsent } from './voice-live-session.ts'
import { claimFreeVoice, claimVoice } from './voice-live-tab.ts'
import { encodePcm, encodeWav, frameLevel, scoreTurn, transcribeWav } from './voice-local.ts'
import { isRemotePage } from './remote-page.ts'
import { setVoiceLevel } from './voice-level.ts'
import { isLightMode, loadVoiceSettings, PAUSE_MS, saveVoiceSettings, subscribeVoiceSettings } from './voice-settings.ts'
import type { SpeechToText, VoiceEngine, VoiceSettings } from './voice-settings.ts'
import { cancelSpeech, releaseSpeaker, unlockSpeaker } from './voice-speak.ts'
import {
  forgetVoiceStatus, MIC_LOCAL_UNREADY_TITLE, MIC_UNSUPPORTED_TITLE, PHONE_NO_ANSWER, PHONE_NO_SPEECH, SPEAK_LOCAL_UNREADY_TITLE,
  SPEAK_UNSUPPORTED_TITLE, turnReady, voiceFetch, voiceStatus,
} from './voice-status.ts'
import { loadSileroModel, openSpeechSensor, VAD_SAMPLE_RATE } from './voice-vad.ts'
import type { SpeechSensor, VadModel } from './voice-vad.ts'
import { chooseListener, getListening, listenerOf, lookWhoListens, subscribeListening, watchListening } from './who-listens.ts'

/** The two speech engines of a session. */
export type LiveEngines = Readonly<Pick<VoiceSettings, 'stt' | 'tts'>>

/** What the page draws. */
export interface LiveVoice {
  readonly phase: 'off' | 'starting' | 'on'
  readonly view: LiveView
  /** The id of whichever of several avatars answers next; undefined unless the voice is thinking and that is known. */
  readonly next?: string | undefined
  /** Why interrupting by voice is off, for as long as the session runs without a real speech detector; '' otherwise. */
  readonly noBargeIn: string
  /** Whether the microphone has gone away and the session is waiting for it. */
  readonly micLost: boolean
  /** Whether the session waits for Whisper and does not hear until it runs. It has no microphone then, and is not {@link micLost}. */
  readonly noWhisper: boolean
  /** Whether nobody is to listen, because the user only types. It is {@link noWhisper} then as well, for as long as that lasts. */
  readonly typesOnly: boolean
  /** Whether the browser plays no sound on this page before the user clicks or presses a key, so that all there is to say waits. */
  readonly soundBlocked: boolean
  /** Why the last session stopped here or would not start; '' after an ordinary end. */
  readonly problem: string
  /**
   * What became of the last session that was on here: it is over, or the host still
   * runs it, or another page has taken it over.
   */
  readonly fate: 'ended' | 'running' | 'moved'
  /** The engines in use, which trail the saved ones until the turn is over; null while no session is on. */
  readonly engines: LiveEngines | null
}

const OFF: LiveVoice = {
  phase: 'off', view: INITIAL_VIEW, noBargeIn: '', micLost: false, noWhisper: false, typesOnly: false, soundBlocked: false, problem: '', fate: 'ended',
  engines: null,
}

const MIC_DENIED = 'Microphone access denied'
const MIC_GONE = 'The microphone was disconnected'
const MIC_FELL_BACK = 'The chosen microphone is not connected, so the default one is in use.'
const MIC_NOT_THERE = 'it is not connected'
const MIC_SILENT = 'The microphone does not answer. Mute and unmute it to try again.'
/** How long opening a microphone that went dead may take. The browser can leave it undecided, during a call for example. */
const MIC_OPEN_MS = 15_000
/** How long the phone's session waits for the microphone when it goes on by itself, before it does so without. */
const MIC_BACK_MS = 4_000
/** A frame the page gets to later than this is dropped, so that what is said now is heard now. */
const MAX_BEHIND_MS = 3_000
/** What the host answers for an ask that a voice approval, another button or the worker has already settled. */
const ALREADY_CLOSED = 409
/** What it answers for a session it does not have. */
const NO_SUCH_SESSION = 404
const VOICE_ENDED = 'Voice has ended.'
const VOICE_MOVED = 'Voice went on in another window, so it has stopped here.'
/** The same on the phone, where the other page is the PC's or another tab's. */
const VOICE_MOVED_ON = 'Voice is on another page now, so it has stopped here.'
const RECONNECTING = 'Reconnecting to the app’s server…'
const NOT_SENT = 'What you said last did not reach the PC. Please say it again.'
/** For how long what the user said is still sent after the page has gone out of view. */
const UNSENT_LASTS_MS = 60_000
/** How long the words of short speech over a reply may take in Light mode before it stops the reply without them. */
const WEIGH_WITHIN_MS = 2_500
/** Where a page left off that the host has sent nothing yet. */
const NOTHING_SEEN: LeftOff = { seen: 0, untold: [] }
/** How long the browser may take to open the speaker before the user is told that it waits for them. */
const SOUND_WAIT_MS = 500
/** What may count as the user using the page. Which of a pointer's two events does depends on the pointer. */
const TOUCHES = ['keydown', 'pointerdown', 'pointerup'] as const
/** The pauses between the attempts of a start nobody pressed for, while the server gets ready. */
const PATIENCE_MS = [500, 1_000, 2_000, 4_000, 8_000] as const
/** How often a session that cannot hear asks whether Whisper runs by now. */
const WHISPER_LOOK_MS = 5_000
/** Marks a window whose page load has been dealt with. It outlives this module: replacing that is not a page load. */
const PAGE_MARK = Symbol.for('voice.page')

/** Why this page's part in a session is over, which decides what becomes of the session. */
type Parting =
  /** The user has no more use for the session, so it ends on the host as well. */
  | 'user'
  /** The user ended the talk here. The host keeps the session, and the next start on any page takes it up again. */
  | 'hungUp'
  /** The page is going away. The next one takes it up again. */
  | 'leaving'
  /** Another page has it now. */
  | 'moved'
  /** The host does not have it any more. */
  | 'gone'
  /** Something went wrong here. A session that had not begun before that is ended, any other goes on. */
  | 'fault'

/** Where the session a page asks for is: at the host for this page to have, over, or with another page. */
type Standing = 'there' | 'gone' | 'moved'

let state: LiveVoice = OFF
const listeners = new Set<() => void>()

/** One session's lifetime on this page: everything it opened, and what to do with whatever opens after it ended. */
interface Run {
  ended: boolean
  /** How it ended; null while it has not. */
  parting: Parting | null
  /** What the host is asked for. */
  readonly request: StartRequest
  /**
   * The session that was on here last, when {@link request} does not ask for it by its id;
   * '' for none. How far this page got, if the request says so, is about that one.
   */
  readonly leftIn: string
  /** Whether the phone goes on with its own by itself, so that a microphone that does not open must not end it. */
  readonly back: boolean
  readonly releases: (() => void)[]
  session: LiveSession | null
  output: LiveOutput | null
  /** The microphone in use, or null while there is none; frames from any other are dropped. */
  mic: LiveMic | null
  /** The saved choice {@link mic} was opened for; undefined for the browser's default. */
  micDeviceId: string | undefined
  /** The phone has refused the microphone when it was last asked for. */
  micRefused: boolean
  /** Stops waiting for a lost microphone. */
  stopMicWatch: () => void
  /** Stops waiting for Whisper. */
  stopWhisperWatch: () => void
  /** Looks at once whether Whisper runs, while the session waits for it. */
  lookForWhisper: () => void
  /** Another microphone is being opened. */
  switchingMic: boolean
  /** Where microphone frames go; nowhere until everything is open. */
  onFrame: (frame: Float32Array) => void
  /** The phone has muted the microphone's track, or unmuted it. */
  onMicChange: () => void
  /** The engines in use. */
  engines: LiveEngines
  /** The engines last asked for, by identity: a newer request overtakes one still being checked. */
  wantedEngines: LiveEngines
  /** Whether the host has transcribed for this session, so that it can again. */
  heardByHost: boolean
  /** Why the last change was not made, as it was shown. */
  refusal: string
  recognizer: LiveRecognizer | null
  sensor: SpeechSensor | null
  /** Opens the speaker, which lets everything that waits for it go on. */
  askForSound: () => void
  /** The host's id for it; '' until the host has answered. */
  hostSession: string
  /** Whether it was running before this page had it. */
  resumed: boolean
  /** Settles once the host has answered, whatever it said. */
  hostAnswered: Promise<void>
  /** Aborted when it ends, which gives up what is still being sent. */
  readonly over: AbortController
}

/** What is left of a session that stopped on this page. */
interface Interrupted {
  readonly muted: boolean
  readonly left: LeftOff | undefined
  /** That session, by the last id this page knows; '' when it knows none. */
  readonly session: string
}

let run: Run | null = null
/** How many sessions have been started here, whoever asked for them. */
let starts = 0
/** The session that this page is ending on the host, which may still have it; null once it is known not to. */
let ending: { readonly run: Run; readonly done: Promise<void> } | null = null
/** Settles once the host has answered every start this page has asked it for. */
let answered: Promise<void> = Promise.resolve()
/** What the next start on this page takes over from a session that stopped here and nowhere else. */
let interrupted: Interrupted | null = null
/** What the user said on this page and the host may not have, and when the page went out of view; null for nothing. */
let rest: { readonly items: readonly Unsent[]; readonly at: number } | null = null
/** The loaded speech model, kept for the next session; dropped when loading it failed. */
let model: Promise<VadModel> | null = null

const host = createVoiceHost(voiceFetch, appEvents)

/**
 * The current session.
 * @returns the snapshot, unchanged in identity until something moves.
 */
export function getLiveVoice(): LiveVoice {
  return state
}

/**
 * Subscribe to the session.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeLiveVoice(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setState(patch: Partial<LiveVoice>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}

/**
 * Keep a resource for the end of the session, or give it back now if the
 * session ended while it was still opening.
 * @param mine - the session.
 * @param release - gives the resource back.
 */
function own(mine: Run, release: () => void): void {
  if (mine.ended) release()
  else mine.releases.push(release)
}

/**
 * End this page's part in a session and give everything back, the microphone first.
 * @param mine - the session.
 * @param problem - what to tell the user about it; '' for nothing.
 * @param parting - why it is over.
 */
function finish(mine: Run, problem: string, parting: Parting): void {
  if (mine.ended) return
  mine.ended = true
  mine.parting = parting
  const begun = state.phase === 'on'
  const { muted } = state.view
  const left = leftOff(mine)
  const session = hostIdOf(mine) || mine.leftIn
  mine.mic?.stop()
  for (const release of mine.releases.reverse()) release()
  mine.session?.close()
  mine.over.abort()
  releaseSpeaker()
  if (run === mine) run = null
  interrupted = null
  if (parting !== 'leaving' && parting !== 'fault') rest = null
  // The phone leaves word while voice is on, which holds only for as long as the session is this page's.
  if (parting !== 'leaving' && parting !== 'fault') clearLiveMarker(markerStorage())
  switch (parting) {
    case 'user':
      endOnHost(mine)
      break
    case 'hungUp':
      interrupted = { muted: false, left, session }
      break
    case 'leaving':
      leaveWord(mine, muted, left)
      break
    case 'moved':
      // What the other window has told by now is not known here.
      interrupted = { muted, left: undefined, session }
      break
    case 'gone':
      break
    case 'fault':
      interrupted = { muted, left, session }
      void settleFault(mine, begun, problem)
      break
    default: {
      const unhandled: never = parting
      throw new Error(`live voice: unhandled parting ${String(unhandled)}`)
    }
  }
  setVoiceLevel(0)
  setState({ ...OFF, problem, fate: fateAfter(mine, parting) })
}

/**
 * What is known at once of what becomes of a session.
 * @param mine - the session.
 * @param parting - why it is over here.
 * @returns that; after a fault the host has to be asked first ({@link settleFault}).
 */
function fateAfter(mine: Run, parting: Parting): LiveVoice['fate'] {
  if (parting === 'moved') return 'moved'
  return parting === 'hungUp' && mine.hostSession !== '' ? 'running' : 'ended'
}

/** Whether somebody can see the page. */
function isSeen(): boolean {
  return document.visibilityState === 'visible'
}

/** Where word is left: on the phone where it outlives the app, which is ended without notice. */
function markerStorage(): MarkerStorage {
  return isRemotePage() ? deviceStorage : tabStorage
}

/**
 * Leave word of a session for the page that comes after this one, or for this one when it is seen again.
 * @param mine - the session.
 * @param muted - whether its microphone is muted.
 * @param left - where this page leaves off.
 */
function leaveWord(mine: Run, muted: boolean, left: LeftOff | undefined): void {
  const session = hostIdOf(mine)
  writeLiveMarker(markerStorage(), { session, left: session === '' ? left : left ?? NOTHING_SEEN, muted })
}

/**
 * How far this page has got with telling what the host sent it.
 * @param mine - the session.
 * @returns that, or undefined when it says nothing about the session the host has.
 */
function leftOff(mine: Run): LeftOff | undefined {
  // Until the host has answered, what the page before left still has to be passed on.
  if (mine.hostSession === '') return mine.request.left
  return mine.session?.leftOff() ?? (mine.resumed ? NOTHING_SEEN : undefined)
}

/**
 * What the host knows a session by.
 * @param mine - the session.
 * @returns its id, or the one it was asked for by while the host has not answered; '' when it was asked for by none.
 */
function hostIdOf(mine: Run): string {
  return mine.hostSession === '' ? mine.request.session ?? '' : mine.hostSession
}

/**
 * End a session on the host, once it has said which one that is. It stays noted in
 * {@link ending} until the host has let go of it, also when it could not be reached.
 * @param mine - the session.
 */
function endOnHost(mine: Run): void {
  const stop = async (): Promise<void> => {
    await mine.hostAnswered
    try {
      const id = hostIdOf(mine)
      if (id !== '') await host.stop(id)
    } catch (error) {
      // Refused for good is a session the host does not have, or another page does.
      if (!(error instanceof VoiceHostError && error.fatal)) return
    }
    if (ending?.run === mine) ending = null
  }
  ending = { run: mine, done: stop() }
}

/**
 * Settle on the host what becomes of a session that failed here, and say so when
 * it goes on.
 * @param mine - the session.
 * @param begun - whether it had begun on this page.
 * @param problem - what the user was told.
 */
async function settleFault(mine: Run, begun: boolean, problem: string): Promise<void> {
  await mine.hostAnswered
  if (mine.hostSession !== '' && !begun && !mine.resumed) {
    // Nothing has been said in it, and nobody would know that it is there.
    endOnHost(mine)
    return
  }
  const id = hostIdOf(mine)
  if (id === '' || !await host.running(id).catch(() => false)) return
  if (run === null && state.problem === problem) setState({ fate: 'running' })
}

/**
 * What to tell the user about a rejected start.
 * @param error - the rejection.
 * @returns the reason.
 */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'The voice session could not start'
  return error.name === 'NotAllowedError' ? MIC_DENIED : error.message
}

/**
 * Why a speech engine cannot run.
 * @param kind - which side of the conversation it is for.
 * @param engine - the engine.
 * @returns the reason, or '' when it is ready.
 */
async function engineProblem(kind: keyof LiveEngines, engine: SpeechToText): Promise<string> {
  if (engine === 'none') return ''
  if (engine === 'browser') {
    if (kind === 'stt') return browserRecognizerConstructor() === undefined ? MIC_UNSUPPORTED_TITLE : ''
    return (window as Partial<Window>).speechSynthesis === undefined ? SPEAK_UNSUPPORTED_TITLE : ''
  }
  // A status call the host cannot answer is the same answer as `false`.
  let status = await voiceStatus().catch(() => null)
  // The voice is loaded only when it is first asked for, so the first talk after a start has to wait for it.
  if (kind === 'tts' && status?.tts === false) status = await voiceStatus(true).catch(() => null)
  if (status?.[kind] === true) return ''
  forgetVoiceStatus()
  // The phone has no recognizer to choose, so there it is always asked about the voice.
  if (isRemotePage()) return status === null ? PHONE_NO_ANSWER : PHONE_NO_SPEECH
  return kind === 'stt' ? MIC_LOCAL_UNREADY_TITLE : SPEAK_LOCAL_UNREADY_TITLE
}

/**
 * Check that the engine that speaks can run at all.
 * @param engine - the saved engine.
 * @throws Error with the reason it cannot.
 */
async function checkSpeaking(engine: VoiceEngine): Promise<void> {
  const problem = await engineProblem('tts', engine)
  if (problem !== '') throw new Error(problem)
}

/**
 * Whether the user is to be heard, and can be heard with an engine. A host that says that Whisper is not
 * running has answered, and voice starts without it; one that says nothing has not.
 * @param engine - the saved engine.
 * @returns false when that is Whisper and it is not running, and when it is none.
 * @throws Error when the browser has no recognizer, or the host gave no answer.
 */
async function canHear(engine: SpeechToText): Promise<boolean> {
  if (engine === 'none') return false
  if (engine === 'browser') {
    const problem = await engineProblem('stt', engine)
    if (problem !== '') throw new Error(problem)
    return true
  }
  const status = await voiceStatus().catch(() => null)
  if (status === null) throw new Error(isRemotePage() ? PHONE_NO_ANSWER : UNREACHABLE)
  return status.stt
}

/**
 * The speech model, loaded once per page.
 * @returns the model; a failed load is forgotten so the next session tries again.
 */
function speechModel(): Promise<VadModel> {
  model ??= loadSileroModel(window.location.origin).catch((error: unknown) => {
    model = null
    throw error
  })
  return model
}

/** What to say once another page has the session. */
function movedText(): string {
  return isRemotePage() ? VOICE_MOVED_ON : VOICE_MOVED
}

/** The saved preferences, as they are now. */
function currentSettings(): VoiceSettings {
  return loadVoiceSettings(pageStorage)
}

/** Move the saved preferences, which every surface that shows them follows. */
function changeSettings(patch: Partial<VoiceSettings>): void {
  saveVoiceSettings(pageStorage, { ...currentSettings(), ...patch })
}

/**
 * Say why a change was not made.
 * @param mine - the session.
 * @param reason - the sentence to show.
 */
function refuse(mine: Run, reason: string): void {
  mine.refusal = reason
  mine.session?.notice(reason)
}

/** A change was made, so the reason an earlier one was not is out of date. */
function clearRefusal(mine: Run): void {
  if (mine.refusal !== '' && state.view.notice === mine.refusal) mine.session?.notice('')
  mine.refusal = ''
}

/**
 * Open a microphone for a session. Its frames, and its loss, count only for as
 * long as it is the one in use.
 * @param mine - the session.
 * @param deviceId - the chosen microphone, or undefined for the default one.
 * @returns the open microphone; the caller puts it in use or stops it.
 */
async function openMic(mine: Run, deviceId: string | undefined): Promise<LiveMic> {
  const held: { mic: LiveMic | null; gone: boolean } = { mic: null, gone: false }
  const inUse = (): boolean => held.mic !== null && mine.mic === held.mic
  held.mic = await openLiveMic(
    deviceId,
    (frame) => { if (inUse()) mine.onFrame(frame) },
    () => {
      held.gone = true
      if (inUse()) micLost(mine)
    },
  )
  // It can be lost before anybody has it.
  if (held.gone) {
    held.mic.stop()
    throw new Error(MIC_GONE)
  }
  if (isRemotePage()) {
    for (const change of ['mute', 'unmute']) held.mic.track.addEventListener(change, () => { if (inUse()) mine.onMicChange() })
  }
  return held.mic
}

/**
 * Open the microphone a session starts with. That none is connected does not stop the
 * start: the user can type, and hear the answers. One the browser may not use does,
 * because only the user can change that.
 * @param mine - the session.
 * @returns the open microphone, or null when none is connected.
 */
async function openFirstMic(mine: Run): Promise<LiveMic | null> {
  try {
    return await openMic(mine, mine.micDeviceId)
  } catch (error) {
    if (error instanceof Error && error.name === 'NotFoundError') return null
    throw error
  }
}

/**
 * The microphone in use has gone away, such as a headset that was unplugged. The
 * session goes on without one, because replies and the worker need none, and takes
 * the microphone back when it returns.
 * @param mine - the session.
 */
function micLost(mine: Run): void {
  const { mic: lost, session } = mine
  if (session === null && mine.back) {
    // The start goes on without it.
    mine.mic = null
    lost?.stop()
    return
  }
  if (lost === null || session === null) {
    // Still starting: there is nothing here that could wait for it.
    finish(mine, MIC_GONE, 'fault')
    return
  }
  dropMic(mine, session)
  awaitMic(mine, lost.track.label)
}

/**
 * Let go of the microphone in use. What was said into it is still sent.
 * @param mine - the session.
 * @param session - its controller.
 */
function dropMic(mine: Run, session: LiveSession): void {
  const { mic } = mine
  mine.mic = null
  mic?.stop()
  mine.recognizer?.setTrack(null)
  mine.sensor?.reset()
  session.micLost()
  setVoiceLevel(0)
}

/**
 * Whisper has gone away. The session goes on without hearing, as one does that begins
 * like that, and what the user said last is lost with it.
 * @param mine - the session.
 */
function whisperLost(mine: Run): void {
  const { session } = mine
  if (mine.ended || session === null || mine.engines.stt !== 'local') return
  goDeaf(mine, session)
}

/**
 * Go on without a microphone until there is something to hear with.
 * @param mine - the session.
 * @param session - its controller.
 */
function goDeaf(mine: Run, session: LiveSession): void {
  if (state.noWhisper) return
  mine.stopMicWatch()
  setState({ noWhisper: true, micLost: false })
  dropMic(mine, session)
  awaitWhisper(mine)
}

/**
 * Let go at once of everything that hears. What the browser had recognized until then is still sent.
 * @param mine - the session.
 * @param session - its controller.
 */
function stopHearing(mine: Run, session: LiveSession): void {
  goDeaf(mine, session)
  mine.recognizer?.stop()
  mine.recognizer = null
  mine.engines = { ...mine.engines, stt: 'none' }
  setState({ engines: mine.engines })
}

/**
 * Listen as soon as Whisper runs. It is asked for while somebody sees the page, and never
 * from the answer that `voice-status.ts` keeps, which may be older than Whisper. While the user
 * only types nothing is asked for.
 * @param mine - the session, which is {@link LiveVoice.noWhisper}.
 */
function awaitWhisper(mine: Run): void {
  let asking = false
  const look = async (): Promise<void> => {
    const { stt } = mine.wantedEngines
    if (asking || stt === 'none' || document.visibilityState !== 'visible') return
    asking = true
    forgetVoiceStatus()
    // The browser's recognizer may have been chosen while the microphone could not be opened.
    const hears = stt === 'browser' || await voiceStatus().then(status => status.stt, () => false)
    asking = false
    if (!hears || mine.wantedEngines.stt !== stt) return
    if (mine.engines.stt === stt) await hearAgain(mine)
    else mine.session?.whenAtRest(() => { exchangeEngines(mine, mine.wantedEngines) })
  }
  const onLook = (): void => { void look() }
  mine.lookForWhisper = onLook
  const timer = window.setInterval(onLook, WHISPER_LOOK_MS)
  document.addEventListener('visibilitychange', onLook)
  mine.stopWhisperWatch = () => {
    window.clearInterval(timer)
    document.removeEventListener('visibilitychange', onLook)
  }
}

/**
 * Open the microphone of a session that could not hear, now that it can. One that will not
 * open does not end it, because the user has been typing until now.
 * @param mine - the session.
 */
async function hearAgain(mine: Run): Promise<void> {
  // One that was being opened when Whisper went away is let go of first; the next look comes back to this.
  if (mine.ended || !state.noWhisper || mine.switchingMic) return
  mine.switchingMic = true
  let next: LiveMic | null = null
  let problem = ''
  try {
    next = await openFirstMic(mine)
  } catch (error) {
    problem = reasonOf(error)
  }
  mine.switchingMic = false
  // The session can end while the microphone opens, or the user choose that nobody listens.
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- as above.
  if (mine.ended || mine.wantedEngines.stt === 'none') {
    next?.stop()
    return
  }
  mine.stopWhisperWatch()
  setState({ noWhisper: false })
  if (next === null) awaitMic(mine, '')
  else useMic(mine, next)
  if (problem !== '') refuse(mine, `The microphone would not open (${problem}).`)
  else if (next?.fellBack === true) refuse(mine, MIC_FELL_BACK)
  // A choice made while it was opening has been waiting for this.
  void followMic(mine)
}

/**
 * Say that the session has no microphone, and take one when it is connected, or when the
 * phone gives its own back to a session that goes on.
 * @param mine - the session.
 * @param label - the label of the one it had; '' when it has had none.
 */
function awaitMic(mine: Run, label: string): void {
  setState({ micLost: true })
  mine.stopMicWatch()
  const clock = {
    setTimer: (handler: () => void, everyMs: number) => window.setInterval(handler, everyMs),
    clearTimer: (id: number) => { window.clearInterval(id) },
  }
  mine.stopMicWatch = mine.back
    ? askForMic({ ...clock, seen: isSeen, refused: () => mine.micRefused, onTouch, open: () => reopenMic(mine, mine.micDeviceId) })
    : watchForMic({ deviceId: mine.micDeviceId, label }, {
      ...clock, devices: navigator.mediaDevices, reopen: deviceId => reopenMic(mine, deviceId),
    })
}

/**
 * Try to take a returned microphone back.
 * @param mine - the session.
 * @param deviceId - the microphone; undefined for the default one, which only a session that goes on asks for.
 * @returns true when the session no longer waits for one.
 */
async function reopenMic(mine: Run, deviceId: string | undefined): Promise<boolean> {
  if (mine.ended || mine.mic !== null) return true
  // The user has just chosen another; that one decides.
  if (mine.switchingMic) return false
  mine.switchingMic = true
  let next: LiveMic | null = null
  try {
    next = mine.back ? await openPhoneMic(mine, MIC_OPEN_MS) : await openMic(mine, deviceId)
  } catch {
    // Listed but not ready yet, or gone again: the next look tries once more.
  }
  mine.switchingMic = false
  // As at the start of one that goes on, the default one will do. It is not for a page that nobody sees.
  const fits = mine.back ? isSeen() : next?.fellBack === false
  const usable = next !== null && fits && !state.noWhisper && !mine.ended
  if (next !== null && usable) {
    useMic(mine, next)
    if (next.fellBack) refuse(mine, MIC_FELL_BACK)
  } else {
    next?.stop()
  }
  // A choice made while it was opening has been waiting for this.
  void followMic(mine)
  return usable || mine.ended
}

/**
 * Open the microphone in use again, because it has gone dead. The watch asks for this only
 * while there is one and none is being opened.
 * @param mine - the session.
 * @param why - what shows that.
 * @returns whether the one that was opened is in use now; otherwise the one before stays, dead or not.
 */
async function renewMic(mine: Run, why: MicSign): Promise<boolean> {
  const { mic: before } = mine
  if (before === null) return false
  mine.switchingMic = true
  // One the browser has silenced is left as it is until there is another, because the
  // browser may give it back by itself. One that seems well and has no sound must go
  // first: the iPhone reads both through one unit, and that is what is silent.
  if (why === 'zeros') before.stop()
  const next = await openMicInTime(mine, before.deviceId)
  mine.switchingMic = false
  const usable = next !== null && !next.fellBack && !state.noWhisper && !mine.ended
  if (next !== null && usable) {
    // Opening it can have ended the one before, which is lost then.
    const old = mine.mic
    useMic(mine, next)
    old?.stop()
  } else {
    next?.stop()
    // Another one answered, so this one is no longer connected.
    if (next !== null && !mine.ended && mine.mic !== null) micLost(mine)
  }
  // A choice made while it was opening has been waiting for this.
  void followMic(mine)
  return usable
}

/**
 * Open a microphone as {@link openMic} does, but not for longer than it may take.
 * @param mine - the session.
 * @param deviceId - the microphone, or undefined for the default one.
 * @param withinMs - how long that is.
 * @param onFail - told why it would not open, which can be later than that.
 * @returns the open microphone, or null when there is none in that time; one that opens later is stopped.
 */
async function openMicInTime(
  mine: Run, deviceId: string | undefined, withinMs = MIC_OPEN_MS, onFail: (error: unknown) => void = () => undefined,
): Promise<LiveMic | null> {
  const opening = openMic(mine, deviceId)
  const late = Promise.withResolvers<null>()
  const timer = window.setTimeout(() => { late.resolve(null) }, withinMs)
  const opened = await Promise.race([
    opening.catch((error: unknown) => {
      onFail(error)
      return null
    }),
    late.promise,
  ])
  window.clearTimeout(timer)
  if (opened === null) opening.then((unwanted) => { unwanted.stop() }, () => undefined)
  return opened
}

/**
 * Open the phone's microphone for a session that goes on without it when it has to.
 * @param mine - the session, which is told whether the phone has refused.
 * @param withinMs - how long it may take.
 * @returns as {@link openMicInTime}.
 */
function openPhoneMic(mine: Run, withinMs: number): Promise<LiveMic | null> {
  mine.micRefused = false
  return openMicInTime(mine, mine.micDeviceId, withinMs, (error) => {
    mine.micRefused = error instanceof Error && error.name === 'NotAllowedError'
  })
}

/**
 * Watch the microphone in use for as long as the session runs here, and bring it back
 * when it goes dead. Left alone are one that the user has muted, one that is lost
 * ({@link micLost}) or being exchanged, and all of them while nobody sees the page.
 * @param mine - the session.
 * @param session - its controller.
 * @returns the watch, which is to be told of every frame.
 */
function guardMic(mine: Run, session: LiveSession): MicWatch {
  const watch = watchMic({
    quick: isRemotePage(),
    mutedByUser: () => state.view.muted,
    health: () => mine.switchingMic || document.visibilityState !== 'visible' ? null : mine.mic?.health() ?? null,
    resume: () => { mine.mic?.resume() },
    flip: () => {
      mine.mic?.setMuted(true)
      mine.mic?.setMuted(false)
    },
    open: why => renewMic(mine, why),
    onDead: () => {
      // Speech that was going on would never end.
      mine.sensor?.reset()
      session.micLost()
      setVoiceLevel(0)
    },
    onBack: (from, until) => { session.micBack(from, until) },
    onHelpless: (on) => {
      if (on) session.notice(MIC_SILENT)
      else if (state.view.notice === MIC_SILENT) session.notice('')
    },
    record: (line) => { recordLine({ kind: 'mic', turn: session.leftOff().seen, ...line }) },
    now: () => performance.now(),
    setTimer: (handler, everyMs) => window.setInterval(handler, everyMs),
    clearTimer: (id) => { window.clearInterval(id) },
  })
  own(mine, () => { watch.stop() })
  // The PC's microphones may be silent for good reason, such as a switch on the headset.
  if (!isRemotePage()) return watch
  mine.onMicChange = () => { watch.changed() }
  // The phone may give it back muted.
  if (mine.back) watch.again()
  // In the browser the user can have muted it with the browser's own button, which a touch must not undo.
  if ((navigator as { standalone?: boolean }).standalone === true) own(mine, onTouch(() => { watch.again() }))
  let shown = pageFace.view().face?.id
  own(mine, pageFace.subscribe(() => {
    const next = pageFace.view().face?.id
    if (next === undefined || next === shown) return
    if (shown !== undefined) watch.suspect()
    shown = next
  }))
  return watch
}

/**
 * Put an open microphone in use.
 * @param mine - the session.
 * @param next - the microphone.
 */
function useMic(mine: Run, next: LiveMic): void {
  const wasLost = mine.mic === null
  next.setMuted(state.view.muted)
  mine.recognizer?.setTrack(next.track)
  mine.mic = next
  if (!wasLost) return
  mine.stopMicWatch()
  setState({ micLost: false })
  // A headset takes its speaker with it, and an output opened on that may stay silent.
  if (mine.output?.idle() === true) releaseSpeaker()
  mine.askForSound()
}

/**
 * Bring the microphone in line with the settings. The one in use goes on until
 * the new one is open, and stays when that fails. One is opened at a time: a
 * choice made meanwhile is looked at when it is, and what was opened for the
 * choice before is stopped. While the session waits for Whisper the choice is only kept
 * for when it can hear.
 * @param mine - the session.
 */
async function followMic(mine: Run): Promise<void> {
  if (mine.switchingMic) return
  mine.switchingMic = true
  for (;;) {
    const wanted = currentSettings().micDeviceId
    if (mine.ended || wanted === mine.micDeviceId) break
    if (state.noWhisper) {
      mine.micDeviceId = wanted
      break
    }
    let next: LiveMic | null = null
    let problem = ''
    try {
      next = await openMic(mine, wanted)
      // The default one answered in its place, which is not what was asked for.
      if (next.fellBack) problem = MIC_NOT_THERE
    } catch (error) {
      problem = reasonOf(error)
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the session can end, and Whisper go away, while the microphone opens.
    if (mine.ended || state.noWhisper || currentSettings().micDeviceId !== wanted) {
      next?.stop()
      continue
    }
    if (next === null || problem !== '') {
      next?.stop()
      const kept = mine.mic === null ? 'voice still waits for the one before' : 'the one before stays in use'
      refuse(mine, `That microphone would not open (${problem}), so ${kept}.`)
      changeSettings({ micDeviceId: mine.micDeviceId ?? '' })
      break
    }
    const before = mine.mic
    useMic(mine, next)
    mine.micDeviceId = wanted
    // The speech sensor is not reset: it may be inside a word, and only it
    // reports where that ends.
    before?.stop()
    clearRefusal(mine)
  }
  mine.switchingMic = false
}

/**
 * The voice behind an engine setting.
 * @param engine - the engine.
 * @returns the voice; it reads the saved preferences afresh for every sentence.
 */
function voiceOf(engine: VoiceEngine): SentenceVoice {
  return engine === 'local'
    ? createKokoroVoice(voiceFetch, currentSettings)
    : createBrowserVoice({
      synthesis: window.speechSynthesis,
      createUtterance: text => new SpeechSynthesisUtterance(text),
      settings: currentSettings,
      lang: navigator.language,
    })
}

/**
 * Start the browser's recognizer on the session's microphone.
 * @param mine - the session.
 * @param track - the microphone's track, or null while there is none.
 * @param onFatal - told when recognition cannot go on, which can be before this returns.
 * @returns the recognizer, or null when the browser has none.
 */
function openRecognizer(mine: Run, track: MediaStreamTrack | null, onFatal: (message: string) => void): LiveRecognizer | null {
  const Recognizer = browserRecognizerConstructor()
  if (Recognizer === undefined) return null
  return startLiveRecognizer({
    Recognizer,
    lang: navigator.language,
    track,
    muted: state.view.muted,
    now: () => performance.now(),
    setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
    clearTimer: (id) => { window.clearTimeout(id) },
  }, { onText: () => { mine.session?.heardText() }, onFatal })
}

/**
 * How the session reads words.
 * @param mine - the session.
 * @param recognizer - the browser's running recognizer, or null to have the host transcribe.
 * @returns the ear.
 */
function earOf(mine: Run, recognizer: LiveRecognizer | null): LiveEar {
  if (recognizer !== null) return { kind: 'text', transcript: recognizer }
  return {
    kind: 'audio',
    transcribe: async (audio, signal) => {
      if (state.noWhisper) return ''
      try {
        return await transcribeWav(voiceFetch, encodeWav(audio, VAD_SAMPLE_RATE), navigator.language.split('-')[0], signal)
      } catch (error) {
        // Neither says anything of Whisper, and the line would not carry the question either.
        if (error instanceof LineError || signal.aborted) throw error
        forgetVoiceStatus()
        const isGone = await voiceStatus().then(status => !status.stt, () => false)
        if (!isGone) throw error
        // That is told once and for as long as it lasts, and not with every utterance.
        whisperLost(mine)
        return ''
      }
    },
    turn: {
      // Out of view the browser holds back what the page does, so the pause alone counts there.
      ready: () => document.visibilityState === 'visible' && turnReady(),
      ask: (speech, signal) => scoreTurn(voiceFetch, encodePcm(speech), signal),
    },
    weighWithin: () => isLightMode() ? WEIGH_WITHIN_MS : undefined,
  }
}

/**
 * Bring the engines in line with the settings: check each new one, then exchange
 * it as soon as the session is at rest. One that is not ready is refused, and the
 * engine in use put back into the settings. Whisper alone is waited for, because it
 * is started when it is chosen.
 * @param mine - the session.
 */
async function followEngines(mine: Run): Promise<void> {
  const { stt, tts } = currentSettings()
  const { session } = mine
  if (session === null || (stt === mine.wantedEngines.stt && tts === mine.wantedEngines.tts)) return
  const wanted: LiveEngines = { stt, tts }
  mine.wantedEngines = wanted
  setState({ typesOnly: stt === 'none' })
  // The change before this one may still be waiting for the turn to end.
  session.whenAtRest(null)
  if (stt === 'none') stopHearing(mine, session)
  let hears = stt
  for (const kind of ['stt', 'tts'] as const) {
    if (kind === 'stt' && stt === 'local' && mine.engines.stt !== 'local') forgetVoiceStatus()
    const problem = wanted[kind] === mine.engines[kind] ? '' : await engineProblem(kind, wanted[kind])
    // The session can end, or another choice be made, during the check.
    if (mine.ended || mine.wantedEngines !== wanted) return
    if (problem === '') continue
    if (kind === 'tts' || stt === 'browser') {
      refuseEngine(mine, kind, problem)
      return
    }
    stopHearing(mine, session)
    hears = 'none'
  }
  session.whenAtRest(() => { exchangeEngines(mine, { ...wanted, stt: hears }) })
}

/**
 * Keep the engine in use, and say why.
 * @param mine - the session.
 * @param kind - which engine was to change.
 * @param problem - why it did not.
 */
function refuseEngine(mine: Run, kind: keyof LiveEngines, problem: string): void {
  refuse(mine, `${problem}, so nothing was changed.`)
  changeSettings({ [kind]: mine.engines[kind] })
  // For the server too, which may have ended Whisper for the one that was chosen.
  if (kind === 'stt') chooseListener(listenerOf(mine.engines.stt)).catch(() => undefined)
}

/**
 * Put other engines in use. The session is at rest.
 * @param mine - the session.
 * @param wanted - the engines, already found ready.
 */
function exchangeEngines(mine: Run, wanted: LiveEngines): void {
  const { session, output, mic, engines } = mine
  if (session === null || output === null) return
  if (wanted.stt === engines.stt && wanted.tts === engines.tts) return
  if (wanted.tts !== engines.tts) {
    output.setVoice(voiceOf(wanted.tts))
    mine.engines = { ...mine.engines, tts: wanted.tts }
  }
  if (wanted.stt !== engines.stt) {
    const start: { done: boolean; refused: string } = { done: false, refused: '' }
    const next = wanted.stt !== 'browser'
      ? null
      : openRecognizer(mine, mic?.track ?? null, (message) => {
        if (start.done) void recognizerLost(mine, message)
        else start.refused = message
      })
    start.done = true
    if (start.refused !== '') {
      setState({ engines: mine.engines })
      refuseEngine(mine, 'stt', start.refused)
      return
    }
    const before = mine.recognizer
    mine.recognizer = next
    session.setEar(earOf(mine, next))
    before?.stop()
    mine.engines = { ...mine.engines, stt: wanted.stt }
    if (wanted.stt === 'local') mine.heardByHost = true
  }
  setState({ engines: mine.engines })
  clearRefusal(mine)
  // There may have been nothing to hear with until now.
  if (wanted.stt !== engines.stt && wanted.stt !== 'none') void hearAgain(mine)
}

/**
 * The browser's recognizer has given up. A session the host has transcribed for
 * goes back to that; any other cannot hear, and stops here.
 * @param mine - the session.
 * @param message - why it gave up.
 */
async function recognizerLost(mine: Run, message: string): Promise<void> {
  // The server ends Whisper while the browser listens, and starts it again.
  const isThere = getListening().whisper === 'off'
  if (!mine.heardByHost || (!isThere && await engineProblem('stt', 'local') !== '')) {
    finish(mine, message, 'fault')
    return
  }
  if (mine.ended) return
  mine.session?.notice(`${message}, so local speech-to-text is in use again.`)
  changeSettings({ stt: 'local' })
  chooseListener('whisper').catch(() => undefined)
}

/**
 * Call back whenever the user uses the page.
 * @param handler - called inside the press.
 * @returns stops doing so.
 */
function onTouch(handler: () => void): () => void {
  for (const kind of TOUCHES) window.addEventListener(kind, handler, true)
  return () => { for (const kind of TOUCHES) window.removeEventListener(kind, handler, true) }
}

/** Holds what there is to say for as long as the browser plays nothing. */
interface SoundGate {
  /**
   * Try to open the speaker, which only a page the user has used or one with an
   * open microphone may do. Everything waits until that has worked.
   */
  ask(): void
  /**
   * The browser has refused to speak a piece although the speaker is open.
   * @returns whether using the page can change that, so that the piece is to wait.
   */
  refused(): boolean
  close(): void
}

/**
 * Let a session speak as soon as the browser allows it. It does so at once in
 * nearly every case: the start was a press, or the microphone is open. Otherwise
 * everything waits for the user's next click or key press, and the state says so.
 * @param output - the session's queue, which is held from here on.
 * @returns the gate, which has asked once.
 */
function openSoundGate(output: LiveOutput): SoundGate {
  let waiting = true
  let asks = 0
  let timer = 0
  const open = (): void => {
    if (!waiting) return
    waiting = false
    window.clearTimeout(timer)
    setState({ soundBlocked: false })
    output.block(false)
  }
  const ask = (): void => {
    asks += 1
    const nth = asks
    // A speaker that cannot be opened at all fails with every piece, which says why.
    // One that was only closed meanwhile has been asked for again.
    unlockSpeaker().then(open, () => { if (nth === asks) open() })
  }
  const forget = onTouch(() => { if (waiting) ask() })
  output.block(true)
  timer = window.setTimeout(() => { if (waiting) setState({ soundBlocked: true }) }, SOUND_WAIT_MS)
  ask()
  return {
    ask,
    refused(): boolean {
      // On a page that has been used it has another reason, and waiting would never end.
      if ((navigator as Partial<Navigator>).userActivation?.hasBeenActive === true) return false
      waiting = true
      setState({ soundBlocked: true })
      return true
    },
    close(): void {
      waiting = false
      window.clearTimeout(timer)
      forget()
    },
  }
}

/**
 * Keep to who the avatars are that talk, or that it is one: the status that says so is asked for again when it does not
 * fit what is said, or the faces.
 * @returns `heard` takes each event of the talk; `stop` ends it.
 */
function followAvatars(): { heard(event: HostEvent): void; stop(): void } {
  /** What the status was asked for last, so that an answer that does not help is not asked for again and again. */
  let askedFor = ''
  const ask = (what: string): void => {
    if (askedFor === what) return
    askedFor = what
    void pageFace.look()
  }
  /** The avatars beside the first, as the stream names them, by their places. */
  const beside = (): readonly (string | undefined)[] => {
    const { second, third } = pageFace.view()
    return [second?.face.id, third?.face.id]
  }
  let named = beside()
  const stop = pageFace.subscribe(() => {
    const { face } = pageFace.view()
    const avatars = getAvatars()
    const [chosen, before] = [chosenBeside(avatars), named]
    named = beside()
    const isOff = (id: string | undefined, at: number): boolean =>
      id !== before[at] && (id === undefined ? at < chosen.length : id !== chosen[at])
    // A server that draws one names another first avatar, and nothing of the others, who may be different ones as well.
    if (face !== null && chosen.length > 0 && avatars.first !== face.id) ask(`first ${face.id}`)
    else if (named.some(isOff)) ask(`beside it ${named.join(' ')}`)
  })
  return {
    heard(event: HostEvent): void {
      if (event.type !== 'sentence' && event.type !== 'sound') return
      const { face } = pageFace.view()
      const { by } = event
      if (by === undefined ? speakersOf(face) === null : isInPlace(by.place, by.avatar, face)) askedFor = ''
      else ask(by === undefined ? 'one' : `${by.place} ${by.avatar}`)
    },
    stop,
  }
}

/**
 * Wire an opened session together and start listening.
 * @param mine - the session, its microphone in use.
 * @param mic - that microphone, or null when none is connected or there is nothing to hear with.
 * @param sensor - the speech sensor.
 */
function connect(mine: Run, mic: LiveMic | null, sensor: SpeechSensor): void {
  const output = createLiveOutput(voiceOf(mine.engines.tts), {
    onSentence: (sentence, audible) => { session.sounded(sentence, audible) },
    onSound: () => { session.soundPlays() },
    onError: (message) => {
      // A synthesis that failed is a newer fact than the status that said it was up.
      forgetVoiceStatus()
      session.notice(message)
    },
    onRefused: () => gate.refused(),
    onChange: () => {
      session.outputChanged()
      tellNext()
      largeFace.follow(output.line())
    },
  })
  mine.output = output
  // The turns of another session have the same numbers.
  largeFace.over()
  /** Whose the reply is that the host is at work on, as it said when it took the utterance, or when the stream opened. */
  let replying: string | undefined
  /** How many utterances it was given. */
  let asked = 0
  const nextOf = (view: LiveView): string | undefined => view.state === 'thinking' ? output.next() ?? replying : undefined
  const tellNext = (): void => {
    const next = nextOf(state.view)
    if (mine.ended || next === state.next) return
    if (next !== undefined) faceThinks(true, next)
    setState({ next })
  }

  const recognizer = mine.engines.stt !== 'browser'
    ? null
    : openRecognizer(mine, mic?.track ?? null, (message) => { void recognizerLost(mine, message) })
  mine.recognizer = recognizer
  mine.heardByHost = mine.engines.stt === 'local'
  own(mine, () => { mine.recognizer?.stop() })
  own(mine, () => { mine.stopMicWatch() })
  own(mine, () => { mine.stopWhisperWatch() })
  // The recognizer can refuse to start above. Nothing more is opened then, and the last session's log is left alone.
  if (mine.ended) return

  const murmur = createMurmur({
    load: (url) => {
      const audio = new Audio()
      audio.preload = 'auto'
      // The page fetches it, because an element cannot show the server the secret of the page. One that does not come is not played.
      voiceFetch(url).then(async (response) => {
        if (!response.ok) return
        const address = URL.createObjectURL(await response.blob())
        own(mine, () => { URL.revokeObjectURL(address) })
        audio.src = address
      }).catch(() => undefined)
      return audio
    },
    volume: () => currentSettings().volume,
    avatar: () => pageFace.view().face?.id ?? '',
    others: () => speakersOf(pageFace.view().face)?.slice(1).map(({ id }) => id) ?? [],
  })
  const session: LiveSession = startLiveSession({
    ear: earOf(mine, recognizer),
    output,
    muted: state.view.muted,
    canInterrupt: () => sensor.bargeIn,
    pauseMs: () => PAUSE_MS[currentSettings().pause],
    say: async (text, heard, chat, facts) => {
      largeFace.over()
      const nth = asked += 1
      const reply = await host.say(mine.hostSession, text, heard, chat, facts, mine.over.signal)
      // Something newer may have been said meanwhile, or the reply be there already.
      if (nth === asked && state.view.state === 'thinking') {
        replying = reply?.avatar
        tellNext()
      }
      return reply?.turn ?? null
    },
    interrupt: (turn, until) => {
      const signal = until === undefined ? mine.over.signal : AbortSignal.any([mine.over.signal, until])
      host.interrupt(mine.hostSession, turn, signal).catch((error: unknown) => {
        // Given up, because what the user said has told it.
        if (until?.aborted !== true) session.notice(reasonOf(error))
      })
    },
    sounding: (turn) => {
      // Without it the two only stop talking to each other, and a host that is gone is noticed by the stream.
      host.sounding(mine.hostSession, turn, mine.over.signal).catch(() => undefined)
    },
    speaker: avatar => avatar === undefined ? speakerOf(pageFace.view().face) : speakerWith(avatar),
    listener: { nod: faceNods, murmur: () => murmur.play(), hush: () => { murmur.hush() }, random: () => Math.random() },
    publish: (view) => {
      if (mine.ended) return
      if (view.state !== 'thinking') replying = undefined
      const next = nextOf(view)
      faceThinks(view.state === 'thinking', next)
      // There will be an answer to say: a face that sleeps is up by then, or at least on its way.
      if (view.state === 'hearing' || view.state === 'thinking') faceExpected()
      setState({ view, next })
    },
    fatal: (message, moved) => {
      if (moved) finish(mine, movedText(), 'moved')
      else finish(mine, message, 'fault')
    },
    log: (line) => { console.debug(line) },
    record: recordLine,
    now: () => performance.now(),
    setTimer: (handler, delayMs) => window.setTimeout(handler, delayMs),
    clearTimer: (id) => { window.clearTimeout(id) },
  })
  mine.session = session
  const gate = openSoundGate(output)
  mine.askForSound = () => { gate.ask() }
  own(mine, () => { gate.close() })

  const watch = guardMic(mine, session)
  /** Why frames went unheard here, as far as the host's record has been told; once says it. */
  const noted = new Set<number>()
  const unheard = (why: number, dead: number): void => {
    if (noted.has(why)) return
    noted.add(why)
    recordLine({ kind: 'mic', turn: session.leftOff().seen, why, how: MIC_HOW.itself, dead: Math.round(dead) })
  }
  // One frame at a time: the detector carries state from each to the next.
  let feeding: Promise<void> = Promise.resolve()
  let wasDeaf = false
  const feed = async (frame: Float32Array, cameAt: number): Promise<void> => {
    if (mine.ended || state.view.muted) return
    const behind = performance.now() - cameAt
    if (behind > MAX_BEHIND_MS) {
      unheard(MIC_WHY.behind, behind)
      return
    }
    const deaf = session.deaf()
    if (deaf !== wasDeaf) sensor.reset()
    wasDeaf = deaf
    if (deaf) return
    const event = await sensor.push(frame)
    // The microphone can go while the detector works, and nothing would end speech begun now.
    if (mine.mic !== null) session.frame(frame, event)
  }
  mine.onFrame = (frame) => {
    // Nobody is there to talk to it, and it is being closed.
    if (isRemotePage() && !isSeen()) return
    const cameAt = performance.now()
    setVoiceLevel(frameLevel(frame))
    watch.frame(frame)
    // A frame that fails must not take every later one with it.
    feeding = feeding.then(() => feed(frame, cameAt)).catch((error: unknown) => {
      console.debug('voice: a microphone frame could not be worked on', error)
      unheard(MIC_WHY.fault, 0)
    })
  }

  const tellLine = (): void => {
    if (isLineSlow()) session.notice(SLOW_LINE)
    else if (state.view.notice === SLOW_LINE) session.notice('')
  }
  own(mine, subscribeLine(tellLine))
  tellLine()

  const pair = followAvatars()
  own(mine, () => { pair.stop() })
  beginWorkerLog()
  beginLiveAgents()
  own(mine, endWorkerLog)
  own(mine, () => { endLiveAgents(mine.parting === 'user' || mine.parting === 'gone') })
  own(mine, host.stream(mine.hostSession, {
    onEvent: (event) => {
      if (event.type === 'worker-log') {
        addWorkerLog(event.entry)
        return
      }
      if (event.type === 'murmur') {
        murmur.take(isLightMode() ? null : event.mark)
        return
      }
      if (event.type === 'worker') noteLiveAgents(event.worker)
      pair.heard(event)
      if (event.type === 'conversation') replying = event.reply?.avatar
      session.host(event)
      tellNext()
      if (event.type === 'conversation') sendRest(mine, session)
    },
    onOpen: (again) => { if (again) session.reconnected() },
    onDrop: () => { session.notice(RECONNECTING) },
    onLost: (message) => { finish(mine, message, 'fault') },
  }))
  if (state.noWhisper) awaitWhisper(mine)
  else if (mic === null) awaitMic(mine, '')
  else if (mic.fellBack) refuse(mine, MIC_FELL_BACK)

  const follow = (): void => {
    void followMic(mine)
    void followEngines(mine)
  }
  own(mine, subscribeVoiceSettings(follow))
  own(mine, watchListening())
  own(mine, subscribeListening(() => { if (getListening().whisper === 'running') mine.lookForWhisper() }))
  // Something may have been changed while all this was opening.
  follow()
}

/**
 * Send what the user said before the page went out of view, now that the host has told what it has of it.
 * @param mine - the session that was taken up.
 * @param session - its controller.
 */
function sendRest(mine: Run, session: LiveSession): void {
  if (rest === null) return
  const { items, at } = rest
  rest = null
  if (mine.resumed && Date.now() - at <= UNSENT_LASTS_MS) session.sendUnsent(items)
  else session.notice(NOT_SENT)
}

/**
 * Where the session is that a request names. The PC's page takes its own back from the
 * phone when it is loaded anew, but the phone leaves with the PC what has gone there.
 * @param request - the request; one that names none asks for whatever there is.
 * @returns `gone` also for a host that cannot hand sessions over, which has ended it itself.
 * @throws {@link VoiceHostError} when the host gave no answer.
 */
async function standingOf({ session }: StartRequest): Promise<Standing> {
  if (session === undefined) return 'there'
  if (!await isRunning(session)) return 'gone'
  return isRemotePage() && await host.taken(session) ? 'moved' : 'there'
}

/**
 * Ask whether the host still has a session.
 * @param session - the session, by any id it has had.
 * @returns whether it has; false also for a host that cannot hand sessions over, which has ended it itself.
 * @throws {@link VoiceHostError} when the host gave no answer.
 */
async function isRunning(session: string): Promise<boolean> {
  try {
    return await host.running(session)
  } catch (error) {
    if (error instanceof VoiceHostError && error.fatal) return false
    throw error
  }
}

/**
 * What to ask the host for now. How far this page got holds only while no other page has
 * had the session since: what came later was told there, and another session counts its
 * turns from the beginning.
 * @param mine - the session.
 * @returns its request, without how far this page got when that does not hold any more.
 */
async function requestNow({ request, leftIn }: Run): Promise<StartRequest> {
  if (request.left === undefined || leftIn === '') return request
  // A host that does not answer this does not answer the start either, which then says so.
  const holds = await isRunning(leftIn).then(async running => running && !await host.taken(leftIn)).catch(() => true)
  return holds ? request : { resume: true }
}

/**
 * Get a session from the host.
 * @param mine - the session, which is given the host's id.
 * @param standing - where the one asked for is.
 * @param ready - settles once it may change hands; a start that has failed before that rejects it.
 * @param earlier - settles once the starts before this one have been answered.
 * @returns whether there is one; false for a request that names one, or a start given up before it was sent, and then nothing was started.
 */
async function claim(mine: Run, standing: Promise<Standing>, ready: Promise<undefined>, earlier: Promise<void>): Promise<boolean> {
  // Read before this one can be ended itself.
  const before = ending
  // A start that reaches the host after this one would take the session away from it.
  await earlier
  if (await standing !== 'there') return false
  await ready
  // One that is to end must not be found again while the host may still have it.
  const over = before !== null && ending !== null
  const request = over && mine.request.session === undefined ? { resume: false } : await requestNow(mine)
  // Taking it over now would take it from the page that is next. When it is to end on
  // the host it is still needed, because only its new id can end it.
  // On the phone it is still the PC's then, and a start that was given up does not touch it.
  if (mine.parting !== null && (mine.parting !== 'user' || isRemotePage())) return false
  try {
    const { session, resumed } = await host.start({ ...request, double: true, triple: true })
    mine.hostSession = session
    mine.resumed = resumed
    // The host ends the one it had when it starts a new one.
    if (!resumed && ending === before) ending = null
    return true
  } catch (error) {
    if (request.session !== undefined && error instanceof VoiceHostError && error.status === NO_SUCH_SESSION) return false
    throw error
  }
}

/**
 * Try something a server that has just been started may not be ready for, again
 * and again and without a word.
 * @param mine - the session it is for; when that ends, so does the trying.
 * @param attempt - what to try.
 * @returns what it came to.
 * @throws what the last attempt threw.
 */
async function patiently<T>(mine: Run, attempt: () => Promise<T>): Promise<T> {
  for (const pause of PATIENCE_MS) {
    try {
      return await attempt()
    } catch (error) {
      if (mine.ended) throw error
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, pause)
        own(mine, () => {
          window.clearTimeout(timer)
          resolve()
        })
      })
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- it can end during the pause.
      if (mine.ended) throw error
    }
  }
  return attempt()
}

/**
 * Wait for the host as {@link patiently} does, and see whether it has the session asked for.
 * @param mine - the session.
 * @param request - the request.
 * @returns as {@link standingOf}; a request that names no session is left to say itself what is wrong with the host.
 */
function standingInTime(mine: Run, request: StartRequest): Promise<Standing> {
  return request.session === undefined
    ? patiently(mine, () => host.running('')).then(() => 'there', () => 'there')
    : patiently(mine, () => standingOf(request))
}

/** How a session is started. */
interface Beginning {
  /** Whether the microphone is to be muted from the beginning. */
  readonly muted: boolean
  /** As in {@link Run.leftIn}. */
  readonly leftIn?: string
  /** Whether nobody pressed for it, so that it waits for a server that is still starting. */
  readonly unasked?: boolean
  /** Gives up this tab's claim to voice, when the caller has it already. */
  readonly letGo?: () => void
}

/**
 * Open everything a session needs and start it. Until the first await it runs
 * inside the caller's press, if there was one, and the speaker is unlocked there.
 * @param request - which session to ask the host for.
 * @param how - how to start it.
 * @returns null once it is on, or how it ended before that.
 */
async function begin(request: StartRequest, how: Beginning): Promise<Parting | null> {
  const { muted, leftIn = '', unasked = false, letGo = claimVoice() } = how
  starts += 1
  // Where there is no audio at all this throws at once; the start then fails below, with its reason.
  const openSpeaker = async (): Promise<void> => { await unlockSpeaker() }
  openSpeaker().catch(() => undefined)
  cancelSpeech()
  const { stt, tts, micDeviceId } = currentSettings()
  const engines: LiveEngines = { stt, tts }
  const mine: Run = {
    ended: false, parting: null, request, leftIn, back: unasked && isRemotePage() && request.session !== undefined,
    releases: [], session: null, output: null, mic: null, micDeviceId, micRefused: false, switchingMic: false,
    stopMicWatch: () => undefined, stopWhisperWatch: () => undefined, lookForWhisper: () => undefined, onFrame: () => undefined, onMicChange: () => undefined,
    askForSound: () => undefined,
    engines, wantedEngines: engines, heardByHost: false, refusal: '', recognizer: null,
    sensor: null, hostSession: '', resumed: false, hostAnswered: Promise.resolve(), over: new AbortController(),
  }
  run = mine
  setState({ ...OFF, phase: 'starting', view: { ...INITIAL_VIEW, muted } })
  const leave = (): void => { finish(mine, '', 'leaving') }
  window.addEventListener('pagehide', leave)
  own(mine, () => { window.removeEventListener('pagehide', leave) })
  own(mine, openFace())
  own(mine, letGo)

  const standing = unasked ? standingInTime(mine, request) : standingOf(request)
  const ready = Promise.withResolvers<undefined>()
  // Nobody waits for it when the start is over before that.
  ready.promise.catch(() => undefined)
  own(mine, () => { ready.resolve(undefined) })
  if (!isRemotePage()) ready.resolve(undefined)
  const claimed = claim(mine, standing, ready.promise, answered)
  mine.hostAnswered = claimed.then(() => undefined, () => undefined)
  answered = mine.hostAnswered

  try {
    // The microphone is not opened for a session that is gone, or that another page has.
    const where = request.session === undefined ? 'there' : await standing
    if (where !== 'there') {
      finish(mine, where === 'moved' ? movedText() : '', where)
      return mine.parting
    }
    if (mine.ended) return mine.parting
    const inTime = <T>(attempt: () => Promise<T>): Promise<T> => unasked ? patiently(mine, attempt) : attempt()
    // Another browser may have been told since who is to listen.
    const hearing = lookWhoListens().then(() => {
      const { stt: hearsWith } = currentSettings()
      mine.engines = { ...engines, stt: hearsWith }
      mine.wantedEngines = mine.engines
      return inTime(() => canHear(hearsWith))
    })
    const opening = hearing.then(async (hears) => {
      if (mine.ended) return null
      if (!hears) {
        setState({ noWhisper: true, typesOnly: mine.engines.stt === 'none' })
        return null
      }
      const opened = await (mine.back ? openPhoneMic(mine, MIC_BACK_MS) : openFirstMic(mine))
      mine.mic = opened
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- it can end while the microphone opens.
      if (mine.ended) opened?.stop()
      else if (muted) opened?.setMuted(true)
      return opened
    })
    // After it, so that both are answered by the one time the host is asked.
    const voiced = hearing.then(() => inTime(() => checkSpeaking(engines.tts)))
    // Before the session is taken from the PC. There it is taken at once, which is sooner.
    Promise.all([opening, voiced]).then(() => { ready.resolve(undefined) }, ready.reject)
    // Side by side: each takes a noticeable part of a second on its own.
    const [, sensor, found] = await Promise.all([
      opening,
      openSpeechSensor(speechModel, (reason) => {
        if (!mine.ended) setState({ noBargeIn: reason })
      }),
      claimed,
      voiced,
    ])
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- it can end while all this opens.
    if (mine.ended) return mine.parting
    if (!found) {
      finish(mine, '', 'gone')
      return mine.parting
    }
    mine.sensor = sensor
    connect(mine, mine.mic, sensor)
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- the recognizer can refuse to start inside `connect`.
    if (!mine.ended) setState({ phase: 'on', engines: mine.engines })
  } catch (error) {
    finish(mine, reasonOf(error), 'fault')
  }
  return mine.parting
}

/**
 * Take up the session the host has, or start one when it has none, with what is left of
 * the last one here.
 * @param how - whether nobody pressed for it, and the claim to voice that the caller has.
 */
async function takeUp(how: Pick<Beginning, 'unasked' | 'letGo'> = {}): Promise<void> {
  const { muted = false, left, session = '' } = interrupted ?? {}
  await begin({ resume: true, ...left === undefined ? {} : { left } }, { muted, leftIn: session, ...how })
}

/**
 * Take up the session the host has, or start one when it has none. Call it from
 * the press itself, because the browser lets a press open the speaker. Does nothing
 * while one is on.
 * @returns settles once it is on, or once it has failed and said why.
 */
export async function startLiveVoice(): Promise<void> {
  if (run === null) await takeUp()
}

/**
 * End the session, with its worker, and start a new one. Call it from the press
 * itself, as above. The microphone stays muted if it is.
 * @returns settles once the new one is listening, or once it has failed and said why.
 */
export async function renewLiveVoice(): Promise<void> {
  const { muted } = state.view
  if (run !== null) finish(run, '', 'user')
  await begin({ resume: false }, { muted })
}

/**
 * End the talk on this page. The host keeps the session with its worker, whose work goes
 * on, and the next start on any page takes it up again. Voice stays off here until then,
 * or until the page is loaded anew.
 * @returns settled already: nothing waits for the host.
 */
export function stopLiveVoice(): Promise<void> {
  if (run !== null) finish(run, '', 'hungUp')
  return Promise.resolve()
}

/** Wait until somebody can see the page, which one in a background tab or loaded ahead of time is not. */
function untilSeen(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (document.visibilityState !== 'visible' && !signal.aborted) return
      document.removeEventListener('visibilitychange', look)
      resolve()
    }
    document.addEventListener('visibilitychange', look)
    signal.addEventListener('abort', look)
    look()
  })
}

/**
 * Whether another page has taken over the session that was on here last. A tab of this
 * browser is known by its claim, but the phone by nothing else.
 * @returns false also when none was on here, or the host gives no answer, which the start then tells.
 */
async function isTakenOver(): Promise<boolean> {
  const { session = '' } = interrupted ?? {}
  return session !== '' && await host.taken(session).catch(() => false)
}

/**
 * Start voice although nobody pressed for it, because the page was loaded, once somebody
 * sees it: with the session the host has, or a new one. Nothing happens while voice is on,
 * while another page has it, where the user has turned it off, or when they were quicker
 * themselves. Nor does it on the phone, in a frame or in a browser that a script drives:
 * it would take the session away from where the user talks.
 * @param signal - aborted when the page is taken out.
 * @returns settles once voice is on, has failed and said why, or is not to start.
 */
export async function startByItself(signal: AbortSignal): Promise<void> {
  if (isRemotePage() || window.top !== window.self || navigator.webdriver) return
  const before = starts
  const wanted = (): boolean =>
    !signal.aborted && starts === before && state.phase === 'off' && currentSettings().startWithPage
  await untilSeen(signal)
  if (!wanted() || await isTakenOver()) return
  const letGo = await claimFreeVoice()
  if (letGo === null) return
  if (wanted()) await takeUp({ unasked: true, letGo })
  else letGo()
}

/**
 * Keep the session while pages come and go: take up again what the page before has
 * left, now and whenever the browser brings this page back, and leave it to the next
 * one when this module is replaced. A page that was loaded and finds nothing left, or a
 * session the host does not have any more, starts voice by itself
 * ({@link startByItself}). A module that only took the place of another one does so
 * only if voice was on: what the user has ended stays off until the next load.
 *
 * On the phone a page that comes back into view does the same, and one that is loaded finds
 * what the phone has thrown away, but voice starts there only for a session that is still
 * this phone's. Nothing says beforehand that the page will be thrown away, so it leaves word
 * for as long as voice is on. As it goes out of view it closes the microphone; what was said
 * into it before is still sent.
 * @returns leaves the session, and looks for none any more.
 */
export function keepLiveVoice(): () => void {
  const page = window as unknown as Record<symbol, boolean | undefined>
  const out = new AbortController()
  /** The value of {@link starts} while a start of its own waits for its moment; null while none does. */
  let waitingAt: number | null = null
  const arrive = async (loaded: boolean): Promise<void> => {
    const marker = takeLiveMarker(markerStorage())
    if (run !== null) return
    // A start that the phone threw away before the host had answered it may be long ago, and would take what the PC has by now.
    if (marker !== null && !(loaded && isRemotePage() && marker.session === '')) {
      const { session, left, muted } = marker
      const request: StartRequest = { resume: true, ...session === '' ? {} : { session }, ...left === undefined ? {} : { left } }
      if (await begin(request, { muted, unasked: true }) !== 'gone') return
    } else if (!loaded) {
      return
    }
    waitingAt = starts
    await startByItself(out.signal)
    waitingAt = null
  }
  const shown = (event: PageTransitionEvent): void => { if (event.persisted) void arrive(false) }
  window.addEventListener('pageshow', shown)
  /** The session the page had when it went out of view. */
  let away: Run | null = null
  let awayAt = 0
  const word = (): void => { if (run !== null) leaveWord(run, state.view.muted, leftOff(run)) }
  const turned = (): void => {
    if (!isSeen()) {
      away = run
      awayAt = Date.now()
      word()
      // One that is still starting must not open the microphone now.
      if (run?.session === null) finish(run, '', 'leaving')
      else if (run?.session != null && run.mic !== null) dropMic(run, run.session)
      return
    }
    // Word that is too old is gone, and voice with it.
    if (run !== null && run === away) {
      const items = isLightMode() ? run.session?.unsent() ?? [] : []
      if (items.length > 0) rest = { items: [...rest?.items ?? [], ...items], at: awayAt }
      finish(run, '', takeLiveMarker(markerStorage()) === null ? 'hungUp' : 'leaving')
    }
    away = null
    void arrive(false)
  }
  let forgetWord = (): void => undefined
  if (isRemotePage()) {
    document.addEventListener('visibilitychange', turned)
    forgetWord = subscribeLiveVoice(() => { if (state.phase === 'on') word() })
  }
  const loaded = page[PAGE_MARK] !== true
  page[PAGE_MARK] = true
  void arrive(loaded)
  return () => {
    window.removeEventListener('pageshow', shown)
    document.removeEventListener('visibilitychange', turned)
    forgetWord()
    // One that has not come about is left to the module that comes next. One that has may be what the user ended.
    if (waitingAt === starts) page[PAGE_MARK] = false
    out.abort()
    if (run !== null) finish(run, '', 'leaving')
  }
}

/** Mute the microphone, or open it again. */
export function toggleLiveMute(): void {
  const mine = run
  if (mine?.session == null) return
  const on = !state.view.muted
  mine.mic?.setMuted(on)
  mine.recognizer?.setMuted(on)
  mine.sensor?.reset()
  mine.session.setMuted(on)
  if (on) setVoiceLevel(0)
}

/**
 * Switch "Chat only", in which nothing that is said reaches the worker. The state
 * moves when the host says so; until then, and on a host without the mode, it stands.
 * @returns settles once the host has taken it, or the reason it did not is on show.
 */
export async function toggleLiveChatOnly(): Promise<void> {
  const mine = run
  const { chatOnly } = state.view
  if (mine?.session == null || chatOnly === null) return
  try {
    await host.chatOnly(mine.hostSession, !chatOnly)
  } catch (error) {
    mine.session.notice(`Couldn’t switch Chat only ${chatOnly ? 'off' : 'on'}: ${reasonOf(error)}`)
  }
}

/**
 * Silence the reply being spoken and any that is on its way, as speaking over it
 * does. The conversation goes on, and so does the worker.
 */
export function stopLiveTalking(): void {
  run?.session?.stopTalking()
}

/**
 * Say something to the voice by typing it. It is a turn like one that was spoken,
 * so it interrupts, and it needs no microphone. If the host does not take it, the
 * reason is on show as for a spoken one.
 * @param text - what the user typed.
 * @returns false when there is no session to say it to, so that the text can be kept.
 */
export function sayToLiveVoice(text: string): boolean {
  if (run?.session == null) return false
  run.session.typed(text)
  return true
}

/**
 * Answer what the worker is asking.
 * @param askId - the ask.
 * @param answer - the user's choice.
 * @returns settles once the host has taken it, or the reason it did not is on show.
 */
export async function answerLiveAsk(askId: string, answer: AskAnswer): Promise<void> {
  const mine = run
  if (mine?.session == null) return
  try {
    await host.answer(mine.hostSession, askId, answer)
    mine.session.askAnswered(askId)
  } catch (error) {
    if (error instanceof VoiceHostError && error.status === ALREADY_CLOSED) {
      mine.session.askAnswered(askId)
      mine.session.notice('That request was already closed.')
      return
    }
    mine.session.notice(`Couldn’t answer that: ${reasonOf(error)}`)
  }
}

/** Stop what the worker is doing; the conversation goes on. */
export async function stopLiveWork(): Promise<void> {
  const mine = run
  if (mine?.session == null) return
  try {
    await host.stopWorker(mine.hostSession)
  } catch (error) {
    mine.session.notice(`Couldn’t stop the work: ${reasonOf(error)}`)
  }
}

/**
 * Hand the worker what the user typed. It takes no turn: a reply being spoken
 * and an utterance being heard go on. A refusal ends nothing either, whatever
 * its reason, because the conversation does not depend on this route.
 * @param text - the typed text.
 * @returns '' once the host has taken it, and otherwise why it did not.
 */
export async function sendToLiveWorker(text: string): Promise<string> {
  const mine = run
  if (mine?.session == null) return 'Voice has ended, so this was not sent.'
  try {
    await host.sendWorker(mine.hostSession, text)
    return ''
  } catch (error) {
    return reasonOf(error)
  }
}

/**
 * Read what one of the worker's agents did. A failure ends nothing, as above.
 * @param agent - the agent's id.
 * @param after - the newest entry already here; 0 for none.
 * @param signal - gives the request up.
 * @returns the agent's state and the newer entries.
 * @throws {@link VoiceHostError} with the reason there is no answer.
 */
export async function readLiveAgent(agent: string, after: number, signal: AbortSignal): Promise<AgentLogPage> {
  const mine = run
  if (mine?.session == null) throw new VoiceHostError(VOICE_ENDED, true)
  return host.agentLog(mine.hostSession, agent, after, signal)
}

/** Take down the reason the last session stopped here. */
export function dismissLiveProblem(): void {
  setState({ problem: '', fate: 'ended' })
}
