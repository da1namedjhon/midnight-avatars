/**
 * The live voice session's side of the server: the `/voice-agent/*` posts
 * and the event stream the replies, the worker's news and its questions arrive
 * on, what each of the worker's agents did, and the models the two processes run
 * on, which can be read and changed with no session at all.
 *
 * The host also keeps the session's "Chat only" mode, in which nothing that is said
 * reaches the worker. It reports the mode as an event of its own, first of all on
 * every connection. An older host never does, and has no such mode.
 *
 * The host keeps a session until it is told to end it, whatever becomes of the
 * page. Another page can take it over, and it has another id from then on: what
 * the page before still asks for is refused with 410, and its stream ends with an
 * `error` that says `moved`.
 *
 * The host writes down when each step of a turn came, without any words. What only
 * the page knows of that ({@link recordLine}) goes along with its next request, in a
 * header of its own, so that it is no request more and no part of what is asked.
 *
 * Everything off the wire is read field by field in {@link parseHostEvent};
 * a frame that does not say what its event name promises is dropped. The
 * stream's own failures and the host's `error` event share one name on an
 * `EventSource`, and carrying data is what tells them apart.
 *
 * **Several avatars.** Every start says that this page can play two, and three ({@link StartRequest.triple}). While more than one
 * talk, the host says who
 * has which sentence ({@link SpokenBy}), and it begins turns that nobody has asked for here (`follows`). It writes the next of
 * them only once it has been told that the last one sounds ({@link VoiceHost.sounding}). An older host does none of this.
 *
 * **Light mode.** An utterance, an interruption and the word that a turn sounds go again when the phone's line loses them
 * (`voice-line.ts`). The last two may arrive twice, since they name their turn. An utterance must not: the host would answer
 * the same words two times. It gives its requests no marks to know one by, but it tells every new stream the last lines of the
 * conversation. So before an utterance goes again the page asks there whether the host has it already ({@link timesLast}).
 *
 * `fetch` and the `EventSource` constructor arrive as arguments, so the module
 * loads without a page.
 */

import type { PieceClock } from './voice-clock.ts'
import type { FaceStart } from './voice-face.ts'
import { FACE_PLACES } from './voice-face-host.ts'
import { fetchWhole, LineError, persevere } from './voice-line.ts'
import type { Attempt } from './voice-line.ts'
import type { MicDeath } from './voice-live-mic-watch.ts'
import type { Fetch } from './voice-local.ts'
import type { MurmurMark } from './voice-live-murmur.ts'
import type { SentenceMood, SentenceSource, SoundMark, SpokenBy } from './voice-live-output.ts'
import { isRemotePage } from './remote-page.ts'
import { isLightMode } from './voice-settings.ts'

/** Where the background Claude Code session stands. */
export type WorkerState = 'idle' | 'working' | 'asking' | 'failed'

/** One sub-agent the worker has running. */
export interface WorkerHelper {
  readonly id: string
  /** What it was started for. */
  readonly description: string
  /** The kind of agent, e.g. `Explore`; '' when the host does not say. */
  readonly type: string
  /** The full name of the model it runs on; '' until the host knows it. */
  readonly model: string
  /** When its latest run started, in epoch ms on the host's clock; absent from an older host. */
  readonly startedAt?: number
}

/** Where a sub-agent stands. */
export type AgentState = 'running' | 'done' | 'failed' | 'stopped'

/** One sub-agent that is over. */
export interface EndedHelper extends WorkerHelper {
  readonly state: Exclude<AgentState, 'running'>
  /** When that run ended, on the same clock; absent from an older host. */
  readonly endedAt?: number
}

/**
 * The latest sub-agents that ran beside one another: from one that started while
 * none ran to the moment none of them runs any more. Times are as above.
 */
export interface HelperBatch {
  /** How many it has had. */
  readonly count: number
  readonly startedAt: number
  /** Absent while one of them runs. */
  readonly endedAt?: number
}

export interface WorkerStatus {
  readonly state: WorkerState
  /** What it was asked to do. */
  readonly task: string
  /** What it is doing right now, e.g. the tool it is running. */
  readonly activity: string
  /** The Claude Code conversation it runs in, which a terminal can resume; '' before it has one. */
  readonly sessionId: string
  /** The folder it works in, a Linux path when Claude Code runs in WSL; '' from a host that does not say, or not before the first task. */
  readonly cwd: string
  /** The full name of the model Claude Code reports it runs on; absent until it has, and from an older host. */
  readonly model?: string
  /** The effort of the work under way; absent at rest, while the host does not know it, and from an older host. */
  readonly effort?: string
  /** The sub-agents running now, oldest first; absent when there is none, and from an older host. */
  readonly helpers?: readonly WorkerHelper[]
  /** How many more are running than {@link helpers} lists; absent when it lists them all. */
  readonly moreHelpers?: number
  /** The sub-agents that are over and whose logs the host still has, the last one to end first; absent as above. */
  readonly endedHelpers?: readonly EndedHelper[]
  /** How many more are over, whose logs are gone; absent when there is none. */
  readonly moreEndedHelpers?: number
  /** Absent before the first sub-agent, and from an older host. */
  readonly batch?: HelperBatch
  /** What the host's clock said when it sent this, in epoch ms; absent as above. */
  readonly now?: number
  /**
   * The terminal of the server that Claude Code is on the screen of;
   * absent while it has no screen, and from an older host. A model change gives it another.
   */
  readonly terminal?: { readonly id: string }
  /** Why the last task is waiting or was turned away, in words for the user; absent when none is. */
  readonly held?: { readonly reason: string }
}

/** Something the worker cannot go on without. */
export interface WorkerAsk {
  readonly askId: string
  readonly kind: 'permission' | 'question'
  readonly title: string
  readonly detail: string
  /** The answers a question offers; empty for a permission and for an open question. */
  readonly options: readonly string[]
  /** Whether a yes that is spoken can allow it; absent from a host that does not say. */
  readonly byVoice?: boolean
}

/**
 * What one entry of the worker's log is: a task handed over or an answer typed,
 * something Claude wrote, a tool call, a tool's output, a tool call or a turn
 * that failed, or the end of some work.
 */
export type WorkerLogKind = 'task' | 'text' | 'tool' | 'output' | 'error' | 'done'

/** One entry of the worker's log, already clipped and cleaned by the host. */
export interface WorkerLogEntry {
  /** Counts up by one within a session, so a repeated entry is known by it. */
  readonly id: number
  readonly kind: WorkerLogKind
  readonly text: string
  /** The command, path or address of a tool call; the question, for an answer typed; '' when there is none. */
  readonly detail: string
}

/** What the host answers about one sub-agent. */
export interface AgentLogPage {
  readonly state: AgentState
  /** The entries that were asked for, oldest first. */
  readonly entries: readonly WorkerLogEntry[]
}

/** One line of the conversation, as the host has it. */
export interface ConversationLine {
  readonly who: 'you' | 'voice'
  readonly text: string
  /** The id of the avatar that said it; absent for the user, for a line from when one avatar talked, and from an older host. */
  readonly avatar?: string
}

/** How far a page had got when it let go of a session, so that the next one is told the rest. */
export interface LeftOff {
  /** The last turn it had received anything of; 0 for none. */
  readonly seen: number
  /** The news turns up to that one of which something was still to be spoken. */
  readonly untold: readonly number[]
}

/** One event off the host's stream. */
export type HostEvent =
  | {
    readonly type: 'sentence'
    readonly turn: number
    readonly index: number
    readonly text: string
    readonly source: SentenceSource
    readonly mood: SentenceMood
    /** Which avatar says it; absent while one talks, and from an older host. */
    readonly by?: SpokenBy
    /** The turn it goes on from, when the host has begun this one itself, so that no utterance is answered with it. */
    readonly follows?: number
  }
  | {
    /** The avatar makes a sound, of which there is a recording. An older host never sends it. */
    readonly type: 'sound'
    readonly turn: number
    /** The sentence it goes before. */
    readonly index: number
    readonly source: SentenceSource
    readonly sound: SoundMark
    /** As for a sentence. */
    readonly by?: SpokenBy
    /** As for a sentence. */
    readonly follows?: number
  }
  | {
    /** What the avatar may murmur with while the user is telling something. An older host never sends it. */
    readonly type: 'murmur'
    /** Null for nothing. */
    readonly mark: MurmurMark | null
  }
  | {
    readonly type: 'turn-end'
    readonly turn: number
    /** The host stopped the turn before the model had finished it. News it stopped it tells again later, once. */
    readonly interrupted?: true
    /** As for a sentence. Such a turn can end without one. */
    readonly follows?: number
  }
  | {
    readonly type: 'mode'
    /** Whether nothing that is said now reaches the worker. */
    readonly chatOnly: boolean
  }
  | { readonly type: 'worker'; readonly worker: WorkerStatus }
  | { readonly type: 'worker-log'; readonly entry: WorkerLogEntry }
  | { readonly type: 'ask'; readonly ask: WorkerAsk }
  | { readonly type: 'ask-closed'; readonly askId: string }
  | {
    /** Sent once to each connection, and never by an older host. */
    readonly type: 'conversation'
    /** The newest lines, oldest first; they take the place of any the page has. */
    readonly lines: readonly ConversationLine[]
    /** The turn that answers the user right now; once it has `begun`, its sentences so far are among the lines. */
    readonly reply?: {
      readonly turn: number
      readonly begun: boolean
      /** The id of the avatar that has it; absent while one talks. */
      readonly avatar?: string
    }
  }
  | {
    readonly type: 'error'
    readonly message: string
    /** Whether this page can do nothing more with the session. */
    readonly fatal: boolean
    /** That is because another page has it now. */
    readonly moved?: true
  }

/** The events the conversation turns on: all but the worker's log, which only its pane reads, and what there is to murmur with. */
export type ConversationEvent = Exclude<HostEvent, { type: 'worker-log' | 'murmur' }>

/**
 * The answer to one {@link WorkerAsk}: a permission's yes or no, or a question's
 * answer text. A request with several questions arrives as several asks, so
 * each answer is one text.
 */
export type AskAnswer = { readonly allow: boolean } | { readonly answers: string }

/** The model settings every host keeps: who talks, how hard it thinks, and who works. */
type LongKnownSetting = 'frontModel' | 'frontEffort' | 'workerModel'

/** All of them. An older host does not have how hard the worker thinks, nor those of the second or the third avatar. */
export type ModelSetting = LongKnownSetting | 'workerEffort' | 'secondModel' | 'secondEffort' | 'thirdModel' | 'thirdEffort'

/** One model setting. An empty value leaves the choice to Claude Code. */
export interface ModelChoice {
  readonly value: string
  /** What the server is configured with, which stands until another is chosen. */
  readonly default: string
  /** Every value the host takes. */
  readonly options: readonly string[]
}

export type VoiceModels = Readonly<Record<LongKnownSetting, ModelChoice> & Partial<Record<ModelSetting, ModelChoice>>>

/**
 * Why an utterance went out when it did; `SENT_WHY` in the host's `turn-record.ts` lists the same.
 * - `pause`: the pause was over, and its text stood still;
 * - `still`: the pause was over before that, and it went out as soon as its text stood still;
 * - `limit`: its text had not caught up with the voice, or still changed, for as long as may be waited for that;
 * - `cap`: it had lasted as long as one may;
 * - `rest`: it is words of the one before that came after that was sent;
 * - `turn`: it sounded finished and its text is whole, so the short wait was enough;
 * - `open`: it sounded unfinished or its text ends openly, so it waited longer than the pause.
 */
export type SentWhy = 'pause' | 'still' | 'limit' | 'cap' | 'rest' | 'turn' | 'open'

/** What an utterance looked like here, in ms before it is sent unless said otherwise. */
export interface Speech {
  /** The voice began. */
  readonly began: number
  /** It last stopped. */
  readonly ended: number
  /** How long after it began its first recognized text came, in ms; absent when the host transcribes. */
  readonly textAfter?: number
  /** How many words that text had. */
  readonly textWords?: number
  /** How many recognized words came too late for the utterance before, or while nobody spoke, and were thrown away. */
  readonly late?: number
  /** How many of those the user was asked to say again; the others may have been the speaker's. */
  readonly lost?: number
  /** How many utterances before it were given up, because no word of them came. */
  readonly unread?: number
  /** How many of its own words came before it can have had any, so that they are the rest of the utterance before. */
  readonly carried?: number
  /** Why it went out when it did; absent for a typed one. */
  readonly why?: SentWhy
  /** The wait it had earned by its text, or by how finished it sounded, in ms from when the voice stopped. */
  readonly pause?: number
  /**
   * When its words last changed, in ms after the voice stopped: how far the text ran behind the
   * voice. Below zero when the recognizer had shown nothing new since, so that the end was missing.
   */
  readonly textLast?: number
  /** How long the voice was on while the recognizer was between two of its runs, which hears nothing. */
  readonly gap?: number
  /** How finished it sounded when the host was first asked during the silence at its end, 0 to 1; absent without an answer. */
  readonly turnP1?: number
  /** The same when it was asked again. */
  readonly turnP2?: number
  /** The longest that one of these answers took, in ms. */
  readonly turnMs?: number
  /** How many pauses of 600 ms or more it had, after which the voice went on; absent for none, and with the browser's recognizer. */
  readonly pauses?: number
  /** The longest of them, in ms. */
  readonly pauseMax?: number
  /** How many of them sounded finished; 0 says that they were scored and none did, and it is absent when none was scored. */
  readonly pausesDone?: number
}

/** What goes with an utterance besides its words and what was heard before it. */
export interface SayFacts {
  /** Whether the reply before it was dropped because the user went on speaking before any of it sounded. */
  readonly unheard?: boolean
  /** Whether the user has pressed Stop on a reply since the utterance before. */
  readonly stopped?: boolean
  /** Of several avatars: the turn the user spoke over, whose audible words go along as what was heard; absent for none. */
  readonly cut?: number
  /** Of several avatars: the replies of which something had arrived and nothing has sounded; absent for none. */
  readonly dropped?: readonly number[]
  /** For the host's record only. */
  readonly speech?: Speech
}

/** What the host knows of a reply when it takes an utterance. */
export interface ReplyToCome {
  readonly turn: number
  /** The id of whichever of several avatars answers; absent while one talks, and from an older host. */
  readonly avatar?: string
}

/**
 * One line for the host's record of the turns: numbers, and never a word. The host
 * keeps the kinds and the numbers that `PAGE_LINES` in its `turn-record.ts` lists, so
 * a new kind is one more member here and one more entry there.
 */
export type PageLine = {
  /**
   * - `sound`: the first of the turn became audible;
   * - `cut`: the user spoke over it, or something of it could not be spoken;
   * - `stopped`: they stopped it by hand, whether or not it had sounded;
   * - `unheard`: they went on speaking before any of it had sounded;
   * - `listened`: they only showed that they were listening to it;
   * - `murmured`: the avatar did so while they were telling something after it. The host then gives another recording for that.
   */
  readonly kind: 'sound' | 'cut' | 'stopped' | 'unheard' | 'listened' | 'murmured'
  readonly turn: number
} | {
  /** Speech began with a piece of the turn while the face was up or waited for; how, is in the numbers. */
  readonly kind: 'face'
  readonly turn: number
} & FaceStart | {
  /** The microphone was dead, or was not listened to, while nobody had muted it; `turn` is the last one before that. */
  readonly kind: 'mic'
  readonly turn: number
} & MicDeath | {
  /** How a piece of speech ran against the page's clock; see {@link recordPiece}. */
  readonly kind: 'clock'
  readonly turn: number
} & PieceClock

/** Lines kept for the next request; the oldest give way, since hours of news can pass without one. */
const MAX_RECORD_LINES = 50
/**
 * Of those, the most that may be `clock` lines. They are the longest, there is one for each piece of speech, and
 * the host takes nothing at all of a header above 8192 characters. They also give way to every other kind.
 */
const MAX_CLOCK_LINES = 30
let recordLines: readonly { readonly at: number; readonly line: PageLine }[] = []
/** The turn of the last `sound` line of this session. */
let lastSound: number | undefined

/**
 * Add a line to the host's record. It is stamped now, and goes out with the next request about the session.
 * @param line - what became of a turn.
 */
export function recordLine(line: PageLine): void {
  if (line.kind === 'sound') lastSound = line.turn
  const lines = [...recordLines, { at: Date.now(), line }]
  const clocks = lines.filter(one => one.line.kind === 'clock')
  const room = Math.min(MAX_CLOCK_LINES, Math.max(0, MAX_RECORD_LINES - (lines.length - clocks.length)))
  const dropped = new Set(clocks.slice(0, Math.max(0, clocks.length - room)))
  recordLines = lines.filter(one => !dropped.has(one)).slice(-MAX_RECORD_LINES)
}

/**
 * Add what was measured of a piece of speech. It counts to the turn that began to sound last, since the
 * player knows of none; before one has, there is no line.
 * @param piece - what was measured.
 */
export function recordPiece(piece: PieceClock): void {
  if (lastSound !== undefined) recordLine({ kind: 'clock', turn: lastSound, ...piece })
}

/**
 * Take what there is for the record.
 * @param speech - the utterance the request sends, if it sends one.
 * @returns the header that carries it, or none when there is nothing.
 */
function recordHeader(speech: Speech | undefined): Record<string, string> {
  const now = Date.now()
  const lines = recordLines.map(({ at, line }) => ({ ...line, ago: now - at }))
  recordLines = []
  return speech === undefined && lines.length === 0 ? {} : { 'x-voice-record': JSON.stringify({ speech, lines }) }
}

/** A refused or failed request, and whether the session can outlive it. */
export class VoiceHostError extends Error {
  /**
   * @param message - what to show the user.
   * @param fatal - whether the session is over: the host has no such session, or no live voice.
   * @param status - the HTTP status, or 0 when there was no answer to take one from.
   */
  constructor(message: string, readonly fatal: boolean, readonly status = 0) {
    super(message)
    this.name = 'VoiceHostError'
  }
}

const ABSENT = 'Live voice is not loaded. Restart the app.'
/** The server answers only the PC it runs on, and refuses every other page. */
const NOT_THIS_PC = 'Only the PC that the app runs on can do this.'
/** The same on the phone, whose page offers only what it may do: there something is wrong on the PC. */
const PHONE_REFUSED = 'The PC refused this request of the phone. Restart the app there, and load this page again.'
export const UNREACHABLE = 'The app’s server does not answer. Is it still running?'
const LOST = 'The connection to the app’s server is lost. Is it still running?'
/** What the host answers under an id a session had before it was handed over. */
const HANDED_OVER = 410
/** How long one request may hang; `start` is exempt, because a cold process takes what it takes. */
const POST_TIMEOUT_MS = 10_000
/** What the model controls say on a server that has no such setting. */
const NO_MODELS = 'The app’s server cannot change the models. Restart the app to choose them here.'
/** What the message box says on a server that takes no typed messages. */
const NO_TYPING = 'The app’s server takes no typed messages. Restart the app to type to Claude Code here.'
/** What the "Chat only" button says on a server that has no such mode. */
const NO_CHAT_ONLY = 'The app’s server has no Chat only. Restart the app to use it.'
/** What an agent's view says on a server that keeps no logs of agents. */
const NO_AGENT_LOGS = 'The app’s server does not keep what agents do. Restart the app to follow them here.'
/** What it says when the host has dropped that log to make room for newer ones. */
const AGENT_GONE = 'The app’s server no longer keeps what this agent did.'
/** How long the browser may keep retrying a dropped stream before the session is called over. */
const STREAM_GIVE_UP_MS = 20_000
/** The same in Light mode: longer than what was said last is tried for, which would be lost with the session. */
const LIGHT_STREAM_GIVE_UP_MS = 120_000
/** How much of a line of the conversation is compared. The host shortens a long one, whose beginning stays as it was said. */
const LINE_HEAD = 250
/** How long after the host was asked for an utterance it is asked once more: the words may be right behind the first question. */
const LOOK_AGAIN_MS = 300

/** What the models are asked for with: also about the second and the third avatar. An older host ignores what it does not know. */
const CONFIG = 'config?double=1&triple=1'

const EVENT_NAMES = ['sentence', 'sound', 'murmur', 'turn-end', 'mode', 'worker', 'worker-log', 'ask', 'ask-closed', 'conversation', 'error'] as const
type EventName = typeof EVENT_NAMES[number]

/**
 * One string field of a decoded frame.
 * @param record - the frame.
 * @param key - the field.
 * @returns the string, or '' when it is absent or something else.
 */
function text(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  return typeof value === 'string' ? value : ''
}

/**
 * Ask one route and read its JSON answer.
 * @param fetchFn - the page's fetch; the routes are same-origin and relative.
 * @param route - the path under `/voice-agent/`.
 * @param init - the request.
 * @param absent - what to say when the server has no such route.
 * @returns the answer's fields.
 * @throws {@link VoiceHostError} for everything but a 2xx JSON answer; a {@link LineError} of `fetchFn` as it is.
 */
async function ask(fetchFn: Fetch, route: string, init: RequestInit, absent = ABSENT): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetchFn(`/voice-agent/${route}`, init)
  } catch (error) {
    if (error instanceof LineError) throw error
    throw new VoiceHostError(UNREACHABLE, false)
  }
  // Content type before status: a web server may answer a path it does not know with the page itself.
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) {
    const refusal = isRemotePage() ? PHONE_REFUSED : NOT_THIS_PC
    throw new VoiceHostError(response.status === 403 ? refusal : absent, true, response.status)
  }
  const answer = await response.json() as Record<string, unknown>
  if (response.ok) return answer
  // 403 is a page that is not on this PC, 404 and 410 a session the host no longer has.
  const fatal = response.status === 403 || response.status === 404 || response.status === 410
  throw new VoiceHostError(text(answer, 'error') || `Voice host error ${response.status}`, fatal, response.status)
}

/** The request that posts a JSON body, with any further headers. */
function posting(body: object, headers: Record<string, string> = {}): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }
}

/** What will answer an utterance, off the answer to the request that sent it. */
function comingOf(answer: Record<string, unknown>): ReplyToCome {
  const { turn } = answer
  if (typeof turn !== 'number') throw new VoiceHostError('The app’s server gave the reply no turn', false)
  return { turn, ...avatarOf(answer) }
}

/**
 * Read the model settings off an answer.
 * @param answer - the host's JSON.
 * @returns the settings.
 * @throws {@link VoiceHostError} when one is missing that no host with this route leaves out.
 */
function readModels(answer: Record<string, unknown>): VoiceModels {
  const one = (setting: ModelSetting): ModelChoice => {
    const entry = answer[setting]
    if (typeof entry !== 'object' || entry === null) throw new VoiceHostError(NO_MODELS, true)
    const record = entry as Record<string, unknown>
    const options = Array.isArray(record.options) ? (record.options as unknown[]).filter(option => typeof option === 'string') : []
    return { value: text(record, 'value'), default: text(record, 'default'), options }
  }
  return {
    frontModel: one('frontModel'), frontEffort: one('frontEffort'), workerModel: one('workerModel'),
    ...answer.workerEffort === undefined ? {} : { workerEffort: one('workerEffort') },
    ...answer.secondModel === undefined || answer.secondEffort === undefined
      ? {}
      : { secondModel: one('secondModel'), secondEffort: one('secondEffort') },
    ...answer.thirdModel === undefined || answer.thirdEffort === undefined
      ? {}
      : { thirdModel: one('thirdModel'), thirdEffort: one('thirdEffort') },
  }
}

/**
 * Read which models the voice processes run on. Needs no session.
 * @param fetchFn - the page's fetch.
 * @returns the settings.
 * @throws {@link VoiceHostError} saying why they cannot be changed here, an older server included.
 */
export async function fetchVoiceModels(fetchFn: Fetch): Promise<VoiceModels> {
  return readModels(await ask(fetchFn, CONFIG, { signal: AbortSignal.timeout(POST_TIMEOUT_MS) }, NO_MODELS))
}

/**
 * Choose a model or the effort, for the running session and every later one.
 * @param fetchFn - the page's fetch.
 * @param setting - the setting to change.
 * @param value - one of its {@link ModelChoice.options}.
 * @returns the settings as they now stand.
 * @throws {@link VoiceHostError} when the host refused it; nothing has changed then.
 */
export function chooseVoiceModel(fetchFn: Fetch, setting: ModelSetting, value: string): Promise<VoiceModels> {
  return chooseVoiceModels(fetchFn, { [setting]: value })
}

/**
 * Choose several at once, so that none of them holds without the others.
 * @param fetchFn - the page's fetch.
 * @param values - the settings to change, each with one of its {@link ModelChoice.options}.
 * @returns the settings as they now stand.
 * @throws {@link VoiceHostError} when the host refused it; nothing has changed then.
 */
export async function chooseVoiceModels(fetchFn: Fetch, values: Partial<Record<ModelSetting, string>>): Promise<VoiceModels> {
  // It arrives also when the page is loaded again right after a press.
  const init = { ...posting(values), keepalive: true, signal: AbortSignal.timeout(POST_TIMEOUT_MS) }
  return readModels(await ask(fetchFn, CONFIG, init, NO_MODELS))
}

/**
 * The options a question offers. Claude Code's own questions carry a label and
 * a description per option, so an object with a label counts as that label.
 * @param value - the frame's `options` field.
 * @returns the labels.
 */
function optionLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    if (typeof entry === 'string') return entry === '' ? [] : [entry]
    if (typeof entry !== 'object' || entry === null) return []
    const label = text(entry as Record<string, unknown>, 'label')
    return label === '' ? [] : [label]
  })
}

/**
 * The worker's state, or idle for a word this client does not know.
 * @param value - the frame's `state` field.
 * @returns the state.
 */
function workerState(value: unknown): WorkerState {
  return value === 'working' || value === 'asking' || value === 'failed' ? value : 'idle'
}

/**
 * Those of a record's fields that hold a time.
 * @param record - the record.
 * @param keys - the fields to look at, each in epoch ms.
 * @returns the ones that do; a field that is absent or something else is left out.
 */
function timesOf<K extends string>(record: Record<string, unknown>, ...keys: readonly K[]): Partial<Record<K, number>> {
  const times: Partial<Record<K, number>> = {}
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'number' && Number.isFinite(value)) times[key] = value
  }
  return times
}

/**
 * The sub-agents of a worker frame.
 * @param value - the frame's `helpers` field.
 * @returns those that have an id.
 */
function workerHelpers(value: unknown): WorkerHelper[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const id = text(record, 'id')
    if (id === '') return []
    return [{
      id, description: text(record, 'description'), type: text(record, 'type'), model: text(record, 'model'),
      ...timesOf(record, 'startedAt'),
    }]
  })
}

/**
 * How a sub-agent ended.
 * @param value - a `state` field.
 * @returns the end; a word this client does not know is an ordinary one.
 */
function endState(value: unknown): EndedHelper['state'] {
  return value === 'failed' || value === 'stopped' ? value : 'done'
}

/**
 * The sub-agents of a worker frame that are over.
 * @param value - the frame's `endedHelpers` field.
 * @returns those that have an id.
 */
function endedHelpersOf(value: unknown): EndedHelper[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap(entry => workerHelpers([entry]).map((helper) => {
    const record = entry as Record<string, unknown>
    return { ...helper, state: endState(record.state), ...timesOf(record, 'endedAt') }
  }))
}

/**
 * The batch of a worker frame.
 * @param value - the frame's `batch` field.
 * @returns the batch, or undefined when the frame has none that can be used.
 */
function batchOf(value: unknown): HelperBatch | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const count = countOf(record.count)
  const { startedAt, ...end } = timesOf(record, 'startedAt', 'endedAt')
  return count === 0 || startedAt === undefined ? undefined : { count, startedAt, ...end }
}

/**
 * The terminal of a worker frame.
 * @param value - the frame's `terminal` field.
 * @returns the terminal, or undefined when the frame names none.
 */
function terminalOf(value: unknown): { id: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const id = text(value as Record<string, unknown>, 'id')
  return id === '' ? undefined : { id }
}

/**
 * Why a task of a worker frame is held.
 * @param value - the frame's `held` field.
 * @returns the reason, in this client's words when the host gives none; undefined when nothing is held.
 */
function heldOf(value: unknown): { reason: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  return { reason: text(value as Record<string, unknown>, 'reason') || 'Claude Code cannot take a task right now.' }
}

/** What the host may say of how a sentence is meant; anything else, as from a newer one, is neutral. */
const SENTENCE_MOODS: readonly SentenceMood[] = ['smile', 'amused', 'surprised', 'concerned', 'wink']

/**
 * The mood of a sentence.
 * @param value - the field, which an older host leaves out.
 * @returns the mood, or neutral for anything else.
 */
function moodOf(value: unknown): SentenceMood {
  return SENTENCE_MOODS.find(mood => mood === value) ?? 'neutral'
}

/**
 * A count that a worker frame leaves out when it is zero.
 * @param value - the field.
 * @returns the count, or 0 for anything else.
 */
function countOf(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

/**
 * Turn the full name of a Claude model into the words people use for it:
 * `claude-opus-5-6` is "Opus 5.6". A date and a bracketed variant after the
 * version are left out.
 * @param id - the name Claude Code reports.
 * @returns the words, or the name as it is when it is not of that form.
 */
export function modelName(id: string): string {
  const [, family, major, minor] = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(?:\[[^\]]*\])?$/.exec(id) ?? []
  if (family === undefined || major === undefined) return id
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? '' : `.${minor}`}`
}

/** The host's effort levels in words. */
const EFFORT_NAMES: Readonly<Record<string, string>> = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max',
}

/**
 * Turn an effort level into the words people use for it.
 * @param level - the level, as the host writes it.
 * @returns the words, or the level as it is when it is not a known one.
 */
export function effortName(level: string): string {
  return EFFORT_NAMES[level] ?? level
}

/**
 * The kind of a log entry.
 * @param value - the frame's `kind` field.
 * @returns the kind, or null for a word this client does not know.
 */
function logKind(value: unknown): WorkerLogKind | null {
  switch (value) {
    case 'task': case 'text': case 'tool': case 'output': case 'error': case 'done': return value
    default: return null
  }
}

/**
 * Read one log entry.
 * @param record - the decoded entry.
 * @returns the entry, or null when it is not one.
 */
function logEntry(record: Record<string, unknown>): WorkerLogEntry | null {
  const { id } = record
  const kind = logKind(record.kind)
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || kind === null || text(record, 'text') === '') return null
  return { id, kind, text: text(record, 'text'), detail: text(record, 'detail') }
}

/**
 * Read the lines of a conversation frame.
 * @param value - the frame's `lines` field.
 * @returns those with a text.
 */
function conversationLines(value: unknown): ConversationLine[] {
  if (!Array.isArray(value)) return []
  return (value as unknown[]).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return []
    const record = entry as Record<string, unknown>
    const said = text(record, 'text')
    if (said === '') return []
    return [record.who === 'you' ? { who: 'you', text: said } : { who: 'voice', text: said, ...avatarOf(record) }]
  })
}

/**
 * Who has a line or a reply, while several avatars talk.
 * @param record - the decoded line or reply.
 * @returns the avatar's id; nothing while one talks.
 */
function avatarOf(record: Record<string, unknown>): { avatar?: string } {
  const avatar = text(record, 'avatar')
  return avatar === '' ? {} : { avatar }
}

/**
 * What a frame of a turn says of the avatars.
 * @param record - the decoded frame.
 * @returns who says it, and the turn it goes on from; neither while one talks.
 */
function ofTalk(record: Record<string, unknown>): { by?: SpokenBy; follows?: number } {
  const { follows } = record
  const place = FACE_PLACES.find(one => one === record.place)
  return {
    ...place !== undefined ? { by: { place, avatar: text(record, 'avatar'), voice: text(record, 'voice') } } : {},
    ...typeof follows === 'number' ? { follows } : {},
  }
}

/**
 * The reply of a conversation frame.
 * @param value - the frame's `reply` field.
 * @returns the reply, or undefined when none is under way.
 */
function replyOf(value: unknown): { turn: number; begun: boolean; avatar?: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { turn, begun } = value as Record<string, unknown>
  return typeof turn === 'number' ? { turn, begun: begun === true, ...avatarOf(value as Record<string, unknown>) } : undefined
}

/**
 * Read one stream frame.
 * @param type - the event's name.
 * @param data - its undecoded payload.
 * @returns the event, or null for a frame that is not one.
 */
export function parseHostEvent(type: EventName, data: string): HostEvent | null {
  let decoded: unknown
  try {
    decoded = JSON.parse(data)
  } catch {
    // A truncated frame: the stream goes on without it.
    return null
  }
  if (typeof decoded !== 'object' || decoded === null) return null
  const record = decoded as Record<string, unknown>
  switch (type) {
    case 'sentence': {
      const { turn, index } = record
      if (typeof turn !== 'number' || typeof index !== 'number' || text(record, 'text') === '') return null
      return {
        type, turn, index, text: text(record, 'text'), source: record.source === 'news' ? 'news' : 'reply', mood: moodOf(record.mood), ...ofTalk(record),
      }
    }
    case 'sound': {
      const { turn, index } = record
      const [avatar, file] = [text(record, 'avatar'), text(record, 'file')]
      if (typeof turn !== 'number' || typeof index !== 'number' || avatar === '' || file === '') return null
      return {
        type, turn, index, source: record.source === 'news' ? 'news' : 'reply', sound: { avatar, file, thinking: record.thinking === true }, ...ofTalk(record),
      }
    }
    case 'murmur': {
      const [avatar, file] = [text(record, 'avatar'), text(record, 'file')]
      return { type, mark: avatar === '' || file === '' ? null : { avatar, file } }
    }
    case 'turn-end': {
      const { follows } = ofTalk(record)
      return typeof record.turn === 'number'
        ? {
          type, turn: record.turn, ...record.interrupted === true ? { interrupted: true } : {}, ...follows === undefined ? {} : { follows },
        }
        : null
    }
    case 'mode':
      return typeof record.chatOnly === 'boolean' ? { type, chatOnly: record.chatOnly } : null
    case 'worker': {
      const model = text(record, 'model')
      const effort = text(record, 'effort')
      const helpers = workerHelpers(record.helpers)
      const moreHelpers = countOf(record.moreHelpers)
      const endedHelpers = endedHelpersOf(record.endedHelpers)
      const moreEndedHelpers = countOf(record.moreEndedHelpers)
      const batch = batchOf(record.batch)
      const terminal = terminalOf(record.terminal)
      const held = heldOf(record.held)
      return {
        type,
        worker: {
          state: workerState(record.state),
          task: text(record, 'task'),
          activity: text(record, 'activity'),
          sessionId: text(record, 'sessionId'),
          cwd: text(record, 'cwd'),
          ...model === '' ? {} : { model },
          ...effort === '' ? {} : { effort },
          ...helpers.length === 0 ? {} : { helpers },
          ...moreHelpers === 0 ? {} : { moreHelpers },
          ...endedHelpers.length === 0 ? {} : { endedHelpers },
          ...moreEndedHelpers === 0 ? {} : { moreEndedHelpers },
          ...batch === undefined ? {} : { batch },
          ...timesOf(record, 'now'),
          ...terminal === undefined ? {} : { terminal },
          ...held === undefined ? {} : { held },
        },
      }
    }
    case 'worker-log': {
      const entry = logEntry(record)
      return entry === null ? null : { type, entry }
    }
    case 'ask': {
      const askId = text(record, 'askId')
      if (askId === '') return null
      return {
        type,
        ask: {
          askId,
          kind: record.kind === 'permission' ? 'permission' : 'question',
          title: text(record, 'title'),
          detail: text(record, 'detail'),
          options: optionLabels(record.options),
          ...typeof record.byVoice === 'boolean' ? { byVoice: record.byVoice } : {},
        },
      }
    }
    case 'ask-closed': {
      const askId = text(record, 'askId')
      return askId === '' ? null : { type, askId }
    }
    case 'conversation': {
      const reply = replyOf(record.reply)
      return { type, lines: conversationLines(record.lines), ...reply === undefined ? {} : { reply } }
    }
    case 'error':
      return {
        type,
        message: text(record, 'message') || 'The app’s server reported an error',
        fatal: record.fatal === true,
        ...record.moved === true ? { moved: true } : {},
      }
    default: {
      const unhandled: never = type
      throw new Error(`live voice: unhandled event ${String(unhandled)}`)
    }
  }
}

/** A `conversation` event: what was said so far, and the turn that answers the user right now, if one does. */
type Conversation = Extract<HostEvent, { type: 'conversation' }>

/**
 * What the user has said.
 * @param lines - lines of the conversation.
 * @returns their words, in order.
 */
export function ownWords(lines: Conversation['lines']): string[] {
  return lines.filter(line => line.who === 'you').map(line => line.text)
}

/** The beginning of a line, as it reads here and at the host. */
const headOf = (words: string): string => words.replace(/\s+/g, ' ').trim().slice(0, LINE_HEAD)

/**
 * How many times in a row the user has just said something. Once more than before means that the host has heard it again.
 * @param said - all that they said, the latest last.
 * @param words - what may have been said.
 * @returns 0 when they said something else last.
 */
export function timesLast(said: readonly string[], words: string): number {
  const other = said.findLastIndex(one => headOf(one) !== headOf(words))
  return said.length - 1 - other
}

/**
 * Read the conversation off a stream of its own, which is closed again at once. What the host has to tell goes on over the other.
 * @param fetchFn - the page's fetch.
 * @param session - the session.
 * @param how - the attempt it is part of.
 * @returns the conversation as the host has it now.
 * @throws {@link LineError} when it does not come, {@link VoiceHostError} when the host refuses.
 */
async function conversationNow(fetchFn: Fetch, session: string, how: Attempt): Promise<Conversation> {
  let response: Response
  try {
    response = await fetchFn(streamOf(session), { cache: 'no-store', ...how })
  } catch {
    throw new LineError()
  }
  if (response.headers.get('content-type')?.includes('text/event-stream') !== true) {
    // It says why, in the way of every other route.
    await ask((url, init) => fetchWhole(() => Promise.resolve(response), url as string, init ?? {}), 'stream', {})
    throw new LineError()
  }
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  let unread = ''
  try {
    for (;;) {
      const chunk = await reader?.read().catch(() => undefined)
      if (chunk?.value === undefined) throw new LineError()
      const frames = `${unread}${decoder.decode(chunk.value, { stream: true })}`.split('\n\n')
      unread = frames.pop() ?? ''
      for (const frame of frames) {
        const [, name, data] = /^event: (.+)\ndata: (.+)$/.exec(frame) ?? []
        const event = data === undefined || (name !== 'conversation' && name !== 'error') ? null : parseHostEvent(name, data)
        if (event?.type === 'conversation') return event
        if (event?.type === 'error' && event.fatal) throw new VoiceHostError(event.message, true, event.moved === true ? HANDED_OVER : 0)
      }
    }
  } finally {
    reader?.cancel().catch(() => undefined)
  }
}

/** Where a session is followed. */
const streamOf = (session: string): string => `/voice-agent/stream?session=${encodeURIComponent(session)}`

/** The members of an `EventSource` the stream drives. */
export interface EventStream {
  readonly readyState: number
  addEventListener(type: string, listener: (event: Event) => void): void
  close(): void
}

/** `EventSource.CLOSED`, spelled out so that a test needs no global. */
const CLOSED = 2

export interface StreamHandlers {
  onEvent(event: HostEvent): void
  /**
   * The stream is open; everything the host still has pending follows it.
   * @param again - true for a reconnect.
   */
  onOpen(again: boolean): void
  /** The stream dropped and the browser is retrying it. */
  onDrop(): void
  /** The stream is gone for good. */
  onLost(message: string): void
}

/** What to start, or to go on with. */
export interface StartRequest {
  /**
   * Take the running session over, if there is one, and start one otherwise. When
   * false, a new one is started and any other ended. An older host always does that.
   */
  readonly resume: boolean
  /** The session to take over, by any id it has had. When the host does not have it, it answers 404 and starts nothing. */
  readonly session?: string
  /** What the page before had not finished telling; absent when that is not known. */
  readonly left?: LeftOff
  /**
   * That this page can play two avatars. Like the next it belongs in every start, whatever is chosen, because the host looks at
   * the choice itself; without it the first talks alone. An older host ignores it.
   */
  readonly double?: true
  /** The same of three. Without it, and with a host that does not know it, the first two talk. */
  readonly triple?: true
}

/** The session a page has from now on. */
export interface StartedSession {
  readonly session: string
  /** Whether it was running already. */
  readonly resumed: boolean
}

export interface VoiceHost {
  /** Start a session, or take over the one that runs. */
  start(request: StartRequest): Promise<StartedSession>
  /**
   * Ask whether a session is still there; this changes nothing.
   * @param session - the session, by any id it has had.
   * @returns whether it runs.
   * @throws {@link VoiceHostError}, a fatal one from an older host, whose sessions cannot be taken over.
   */
  running(session: string): Promise<boolean>
  /**
   * Ask whether another page has taken a session over since it had this id; this changes nothing.
   * @param session - the session, by the last id this page knows.
   * @returns whether one has; false also for a session that is over.
   */
  taken(session: string): Promise<boolean>
  /**
   * End a session and both of its processes. The request outlives the page.
   * @param session - the session.
   */
  stop(session: string): Promise<void>
  /**
   * Hand the front model one utterance.
   * @param session - the session.
   * @param utterance - what the user said.
   * @param heard - what was audible of the reply they interrupted, if they did.
   * @param chat - whether "Chat only" was on at any moment while they said it, so that it never becomes work.
   * @param facts - what became of the reply before it, and when it was said.
   * @param signal - gives it up, where it would go again.
   * @returns the reply to come; null when the host has the words, but its answer was lost and the reply is over by now.
   * @throws {@link VoiceHostError} when the host refuses it or gives no answer; in Light mode a {@link LineError} for the latter.
   */
  say(
    session: string, utterance: string, heard?: string, chat?: boolean, facts?: SayFacts, signal?: AbortSignal,
  ): Promise<ReplyToCome | null>
  /**
   * Stop the reply of one turn; the worker is not touched.
   * @param session - the session.
   * @param turn - the turn.
   * @param signal - gives it up, where it would go again.
   */
  interrupt(session: string, turn: number, signal?: AbortSignal): Promise<void>
  /**
   * Say that the first sentence of a turn is audible. While several avatars talk, the host has the next line written only then.
   * It counts once per turn, and an older host has no such route.
   * @param session - the session.
   * @param turn - the turn.
   * @param signal - gives it up, where it would go again.
   */
  sounding(session: string, turn: number, signal?: AbortSignal): Promise<void>
  /** Settle one ask; rejects with status 409 when it is already closed. */
  answer(session: string, askId: string, answer: AskAnswer): Promise<void>
  /**
   * Switch "Chat only". The host answers with a `mode` event as well, which is what says how it stands.
   * @param session - the session.
   * @param on - true to keep everything that is said from the worker.
   */
  chatOnly(session: string, on: boolean): Promise<void>
  /** Interrupt what the worker is doing. */
  stopWorker(session: string): Promise<void>
  /**
   * Hand the worker what the user typed. The host takes it as the answer to
   * the oldest pending question, or as a task when there is none.
   * @param session - the session.
   * @param message - the typed text.
   */
  sendWorker(session: string, message: string): Promise<void>
  /**
   * Read what one of the worker's sub-agents did.
   * @param session - the session.
   * @param agent - the sub-agent's id.
   * @param after - the newest entry already here; 0 for none.
   * @param signal - gives the request up.
   * @returns its state and the newer entries.
   */
  agentLog(session: string, agent: string, after: number, signal: AbortSignal): Promise<AgentLogPage>
  /**
   * Follow a session.
   * @param session - the session.
   * @param handlers - the event and connection sinks.
   * @returns the function that closes the stream.
   */
  stream(session: string, handlers: StreamHandlers): () => void
}

/**
 * Build the client.
 * @param fetchFn - the page's fetch; the routes are same-origin and relative.
 * @param openStream - opens an `EventSource` on a URL.
 * @returns the host's operations.
 */
export function createVoiceHost(fetchFn: Fetch, openStream: (url: string) => EventStream): VoiceHost {
  /**
   * Post one route about a session, with what there is for the record and what else
   * its request needs, and read its JSON answer; see {@link ask}.
   */
  const post = (route: string, body: object, init: RequestInit, speech?: Speech): Promise<Record<string, unknown>> =>
    ask(fetchFn, route, { ...posting(body, recordHeader(speech)), ...init })
  const bounded = (): RequestInit => ({ signal: AbortSignal.timeout(POST_TIMEOUT_MS) })
  /** What the user has said, as far as the host is known to have it. */
  let said: readonly string[] = []

  /** Ask one route as part of an attempt. */
  const askOnce = (route: string, init: RequestInit, how: Attempt): Promise<Record<string, unknown>> =>
    ask((url, one) => fetchWhole(fetchFn, url as string, { ...one, ...how }), route, init)

  /** Say something about a turn. The line may lose it, and it may arrive twice. */
  const tellOfTurn = async (route: string, session: string, turn: number, signal: AbortSignal | undefined): Promise<void> => {
    if (!isLightMode()) {
      await post(route, { session, turn }, bounded())
      return
    }
    const init = posting({ session, turn }, recordHeader(undefined))
    await persevere(how => askOnce(route, init, how), { bytes: 0, signal })
  }

  /** Hand over an utterance that the line may lose, once. */
  const saySurely = (
    session: string, utterance: string, before: number, init: RequestInit, signal: AbortSignal | undefined,
  ): Promise<ReplyToCome | null> => {
    let isAsked = false
    return persevere(async (how) => {
      if (isAsked) {
        for (const wait of [0, LOOK_AGAIN_MS]) {
          await new Promise<void>((resolve) => { setTimeout(resolve, wait) })
          const { lines, reply } = await conversationNow(fetchFn, session, how)
          if (timesLast(ownWords(lines), utterance) > before) return reply ?? null
        }
      }
      isAsked = true
      return comingOf(await askOnce('say', init, how))
    }, { bytes: (init.body as string).length, signal })
  }

  return {
    async start(request: StartRequest): Promise<StartedSession> {
      const answer = await ask(fetchFn, 'start', posting(request))
      const session = text(answer, 'session')
      if (session === '') throw new VoiceHostError('The app’s server started no session', true)
      const resumed = answer.resumed === true
      // A new session counts its turns from the beginning.
      if (!resumed) {
        recordLines = []
        lastSound = undefined
      }
      return { session, resumed }
    },
    async running(session: string): Promise<boolean> {
      const query = new URLSearchParams({ session }).toString()
      return (await ask(fetchFn, `current?${query}`, { cache: 'no-store', ...bounded() })).running === true
    },
    async taken(session: string): Promise<boolean> {
      // Every route that names a session tells the two apart. This one only reads, and no agent has this name.
      const query = new URLSearchParams({ session, id: 'none' }).toString()
      try {
        await ask(fetchFn, `worker/agent?${query}`, { cache: 'no-store', ...bounded() })
        return false
      } catch (error) {
        if (!(error instanceof VoiceHostError && error.fatal)) throw error
        return error.status === HANDED_OVER
      }
    },
    async stop(session: string): Promise<void> {
      await post('stop', { session }, { keepalive: true, ...bounded() })
    },
    async say(
      session: string, utterance: string, heard?: string, chat = false, facts: SayFacts = {}, signal?: AbortSignal,
    ): Promise<ReplyToCome | null> {
      const { unheard = false, stopped = false, speech, cut, dropped = [] } = facts
      const init = posting({
        session,
        text: utterance,
        ...heard === undefined ? {} : { heard },
        ...chat ? { chat } : {},
        ...unheard ? { unheard } : {},
        ...stopped ? { stopped } : {},
        ...cut === undefined ? {} : { cut },
        ...dropped.length === 0 ? {} : { dropped },
      }, recordHeader(speech))
      const before = timesLast(said, utterance)
      const reply = isLightMode()
        ? await saySurely(session, utterance, before, init, signal)
        : comingOf(await ask(fetchFn, 'say', { ...init, ...bounded() }))
      // The stream may have come back meanwhile, and told it.
      if (timesLast(said, utterance) === before) said = [...said, utterance]
      return reply
    },
    interrupt: (session, turn, signal) => tellOfTurn('interrupt', session, turn, signal),
    sounding: (session, turn, signal) => tellOfTurn('sounding', session, turn, signal),
    async answer(session: string, askId: string, answer: AskAnswer): Promise<void> {
      await post('answer', { session, askId, ...answer }, bounded())
    },
    async chatOnly(session: string, on: boolean): Promise<void> {
      await ask(fetchFn, 'chat-only', { ...posting({ session, on }), ...bounded() }, NO_CHAT_ONLY)
    },
    async stopWorker(session: string): Promise<void> {
      await post('worker/stop', { session }, bounded())
    },
    async sendWorker(session: string, message: string): Promise<void> {
      await ask(fetchFn, 'worker/send', { ...posting({ session, text: message }), ...bounded() }, NO_TYPING)
    },
    async agentLog(session: string, agent: string, after: number, signal: AbortSignal): Promise<AgentLogPage> {
      const query = new URLSearchParams({ session, id: agent, after: String(after) }).toString()
      const answer = await ask(fetchFn, `worker/agent?${query}`, {
        cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
      }, NO_AGENT_LOGS).catch((error: unknown) => {
        // A server without the route can answer 404 too; `ask` has already said so.
        const gone = error instanceof VoiceHostError && error.status === 404 && error.message !== NO_AGENT_LOGS
        throw gone ? new VoiceHostError(AGENT_GONE, true, 404) : error
      })
      const entries = Array.isArray(answer.entries) ? answer.entries as unknown[] : []
      return {
        state: answer.state === 'running' ? 'running' : endState(answer.state),
        entries: entries.flatMap(entry => typeof entry === 'object' && entry !== null ? logEntry(entry as Record<string, unknown>) ?? [] : []),
      }
    },
    stream(session: string, handlers: StreamHandlers): () => void {
      said = []
      const source = openStream(streamOf(session))
      let opened = false
      let giveUp: ReturnType<typeof setTimeout> | undefined
      const close = (): void => {
        clearTimeout(giveUp)
        giveUp = undefined
        source.close()
      }
      const lose = (message: string): void => {
        close()
        handlers.onLost(message)
      }
      source.addEventListener('open', () => {
        clearTimeout(giveUp)
        giveUp = undefined
        handlers.onOpen(opened)
        opened = true
      })
      for (const name of EVENT_NAMES) {
        source.addEventListener(name, (event) => {
          const { data } = event as MessageEvent<unknown>
          if (typeof data === 'string') {
            const parsed = parseHostEvent(name, data)
            if (parsed?.type === 'conversation') said = ownWords(parsed.lines)
            if (parsed !== null) handlers.onEvent(parsed)
            return
          }
          // No data: the connection's own `error`. Closed is final — the host
          // answered with something other than an event stream.
          if (source.readyState === CLOSED) {
            lose(opened ? LOST : ABSENT)
            return
          }
          handlers.onDrop()
          giveUp ??= setTimeout(() => { lose(LOST) }, isLightMode() ? LIGHT_STREAM_GIVE_UP_MS : STREAM_GIVE_UP_MS)
        })
      }
      return close
    },
  }
}
