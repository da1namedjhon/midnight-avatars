/**
 * The live voice session's turn-taking: when the user has finished an
 * utterance, what is sent, what may be spoken and when, and what an
 * interruption does. The microphone never closes, so nothing here waits for a
 * turn to end before listening again.
 *
 * **Utterance.** One opens on the first voiced frame and stays open across
 * pauses. When speech ends, the pause window (`pauseWindowMs` over the live
 * transcript) runs from the instant the voice actually stopped; speech inside it
 * continues the same utterance. When it elapses, the browser recognizer's final
 * and interim text goes out, unless there is a sign that more of it is coming. The
 * text runs behind the voice, and the faster somebody speaks, the more words are in
 * that gap, the last ones above all, which say whether the sentence is finished. So text
 * the recognizer has not touched since the voice stopped is waited for, for
 * {@link TEXT_WAIT_MS} at most, and words that have only just changed are given time to
 * stand still ({@link TEXT_SETTLE_MS}). Nothing waits longer than `MAX_PAUSE_MS` after the
 * voice stopped. When there is no text at all by then, what comes later is thrown away
 * together with the recognizer's run, and the user is asked to say it again: it would
 * otherwise go out as whatever they say next. The local recognizer is handed the
 * utterance's audio instead.
 *
 * **Sounding finished.** With the local recognizer the host can also be asked how finished
 * the user sounds ({@link LiveEar}). That only ever moves the time to send: whole words that
 * sounded finished go out before the pause is over, and words that wait for more go out after
 * it, by the rule in `voice-live-turn.ts`. The words are read early for that, and used if
 * nobody has spoken since. All that is known of a silence is in its {@link Quiet}, which
 * counts for nothing any more, and with it whatever still arrives of it, as soon as the voice
 * goes on, an answer fails, the page goes out of view, the microphone is muted or lost, or
 * the ear or the pause is changed; the full pause stands then. A noise too short for a word
 * changes nothing. The full pause also stands as long as a permission is being asked for,
 * since a yes to it must take no other time than it ever did.
 *
 * **Speaking.** Every sentence goes to the output queue as it arrives. The queue
 * is held from the first voiced frame until the utterance is settled, so neither
 * the worker's news nor a reply starts over the user. The reply to it then comes
 * first: news that has not begun waits until the host is done with the reply and
 * it has been spoken. News the host cut off to answer the user is told again
 * after the reply, so what nobody has heard of it is dropped; see `newsCutOff`.
 *
 * **Interrupting.** Speech while a turn is being spoken lowers the speaker at
 * once. Less than {@link BARGE_IN_MS} of it restores the volume and is not an utterance; more
 * stops the turn and cancels it on the host, unless the user was only listening. What was audible of the reply
 * rides the next `say`, where the host also uses it to decide whether a spoken
 * "yes" can be an answer to a permission; see `heardForHost`. Speech recognized as nothing but the sentence that was
 * sounding is the speaker heard by the microphone, and is never sent.
 *
 * **Only listening.** "Mm-hm", "okay" and the like are said to show that one listens (`voice-live-listening.ts`).
 * When one or two of them are all that was said over a reply, the reply goes on, nothing is sent and nothing is
 * shown. That is known only from the words: the browser's recognizer has them soon, and the first other word stops
 * the reply; the host reads them once the voice has stopped. Until then the reply is spoken on, turned down; the
 * browser's own voice, which cannot be, pauses. Speech that lasts longer than {@link LISTENING_MS} is more than that and
 * stops it without waiting for a word. Speech no word was found in stops nothing. None of this holds while the worker
 * waits for an answer, or when the voice is asking or offering something or has only just done so ({@link ANSWER_MS}):
 * then "okay" is an answer. It holds only as long as the reply is being spoken, so words that are read after its end are
 * sent like any others.
 *
 * The browser's recognizer may show "okay" first and "stop" up to a second later. While it has said nothing since the voice
 * stopped, the pause is waited for. What it still adds after that is the user's all the same: the first word that is no
 * listening one stops what is being spoken by then, and all of it is sent. Like other late words (below) it answers no permission.
 *
 * A recorded sound is no reply yet. A listening word that began over one, perhaps the sound itself heard by the microphone,
 * is only that as long as the reply is still on its way, also when the voice was on for longer than the sound.
 *
 * **Being listened to.** When the user pauses and does not sound finished, the face nods, every now and then
 * ({@link NOD_EVERY_MS}, {@link MOST_NODS}). Much more rarely, in something they have been telling for a while, the
 * avatar murmurs (`voice-live-murmur.ts`). Neither is a reply, and neither has a part in when the words go out. The
 * murmur stops as soon as they go on, and what the recognizer writes of it is taken out of their words.
 *
 * **Never heard.** The model takes what it wrote for said. So the next `say` also
 * tells when the reply before it was dropped because the user went on speaking
 * before any of it sounded, and when they stopped one by hand. These are fields of
 * their own and never change what is reported as heard.
 *
 * **Late words.** The recognizer does not tell when a word was said. Words that come after
 * their utterance was sent, and before the reply to it has sounded, belong to the same
 * thought: they lead what the user says next, or go out by themselves when they say
 * nothing more. The reply to the first part is dropped then like any that is overtaken, and
 * the host tells the model what it was that got no answer. They never count as a yes to a
 * permission, because nobody knows what they were the end of. Once the reply has sounded
 * they have no place any more, nor have words nobody was heard saying; those are thrown away,
 * and the user is asked to say them again. Only what may be the speaker heard by the
 * microphone, and what Stop has settled, goes without a word. They are asked again as well
 * when some of an utterance was said while the recognizer was between two of its runs. The
 * host's record is given how many words were kept and thrown away, how long nothing listened,
 * and how far the text was behind the voice when each utterance went out.
 *
 * **Several avatars.** While two or three talk, each sentence says whose it is, and the host has them go on by themselves: after
 * the reply to the user come turns that no utterance has asked for. They are spoken like that reply, in their order and before any news,
 * and speech over any of them is what it is over a reply. What the host has to know of it, and which of its lines are
 * not wanted any more, is kept in `voice-live-two.ts`. Speech ends their talk also when nothing sounds just then but one of them may
 * go on ({@link LiveSessionDeps.interrupt}), by the same rule as over a reply: long enough, and no mere listening. "Mm-hm"
 * between two lines leaves the next one as it is. The next utterance tells which turn was spoken over, how
 * much of it was heard, and which replies were never heard; once it is sent, the word that somebody spoke is no longer tried for,
 * because it says that as well and the other could arrive behind it.
 *
 * **By hand.** {@link LiveSession.stopTalking} does to what is being spoken what speech
 * over it does, and to a reply that is still on its way as well, but opens no utterance.
 * {@link LiveSession.typed} is an utterance that was never sound: it interrupts, waits its
 * turn behind what was said before it, and is sent like any other. Neither needs a
 * microphone.
 *
 * **Chat only.** The host keeps the mode and carries nothing out for what was said
 * in it. It cannot know when that was: words arrive after they were spoken, and the
 * mode may be off again by then. So each `say` tells whether the mode was on at any
 * moment since the utterance began.
 *
 * **A slow line.** On the phone, words can be a long time on their way to be read and to the host. They stay in their order. Over a
 * reply they are waited for only as long as the ear says ({@link LiveEar}): a "stop" must stop it, so speech that is not read by then
 * stops it like speech that is no listening. What is being read when the session ends, or when the voice goes on, is given up.
 * What has not reached the host when the phone's page goes out of view and comes back is the next session's to send
 * ({@link LiveSession.unsent}).
 *
 * **Changing engines.** The recognizer and the speaker can be exchanged while the
 * session runs, but only at rest: nobody speaking, nothing said still on its way,
 * and no reply due or being spoken. {@link LiveSession.whenAtRest} waits for that.
 *
 * **Another page before this one.** The conversation may have begun on a page that
 * is gone. The host then sends its last lines, which take the place of the ones
 * here. A reply that had begun is shown to its end and not spoken; one that had not
 * is this page's to speak. What that page had not finished telling is told again by
 * the host, which each page says as it goes; see {@link LiveSession.leftOff}.
 *
 * The microphone, the recognizer, the speaker, the host and the clock all arrive
 * through {@link LiveSessionDeps}, so the module touches no browser API and loads
 * without a page. `voice-live.ts` supplies the real ones.
 */

import type { ConversationEvent, ConversationLine, LeftOff, PageLine, SayFacts, SentWhy, Speech, WorkerAsk, WorkerStatus } from './voice-live-host.ts'
import { ownWords, timesLast, VoiceHostError } from './voice-live-host.ts'
import type { Speaker } from './voice-face-name.ts'
import { LineError } from './voice-line.ts'
import type { LiveOutput, LivePiece, LiveSentence, SpokenBy } from './voice-live-output.ts'
import type { LiveTranscript } from './voice-live-recognizer.ts'
import { createUtteranceBuffer } from './voice-local.ts'
import type { UtteranceBuffer } from './voice-local.ts'
import { isListening, mayBeListening, wantsAnswer, withoutMurmurs } from './voice-live-listening.ts'
import { ATTEND_MS, attention, nextStep, soundsFinished, turnTimes } from './voice-live-turn.ts'
import type { TurnTimes } from './voice-live-turn.ts'
import { createTwoVoices } from './voice-live-two.ts'
import { MAX_UTTERANCE_MS } from './voice-settings.ts'
import { endsSentence, MAX_PAUSE_MS, pauseWindowMs, speakableString } from './voice-text.ts'
import { VAD_SAMPLE_RATE } from './voice-vad.ts'
import type { SpeechEvent } from './voice-vad.ts'

/** Speech this long over a reply is the user saying something; shorter is a cough. */
export const BARGE_IN_MS = 250
/** Speech over a reply that lasts longer than this is more than a word or two of somebody who listens. */
export const LISTENING_MS = 800
/** Whatever is said this soon after a question or an offer answers it, though the voice may have gone on by then. */
export const ANSWER_MS = 2_000
/** Least time between two nods, and the most of them while the user says one thing. */
export const NOD_EVERY_MS = 4_000
export const MOST_NODS = 3
/** For how long the user must have been telling something before the avatar murmurs, and the least time between two murmurs. */
export const MURMUR_AFTER_MS = 8_000
export const MURMUR_EVERY_MS = 30_000
/** How often it murmurs when it may. */
const MURMUR_CHANCE = 0.5
/** How long after the pause window an utterance may wait for the recognizer to say anything of what was said last. */
export const TEXT_WAIT_MS = 1_200
/**
 * How long the words have to stand still before they are taken as complete. While the
 * recognizer has new ones it shows them more often than that.
 */
export const TEXT_SETTLE_MS = 250
/** The same for a text that ends with the mark of a finished sentence. */
export const SENTENCE_SETTLE_MS = 150
/**
 * The recognizer shows no word sooner than this after it was said. So text landing this
 * soon after speech began is not about that speech yet, and neither is a text that is
 * finished this soon after speech ended known to hold the end of it.
 */
export const RECOGNIZER_LAG_MS = 250
/** How long a run of the recognizer that has just been started may take until it listens. */
export const RUN_START_MS = 200
/** Words that come this long after the voice stopped are not taken for the rest of what it said. */
export const LATE_WORDS_MS = 3_000
/** How late a question about a silence may be asked. After that the full pause counts, as two asked at once would be one. */
const ASK_LATE_MS = 100
/** What of the latest speech goes with such a question: all that the host takes, which is 8 s. */
const ASK_SAMPLES = 8 * VAD_SAMPLE_RATE
/** Pauses inside an utterance that are this long are told to the host's record. */
const LONG_PAUSE_MS = 600
/** Shown for an utterance whose words did not arrive in time. */
const NOT_CAUGHT = 'Didn’t catch that. Please say it again.'
const MISSED_A_MOMENT = 'I missed a moment of that.'
/** As long as a word takes. A microphone that was away for less may have missed none. */
const WORD_MS = 500
/** Somebody who spoke this shortly before the microphone went and this shortly after it was back has spoken all the time. */
const ADJACENT_MS = 400
/** What the host answers for a session that another page has taken over. */
const TAKEN_OVER = 410
/** Lines of conversation that are kept: what fills the column of a large window, and some to scroll back to. */
const MAX_LINES = 60
/** The latest of them, among which words that may be the voice heard by the microphone are looked for. */
const ECHO_LINES = 6
/** Turns whose timings are kept; a reply is logged long before this many more have started. */
const MAX_TURNS = 24

/** What the session is doing, as the page says it. */
export type LiveState = 'listening' | 'hearing' | 'thinking' | 'speaking'

/** One line of the conversation. */
export interface LiveLine {
  readonly id: number
  readonly who: 'you' | 'voice'
  readonly text: string
  /** Whose voice it was; absent where that is not known, as of what was said before this page was there. */
  readonly by?: Speaker
  /**
   * The id of the avatar that said it while two talked. The host has that of old lines as well, for whom {@link by} may not be
   * known here yet.
   */
  readonly avatar?: string
}

/** Everything the page draws of it. */
export interface LiveView {
  readonly state: LiveState
  /** What the user is saying, as far as it has been recognized. */
  readonly transcript: string
  readonly lines: readonly LiveLine[]
  readonly worker: WorkerStatus | null
  readonly asks: readonly WorkerAsk[]
  /** A problem the session goes on through. */
  readonly notice: string
  readonly muted: boolean
  /** Whether nothing that is said reaches the worker; null until the host says, which an older one never does. */
  readonly chatOnly: boolean | null
  /** The piece of a reply or of news that was the last to sound, for as long as its turn is being spoken; '' otherwise. */
  readonly caption: string
  /** The id of the avatar that says {@link caption}, while two talk. */
  readonly talking?: string | undefined
  /** Whether {@link LiveSession.stopTalking} has something to stop: the voice speaks, or a reply is on its way. */
  readonly canStop: boolean
}

/** The view of a session that has heard nothing yet. */
export const INITIAL_VIEW: LiveView = {
  state: 'listening', transcript: '', lines: [], worker: null, asks: [], notice: '', muted: false, chatOnly: null,
  caption: '', canStop: false,
}

/** What the avatar does while the user is telling something. */
export interface Listener {
  /** Have the face nod, if there is one. */
  nod(): void
  /**
   * Murmur softly.
   * @returns whether anything is heard; there may be no recording for that.
   */
  murmur(): boolean
  /** End the murmur, if it is still on. */
  hush(): void
  /** Chance: from 0 up to 1. */
  random(): number
}

/** Asks the host how finished somebody sounds. */
export interface TurnListener {
  /** Whether asking makes sense right now; it answers at once. */
  ready(): boolean
  /**
   * Ask once.
   * @param speech - the latest speech with the silence after it.
   * @param signal - gives the question up.
   * @returns 0 for certainly not to 1 for certainly, or null when there is no answer.
   */
  ask(speech: Float32Array, signal: AbortSignal): Promise<number | null>
}

/**
 * How words are recognized: from the recognizer's live text, or by handing the
 * finished utterance's audio to the host, which can then also be asked how finished
 * it sounds; without a `turn` the pause alone ends an utterance.
 */
export type LiveEar =
  | { readonly kind: 'text'; readonly transcript: LiveTranscript }
  | {
    readonly kind: 'audio'
    /**
     * Read a recording.
     * @param audio - the recording.
     * @param signal - aborted once nobody waits for its words any more.
     * @returns the words.
     */
    transcribe(audio: Float32Array, signal: AbortSignal): Promise<string>
    readonly turn?: TurnListener
    /** How long the words of short speech over a reply may take, in ms, before it stops the reply without them; undefined for no limit. */
    weighWithin?(): number | undefined
  }

type AudioEar = Extract<LiveEar, { kind: 'audio' }>

export interface LiveSessionDeps {
  /** How words are recognized to begin with; {@link LiveSession.setEar} changes it. */
  readonly ear: LiveEar
  readonly output: LiveOutput
  /** Whether the microphone is muted to begin with. */
  readonly muted: boolean
  /** Whether the speech sensor may interrupt playback; read live, since it can fall back mid-session. */
  canInterrupt(): boolean
  /** The saved pause preset's window. */
  pauseMs(): number
  /**
   * Send one utterance.
   * @param text - what the user said.
   * @param heard - what was audible of the reply they cut off, or '' while a permission request is still unheard.
   * @param chat - whether "Chat only" was on at any moment while they said it.
   * @param facts - what became of the reply before it, and when it was said.
   * @returns the turn the reply will carry; null when that is over already.
   */
  say(text: string, heard: string | undefined, chat: boolean, facts: SayFacts): Promise<number | null>
  /**
   * Cancel one turn on the host.
   * @param turn - the turn that was being spoken; of several avatars also the last one that was, whose end another may go on from.
   * @param until - aborted once an utterance is sent that tells the host the same; left out while one avatar talks.
   */
  interrupt(turn: number, until?: AbortSignal): void
  /**
   * Tell the host that the first sentence of a turn sounds. Only while several avatars talk, and once for each turn.
   * @param turn - the turn.
   */
  sounding?(turn: number): void
  /**
   * Who the voice is; left out, or undefined, for nobody in particular.
   * @param avatar - the id of one of several avatars; left out while one talks, which is then the one in use.
   */
  speaker?(avatar?: string): Speaker | undefined
  /** Shows the user that they are listened to; left out where nothing can. */
  readonly listener?: Listener
  /** Draw this. Called on every change and only then. */
  publish(view: LiveView): void
  /**
   * The session cannot go on here; the user of the microphone lets go of it.
   * @param message - why.
   * @param moved - whether that is because another page has it now.
   */
  fatal(message: string, moved: boolean): void
  /** One debug line. */
  log(line: string): void
  /** One line for the host's record of the turns. */
  record(line: PageLine): void
  now(): number
  setTimer(handler: () => void, delayMs: number): number
  clearTimer(id: number): void
}

export interface LiveSession {
  /**
   * Take one microphone frame and what the sensor made of it.
   * @param samples - the frame, 16 kHz mono.
   * @param event - what it changed, or null.
   */
  frame(samples: Float32Array, event: SpeechEvent | null): void
  /** The recognizer's text moved. */
  heardText(): void
  /** A piece of a reply became audible, or was skipped for want of audio. */
  sounded(sentence: LiveSentence, audible: boolean): void
  /** A recorded sound of the avatar became audible: a turn of which no more is heard counts as unheard. */
  soundPlays(): void
  /** The output queue started, finished or changed turns. */
  outputChanged(): void
  /** Take one event of the conversation off the host's stream. */
  host(event: ConversationEvent): void
  /** The host's stream is back; it repeats the worker's state and what is still being asked. */
  reconnected(): void
  /** An ask is settled, whatever the stream says later. */
  askAnswered(askId: string): void
  /** Show a problem the session goes on through; '' clears it. */
  notice(message: string): void
  /**
   * Mute or unmute the microphone. What was said before the press is still sent.
   * @param on - true to mute.
   */
  setMuted(on: boolean): void
  /** The microphone has gone away. What was said before that is still sent. */
  micLost(): void
  /**
   * The browser had taken the microphone away, and it is back. When the user was speaking as it went and still is, they
   * are told once that is sent that a moment of it is missing.
   * @param from - since when it was gone, by the session's clock.
   * @param until - when it was back.
   */
  micBack(from: number, until: number): void
  /**
   * Stop what is being spoken, and every reply that is on its way, here and on the
   * host. News that has not begun is still told, and the worker is not touched.
   */
  stopTalking(): void
  /**
   * Take a message the user typed as if they had just said it.
   * @param text - the message; a blank one is nothing.
   */
  typed(text: string): void
  /**
   * Call back once, as soon as nobody is speaking, nothing said is unsettled and
   * no reply is due or being spoken; at once when that is so already.
   * @param run - what to do then, in place of whatever was waiting before; null for nothing.
   */
  whenAtRest(run: (() => void) | null): void
  /**
   * Recognize words another way from the next utterance on. Only from inside a
   * {@link whenAtRest} callback, because an open utterance belongs to the ear that heard it.
   * @param next - the recognizer's text, or the host's transcription.
   */
  setEar(next: LiveEar): void
  /** Whether microphone frames are to be ignored right now, because this sensor cannot tell playback from speech. */
  deaf(): boolean
  /** What the page that goes on with this session has to have told again. Ask before {@link close}. */
  leftOff(): LeftOff
  /** What was said here and may not have reached the host. Ask before {@link close}. */
  unsent(): Unsent[]
  /**
   * Send what the session before this one on the page had not. Call it once the host has told the conversation, which says what it has.
   * @param before - what that was.
   */
  sendUnsent(before: readonly Unsent[]): void
  /** Silence the speaker and disarm everything; the session is over. */
  close(): void
}

/** An utterance on its way to the host. */
export interface Unsent {
  readonly said: Said
  /** Its words, or its recording until they are sent. */
  words: string | Float32Array
  /** How many times in a row the user has said them, this time included, once the host was sent them and may have them; 0 before that. */
  nth: number
}

/** Whether the host has an utterance, by its own lines of the conversation. */
function hasReached(lines: readonly Pick<LiveLine, 'who' | 'text'>[], { words, nth }: Unsent): boolean {
  return nth > 0 && typeof words === 'string' && timesLast(ownWords(lines), words) >= nth
}

/** What sending an utterance takes. A typed one starts and ends at the same moment. */
interface Said {
  readonly startedAt: number
  /** When the first of its words may have been said, which for {@link carried} ones is before it began. */
  readonly saidFrom: number
  /** When the voice last actually stopped. */
  readonly endedAt: number
  /** What was audible while it was {@link Utterance.challenging}; the echo guard compares against it. */
  readonly over: readonly string[]
  /** How long after it began its first recognized text came, and how many words that had; null when none came by itself. */
  readonly firstText: { readonly textAfter: number; readonly textWords: number } | null
  /** How many of its words came before it can have had any: the late ones of the utterance before. */
  readonly carried: number
  /** What ended it and how it sounded, for the record. */
  readonly ending: Pick<Speech, 'why' | 'pause' | 'textLast' | 'turnP1' | 'turnP2' | 'turnMs' | 'pauses' | 'pauseMax' | 'pausesDone'>
  /** How long the voice was on while the recognizer was between two of its runs, in ms. What was said then is in no text. */
  readonly gap: number
  /** The avatar has murmured in it, so that some of its words may be that. */
  readonly murmured: boolean
  /** The microphone was away for a moment in the middle of it, so that some of its words are missing. */
  readonly holed: boolean
}

/** A time, by the session's clock. */
interface Span {
  readonly from: number
  readonly until: number
}

/** The utterance that was over last, for as long as words may still come for it. */
interface Sent {
  readonly said: Said
  readonly at: number
  /** The user has pressed Stop since, which settles all that was said before. */
  stopped: boolean
  /** Its words, when it was taken for listening and not sent; undefined for one that was sent. */
  readonly listened?: string
}

/** When an open utterance is to go out as things stand, and why then. */
interface Due {
  readonly at: number
  readonly why: SentWhy
  /** The pause window its text has earned. */
  readonly pause: number
}

/** An utterance's words, read before it is known to be over. */
interface EarlyText {
  /** Settles with them, or with null when they could not be read; never rejects. */
  readonly done: Promise<string | null>
  /** The same as far as it has settled. */
  text: string | null | undefined
  /** What the line did to it, for as long as it was tried: reading it again would come to the same. */
  lost?: LineError
  /** Nobody waits for them any more. */
  giveUp(): void
}

/** One silence of the open utterance in which the host is asked how finished it sounded. */
interface Quiet {
  readonly ear: AudioEar
  readonly turn: TurnListener
  readonly times: TurnTimes
  /** Aborted once the silence counts for nothing any more, which also gives up its questions. */
  readonly over: AbortController
  /** How many questions have been asked. */
  asked: number
  /** The answers, each in the place of its question. */
  readonly scores: (number | undefined)[]
  /** The longest that one of them took. */
  askedMs: number
  early: EarlyText | null
  /** Whether it has been decided whether to nod in it, and whether to murmur. */
  nodWeighed: boolean
  murmurWeighed: boolean
}

/** The utterance now open. */
interface Utterance extends Said {
  /** Whether the sensor is inside a stretch of speech right now. */
  speaking: boolean
  /** Whether any stretch of it was long enough to be a word. */
  real: boolean
  endedAt: number
  saidFrom: number
  /** Its words as last seen. */
  text: string
  /** When they last changed, and when the recognizer last said anything; null while it has said nothing. */
  changedAt: number | null
  textAt: number | null
  /** Whether it began over a reply and has not been told apart from a cough or a listening word yet. */
  challenging: boolean
  /** The turn of which only a recorded sound had been heard when it began over that; null for none, and once its words were weighed. */
  overSound: number | null
  /** Whether one of several avatars had stopped by then and another was about to go on; false once its words were weighed. */
  isBetween: boolean
  /** How long the current stretch has run. */
  speechMs: number
  /** How long those before it ran that were over the same reply. */
  spokenMs: number
  /** Its words, read because they were said over a reply; null once the voice has gone on. */
  words: EarlyText | null
  readonly over: string[]
  firstText: Said['firstText']
  carried: number
  gap: number
  murmured: boolean
  holed: boolean
  /** How often the face has nodded in it. */
  nods: number
  /** How much of the current stretch was heard while the voice was speaking, whose echo that may be. */
  overMs: number
  /** Whether it has a stretch apart from that which is too long for a cough, or words that are no echo. */
  isClear: boolean
  /** The silence it is in, or was in when the full pause began to count; null while it is asked about nothing. */
  quiet: Quiet | null
  /** When something broke the last silence, until it has shown to be speech; null once that is noted. */
  brokenAt: number | null
  /** The long pauses in it. `done` is how many of them sounded finished; null while none was scored. */
  readonly pauses: { count: number; longest: number; done: number | null }
}

/** Words that came while no utterance was open, and wait there to stand still. */
interface Loose {
  readonly text: string
  /** When the first of them came, and when they last changed. */
  readonly since: number
  readonly changedAt: number
}

/** One turn's stamps, for the timing line. */
interface TurnRecord {
  speechEndedAt?: number
  /** For a turn that {@link follows} another, when the first of it came. */
  sentAt?: number
  sentenceAt?: number
  soundAt?: number
  /** The turn it goes on from, when one of several avatars has begun it without an utterance of the user's. */
  follows?: number
  /** Whether it reports on the worker rather than answering the user. */
  news: boolean
  lastIndex: number
  /** The last sentence that was given to the output queue and has words to speak. */
  queued: number
  /** The last sentence that began to sound, or was skipped for want of audio. */
  passed: number
  ended: boolean
  interrupted: boolean
  /** Whether the host cut this news off and has begun to tell it again, as another turn. */
  repeated: boolean
  /** The turn that was to repeat it and said nothing, so that this one is spoken after all. */
  standsFor?: number
  /** Whether a page before this one was speaking it: the rest of it is only shown. */
  silent: boolean
  /** The last sentence that is among the lines the host sent. */
  shown: number
  logged: boolean
}

/** Letters, digits and the marks that belong to them; everything else is not a word. */
const NON_WORD = /[^\p{L}\p{N}\p{M}]+/gu

/**
 * The words of a text, lowercased and without punctuation. An apostrophe joins
 * rather than splits, because a recognizer and a model disagree about which one
 * they write.
 * @param text - the text.
 * @returns its words in order.
 */
function plainWords(text: string): string[] {
  return text.toLowerCase().replace(/['’]/g, '').split(NON_WORD).filter(word => word !== '')
}

/** What the user sees when the voice was heard back, because it means that the microphone hears the speaker. */
const echoNotice = (text: string): string => `Ignored “${text}”: it repeats what was being said.`

/**
 * Whether a transcript is only the speaker heard back by the microphone.
 * @param heard - what was recognized.
 * @param sounding - the sentences that were audible at the time.
 * @returns true when there are words and every one of them was being spoken.
 */
export function isEcho(heard: string, sounding: readonly string[]): boolean {
  const words = plainWords(heard)
  if (words.length === 0) return false
  const spoken = new Set(sounding.flatMap(plainWords))
  return words.every(word => spoken.has(word))
}

/** Whether a silence still counts for when its utterance goes out. */
function isLive(quiet: Quiet | null): quiet is Quiet {
  return quiet !== null && !quiet.over.signal.aborted
}

/**
 * Start taking turns.
 * @param deps - the recognizer, the speaker, the host and the clock.
 * @returns the session's inputs.
 */
export function startLiveSession(deps: LiveSessionDeps): LiveSession {
  const { output } = deps
  const bufferFor = (one: LiveEar): UtteranceBuffer | null => one.kind === 'audio'
    ? createUtteranceBuffer({ sampleRate: VAD_SAMPLE_RATE })
    : null
  let { ear } = deps
  let buffer = bufferFor(ear)
  let closed = false
  /** What {@link LiveSession.whenAtRest} is waiting to call. */
  let resting: (() => void) | null = null
  let view: LiveView = deps.muted ? { ...INITIAL_VIEW, muted: true } : INITIAL_VIEW
  let nextLineId = 1
  /** The last turn the host's stream has said anything of. */
  let seen = 0
  let utterance: Utterance | null = null
  /** The one armed deadline. Frames check it too, because a hidden tab's timers are throttled and its audio is not. */
  let wake: { at: number; id: number; run: () => void } | null = null
  /** Utterances that are over and have not been sent or dropped yet. */
  let settling = 0
  /** Utterances sent whose turn number has not come back. */
  let sending = 0
  /** How often the user has pressed Stop. An utterance that is over by then gets no spoken reply, though its turn has no number yet. */
  let stops = 0
  /** Keeps transcripts and posts in the order they were spoken. */
  let line: Promise<void> = Promise.resolve()
  /** What {@link line} has not brought to the host yet. */
  const onTheWay = new Set<Unsent>()
  /** What ends the readings that are on. */
  const readings = new Set<AbortController>()
  /** The lines of the user that the host did not take. */
  const missed = new Set<LiveLine['id']>()
  /** What was audible of the turn that was cut off last, until an utterance carries it or another turn sounds. */
  let cutOff: string | undefined
  /** Whether a reply was dropped before any of it had sounded, which the host has not been told. */
  let unheard = false
  /** Whether the user has stopped a reply by hand since the last utterance the host was sent. */
  let stopped = false
  /** Recognized words thrown away since then, because they came while no utterance could own them. */
  let late = 0
  /** Those of them the user has been asked to say again. */
  let lost = 0
  /** Utterances given up since then, because no word of them came. */
  let unread = 0
  /** The recognized utterance that went out last. */
  let last: Sent | null = null
  /** The words without an utterance, while there are any. */
  let loose: Loose | null = null
  /** When the voice last began to speak, and when it was over; it has not been while it speaks. */
  let speaker = { since: -Infinity, until: -Infinity }
  /**
   * The permissions being asked for, by when each was first seen. Kept through a
   * reconnect, which repeats them: forgetting one for a moment would drop the
   * guard in {@link heardForHost}.
   */
  const permissions = new Map<string, number>()
  const turns = new Map<number, TurnRecord>()
  /**
   * Whether the next news turn, or the one now arriving, may repeat one the host
   * cut off. The host repeats news once, and as its very next news.
   */
  let repeating = false
  /** When a question or an offer of the voice's was last over: Infinity while it sounded last, -Infinity while there was none. */
  let askedAt = -Infinity
  /** The sentence it was in, which may be spoken in pieces. */
  let askedIn = { turn: 0, index: 0 }
  /** When "Chat only" was last on: Infinity while it is, -Infinity while it has not been. */
  let chatUntil = -Infinity
  /** When the face last nodded, and the avatar last murmured, for the user to go on. */
  let noddedAt = -Infinity
  let murmuredAt = -Infinity
  /** When the voice was heard last, and the last time it was not for as long as a word takes. */
  let voiceAt = -Infinity
  let unvoiced: Span | null = null
  /** When the microphone was away last; null once some of what was said is known to be missing for that. */
  let away: Span | null = null
  /** The news turn that was cut off and what was dropped of it, until its repeat begins to arrive. */
  let cutNews: { readonly turn: number; readonly dropped: readonly LivePiece[] } | null = null
  const two = createTwoVoices()
  /** Ends the word to the host that the user spoke over one of several avatars, as long as that may be on its way. */
  let telling: AbortController | null = null
  /** Whether the stream has been away and is back, so that the host may have begun something this page has not heard of. */
  let isBack = false

  const turnRecord = (turn: number): TurnRecord => {
    const known = turns.get(turn)
    if (known !== undefined) return known
    const fresh: TurnRecord = {
      news: false, lastIndex: -1, queued: -1, passed: -1, ended: false, interrupted: false, repeated: false, silent: false,
      shown: -1, logged: false,
    }
    turns.set(turn, fresh)
    const oldest = turns.keys().next()
    if (turns.size > MAX_TURNS && oldest.done !== true) turns.delete(oldest.value)
    return fresh
  }

  /** The replies the host may still send a sentence of. */
  const openReplies = (): TurnRecord[] =>
    [...turns.values()].filter(turn => turn.sentAt !== undefined && !turn.ended && !turn.interrupted)

  const awaitingReply = (): boolean => sending > 0 || settling > 0
    || openReplies().some(turn => turn.sentenceAt === undefined)

  /** The turns {@link LiveSession.stopTalking} stops before they have sounded; what an earlier page was speaking is silent as it is. */
  const repliesDue = (): number[] => [...turns].filter(([, turn]) => !turn.news && !turn.interrupted && !turn.silent
    && ((turn.sentAt !== undefined && !turn.ended) || turn.queued > turn.passed)).map(([id]) => id)

  const currentState = (): LiveState => {
    if (utterance !== null && utterance.real && !utterance.challenging) return 'hearing'
    // Everything that has come of a reply is said and more of it is due: the voice is looking something up.
    const isBetween = !output.pending() && openReplies().some(turn => turn.sentenceAt !== undefined && !turn.silent)
    if ((output.engaged() && !isBetween) || output.changing()) return 'speaking'
    // Written but not audible yet is still a wait to whoever is listening.
    return isBetween || awaitingReply() || output.pending() ? 'thinking' : 'listening'
  }

  /** Call what has been waiting for the session to be at rest, if it is. */
  const settleRest = (): void => {
    if (resting === null || utterance !== null || loose !== null || awaitingReply() || !output.idle()) return
    const run = resting
    resting = null
    run()
  }

  const publish = (patch: Partial<LiveView> = {}): void => {
    if (closed) return
    const engaged = output.engaged()
    if (engaged !== (speaker.until === Infinity)) {
      speaker = engaged ? { since: deps.now(), until: Infinity } : { ...speaker, until: deps.now() }
    }
    // The one stays in sight until the other goes on.
    const isTalking = engaged || output.changing()
    const next: LiveView = {
      ...view,
      ...patch,
      state: currentState(),
      caption: isTalking ? patch.caption ?? view.caption : '',
      talking: isTalking ? 'talking' in patch ? patch.talking : view.talking : undefined,
      canStop: engaged || sending > 0 || settling > 0 || repliesDue().length > 0,
    }
    const keys = Object.keys(next) as (keyof LiveView)[]
    if (keys.some(key => next[key] !== view[key])) {
      view = next
      deps.publish(view)
    }
    // Every step that can bring the session to rest, or make a reply due or no
    // longer due, ends by publishing. News also waits for the rest of a reply
    // whose first sentence had no sound in it.
    output.holdNews(awaitingReply() || openReplies().length > 0)
    settleRest()
  }

  /** Whose line it is, as {@link LiveLine} has it: that of one of several avatars, or else of the one there is. */
  const whose = (avatar: string | undefined): Pick<LiveLine, 'by' | 'avatar'> => {
    const by = avatar === undefined ? deps.speaker?.() : deps.speaker?.(avatar)
    return { ...by === undefined ? {} : { by }, ...avatar === undefined ? {} : { avatar } }
  }

  const addLine = (who: LiveLine['who'], text: string, spokenBy?: SpokenBy): LiveLine['id'] => {
    const id = nextLineId
    nextLineId += 1
    publish({ lines: [...view.lines, { id, who, text, ...who === 'voice' ? whose(spokenBy?.avatar) : {} }].slice(-MAX_LINES) })
    return id
  }

  /** Tell the host that a turn sounds, where it waits for that. */
  const tellSounds = (turn: number): void => { if (two.sounds(turn)) deps.sounding?.(turn) }

  /** Tell the host that the user speaks over a turn, or has stopped it. */
  const tellStop = (turn: number): void => {
    if (!two.isOn()) {
      deps.interrupt(turn)
      return
    }
    telling = new AbortController()
    deps.interrupt(turn, telling.signal)
  }

  const disarm = (): void => {
    if (wake !== null) deps.clearTimer(wake.id)
    wake = null
  }

  const arm = (at: number, run: () => void): void => {
    disarm()
    const fire = (): void => {
      wake = null
      run()
    }
    wake = { at, run: fire, id: deps.setTimer(fire, Math.max(0, at - deps.now())) }
  }

  const heardSoFar = (): string => ear.kind === 'text' ? ear.transcript.text() : ''
  /** Whether what is being said right now reaches no run of the recognizer. */
  const isUnheard = (): boolean => {
    if (ear.kind === 'audio') return false
    const since = ear.transcript.listeningSince()
    return since === null || deps.now() - since < RUN_START_MS
  }

  /** Let the queue start turns again once nobody is speaking and nothing said is still unsettled. */
  const syncHold = (): void => { output.hold(utterance !== null || settling > 0 || loose !== null) }

  /**
   * Close the open utterance without sending anything.
   * @param used - its words as they are being read, when they are sent all the same.
   */
  const dropUtterance = (used: EarlyText | null = null): void => {
    disarm()
    for (const early of [utterance?.quiet?.early, utterance?.words]) if (early !== used) early?.giveUp()
    utterance?.quiet?.over.abort()
    if (ear.kind === 'text') ear.transcript.consume()
    buffer?.take()
    utterance = null
    syncHold()
    publish({ transcript: '' })
  }

  /**
   * Throw away the words that have come and that no utterance can have.
   * @param isSaid - whether they are the user's, who is then asked to say them again.
   */
  const throwAway = (isSaid: boolean): void => {
    // A text that has only become shorter for a moment stays spent as it was.
    if (ear.kind !== 'text' || ear.transcript.text() === '') return
    const words = plainWords(ear.transcript.text()).length
    ear.transcript.consume()
    late += words
    if (!isSaid) return
    lost += words
    publish({ notice: NOT_CAUGHT })
  }

  /**
   * What becomes of words that have come while no utterance can have any of its own.
   * @param text - the words.
   * @returns `rest` when they belong to the utterance that was over last and `own` when to nothing before them;
   *   `lost` when they are the user's and too late, and `none` when they may be the voice heard by the
   *   microphone or Stop has settled them.
   */
  const origin = (text: string): 'rest' | 'own' | 'lost' | 'none' => {
    const now = deps.now()
    const isRecent = last !== null && now - last.said.endedAt < LATE_WORDS_MS
    // Speech that has only just begun to sound has not been recognized yet, and what has ended may still be.
    const mayBeSpeaker = now - speaker.since >= RECOGNIZER_LAG_MS && now - speaker.until < TEXT_WAIT_MS
    if (mayBeSpeaker && !(isRecent && !isEcho(text, view.lines.slice(-ECHO_LINES).filter(one => one.who === 'voice').map(one => one.text)))) return 'none'
    if (last === null || !isRecent) return 'own'
    if (last.stopped) return 'none'
    if (last.listened !== undefined) return isListening(text) ? 'none' : permissions.size > 0 ? 'lost' : 'rest'
    return speaker.since < last.at && speaker.until !== Infinity ? 'rest' : 'lost'
  }

  /**
   * Close the open utterance because no text came for it in time. What was
   * certainly speech may still be recognized later, and is then no longer wanted.
   */
  const giveUpOnText = (spoken: Utterance): void => {
    if (spoken.real && ear.kind === 'text') {
      ear.transcript.discard()
      unread += 1
      publish({ notice: NOT_CAUGHT })
    }
    last = null
    dropUtterance()
  }

  const describe = (error: unknown): string => {
    if (error instanceof LineError) return `${error.message} Please say it again.`
    return error instanceof Error ? error.message : 'unknown error'
  }

  /**
   * Write one turn's timings once all of them are in. The reply can be audible
   * before the answer to `say` is, so both ends call this.
   */
  const logTurn = (turn: number, record: TurnRecord): void => {
    const { speechEndedAt, sentAt, soundAt } = record
    if (record.logged || speechEndedAt === undefined || sentAt === undefined || soundAt === undefined) return
    record.logged = true
    const since = (at: number): string => `${Math.round(at - speechEndedAt)} ms`
    deps.log(`voice turn ${turn}: from end of speech, sent ${since(sentAt)}, first sentence ${
      since(record.sentenceAt ?? soundAt)}, first sound ${since(soundAt)}`)
  }

  /** A reply is not wanted any more, because the user has gone on speaking. */
  const drop = (turn: number, record: TurnRecord): void => {
    record.interrupted = true
    if (record.soundAt !== undefined) return
    unheard = true
    deps.record({ kind: 'unheard', turn })
  }

  /**
   * Let go of the replies this utterance overtakes. The host drops what it was
   * still writing when the next `say` arrives; this drops what it had already
   * sent and nobody has heard, so the answer to the newest thing said is the
   * next one spoken.
   */
  const overtake = (): void => {
    for (const [turn, record] of turns) {
      if (record.sentAt !== undefined && record.sentenceAt === undefined && !record.ended && !record.interrupted) drop(turn, record)
    }
    for (const turn of output.dropReplies()) drop(turn, turnRecord(turn))
  }

  /**
   * Let go of what the avatars would go on with, as far as it is here and has not sounded.
   * @param isStop - whether the user has pressed Stop, rather than said something.
   */
  const dropLines = (isStop: boolean): void => {
    for (const [turn, record] of turns) {
      if (record.follows === undefined || record.interrupted || record.soundAt !== undefined) continue
      if (record.ended && record.queued <= record.passed) continue
      if (isStop) {
        record.interrupted = true
        stopped = true
        deps.record({ kind: 'stopped', turn })
      } else drop(turn, record)
      output.dropUnheard(turn)
    }
  }

  /**
   * The user speaks, or has pressed Stop, while nothing sounds: what the avatars would go on with is over, here and on the host.
   * @param isStop - whether they have pressed Stop.
   */
  const endExchange = (isStop: boolean): void => {
    const turn = two.breakIn()
    if (turn === undefined) return
    if (isStop) stopped = true
    dropLines(isStop)
    deps.log(`voice turn ${turn}: nothing follows it, because the user ${isStop ? 'pressed Stop' : 'speaks'}`)
    tellStop(turn)
  }

  /**
   * Whether news that may be announcing a pending permission has arrived and
   * nothing of it has sounded. News that was cut off counts until its repeat
   * arrives, which then counts in its place.
   */
  const permissionUnheard = (): boolean => {
    if (permissions.size === 0) return false
    const askedAt = Math.min(...permissions.values())
    return [...turns.values()].some(turn => turn.news && !turn.repeated
      && turn.soundAt === undefined && turn.sentenceAt !== undefined && turn.sentenceAt >= askedAt)
  }

  /**
   * Queue again what was dropped of the news that was cut off, because its repeat is not coming.
   * @param repeat - the turn that was to be it, when there was one.
   */
  const bringBack = (repeat?: number): void => {
    if (cutNews === null) return
    const { turn, dropped } = cutNews
    cutNews = null
    if (repeat !== undefined) turnRecord(turn).standsFor = repeat
    for (const piece of dropped) output.add(piece)
    output.endTurn(turn)
  }

  /**
   * The host has cut off a news turn, because the user said something or because
   * the request it announced is settled. The host tells it again after the reply,
   * so what has arrived of it is dropped, unless some of it has been heard. But
   * the host repeats news only once: a repeat that is cut off is kept, and when
   * nothing of it had arrived, what was dropped for it is brought back. Without
   * that the user would never hear of a permission the worker is waiting for.
   */
  const newsCutOff = (turn: number, record: TurnRecord): void => {
    if (!repeating) {
      repeating = true
      record.interrupted = true
      cutNews = { turn, dropped: output.dropUnheard(turn) }
      return
    }
    bringBack(turn)
    if (record.sentenceAt !== undefined) repeating = false
  }

  const onTurnEnd = ({ turn, interrupted, follows }: Extract<ConversationEvent, { type: 'turn-end' }>): void => {
    const record = turnRecord(turn)
    seen = Math.max(seen, turn)
    record.ended = true
    two.ends(turn, follows)
    if (interrupted !== true) {
      if (record.news) repeating = false
      // There was nothing in it that can be spoken, or a page before this one spoke it. The host waits for it all the same.
      if (record.sentenceAt !== undefined && record.queued === -1 && !record.interrupted) tellSounds(turn)
    } else if (record.news || (record.sentAt === undefined && record.sentenceAt === undefined && follows === undefined)) {
      // A turn that said nothing does not say what it was, but a reply is known by its `say`.
      newsCutOff(turn, record)
    }
    output.endTurn(turn)
    publish()
  }

  /**
   * What the next `say` reports as heard. The host accepts a plain "yes" as a
   * permission's answer only when this is absent or is part of the request as it
   * was announced, so it stays absent unless something was cut off. A request
   * nobody has heard yet outranks whatever was: a "yes" meant for something else
   * must not approve it.
   * @returns the audible text, '' for an unheard request, or undefined.
   */
  const heardForHost = (): string | undefined => {
    const heard = permissionUnheard() ? '' : cutOff
    cutOff = undefined
    return heard
  }

  /**
   * Cancel a reply that has not sounded, here and on the host.
   * @param turn - its turn.
   */
  const silence = (turn: number): void => {
    turnRecord(turn).interrupted = true
    stopped = true
    output.dropUnheard(turn)
    two.close()
    deps.record({ kind: 'stopped', turn })
    deps.log(`voice turn ${turn}: stopped before it was heard`)
    tellStop(turn)
  }

  /**
   * Send one utterance.
   * @param text - what was said.
   * @param said - when it was.
   * @param stopsBefore - how often Stop had been pressed when it was over.
   * @param item - the same as it stands among what is on its way.
   */
  const send = async (text: string, said: Said, stopsBefore: number, item: Unsent): Promise<void> => {
    const { startedAt, endedAt: speechEndedAt, firstText, carried, gap, murmured, holed } = said
    overtake()
    const facts = { unheard, stopped }
    const owed = two.isOn() ? two.owed() : null
    const { cut, dropped = [] } = owed ?? {}
    // With several avatars it goes by the turn that was cut off, so what was heard of that stands first.
    const known = heardForHost()
    // Words of an utterance before are no answer to a request, whatever they are, nor is what is left when a murmur was taken out.
    const heard = cut?.heard ?? known ?? ((carried > 0 || murmured) && permissions.size > 0 ? '' : undefined)
    // It tells the host the same, and may not come after what is sent now.
    telling?.abort()
    telling = null
    sending += 1
    const lineId = addLine('you', text)
    // Some of it was said while nothing listened. Which words are missing shows in the line.
    publish({ notice: gap > 0 ? NOT_CAUGHT : holed ? MISSED_A_MOMENT : '' })
    const sentAt = deps.now()
    const counts = Object.fromEntries(Object.entries({ carried, gap, late, lost, unread }).filter(([, count]) => count > 0))
    const speech: Speech = { began: sentAt - startedAt, ended: sentAt - speechEndedAt, ...firstText, ...said.ending, ...counts }
    unheard = false
    stopped = false
    late = 0
    lost = 0
    unread = 0
    item.words = text
    item.nth = timesLast(ownWords(view.lines.filter(one => !missed.has(one.id))), text)
    try {
      const turn = await deps.say(text, heard, said.saidFrom < chatUntil, {
        ...facts, speech, ...cut === undefined ? {} : { cut: cut.turn }, ...dropped.length === 0 ? {} : { dropped },
      })
      if (turn === null) return
      const record = turnRecord(turn)
      record.speechEndedAt = speechEndedAt
      record.sentAt = sentAt
      logTurn(turn, record)
      if (stops !== stopsBefore && !closed) silence(turn)
    } catch (error) {
      if (closed) return
      missed.add(lineId)
      // The next one tells it then.
      unheard ||= facts.unheard
      stopped ||= facts.stopped
      if (owed !== null) two.owesAgain(owed)
      if (error instanceof VoiceHostError && error.fatal) deps.fatal(error.message, error.status === TAKEN_OVER)
      else publish({ notice: `Couldn’t send that: ${describe(error)}` })
    } finally {
      sending -= 1
      publish()
    }
  }

  /**
   * Send one recognized utterance, unless it is the speaker heard back.
   * @param words - what was recognized; '' sends nothing.
   * @param said - the utterance it came from.
   * @param stopsBefore - as {@link send} takes it.
   * @param item - likewise.
   */
  const deliver = (words: string, said: Said, stopsBefore: number, item: Unsent): Promise<void> => {
    const text = said.murmured ? withoutMurmurs(words) : words
    if (closed || text === '') return Promise.resolve()
    if (isEcho(text, said.over)) {
      publish({ notice: echoNotice(text) })
      return Promise.resolve()
    }
    return send(text, said, stopsBefore, item)
  }

  const inOrder = (step: () => Promise<void>): void => { line = line.then(step) }

  /** Have the host read a recording, until {@link LiveSession.close} or the caller gives that up. */
  const transcribe = (by: AudioEar, audio: Float32Array): { text: Promise<string>; giveUp: () => void } => {
    const over = new AbortController()
    readings.add(over)
    const text = by.transcribe(audio, over.signal).then(words => words.trim()).finally(() => { readings.delete(over) })
    return { text, giveUp: () => { over.abort() } }
  }

  /**
   * What an utterance says. Local transcription starts at the call and is only
   * waited for in line, so two utterances are read side by side.
   * @param words - its text, or its recording.
   * @param early - its words, when they are being read already; the audio is read again when that fails.
   * @returns the text, or why there is none.
   */
  const read = async (words: Unsent['words'], early: EarlyText | null = null): Promise<{ text: string; problem: string }> => {
    const by = ear
    if (typeof words === 'string' || by.kind === 'text') return { text: typeof words === 'string' ? words : '', problem: '' }
    const known = early === null ? null : await early.done
    if (known !== null) return { text: known, problem: '' }
    if (early?.lost !== undefined) return { text: '', problem: describe(early.lost) }
    try {
      return { text: await transcribe(by, words).text, problem: '' }
    } catch (error) {
      return { text: '', problem: describe(error) }
    }
  }

  /**
   * Send what an utterance says, in its turn.
   * @param words - its text, or its recording.
   * @param said - the utterance.
   * @param early - as {@link read} takes it.
   */
  const settle = (words: Unsent['words'], said: Said, early: EarlyText | null = null): void => {
    settling += 1
    const stopsBefore = stops
    const reading = read(words, early)
    const item: Unsent = { said, words, nth: 0 }
    onTheWay.add(item)
    inOrder(async () => {
      const { text, problem } = await reading
      settling -= 1
      if (closed) return
      if (problem !== '') publish({ notice: `Couldn’t transcribe that: ${problem}` })
      const sent = deliver(text, said, stopsBefore, item)
      // Only now: sending is what drops the replies this utterance overtakes,
      // and an earlier release would have started one of them.
      syncHold()
      publish()
      await sent
      onTheWay.delete(item)
    })
  }

  /**
   * When an utterance may go out, once the voice has stopped.
   * @param spoken - the open utterance.
   * @returns the time and the reason, as long as neither its text nor the voice moves again.
   */
  const dueOf = ({ endedAt, text, changedAt, textAt }: Utterance): Due => {
    const pause = pauseWindowMs(text, deps.pauseMs())
    const over = endedAt + pause
    if (ear.kind === 'audio') return { at: over, why: 'pause', pause }
    const ceiling = Math.max(over, endedAt + MAX_PAUSE_MS)
    // The recognizer has said nothing since the voice stopped, so the end of what was said is not in the text.
    if (text === '' || changedAt === null || textAt === null || textAt < endedAt) return { at: Math.min(over + TEXT_WAIT_MS, ceiling), why: 'limit', pause }
    const still = ear.transcript.settled() && textAt - endedAt >= RECOGNIZER_LAG_MS
      ? textAt
      : changedAt + (endsSentence(text) ? SENTENCE_SETTLE_MS : TEXT_SETTLE_MS)
    if (still <= over) return { at: over, why: 'pause', pause }
    return still < ceiling ? { at: still, why: 'still', pause } : { at: ceiling, why: 'limit', pause }
  }

  /** What an utterance's silences have shown of how finished it sounded, for the record. */
  const soundOf = ({ quiet, pauses }: Utterance): Said['ending'] => {
    const [turnP1, turnP2] = quiet?.scores ?? []
    return {
      ...turnP1 === undefined ? {} : { turnP1 },
      ...turnP2 === undefined ? {} : { turnP2 },
      ...quiet === null || (turnP1 ?? turnP2) === undefined ? {} : { turnMs: quiet.askedMs },
      ...pauses.count === 0 ? {} : { pauses: pauses.count, pauseMax: pauses.longest },
      ...pauses.done === null ? {} : { pausesDone: pauses.done },
    }
  }

  /**
   * The utterance is over: read it and send it.
   * @param spoken - the utterance.
   * @param why - what ended it.
   * @param pause - the wait it had earned.
   */
  const finishUtterance = (spoken: Utterance, why: SentWhy, pause?: number): void => {
    const { endedAt, changedAt, quiet } = spoken
    const said: Said = {
      ...spoken,
      ending: {
        why,
        ...pause === undefined ? {} : { pause },
        ...changedAt === null ? {} : { textLast: changedAt - endedAt },
        ...soundOf(spoken),
      },
    }
    if (ear.kind === 'text') last = { said, at: deps.now(), stopped: false }
    const words = ear.kind === 'text' ? heardSoFar() : buffer?.take() ?? new Float32Array(0)
    const early = isLive(quiet) && quiet.early !== null ? quiet.early : spoken.words
    settle(words, said, early)
    dropUtterance(early)
  }

  const armWindow = (spoken: Utterance): void => {
    const { at, why, pause } = dueOf(spoken)
    arm(at, () => {
      if (ear.kind === 'audio' || spoken.text !== '') finishUtterance(spoken, why, pause)
      else giveUpOnText(spoken)
    })
  }

  /** The full pause counts again for the silence that is on, whatever is known of it. When it is over already, so is the utterance. */
  const fullPause = (): void => {
    if (utterance === null || !isLive(utterance.quiet)) return
    utterance.quiet.over.abort()
    if (utterance.speaking) return
    const { at, why, pause } = dueOf(utterance)
    if (deps.now() < at) armWindow(utterance)
    else finishUtterance(utterance, why, pause)
  }

  /**
   * Ask the host how finished the utterance sounds by now.
   * @param spoken - the utterance.
   * @param quiet - the silence it is in.
   */
  const askTurn = async (spoken: Utterance, quiet: Quiet): Promise<void> => {
    const { over, scores } = quiet
    const nth = quiet.asked
    quiet.asked += 1
    const askedAt = deps.now()
    const speech = buffer?.peek(ASK_SAMPLES) ?? new Float32Array(0)
    const score = await quiet.turn.ask(speech, over.signal).catch(() => null)
    if (over.signal.aborted) return
    if (score === null) {
      fullPause()
      return
    }
    scores[nth] = score
    quiet.askedMs = Math.max(quiet.askedMs, deps.now() - askedAt)
    followQuiet(spoken, quiet)
  }

  /** Have the host read what has been said so far. Its audio stays where it is, because it may still go on. */
  const readNow = (by: AudioEar): EarlyText => {
    const { text, giveUp } = transcribe(by, buffer?.peek() ?? new Float32Array(0))
    const early: EarlyText = {
      done: text.catch((error: unknown) => {
        if (error instanceof LineError) early.lost = error
        return null
      }),
      text: undefined,
      giveUp,
    }
    return early
  }

  /**
   * Read the utterance's words though it may still go on.
   * @param spoken - the utterance.
   * @param quiet - the silence it is in.
   */
  const readEarly = async (spoken: Utterance, quiet: Quiet): Promise<void> => {
    const early = spoken.words ?? readNow(quiet.ear)
    quiet.early = early
    const text = await early.done
    early.text = text !== null && spoken.murmured ? withoutMurmurs(text) : text
    if (!quiet.over.signal.aborted) followQuiet(spoken, quiet)
  }

  /** Whether how finished the user sounds may move the time to send. */
  const mayAsk = (turn: TurnListener): boolean => permissions.size === 0 && turn.ready()

  /**
   * Show the user, who has paused and does not sound finished, that they are listened to.
   * @param spoken - the utterance.
   * @param quiet - the silence it is in.
   * @param passed - how long that has lasted, in ms.
   */
  const attend = (spoken: Utterance, quiet: Quiet, passed: number): void => {
    const { listener } = deps
    const how = attention(passed, quiet.scores.filter(score => score !== undefined))
    if (listener === undefined || how === undefined) return
    const now = deps.now()
    if (!quiet.nodWeighed && spoken.nods < MOST_NODS && now - noddedAt >= NOD_EVERY_MS) {
      spoken.nods += 1
      noddedAt = now
      listener.nod()
    }
    quiet.nodWeighed = true
    // A question that is still to come would be about the murmur too.
    if (how !== 'murmur' || quiet.murmurWeighed || quiet.asked < quiet.times.asks.length) return
    quiet.murmurWeighed = true
    if (spoken.endedAt - spoken.startedAt < MURMUR_AFTER_MS || now - murmuredAt < MURMUR_EVERY_MS || !deps.canInterrupt()) return
    if (listener.random() >= MURMUR_CHANCE || !listener.murmur()) return
    spoken.murmured = true
    murmuredAt = now
    deps.record({ kind: 'murmured', turn: seen })
  }

  /**
   * Do what is due in a silence, and come back for what is next. While something breaks it, nothing is due.
   * @param spoken - the utterance.
   * @param quiet - the silence it is in.
   */
  const followQuiet = (spoken: Utterance, quiet: Quiet): void => {
    if (spoken.speaking) return
    const { times } = quiet
    if (!mayAsk(quiet.turn) || deps.pauseMs() !== times.pause) {
      fullPause()
      return
    }
    const step = nextStep(times, quiet)
    const passed = deps.now() - spoken.endedAt
    if (passed < step.at) {
      attend(spoken, quiet, passed)
      // At the full pause it is looked at once more, since the page may be out of view by then.
      const at = Math.min(step.at, ...[ATTEND_MS, times.pause].filter(ms => passed < ms))
      arm(spoken.endedAt + at, () => { followQuiet(spoken, quiet) })
      return
    }
    if (step.kind === 'send') {
      finishUtterance(spoken, step.why, step.at)
      return
    }
    if (step.kind === 'read') {
      void readEarly(spoken, quiet)
    } else if (passed <= step.at + ASK_LATE_MS) {
      void askTurn(spoken, quiet)
    } else {
      fullPause()
      return
    }
    followQuiet(spoken, quiet)
  }

  /** The sensor has told that the voice stopped. Unless it was only a cough, the host may be asked about the silence. */
  const beginQuiet = (): void => {
    const spoken = utterance
    if (spoken === null || spoken.challenging || isBeforeReply(spoken) || !spoken.isClear || ear.kind !== 'audio' || ear.turn === undefined || !mayAsk(ear.turn)) return
    const quiet: Quiet = {
      ear, turn: ear.turn, times: turnTimes(deps.pauseMs()), over: new AbortController(), asked: 0, scores: [], askedMs: 0,
      early: null, nodWeighed: false, murmurWeighed: false,
    }
    spoken.quiet = quiet
    followQuiet(spoken, quiet)
  }

  /** What broke the silence is the voice, so that was a pause inside the utterance, and nothing of it counts any more. */
  const breakQuiet = (spoken: Utterance, brokenAt: number): void => {
    const { quiet, pauses, endedAt } = spoken
    spoken.brokenAt = null
    spoken.quiet = null
    quiet?.over.abort()
    quiet?.early?.giveUp()
    const lasted = brokenAt - endedAt
    if (ear.kind === 'text' || lasted < LONG_PAUSE_MS) return
    pauses.count += 1
    pauses.longest = Math.max(pauses.longest, lasted)
    const scores = (quiet?.scores ?? []).filter(score => score !== undefined)
    if (scores.length > 0) pauses.done = (pauses.done ?? 0) + (soundsFinished(scores) ? 1 : 0)
  }

  /** The words without an utterance have stood still, and nobody has begun to speak. */
  const placeLoose = ({ text, changedAt }: Loose): void => {
    loose = null
    const from = origin(text)
    if (from === 'rest' && last !== null) {
      const { said, listened } = last
      if (listened !== undefined && output.engaged()) interrupt(false)
      last = { said, at: deps.now(), stopped: false }
      const ending: Said['ending'] = { why: 'rest', textLast: changedAt - said.endedAt }
      const all = `${listened ?? ''} ${text}`.trim()
      settle(all, { ...said, over: [], firstText: null, carried: plainWords(all).length, gap: 0, ending })
      if (ear.kind === 'text') ear.transcript.consume()
    } else {
      throwAway(from !== 'none')
    }
    syncHold()
    publish()
  }

  /**
   * The recognizer's text has moved while no utterance is open. What is new in it is kept until it
   * stands still, since somebody may have begun to speak.
   */
  const holdLoose = (): void => {
    disarm()
    const text = heardSoFar()
    const from = text === '' ? 'none' : origin(text)
    if (from === 'rest' || from === 'own') {
      const now = deps.now()
      const held = { text, since: loose?.since ?? now, changedAt: loose?.text === text ? loose.changedAt : now }
      loose = held
      if (from === 'rest' && last?.listened !== undefined && !mayBeListening(text) && output.engaged()) {
        // Before the cut, as speech holds the queue from its first frame on.
        syncHold()
        interrupt(false)
      }
      const isWhole = from === 'rest' && ear.kind === 'text' && ear.transcript.settled()
      // Nothing is spoken meanwhile, so words that never stand still are not waited for without end.
      arm(isWhole ? now : Math.min(held.changedAt + TEXT_SETTLE_MS, held.since + TEXT_WAIT_MS), () => { placeLoose(held) })
    } else {
      loose = null
      throwAway(from === 'lost')
    }
    syncHold()
    publish()
  }

  /**
   * Take the words that are there before an utterance can have any of its own, unless they have no place in it.
   * @param spoken - the utterance that has just begun.
   */
  const carry = (spoken: Utterance): void => {
    const text = heardSoFar()
    const from = text === '' ? 'none' : origin(text)
    if (from === 'none' || from === 'lost') {
      throwAway(from === 'lost')
      return
    }
    spoken.carried = plainWords(text).length
    spoken.saidFrom = from === 'rest' && last !== null ? last.said.saidFrom : spoken.startedAt - LATE_WORDS_MS
  }

  /** Lower the speaker under speech that may be an interruption. */
  const challenge = (spoken: Utterance): void => {
    if (!spoken.challenging) spoken.spokenMs = 0
    spoken.challenging = true
    const turn = output.turn()
    if (turn !== null && turnRecord(turn).soundAt === undefined) spoken.overSound = turn
    const sounding = output.sounding()
    if (sounding !== '') spoken.over.push(sounding)
    output.duck(true)
  }

  /** The speech over the reply was not an interruption after all, or the reply ended by itself first. */
  const withdraw = (spoken: Utterance): void => {
    spoken.challenging = false
    output.duck(false)
  }

  /**
   * Stop what is being spoken, here and on the host, and remember what was audible of it for the next `say`.
   * @param isStop - whether the user has pressed Stop, rather than said something over it.
   */
  const interrupt = (isStop: boolean): void => {
    const cut = output.cut()
    if (cut === null) return
    const record = turnRecord(cut.turn)
    record.interrupted = true
    // Only a recorded sound was heard, and no word: as if the reply had been dropped before it sounded.
    if (record.soundAt === undefined && !record.news) unheard = true
    else cutOff = cut.heard
    two.cuts(cut.turn, cut.heard)
    dropLines(isStop)
    // News that is stopped is told once more by the host, like any that is cut off.
    if (isStop && !record.news) stopped = true
    deps.record({ kind: isStop ? 'stopped' : 'cut', turn: cut.turn })
    deps.log(`voice turn ${cut.turn}: interrupted after “${cut.heard}”`)
    tellStop(cut.turn)
  }

  /** The same by hand, where speech over it may still be waiting to be weighed. */
  const interruptByHand = (isStop: boolean): void => {
    if (!output.engaged()) return
    if (utterance?.challenging === true) withdraw(utterance)
    interrupt(isStop)
  }

  /** How much has been said over the reply. */
  const overReplyMs = (spoken: Utterance): number => spoken.spokenMs + spoken.speechMs

  /** Whether it began over a recorded sound, or between the lines of several avatars, with the next reply to be heard still on its way. */
  const isBeforeReply = (one: Utterance): boolean =>
    (one.overSound !== null || one.isBetween) && (sending > 0 || settling > 0 || repliesDue().length > 0)

  /** Nothing sounds, and what one of several avatars goes on with is here already. */
  const noteBetween = (spoken: Utterance): void => {
    spoken.isBetween ||= two.isOn() && !output.engaged()
      && [...turns.values()].some(one => one.follows !== undefined && !one.interrupted && one.queued > one.passed)
  }

  /**
   * Whether listening words are only that: while the worker waits for an answer, or after a question, they are one. What the
   * voice asked before a reply that is still on its way has been answered.
   */
  const mayOnlyListen = (spoken: Utterance): boolean => view.asks.length === 0 && permissions.size === 0
    && (!output.engaged() || overReplyMs(spoken) <= LISTENING_MS)
    && (isBeforeReply(spoken) || spoken.startedAt - askedAt > ANSWER_MS)

  /** The same while nothing sounds: end what the avatars would go on with, if that is speech and not what somebody says who listens. */
  const weighSilence = (spoken: Utterance): void => {
    if (!two.isOn() || overReplyMs(spoken) < BARGE_IN_MS) return
    if (overReplyMs(spoken) <= LISTENING_MS && mayOnlyListen(spoken) && mayBeListening(heardSoFar())) return
    endExchange(false)
  }

  /** Stop the reply if the speech over it has lasted, and is neither the reply itself nor what somebody says who listens. */
  const weighChallenge = (spoken: Utterance): void => {
    if (!output.engaged()) {
      if (spoken.challenging) {
        withdraw(spoken)
        noteBetween(spoken)
      }
      weighSilence(spoken)
      return
    }
    if (!spoken.challenging) return
    const text = heardSoFar()
    if (overReplyMs(spoken) < BARGE_IN_MS || (mayOnlyListen(spoken) && mayBeListening(text)) || isEcho(text, spoken.over)) return
    withdraw(spoken)
    interrupt(false)
  }

  /**
   * The words of short speech over a reply, or of any over a sound that goes before one, are there: let the reply go on, or stop
   * it as if it had been stopped at once.
   * @param spoken - the open utterance, whose voice has stopped.
   * @param text - its words; null when they could not be read.
   */
  const weighWords = (spoken: Utterance, text: string | null): void => {
    const isOverReply = output.engaged()
    const isOwnVoice = text !== null && isEcho(text, spoken.over)
    if ((isOverReply || isBeforeReply(spoken)) && text !== null && (isOwnVoice || (mayOnlyListen(spoken) && (text === '' || isListening(text))))) {
      withdraw(spoken)
      const turn = output.turn() ?? spoken.overSound
      if (isOwnVoice) publish({ notice: echoNotice(text) })
      else {
        if (turn !== null) deps.record({ kind: 'listened', turn })
        // The recognizer may still have more of it.
        if (ear.kind === 'text') last = { said: { ...spoken, ending: {} }, at: deps.now(), stopped: false, listened: text }
      }
      throwAway(false)
      dropUtterance()
      return
    }
    withdraw(spoken)
    spoken.overSound = null
    spoken.isBetween = false
    if (isOverReply) interrupt(false)
    else endExchange(false)
    spoken.isClear ||= text !== null && text !== '' && !isOwnVoice
    armWindow(spoken)
    beginQuiet()
    publish()
  }

  /** The voice has stopped after a word or two over a reply. What they were tells whether that stops it. */
  const awaitWords = (spoken: Utterance): void => {
    if (ear.kind === 'text') {
      const { endedAt, changedAt, textAt } = spoken
      const text = heardSoFar()
      // While the recognizer has said nothing since the voice stopped, another word may be on its way.
      const known = textAt === null || textAt < endedAt ? endedAt + deps.pauseMs() : endedAt
      const at = text === '' || changedAt === null ? dueOf(spoken).at : Math.max(known, changedAt + TEXT_SETTLE_MS)
      arm(at, () => { weighWords(spoken, heardSoFar()) })
      return
    }
    const words = readNow(ear)
    spoken.words = words
    let isWeighed = false
    const weigh = (text: string | null): void => {
      // Unless they have spoken on, which is weighed as a whole.
      if (isWeighed || closed || utterance !== spoken || spoken.words !== words) return
      isWeighed = true
      weighWords(spoken, text)
    }
    void words.done.then(weigh)
    const within = ear.weighWithin?.()
    if (within !== undefined && output.engaged()) arm(deps.now() + within, () => { weigh(null) })
  }

  /** Hardly anything was said after the reply had stopped. Words that are not its echo show all the same that somebody has spoken. */
  const proveClear = (spoken: Utterance): void => {
    if (ear.kind === 'text') return
    const words = readNow(ear)
    spoken.words = words
    void words.done.then((text) => {
      if (closed || utterance !== spoken || spoken.words !== words || text === null || text === '' || isEcho(text, spoken.over)) return
      spoken.isClear = true
      beginQuiet()
    })
  }

  const openUtterance = (startedAt: number): Utterance => {
    const now = deps.now()
    const opened: Utterance = {
      startedAt, saidFrom: startedAt, speaking: true, real: false, endedAt: now, text: '', changedAt: null, textAt: null,
      challenging: false, overSound: null, isBetween: false, speechMs: 0, spokenMs: 0, words: null, over: [], firstText: null, carried: 0,
      gap: 0,
      murmured: false, holed: false, nods: 0, ending: {}, overMs: 0, isClear: false, quiet: null, brokenAt: null,
      pauses: { count: 0, longest: 0, done: null },
    }
    loose = null
    utterance = opened
    carry(opened)
    opened.text = heardSoFar()
    return opened
  }

  /**
   * Speech began, or went on after a pause the window had not closed yet.
   * @param speechMs - how much of it there has been.
   * @returns the utterance it belongs to.
   */
  const speechStarted = (speechMs: number): Utterance => {
    const startedAt = deps.now() - speechMs
    const spoken = utterance ?? openUtterance(startedAt)
    disarm()
    deps.listener?.hush()
    if (!spoken.speaking) {
      spoken.brokenAt = startedAt
      spoken.spokenMs += spoken.speechMs
      // What was read in the silence still counts should this be no voice.
      if (spoken.words !== spoken.quiet?.early) spoken.words?.giveUp()
      spoken.words = null
    }
    spoken.speaking = true
    spoken.speechMs = speechMs
    spoken.overMs = 0
    if (output.engaged()) challenge(spoken)
    else noteBetween(spoken)
    syncHold()
    return spoken
  }

  /**
   * The voice stopped.
   * @param spoken - the open utterance.
   * @param endedAt - when it did.
   */
  const speechEnded = (spoken: Utterance, endedAt: number): void => {
    spoken.speaking = false
    spoken.endedAt = endedAt
    if (spoken.challenging) {
      const stillSpeaking = output.engaged()
      if (stillSpeaking && overReplyMs(spoken) >= BARGE_IN_MS && !isEcho(heardSoFar(), spoken.over)) {
        awaitWords(spoken)
        return
      }
      withdraw(spoken)
      if (stillSpeaking) {
        throwAway(false)
        dropUtterance()
        return
      }
      noteBetween(spoken)
    }
    if (isBeforeReply(spoken)) {
      awaitWords(spoken)
      return
    }
    armWindow(spoken)
    if (spoken.overMs > 0 && !spoken.isClear) proveClear(spoken)
  }

  /**
   * Whether the user spoke on while the microphone was away. The voice may be heard before the browser says that it is back.
   * @param spoken - the open utterance.
   */
  const weighHole = (spoken: Utterance): void => {
    if (away === null || unvoiced === null || unvoiced.until <= away.from) return
    if (away.from - unvoiced.from > ADJACENT_MS || unvoiced.until - away.until > ADJACENT_MS) return
    spoken.holed = true
    away = null
  }

  const onSpeech = (event: SpeechEvent): void => {
    switch (event.kind) {
      case 'start': {
        const spoken = speechStarted(event.speechMs)
        if (isUnheard()) spoken.gap += event.speechMs
        break
      }
      case 'speech': {
        // Speech with no utterance open is speech a cap or a mute cut into.
        const spoken = utterance?.speaking === true ? utterance : speechStarted(event.speechMs)
        const now = deps.now()
        if (now - voiceAt >= WORD_MS) unvoiced = { from: voiceAt, until: now }
        voiceAt = now
        weighHole(spoken)
        if (isUnheard()) spoken.gap += event.speechMs - spoken.speechMs
        if (spoken.brokenAt !== null) breakQuiet(spoken, spoken.brokenAt)
        spoken.real = true
        spoken.speechMs = event.speechMs
        spoken.endedAt = deps.now()
        if (output.engaged()) spoken.overMs = event.speechMs
        spoken.isClear ||= event.speechMs - spoken.overMs >= BARGE_IN_MS
        weighChallenge(spoken)
        break
      }
      case 'end':
        if (utterance?.speaking !== true) break
        speechEnded(utterance, deps.now() - event.silenceMs)
        beginQuiet()
        break
      case 'misfire':
        if (utterance?.speaking !== true) break
        if (utterance.real) {
          // A noise inside the pause: the window still counts from the last real word.
          const { quiet } = utterance
          speechEnded(utterance, utterance.endedAt)
          if (isLive(quiet)) followQuiet(utterance, quiet)
          break
        }
        withdraw(utterance)
        buffer?.take()
        utterance = null
        publish({ transcript: '' })
        // Words that waited for somebody to speak still do.
        holdLoose()
        break
      default: {
        const unhandled: never = event
        throw new Error(`voice session: unhandled speech event ${JSON.stringify(unhandled)}`)
      }
    }
    publish()
  }

  /** Speech that never pauses is sent at the cap, and what follows is the next utterance. */
  const enforceCap = (): void => {
    if (utterance === null || deps.now() - utterance.startedAt < MAX_UTTERANCE_MS) return
    const spoken = utterance
    disarm()
    withdraw(spoken)
    // What has just begun is in no words that were read early.
    if (spoken.speaking) spoken.quiet?.over.abort()
    spoken.speaking = false
    spoken.endedAt = deps.now()
    finishUtterance(spoken, 'cap')
  }

  /** Whose it is, as the output queue takes it. */
  const spokenBy = ({ by }: { readonly by?: SpokenBy }): { by?: SpokenBy } => by === undefined ? {} : { by }

  /** Something of a turn is here: a line that the avatars go on with is a reply that is open, unless the user has spoken since. */
  const comes = ({ turn, by, follows, source }: Extract<ConversationEvent, { type: 'sentence' | 'sound' }>, record: TurnRecord): void => {
    if (!two.comes({ turn, by, follows, isNews: source === 'news' })) record.interrupted = true
    if (follows === undefined) return
    record.follows = follows
    record.sentAt ??= deps.now()
  }

  const onSentence = (event: Extract<ConversationEvent, { type: 'sentence' }>): void => {
    const record = turnRecord(event.turn)
    seen = Math.max(seen, event.turn)
    comes(event, record)
    // Late out of an interrupted turn, or repeated by a reconnect.
    if (record.interrupted || event.index <= record.lastIndex) return
    record.lastIndex = event.index
    record.sentenceAt ??= deps.now()
    record.news = event.source === 'news'
    if (record.silent) {
      addLine('voice', event.text, event.by)
      tellSounds(event.turn)
      return
    }
    if (record.news && cutNews !== null) {
      turnRecord(cutNews.turn).repeated = true
      cutNews = null
    }
    if (speakableString(event.text) !== '') record.queued = event.index
    output.add({ turn: event.turn, index: event.index, text: event.text, source: event.source, mood: event.mood, ...spokenBy(event) })
    publish()
  }

  const onSound = (event: Extract<ConversationEvent, { type: 'sound' }>): void => {
    const { turn, index, source, sound } = event
    const record = turnRecord(turn)
    seen = Math.max(seen, turn)
    comes(event, record)
    // As for a sentence; one that goes before a sentence that is here already comes too late.
    if (record.interrupted || record.silent || index <= record.lastIndex) return
    record.news = source === 'news'
    output.add({ turn, index, source, sound, ...spokenBy(event) })
    publish()
  }

  const onConversation = ({ lines, reply }: Extract<ConversationEvent, { type: 'conversation' }>): void => {
    // The host has each sentence it sent among its lines, also one that still waits here to be spoken.
    for (const record of turns.values()) record.shown = record.lastIndex
    if (reply !== undefined) {
      const record = turnRecord(reply.turn)
      record.ended = false
      if (reply.avatar !== undefined) two.answers(reply.turn)
      // One that is not known here was asked for on a page before, unless its `say` is still unanswered.
      if (record.sentAt === undefined && record.lastIndex === -1 && sending === 0 && reply.begun) {
        // Or the avatars went on while this page had no stream. What is still to come of that is spoken.
        record.silent = !isBack || reply.avatar === undefined
        record.sentenceAt = deps.now()
      }
      record.sentAt ??= deps.now()
    }
    // What is still on its way to the host stays where it can be seen.
    const asked = [...onTheWay].find(item => item.nth > 0)
    const own = asked === undefined || hasReached(lines, asked) ? [] : [{ who: 'you' as const, text: asked.words as string }]
    // It does not have who said them, which is known of those that are here already.
    let from = 0
    publish({
      lines: [...lines, ...own].slice(-MAX_LINES).map(({ who, text, avatar }: ConversationLine) => {
        const id = nextLineId
        nextLineId += 1
        const at = view.lines.findIndex((line, n) => n >= from && line.who === who && line.text === text)
        if (at !== -1) from = at + 1
        if (avatar !== undefined) return { id, who, text, ...whose(avatar) }
        const by = view.lines[at]?.by
        return { id, who, text, ...by === undefined ? {} : { by } }
      }),
    })
  }

  const closeAsk = (askId: string): void => {
    permissions.delete(askId)
    publish({ asks: view.asks.filter(ask => ask.askId !== askId) })
  }

  return {
    frame(samples: Float32Array, event: SpeechEvent | null): void {
      if (closed || view.muted) return
      if (event !== null) onSpeech(event)
      buffer?.push(samples, utterance === null ? 'idle' : 'speech')
      enforceCap()
      if (wake !== null && deps.now() >= wake.at) {
        const due = wake
        disarm()
        due.run()
      }
    },
    heardText(): void {
      if (closed || ear.kind !== 'text') return
      const spoken = utterance
      if (spoken === null) {
        holdLoose()
        return
      }
      const now = deps.now()
      if (now - spoken.startedAt < RECOGNIZER_LAG_MS) carry(spoken)
      const text = heardSoFar()
      const textWords = plainWords(text).length
      if (textWords > 0) spoken.firstText ??= { textAfter: now - spoken.startedAt, textWords }
      if (text !== spoken.text) spoken.changedAt = now
      spoken.textAt = now
      spoken.text = text
      weighChallenge(spoken)
      publish({ transcript: spoken.challenging ? '' : text })
      if (spoken.speaking) return
      if (spoken.challenging || isBeforeReply(spoken)) awaitWords(spoken)
      else armWindow(spoken)
    },
    sounded(sentence: LiveSentence, audible: boolean): void {
      if (closed) return
      const record = turnRecord(sentence.turn)
      record.passed = Math.max(record.passed, sentence.index)
      if (sentence.index > record.shown) addLine('voice', sentence.text, sentence.by)
      tellSounds(sentence.turn)
      if (!audible) return
      const { turn, index } = sentence
      if (wantsAnswer(sentence.text)) {
        askedAt = Infinity
        askedIn = { turn, index }
      } else if (askedAt === Infinity && (askedIn.turn !== turn || askedIn.index !== index)) askedAt = deps.now()
      // A turn that starts after the cut makes the cut old news: what the user
      // says next follows this one, which nobody has interrupted.
      if (record.soundAt === undefined) {
        cutOff = undefined
        deps.record({ kind: 'sound', turn: sentence.turn })
      }
      record.soundAt ??= deps.now()
      logTurn(sentence.turn, record)
      publish({ caption: sentence.text, talking: sentence.by?.avatar })
      if (utterance?.speaking !== true) return
      if (utterance.challenging) utterance.over.push(sentence.text)
      else challenge(utterance)
    },
    soundPlays(): void {
      if (!closed && utterance?.speaking === true && !utterance.challenging) challenge(utterance)
    },
    outputChanged(): void { publish() },
    host(event: ConversationEvent): void {
      if (closed) return
      switch (event.type) {
        case 'sentence':
          onSentence(event)
          break
        case 'sound':
          onSound(event)
          break
        case 'turn-end':
          onTurnEnd(event)
          break
        case 'mode':
          if (event.chatOnly) chatUntil = Infinity
          else if (view.chatOnly === true) chatUntil = deps.now()
          publish({ chatOnly: event.chatOnly })
          break
        case 'worker':
          publish({ worker: event.worker })
          break
        case 'ask':
          if (event.ask.kind === 'permission' && !permissions.has(event.ask.askId)) {
            permissions.set(event.ask.askId, deps.now())
            fullPause()
          }
          publish({ asks: [...view.asks.filter(ask => ask.askId !== event.ask.askId), event.ask] })
          break
        case 'ask-closed':
          closeAsk(event.askId)
          break
        case 'conversation':
          onConversation(event)
          break
        case 'error':
          if (event.fatal) deps.fatal(event.message, event.moved === true)
          else publish({ notice: event.message })
          break
        default: {
          const unhandled: never = event
          throw new Error(`voice session: unhandled host event ${JSON.stringify(unhandled)}`)
        }
      }
    },
    reconnected(): void {
      // A `turn-end` sent while the stream was down is not repeated, and a turn
      // waiting on one would show as thinking or speaking for good. A turn that
      // is in fact still going simply carries on with its next sentence.
      for (const [turn, record] of turns) {
        record.ended = true
        output.endTurn(turn)
      }
      isBack = true
      // News may have been cut off or repeated in that time as well.
      bringBack()
      repeating = true
      publish({ asks: [], notice: '' })
    },
    askAnswered: closeAsk,
    notice(message: string): void { publish({ notice: message }) },
    setMuted(on: boolean): void {
      if (closed || view.muted === on) return
      // Nothing would show that they speak on.
      fullPause()
      if (on && utterance?.speaking === true) speechEnded(utterance, deps.now())
      publish({ muted: on })
    },
    micLost(): void {
      if (closed) return
      fullPause()
      if (utterance?.speaking === true) speechEnded(utterance, deps.now())
      publish()
    },
    micBack(from: number, until: number): void {
      if (closed || until - from < WORD_MS) return
      away = { from, until }
      if (utterance !== null) weighHole(utterance)
    },
    stopTalking(): void {
      if (closed) return
      stops += 1
      if (last !== null) last.stopped = true
      // Before the cut, which lets the queue go on with the next turn in it.
      output.dropReplies()
      interruptByHand(true)
      endExchange(true)
      dropLines(true)
      for (const turn of repliesDue()) silence(turn)
      publish()
    },
    typed(text: string): void {
      const said = text.trim()
      if (closed || said === '') return
      const now = deps.now()
      settle(said, {
        startedAt: now, saidFrom: now, endedAt: now, over: [], firstText: null, carried: 0, gap: 0, murmured: false, holed: false,
        ending: {},
      })
      // Before the cut, as speech holds the queue from its first frame on.
      syncHold()
      interruptByHand(false)
      publish()
    },
    whenAtRest(run: (() => void) | null): void {
      if (closed) return
      resting = run
      settleRest()
    },
    setEar(next: LiveEar): void {
      fullPause()
      ear = next
      buffer = bufferFor(next)
      last = null
    },
    deaf: () => !deps.canInterrupt() && output.engaged(),
    leftOff: () => ({
      seen,
      untold: output.untold().flatMap((turn) => {
        const repeat = turns.get(turn)?.standsFor
        return repeat === undefined ? [turn] : [turn, repeat]
      }),
    }),
    unsent(): Unsent[] {
      // Its pause may be over by now, and only the page have stood still.
      if (utterance?.real === true && !utterance.speaking && !utterance.challenging && ear.kind === 'audio') finishUtterance(utterance, 'pause')
      return [...onTheWay]
    },
    sendUnsent(before: readonly Unsent[]): void {
      for (const item of before) if (!hasReached(view.lines, item)) settle(item.words, item.said)
      syncHold()
      publish()
    },
    close(): void {
      if (closed) return
      closed = true
      for (const reading of readings) reading.abort()
      resting = null
      disarm()
      deps.listener?.hush()
      utterance?.quiet?.over.abort()
      utterance = null
      output.close()
    },
  }
}
