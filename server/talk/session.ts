/**
 * One voice conversation: the front model's turns, the worker's news, and the
 * user's decisions.
 *
 * ## Turns
 *
 * The front process answers one message at a time, so turns are serialized.
 * The user goes first: a new utterance interrupts the reply being generated,
 * and waits only for the CLI to confirm that (milliseconds) before it is sent.
 * News waits until no utterance is queued, is told one item at a time, and is
 * queued once more when it was cut off. News is also held while no client is
 * listening, and for a moment after an interrupt, because the user is
 * then speaking. Finished work and plain notices wait for a pause: until the user has neither spoken nor typed for
 * `newsHoldMs`, or for `newsMaxWaitMs` when they never pause. Somebody who begins a new talk has only just come, so that counts like a word of
 * theirs. When they speak about work ({@link mayMeanWork}), what waits is told right after the reply to that. What failed, what the worker asks, and
 * a notice that somebody has to look ({@link NewsItem}) wait for none and go before those, and after a request the others leave the user time to
 * answer it: a yes after them would not count. A reply that goes out while news waits is told only that it is
 * there ({@link waitingNote}). News of which a sentence went out to nobody is told again in full once somebody listens.
 *
 * An utterance cut off before the model produced anything goes along with the
 * next one, since the CLI may have dropped it and it is often the first half of
 * the same thought. The model is told that it was said before, and how long ago,
 * so that it answers what the user says now. One older than `unansweredMs` is
 * only mentioned as context, and nothing that was said before the user pressed
 * Stop goes along at all.
 *
 * ## What the user has heard
 *
 * The model takes everything it wrote for said. The client tells with the next
 * utterance what was not: how far a reply had got that the user spoke over, that
 * a reply was dropped before any of it sounded, and that the user stopped it by
 * hand. The model is told so. Which turns became audible, and which were cut off, comes with every request ({@link VoiceSession.played}).
 * That is what the rule for a spoken yes below goes by.
 *
 * ## Another client
 *
 * A session outlives the page it is shown on: a page that was reloaded, or one in
 * another window, carries it on ({@link VoiceSession.resume}). It is sent the last
 * lines of the conversation, which take the place of the ones it has. A reply that
 * was under way runs to its end and is only shown. News that may not have been
 * heard to its end is told again, and so is every request still pending: a spoken
 * yes counts only after an announcement made to the client that has the session now.
 *
 * ## A fresh front process
 *
 * Every reply has Claude read again all that the front process was ever sent, so a long talk costs more with
 * each one. That is why the process is replaced between two turns, never during one, when
 *
 * - it has grown by more than `freshTokens` since its first message (`front-context.ts`), as soon as a turn is over, nothing else is
 *   to be said and the user is not known to be speaking;
 * - `freshIdleMs` have passed since its last turn, because Claude's prompt cache is over then;
 * - the user has chosen another model or effort ({@link VoiceSession.renewFront}).
 *
 * The new one is nearly always up before the user speaks again. A reply has to wait for it when they speak right after the change, or when their
 * words were waiting already as another model or effort took effect. The first reply after that carries what was said so
 * far in few words, until the model has begun to answer one ({@link VoiceSession.recapNote}). All that is still owed lives here and not in the
 * process: words without an answer, notes, news, requests, Chat only. What was already sent to the client
 * is still being spoken then, and is not affected.
 *
 * ## What the front model knows of the work
 *
 * A message tells it of the worker what is new since the last one it has read ({@link Known}). That is noted when
 * the model begins to answer, because the CLI may have dropped a message that was cut off before that, and it is forgotten
 * with the process. The standing instructions say that what is not mentioned has not changed.
 *
 * ## The persona
 *
 * The front model talks as the persona of the avatar that is chosen ({@link SessionDeps.persona}).
 * Every front process is started with the one there is then. When there is another one
 * by the time a message goes to it, a note before that message says so, once: it is said
 * again only when the model did not begin to answer, since the CLI may have dropped it. A question
 * of the worker's goes without that note, which then comes with the message after it. Nothing
 * for the worker is made from the persona.
 *
 * ## What the avatar remembers
 *
 * An avatar has a story, a diary and notes about the user ({@link SessionDeps.memory}). The model sees none
 * of it by itself. Everything here belongs to the avatar that was chosen when the message of the turn went out, because that
 * is the one that speaks.
 *
 * - **The first message of a talk** has a line about how it greets and what it wrote down last, and so has
 *   the first one after another avatar was chosen. It is said again only when the model did not begin to answer.
 *   A talk begins with the session, when the user starts voice again after a break ({@link VoiceSession.resume}), and
 *   when they speak again after `NEW_TALK_MS` of silence. The line also says how long they were away, if that was
 *   longer than `AWAY_MS`, and which work was over in that time that they may not have heard of ({@link LastTalk}).
 * - **A lookup** is a `<recall>` in a reply. The model stops after it, and the host answers with a
 *   message of passages, on which the model goes on. For the client both are one turn: what was said before
 *   the tag is spoken meanwhile. There is one lookup to a turn; another tag does nothing. If the model says nothing after
 *   the answer, the host says so in its place. What it writes between the tag and the answer is not spoken, since it is a guess.
 *   A lookup changes nothing, so Chat only allows it, like the web. In a reply that used the web it is not
 *   carried out: a page must not get at what is in the files. For the same reason the model is told to use no web after a passage.
 * - **What was found** is text like that of a page, so no tag after it is carried out in that reply either,
 *   not even one for the diary. After a lookup that found nothing there is no such text, and nothing changes.
 * - **What comes along without a lookup**: when the user's words are about just what one passage says (`brought-to-mind.ts`),
 *   their message brings it. The rule is the same as for a lookup: from the first word on, nothing in that reply reaches the worker or the diary. A
 *   `<recall>` is still answered, since it changes nothing. So that no work is lost to it,
 *   none comes with words that may ask for work ({@link mayMeanWork}), with work still owed, or while the worker waits for an answer; nor in
 *   Chat only. A passage comes once in a talk, whichever way it was given.
 * - **A line for the diary** is a `<remember>`. It is written down unless the reply had used the web, was
 *   given a passage, or belongs to Chat only, in which nothing the model writes has an effect that stays.
 *   At most `MAX_DIARY_LINES` are written in a talk and on a day of it. The model is told with the
 *   user's next words why a line was not kept.
 *
 * ## Sounds
 *
 * An avatar can have recordings of human sounds. The model asks for one with a `<sound>` in any turn but that in which it passes on a question
 * of the worker's, and the host asks for one itself when the first sentence of a reply has not come `THINKING_AFTER_MS` after the
 * user's words arrived. `sounds.ts` decides whether one is heard, and which recording; nobody is told of one that is not.
 * The client may murmur one by itself while the user is telling something. It is told beforehand which that would be, and says when it
 * has ({@link VoiceSession.murmured}); no turn has a part in that.
 * The client gets the name of the file, in its place among the sentences. A sound is no sentence: it is in no transcript,
 * and has no part in what counts as said or heard. The model is told which kinds there are as it is told of the persona.
 *
 * ## What the front model may do
 *
 * Its tags are acted on only in replies to the user. In a news turn, whose
 * message quotes the worker, they are stripped and ignored, those of the avatar's memory too. The mood of its words is
 * no action: it goes to the client with each sentence of any turn. When a tag of a reply is not carried out, the
 * model may have said "On it." already. So it is given one more message when that reply is over, with which it tells the user that this has
 * not been passed on and asks whether it should be; if it does not, the host does ({@link NOT_PASSED_ON}). For the client both are one turn, as with a
 * lookup, and still no tag of it is carried out. This is left out in Chat only, and while a permission is pending, because the user's no to that
 * question would count for the permission; then, and when the user speaks first, the model learns it with their next words.
 *
 * What the model has read stays in its mind, and may come out in a later reply. So once its process was given a text that somebody else than the user
 * may have written ({@link Seat.hasOutside}: from the web, from the worker, out of its files, or the talk in which there was one), a task, an
 * answer or a stop is carried out only when the user's own words call for work ({@link meansWork}), or are their yes to a question about work that
 * an avatar has just asked them ({@link offersWork}, {@link VoiceSession.meaningOf}); for a stop, a word such as "stop" is enough
 * ({@link meansStop}). Otherwise it goes as above, and the model asks. A process that begins anew has read
 * nothing but what it is told of the talk.
 *
 * An answer to a question of the worker's goes in with the user's own words behind it ({@link withOwnWords}), whatever the model has read. A plain yes
 * where they have said a plain no, or the other way round, does not go in at all ({@link isOpposite}): the model asks them once more, in the same way.
 *
 * ## Permissions
 *
 * No model has a part in them, and no tag can decide one. The host announces a request by itself, in fixed words with exactly what is wanted
 * (`spoken-request.ts`), in the voice of the first avatar and as a turn of its own ({@link VoiceSession.announce}). While one is pending, the
 * user's utterance is matched against a fixed phrase list before the model sees it. A yes counts only when
 *
 * - it is, as a whole, one of the listed phrases;
 * - exactly one permission is pending, it can be said in full, and `approveByVoice` is on;
 * - the client has said that the announcement became audible, at least `approvalMinDelayMs` and at most `approvalMaxAgeMs` ago, and
 *   nothing of it was cut off;
 * - nobody has said anything since, neither the user nor an avatar (`announcements.ts`).
 *
 * A no does no harm, so it needs only the phrase, a single request, and that this was announced so long ago.
 *
 * Everything else goes to the model as talk and leaves the request pending. It is announced once more when the talk pauses: after each yes that did not
 * count, and once when the user speaks of something else or cuts it off.
 *
 * ## The web
 *
 * In a reply, also in Chat only, the model may search the web and read pages. A page
 * can say anything, so nothing the model writes after having used the web is taken for
 * the user's wish: from the first web call of a turn on, none of its tags is carried
 * out. The model is told so as described above, and is to offer the work
 * and wait for their word. A page could also have it carry something of the talk out in an address. So the
 * process asks before each page, and the host allows only an address into which nobody can have put anything
 * (`web-addresses.ts`). A turn that is still not over `webTimeoutMs` after that call
 * is ended with a few spoken words about it. News is told without the web: a turn that
 * turns to it all the same is cut off.
 *
 * ## What the user types
 *
 * Typed text goes straight to the worker ({@link VoiceSession.sendWorker}). It
 * takes no turn and cuts off no reply; the model is told of it with the user's
 * next utterance. It answers a pending question, but it is never matched against
 * the phrase list above: only speech and the buttons decide a permission. What begins with `/` or `!` is a command of Claude Code there, as
 * in its terminal, and only there: a task of the model's always goes in behind its number (`worker-note.ts`). A task
 * the user types in the worker's own terminal is reported by the worker, and
 * the model is told of it the same way.
 *
 * ## Chat only
 *
 * The user can keep the worker out of the conversation
 * ({@link VoiceSession.setChatOnly}). Then nothing that is said, and nothing the
 * model writes, reaches the worker: tags are dropped where they would be carried
 * out, and a spoken yes or no is not matched. A reply to something said while the
 * mode was on, and one during which it was on at any moment, hands nothing over
 * even when the mode is off by then ({@link Turn.isChat}). What the model had
 * promised before is forgotten as well, so nothing said earlier is handed over late.
 *
 * Work that runs goes on. News waits until the mode is off, and every pending
 * request is announced anew then, before a spoken yes counts. The user's own
 * acts on the screen still reach the worker: the buttons, and what they type.
 *
 * ## Two or three avatars
 *
 * On "Double" two avatars talk with the user and on "Triple" three ({@link SessionDeps.pair}), of whom as many do as the client can play voices.
 * Each has a place of its own (`seat.ts`): its front process and context, its persona, what it remembers, its model. All of the above holds for each
 * of them, but for what follows. With one avatar there is one place, and nothing of this section happens.
 *
 * - **One speaks at a time.** {@link VoiceSession.live} is the only turn there can be that was not cut off. `two-voices.ts` has the
 *   rules for who that is and when another one goes on; no model has a say in it.
 * - **The first avatar does all that has to do with the work.** It hands tasks over and tells the news, and permissions are asked for in its voice. The others can only
 *   pass the user's words on: a `<pass/>` in the answer of one, or any tag for the worker, has the first answer the same words at once, in a turn that
 *   follows ({@link SpeakerMark.follows}). If that one had used the web before, or was given a passage, nothing the first writes for the worker
 *   in that turn is carried out, as if it had been its own web.
 * - **Lines between them** are turns of their own, which the host begins ({@link VoiceSession.goOn}). The next one is written only once the client
 *   has said that the one before sounds ({@link VoiceSession.sounds}), so that at most one is lost when the user speaks. News waits until
 *   they are done, but what is urgent or wanted ends them. No tag for the worker counts in them; a line for the diary does.
 * - **All know who said what.** One record of the talk is kept here, and each model gets with its next message what was said since its last words.
 *   When a process begins anew it is told the whole talk as described above, with the names.
 * - **What was not heard was never said.** The client tells of which turn `heard` was audible, and which turns never sounded. The record is
 *   set right by that before anybody answers ({@link VoiceSession.takeIn}), and every model that had been told more is told so.
 * - **The others start a little later** than the first, which they are not to slow down, one after the other, or as soon as they are needed. Another
 *   choice of them, or another persona, has all begin anew between two turns; another model only the one it is for; another voice none.
 * - **One of the others failing is no end of the talk.** The first answers in its place, and after {@link MAX_FRONT_FAILURES} failures in a row it is
 *   left out until another page, another model or another choice of the avatars comes. If there is a third, the rules go on with the two that are left.
 * - **Chat only is one switch for all.** While it is on nothing of any of them reaches the worker, and nothing is passed on; they go on with
 *   each other as before. It counts for what is running in every place, for words that wait to be passed on, and for what
 *   they are at, as it does for a reply. Each model is told by itself, so also one that starts later.
 *
 * @module talk/session
 */

import { randomUUID } from 'node:crypto'
import { CLAUDE_LOGIN_FAILURE } from '../host/claude-cli.ts'
import type { AvatarMemory, Opening, Pair, Passage, SoundKind } from '../avatar/voice-avatar.ts'
import { dayOf } from '../avatar/day.ts'
import { Announcements } from './announcements.ts'
import { broughtToMind } from './brought-to-mind.ts'
import type { ClaudeExit, ClaudeMessage } from './claude-process.ts'
import { FrontContext } from './front-context.ts'
import type { FreshWhy } from './front-context.ts'
import type { LastTalk } from './last-talk.ts'
import {
  buildAskNews, buildLineMessage, buildNoticeNews, buildResultNews, buildSayMessage, clipLine, cueNote, CUT_SHORT_NOTE, cutOffNote, decisionNote,
  heardNote, knownFrom, lookupNote, neutralize, neverSaidNote, newsAfter, offeredNote, oldWordsNote, openingNote, otherUnheardNote, personaNote, recapNote,
  setRightNote, sinceNote, soundNote, spokenDecision, STOPPED_NOTE, toldOf, typedNote, waitingNote,
} from './prompt.ts'
import type { Beside, Character, ChatOnly, Cue, Known, NewsItem, RecapLine, Return, WorkerBrief } from './prompt.ts'
import { ReplyParser } from './reply-parser.ts'
import type { ReplyEvent, SentenceMood } from './reply-parser.ts'
import type { WorkerProcess } from './print-worker.ts'
import { newSeat } from './seat.ts'
import type { Seat } from './seat.ts'
import { kindsOf, SoundLimits } from './sounds.ts'
import type { Recordings } from './sounds.ts'
import { announcementOf } from './spoken-request.ts'
import type { SpokenRequest } from './spoken-request.ts'
import type { PageLine, Speech, TurnLine, TurnRecord } from './turn-record.ts'
import { asksSomething, bySilence, linesOf, MOST_LINES, speaksTo, spokenTo, TurnRules } from './two-voices.ts'
import type { Named, Place, Plan, Standing } from './two-voices.ts'
import { nameIn, UsageReader } from './usage-record.ts'
import type { Used, Who } from './usage-record.ts'
import { WebAddresses } from './web-addresses.ts'
import { agrees, isOpposite, mayMeanWork, meansStop, meansWork, offersWork } from './wishes.ts'
import type { Ask, VoiceWorker, WorkerCallbacks, WorkerView } from './worker.ts'
import type { HelperLogView } from './worker-helpers.ts'
import { WorkerLog } from './worker-log.ts'
import type { WorkerLogEntry, WorkerLogKind } from './worker-log.ts'
import { withOwnWords } from './worker-note.ts'
import { answerFor } from './worker-text.ts'

/** One line of the conversation as a client shows it. */
export interface ConversationLine {
  who: 'you' | 'voice'
  text: string
  /** The avatar that said it, and the place it had; only for what was said while several talked. */
  avatar?: string
  place?: Place
}

/** What an event of a turn says of who speaks, while several avatars talk; with one it says nothing. */
export interface SpeakerMark {
  /** The first avatar, the second or the third. */
  place?: Place
  /** Its id. */
  avatar?: string
  /** The voice it speaks with in this talk; '' for the default one. */
  voice?: string
  /** The turn before it that it goes on from: the host began this one by itself, and no `say` was answered with its number. */
  follows?: number
}

/** The events a client receives, by name. */
export interface VoiceEvents {
  /**
   * The conversation so far, sent once to each new connection: the client shows
   * these lines in place of any it has. `reply` is the turn that answers the user
   * right now; when it has `begun`, its sentences so far are among the lines.
   */
  'conversation': { lines: readonly ConversationLine[]; reply?: { turn: number; begun: boolean } & Pick<SpeakerMark, 'place' | 'avatar'> }
  /** `mood` is what the talking face is to look like while it is said; it is for the page alone and acts on nothing. */
  'sentence': { turn: number; index: number; text: string; source: 'reply' | 'news'; mood: SentenceMood } & SpeakerMark
  /**
   * A recording to play, `file` in the folder of `avatar`. `index` is that of the sentence it goes before. With
   * `thinking` it only fills the wait for the first one, and is not worth playing once that is there.
   */
  'sound': { turn: number; index: number; source: 'reply' | 'news'; avatar: string; file: string; thinking?: true } & SpeakerMark
  /** The recording to murmur with, very softly, when the user next pauses in the middle of what they are telling; without a `file` there is none. */
  'murmur': { avatar?: string; file?: string }
  'turn-end': { turn: number; interrupted: boolean } & Pick<SpeakerMark, 'follows'>
  /** Whether the worker is kept out of the conversation; sent to each new connection and at every change. */
  'mode': { chatOnly: boolean }
  'worker': WorkerView
  'worker-log': WorkerLogEntry
  /** `byVoice`: a spoken yes can settle it, or, for a question, a spoken answer. Without it only a button can. */
  'ask': Omit<Ask, 'openedAt' | 'spoken'> & { byVoice: boolean }
  'ask-closed': { askId: string }
  /** `fatal` means that this client can do nothing more here; with `moved` that is because another has the session now, which goes on. */
  'error': { message: string; fatal: boolean; moved?: true }
}

/** What a client that is gone had not finished telling. */
export interface Unfinished {
  /** The last turn it received anything of; 0 for none. */
  seen: number
  /** The news turns up to that one of which something was still to be spoken. */
  untold: readonly number[]
}

/** What a client says of an utterance besides its words and what was heard of the reply before it. */
export interface SayFacts {
  /** Chat only was on at some moment while the user said it, which may be over by the time it arrives here. */
  beganInChat?: boolean
  /** The reply before it was dropped before any of it had sounded. */
  unheard?: boolean
  /** The user has pressed Stop since the utterance before. */
  stopped?: boolean
  /** When it was said, for the record. */
  speech?: Speech | undefined
  /** The turn that the user spoke over, of which `heard` was audible. Only this and the next field count while several avatars talk, and `unheard` does not. */
  cut?: number | undefined
  /** The turns that were dropped before any of them had sounded. */
  dropped?: readonly number[] | undefined
}

/** The session's timings and limits; see `Config` in `voice-agent.ts` for each. */
export interface SessionLimits {
  turnTimeoutMs: number
  unansweredMs: number
  webTimeoutMs: number
  stopGraceMs: number
  newsHoldMs: number
  newsMaxWaitMs: number
  approveByVoice: boolean
  approvalMinDelayMs: number
  approvalMaxAgeMs: number
  maxResultChars: number
  freshTokens: number
  freshIdleMs: number
}

/** What {@link VoiceSession} needs from `voice-agent.ts`. */
export interface SessionDeps {
  limits: SessionLimits
  /** The persona of the avatar that is chosen now; '' for none. */
  persona: () => string
  /** What that avatar remembers; undefined for none. */
  memory: () => AvatarMemory | undefined
  /** The two or three avatars that are to talk with the user; undefined for one. */
  pair?: () => Pair | undefined
  /** How many voices the client can play, which is one if it does not say. Of more avatars only the first ones talk. */
  voices?: number
  /** When the user last spoke, in this session or one before. */
  lastTalk: LastTalk
  /** What the client is told when the CLI has no login. */
  signIn: () => string
  /** Start the front process, with who it is in its standing instructions, and who else talks with the user. */
  startFront: (character: Character, onMessage: (message: ClaudeMessage) => void, onExit: (exit: ClaudeExit) => void, two?: Beside) => WorkerProcess
  /** Make the worker. */
  createWorker: (callbacks: WorkerCallbacks) => VoiceWorker
  /** Send an event to every connected client. */
  emit: <K extends keyof VoiceEvents>(event: K, payload: VoiceEvents[K]) => void
  /** How many clients are connected. */
  listeners: () => number
  /** Write one log line. */
  log: (message: string) => void
  /** Where the times of every turn are written. */
  record: TurnRecord
  /** Write what one message of a front model has used. */
  recordUsage: (used: Used) => void
}

/** Something the user said. */
interface Utterance {
  text: string
  /** Epoch ms it arrived. */
  at: number
  /** Chat only was on at some moment since they began to say it. */
  isChat: boolean
  /** Another avatar has passed it on to the first, which has not seen to it. */
  isHanded?: true
  /** It calls for work by itself, or agrees to what an avatar had just asked. */
  isMeant?: true
  /** It came right after a question of an avatar's. */
  isReply?: true
}

/** An utterance that waits for its turn. */
interface QueuedSay extends Utterance {
  turn: number
  heard: string | undefined
  facts: SayFacts
  /** Who answers it, and what comes then; undefined with one avatar, and until that is decided. */
  plan?: Plan
  /** What the one that answers is told beside the words; undefined for what the plan says. */
  cue?: Cue
  /** What the avatar is called that the words were for before; undefined for none. */
  from?: string | undefined
  /** The turn before, when the host has the words answered once more by itself. */
  follows?: number
  /** Why nothing that is written for the worker in answer to it is carried out, though it could be. */
  handed?: 'passed' | undefined
}

/** What the avatars say to each other, or each to the user, after the user's words. */
interface Exchange {
  kind: Exclude<Plan['then'], 'nothing'>
  /** How many lines it has, with the answer to the user. */
  line: number
  /** The turn of the last of them that had words. */
  turn: number
  /** What the avatar is called that said it. */
  by: string
  /** The user's words. */
  said: readonly Utterance[]
  /** Chat only was on when they were said, or at some moment since. */
  isChat: boolean
  /** Who speaks next, once the last line sounds. */
  next: Place
  /** Who still has to give an answer, in this order; of a discussion, who takes part in it. */
  rest: readonly Place[]
  /** The last line has spoken to that one by name. */
  isSpokenTo: boolean
  /** The first avatar is one of those that answer the user's words, so nobody has to pass them on to it. */
  hasFirst: boolean
  /** Something in the last line came from the web or from a file, so nothing that is written for the worker after it is carried out. */
  isTainted: boolean
  /** Gives up waiting for the client to say that the line sounds. */
  timer: ReturnType<typeof setTimeout> | undefined
}

/** News waiting to be told. */
interface QueuedNews {
  item: NewsItem
  /** True once a turn telling it was cut off. */
  again: boolean
  /** True when it was told, but the user may not have heard it. */
  unheard: boolean
  /** True once the user has spoken about work while it waited, so that it waits for no pause any more. */
  wanted: boolean
  /** Epoch ms since when it waits, however often it is told. */
  since: number
}

/** News that was told. */
interface ToldNews {
  turn: number
  item: NewsItem
  /** Epoch ms it was told. */
  at: number
  /** Another client has the session since, and it was not told again to that one, so it is over for good. */
  isSettled: boolean
}

/** One front turn, from its message to the CLI's `result`. */
interface Turn {
  id: number
  /** Whose process answers. */
  seat: Seat<Turn>
  /** The avatar that speaks in it, for the record of the tokens. */
  who: Who
  /** The turn it goes on from, when the host began it by itself while several avatars talk. */
  follows: number | undefined
  /** What the host began it for while several avatars talk; undefined for an answer to the user, and for news. */
  part: Exclude<Cue['kind'], 'followed'> | undefined
  /** What the others are to do when it is over. */
  then: Plan['then']
  /** Which others, as in {@link Plan.rest}. */
  rest: Plan['rest']
  /** An avatar other than the first did not come to an end of it, and that is seen to. */
  hasFailed: boolean
  /** Its message tells how the avatar begins a talk, and what it wrote down last. */
  opens: boolean
  /** As in {@link QueuedSay}. */
  handed: 'passed' | undefined
  /** An avatar other than the first passes the user's words on. */
  passes: boolean
  /** The last line of the conversation that the model knows once it has read the message. */
  read: number
  /** What was still to be told and went into the message; undefined for nothing that has to be told again when the model never gets it. */
  took: Pick<Seat<Turn>, 'notes' | 'corrections' | 'typed' | 'cutOff' | 'toldChatOnly'> | undefined
  source: 'reply' | 'news'
  /** The news being told; undefined on a reply. */
  news: QueuedNews | undefined
  /** The utterances being answered; empty on news. */
  said: Utterance[]
  /** What the record says of the utterances or the news. */
  facts: Pick<TurnLine, 'speech' | 'earlier' | 'old' | 'settled' | 'waited' | 'again'>
  parser: ReplyParser
  /** Sentences sent so far. */
  sentences: number
  /** Tags so far, whether or not they were carried out. */
  actions: number
  /** Why the first of them that was not carried out was not; undefined for none. */
  refused: keyof typeof REFUSED | undefined
  /** How many sentences it had when the model was asked to set that right; undefined before. */
  rightedAfter: number | undefined
  /** One of them did something. */
  acted: boolean
  /** Chat only was on when something it answers was said, or at some moment since. None of its tags is carried out. */
  isChat: boolean
  /** It answers after a reply that was cut off, of which the user had called for some work that may still be owed. */
  isOwed: boolean
  /** The model has used the web in it. No tag after that is carried out. */
  usedWeb: boolean
  /** The text being written came as deltas, so the whole message that repeats it is nothing new. */
  streamed: boolean
  interrupted: boolean
  /** Some of it reached no client, so that news has to be told again. */
  unheard: boolean
  /** The persona its message tells of; undefined when it tells of none. */
  persona: string | undefined
  /** The kinds of sounds its message tells of; undefined when it tells of none. */
  sounds: readonly SoundKind[] | undefined
  /** What the avatar remembers that speaks in it; undefined for none, and on news. */
  memory: AvatarMemory | undefined
  /** Its lookup, once it has asked for one. */
  lookup: Lookup | undefined
  /** The passage its message brings without one. */
  offered: Passage | undefined
  /** Its message carries what was said so far. */
  hasRecap: boolean
  /** What the front process knows of the work once it has read the message; undefined when that says nothing about it. */
  known: Known | undefined
  /** How much the model read for it, in tokens; undefined when the CLI did not say. */
  tokens: number | undefined
  /** The CLI reported a missing login during this turn. */
  loginFailed: boolean
  /** Epoch ms the utterance arrived, or the news turn began. */
  startedAt: number
  /** Epoch ms the message was written; a request that arrived later is unknown to the model. */
  sentAt: number
  firstTokenAt: number | undefined
  firstSentenceAt: number | undefined
  /** Fills the wait for the first sentence of a reply with a sound. */
  filler: ReturnType<typeof setTimeout> | undefined
  watchdog: ReturnType<typeof setTimeout> | undefined
}

/** Something the model looks up in the middle of a reply. */
interface Lookup {
  /** What to look for. */
  words: string
  /** It wrote more to say after it had asked. */
  unsaid: boolean
  /** Epoch ms it was answered; undefined until then. */
  answeredAt: number | undefined
  /** It was given a passage. */
  found: boolean
  /** Sentences of the reply before the answer. */
  before: number
}

/** A line of the conversation as it is kept here. */
interface KeptLine extends RecapLine {
  /** Epoch ms it was said. */
  at: number
  /** Counts the lines. */
  seq: number
  /** What there is to know of a line of one of several avatars; `by` is its name. */
  turn?: number
  place?: Place
  avatar?: string
  /** It is news of the work, or the host's own words about it. */
  isNews?: boolean
  /** It asks the user something. */
  asks?: boolean
  /** The host said it, and no model. */
  isHost?: boolean
  /** Whoever said it had something from outside before it; see {@link Seat.hasOutside}. */
  isOutside?: boolean
}

/** A turn of one of several avatars that is over. */
interface SpokenTurn { id: number; place: Place; isNews: boolean; acted: boolean; interrupted: boolean }

/** Lines of the conversation kept for a fresh front process and for a client that comes back, one per utterance or spoken sentence. */
const RECAP_LINES = 120
/** Longest kept line. */
const RECAP_LINE_CAP = 300
/** News turns kept after they were told, in case their client turns out not to have finished them. */
const MAX_TOLD = 8
/** How long finished work keeps still after a request was told, so that the user can hear and answer it, as a multiple of `newsHoldMs`. */
const PAUSES_TO_ANSWER = 3
/** How long the user may still ask about news they were told, so that a fresh front process is given it, in ms. */
const NEWS_FRESH_MS = 15 * 60_000
/** Most notes kept on what the user typed; older ones give way, so that hours of typing do not all land in one spoken turn. */
const MAX_TYPED_NOTES = 8
/** After how long without a word of theirs the user was away, in ms. */
export const AWAY_MS = 30 * 60_000
/** After how long another talk begins, though this one was never ended, in ms. */
export const NEW_TALK_MS = 3 * 3_600_000
/** Front processes that may die in a row before the session gives up: the first, and one restart. */
const MAX_FRONT_FAILURES = 2
/** How long after the first avatar's process that of the second is started, and that of the third after it, so that they do not slow the first one down, in ms. */
export const SECOND_AFTER_MS = 1000
/** Turns of several avatars kept after they are over, because the client may still tell that they were not heard. */
const MAX_SPOKEN = 12

/** How long after the user's words arrived a reply without a sentence may be filled with a sound, in ms. */
export const THINKING_AFTER_MS = 2000
/** Most lines the diary gets in one talk, and on one day of it. */
export const MAX_DIARY_LINES = 5
/** What the user hears when the model says nothing after a lookup. */
export const NOTHING_SAID = 'Sorry, it won’t come back to me right now.'
/** What they hear when it was to say that something has not been passed on, and says nothing. */
export const NOT_PASSED_ON = 'Sorry, I have not passed that on yet. Shall I?'
/** The same when the answer they gave was not passed on. */
export const NOT_SURE = 'Sorry, I am not sure that I got that right. Was it a yes or a no?'
/** What the user hears when a search takes too long. */
export const WEB_TOO_SLOW = 'Sorry, looking that up is taking too long, so I stopped.'

/** Why a tag was not carried out, in words for the model. */
const REFUSED = {
  chat: 'Chat only was on',
  web: 'you had used the web before you wrote it',
  recall: 'you had looked something up in your story or diary before you wrote it',
  offered: 'the message had something from your story or diary with it',
  between: 'it was a line between the two of you and no answer to the user',
  among: 'it was a line among the three of you and no answer to the user',
  passed: 'the user’s words came to you after the other one had used the web or looked something up',
  unasked: 'the user’s own words had not called for it',
  opposite: 'the user had said the opposite, yes or no',
}

/** What the model is told when it may not open a page. */
const NOT_OPENED = 'The app does not open this address. It opens only one that a search has returned, exactly so, or one on a site whose address the user has named, without anything '
  + 'behind a question mark, and nothing on this PC or in the home network. Do not try another way of writing it: search for it, or go on without it.'

/** What an avatar other than the first is told when the user's words were not passed on. */
const NOT_HANDED = 'The user’s words were not passed on, because Chat only was on. Do not say that they were.'

/** What the user is told when the second of two avatars has failed too often. */
export const SECOND_GONE = 'The second avatar cannot speak at the moment. The first one goes on alone.'
/** What the places are called for the user. */
const PLACE_NAMES: Readonly<Record<Place, string>> = { 1: 'first', 2: 'second', 3: 'third' }
/** The same when there are three, of whom two can still speak. */
export const oneGone = (place: Place): string => `The ${PLACE_NAMES[place]} avatar cannot speak at the moment. The other two go on.`
/** And when that was the last but the first. */
export const ALL_GONE = 'The other avatars cannot speak at the moment. The first one goes on alone.'

/** What it is told when a line for the diary was not written down, by reason. */
const NOT_KEPT = {
  chat: 'Your line for the diary was not kept, because Chat only was on.',
  web: 'Your line for the diary was not kept, because you had used the web before you wrote it.',
  recall: 'Your line for the diary was not kept, because you had looked something up before you wrote it.',
  offered: 'Your line for the diary was not kept, because the message you answered had something from your story or diary with it.',
  passed: 'Your line for the diary was not kept, because the user’s words came to you after the other one had used the web or looked something up.',
  secret: 'Your line for the diary was not kept, because it looks like a password, a key or an account number. Never write those down.',
  full: `Your line for the diary was not kept: this talk has its ${MAX_DIARY_LINES} already, so write no more of them.`,
}

/** One voice conversation. */
export class VoiceSession {
  private readonly deps: SessionDeps
  private readonly worker: VoiceWorker
  private readonly workerLog = new WorkerLog()
  /** The place of the avatar in use. All that has to do with the work goes through it. */
  private readonly first = newSeat<Turn>(1)
  /** Those of the others while several avatars talk, in their order. */
  private others: readonly Seat<Turn>[] = []
  /** What the processes were told of the avatars, in one word to compare it by; '' for one avatar. */
  private pairWord = ''
  /** How many voices the client can play. */
  private voices: number
  private othersTimer: ReturnType<typeof setTimeout> | undefined
  private readonly rules = new TurnRules()
  private exchange: Exchange | undefined
  /** The newest turn of which the client has said that it sounds. */
  private sounding = 0
  /** Who was cut off last, until the user's words are answered. */
  private cutPlace: Place | undefined
  private spoken: SpokenTurn[] = []
  /** What the user has heard is being taken in, or who goes on after a failure is being decided, before which nothing begins. */
  private isTakingIn = false
  private lineSeq = 0
  private readonly soundLimits = new SoundLimits(() => Date.now(), () => Math.random())
  /** The recording that the client was given to murmur with and has not played. */
  private murmur: { avatar: string; file: string } | undefined
  /** The model has not begun to answer in this talk. `before` is when the user had last spoken, in epoch ms, if they were away since. */
  private beginning: { before?: number } | undefined = {}
  /** The avatars that have begun this talk with what they remember. */
  private opened = new Set<string>()
  /** The passages that the model was given in this talk. */
  private given = new Set<string>()
  /** Front processes that were replaced and are still shutting down; disposal waits for them too. */
  private readonly retiring = new Set<Promise<void>>()
  private turnSeq = 0
  private queuedSay: QueuedSay | undefined
  /** Utterances that got no answer, to repeat in the next message. */
  private unanswered: Utterance[] = []
  private readonly news: QueuedNews[] = []
  /** The last news turns that were told, oldest first. */
  private told: ToldNews[] = []
  /** The user is speaking: no news before their words are here, or this is over. */
  private holdTimer: ReturnType<typeof setTimeout> | undefined
  /** Epoch ms the user last spoke, typed, or stopped the voice. */
  private userAt = -Infinity
  /** Tells the news that waits for a pause. */
  private pauseTimer: ReturnType<typeof setTimeout> | undefined
  /** What the user has been told of the permissions that are pending. */
  private readonly announcements = new Announcements()
  /** Those of which the user was reminded because they had spoken of something else, which happens once. */
  private readonly reminded = new Set<string>()
  /** The worker has said something in this session, so the models are told of its words. */
  private hasWorkerWords = false
  /** What the talking models may open on the web. */
  private readonly addresses = new WebAddresses()
  /** The worker is kept out of the conversation. */
  private chatOnly = false
  private readonly recap: KeptLine[] = []
  private loginReported = false
  /** What went wrong that a client connecting now has to be told: anything fatal, or what nobody was there to see. */
  private problem: VoiceEvents['error'] | undefined
  private disposed = false

  constructor(deps: SessionDeps) {
    this.deps = deps
    this.voices = deps.voices ?? 1
    this.worker = deps.createWorker({
      onView: (view) => { this.emit('worker', view) },
      onAsk: (ask) => {
        this.hasWorkerWords = true
        this.emit('ask', this.publicAsk(ask))
        this.queueNews({ kind: 'ask', askId: ask.askId })
      },
      onAskClosed: (askId) => { this.onAskClosed(askId) },
      onLog: (kind, text, detail) => { this.addLog(kind, text, detail) },
      onNews: (item) => {
        this.hasWorkerWords = true
        this.queueNews(item)
      },
      onTyped: (task) => {
        this.userAt = Date.now()
        this.noteTyped(typedNote(task, undefined))
      },
      onLoginFailure: () => { this.reportLogin() },
    })
    this.seatPair()
    this.startFront(this.first)
    this.giveMurmur()
  }

  /** The places there are: one for each avatar that talks. */
  private get seats(): Seat<Turn>[] {
    return [this.first, ...this.others]
  }

  /** The turn that is being answered and was not cut off. There is one at the most, whoever answers. */
  private get live(): Turn | undefined {
    return this.seats.map(({ turn }) => turn).find(turn => turn !== undefined && !turn.interrupted)
  }

  /**
   * What a client that connects now must be told.
   * @returns the mode, the worker's state, every pending request, the recent conversation, what to murmur with,
   *   the worker's recent log, and what went wrong meanwhile, as events.
   */
  snapshot(): { event: keyof VoiceEvents; payload: unknown }[] {
    return [
      { event: 'mode', payload: { chatOnly: this.chatOnly } },
      { event: 'worker', payload: this.worker.view() },
      ...this.worker.asks.map(ask => ({ event: 'ask' as const, payload: this.publicAsk(ask) })),
      { event: 'conversation', payload: this.conversation() },
      ...this.murmur === undefined ? [] : [{ event: 'murmur' as const, payload: this.murmur }],
      ...this.workerLog.entries.map(entry => ({ event: 'worker-log' as const, payload: entry })),
      ...this.problem === undefined ? [] : [{ event: 'error' as const, payload: this.problem }],
    ]
  }

  /**
   * What one of the worker's helpers did. It is asked for and never sent as an
   * event, because the events share their stream with the speech.
   * @param id - the helper, as the `worker` event names it.
   * @param after - the newest entry the client has; 0 for none.
   * @returns its state and the newer entries, or undefined when no such helper is kept.
   */
  helperLog(id: string, after: number): HelperLogView | undefined {
    return this.worker.helperLog(id, after)
  }

  /** A client has connected and was sent the {@link snapshot}: tell the news that was held for want of one. */
  clientConnected(): void {
    if (this.problem?.fatal !== true) this.problem = undefined
    this.pump()
  }

  /**
   * Another client takes the conversation over; the one before is disconnected
   * already. Nothing is told before the new one connects.
   * @param left - what the one before had not finished telling; undefined when that is not known.
   * @param isNewTalk - whether the user had ended the talk before, so that the avatar begins another.
   * @param voices - as in {@link SessionDeps}, for the new client.
   */
  resume(left: Unfinished | undefined, isNewTalk = false, voices = 1): void {
    this.voices = voices
    // Nobody will say any more that it sounds.
    this.endExchange()
    if (this.live !== undefined) this.live.then = 'nothing'
    for (const seat of this.others) Object.assign(seat, { isGone: false, failures: 0 })
    if (isNewTalk) {
      this.beginTalk()
      // They have only just come: whatever can wait for a pause lets them say hello first.
      this.userAt = Date.now()
      for (const news of this.news) news.since = this.userAt
    }
    const untold = left === undefined ? [] : this.told.filter(({ turn, isSettled }) => !isSettled && (turn > left.seen || left.untold.includes(turn)))
    this.told = this.told.filter(news => !untold.includes(news)).map(news => ({ ...news, isSettled: true }))
    this.retell(untold.map(({ item }) => item))
    // The utterance that news was held for is not coming any more.
    this.releaseNews()
    // Without this the news would wait for the user's next utterance, which is what starts one that died.
    if (this.first.front === undefined) {
      this.first.failures = 0
      this.loginReported = false
      // "Start voice again" is what happens here; "say that again" still holds.
      if (this.problem?.fatal === true) this.problem = undefined
      this.startFront(this.first)
    }
    this.avatarsChanged()
    this.startOthersSoon()
  }

  /** The user comes back, so what belongs to one talk begins anew. */
  private beginTalk(): void {
    this.beginning = {}
    this.opened = new Set()
    this.given = new Set()
    for (const seat of this.seats) seat.diary = { day: '', lines: 0 }
    this.rules.newTalk()
  }

  /**
   * Keep the worker out of the conversation, or let it back in; see Chat only in
   * the module header. The reply under way is spoken to its end.
   * @param on - whether nothing said is to reach the worker.
   */
  setChatOnly(on: boolean): void {
    if (this.chatOnly === on) return
    this.chatOnly = on
    if (on) {
      for (const { turn } of this.seats) if (turn !== undefined) turn.isChat = true
      if (this.exchange !== undefined) this.exchange.isChat = true
      for (const said of [this.queuedSay, ...this.unanswered]) if (said !== undefined) said.isChat = true
      for (const said of this.unanswered) delete said.isHanded
      const open = new Set([this.queuedSay, ...this.unanswered, ...this.seats.flatMap(({ turn }) => turn?.said ?? []), ...this.exchange?.said ?? []].map(said => said?.at))
      for (const line of this.recap) if (line.who === 'you' && open.has(line.at)) line.isChat = true
      for (const seat of this.seats) seat.cutOff = undefined
    }
    this.emit('mode', { chatOnly: on })
    this.retell([])
    this.pump()
  }

  /**
   * Line up everything that is still to be told, as if nobody had heard any of it
   * to its end: news under way is cut off, and a permission that was announced
   * does not count as announced any more.
   * @param more - news that was told and may not have been heard.
   */
  private retell(more: readonly NewsItem[]): void {
    const running = this.live
    // Told again from its beginning, rather than heard from the middle on.
    if (running?.source === 'news') {
      running.unheard = true
      this.interruptCurrent()
    }
    const isAsk = ({ item }: { item: NewsItem }): boolean => item.kind === 'ask'
    const wasTold = (askId: string): boolean => this.announcements.has(askId)
      || this.news.some(({ item, again, unheard }) => item.kind === 'ask' && item.askId === askId && (again || unheard || item.reminds === true))
    // The requests first: the worker stands still until they are settled.
    const since = Date.now()
    const next: QueuedNews[] = [
      ...this.worker.asks.map(({ askId, openedAt }) => ({ item: { kind: 'ask' as const, askId }, again: false, unheard: wasTold(askId), wanted: false, since: openedAt })),
      ...more.filter(item => !isAsk({ item })).map(item => ({ item, again: false, unheard: true, wanted: false, since })),
      // One that was cut off already may be cut off once more, like any other.
      ...this.news.filter(news => !isAsk(news)).map(({ again, unheard, ...news }) => ({ ...news, again: false, unheard: again || unheard })),
    ]
    this.news.splice(0, this.news.length, ...next)
    this.announcements.clear()
    this.reminded.clear()
  }

  /**
   * Take one utterance from the user.
   * @param text - the recognized words.
   * @param heard - what was audible of a reply the user spoke over; undefined when nothing was interrupted.
   * @param facts - what else the client knows. None of it but `beganInChat` has a part in how a spoken yes or no is taken; what
   *   has is told with {@link played} before.
   * @returns the turn that answers it.
   */
  say(text: string, heard: string | undefined, facts: SayFacts = {}): number {
    const at = Date.now()
    this.userAt = at
    const before = this.deps.lastTalk.at ?? at
    this.deps.lastTalk.spoke(at)
    if (at - before >= NEW_TALK_MS) this.beginTalk()
    if (at - before >= AWAY_MS && this.beginning !== undefined) this.beginning = { before }
    const isChat = this.chatOnly || facts.beganInChat === true
    this.turnSeq += 1
    const turn = this.turnSeq
    this.deps.record.began(turn, at)
    this.remember('you', text, isChat, at)
    const own = this.lineSeq
    this.addresses.heard(text)
    if (this.problem?.fatal !== true) this.problem = undefined
    this.releaseNews()
    const decision = isChat ? undefined : this.permissionDecision(text, heard, at)
    if (decision === undefined && !isChat) this.remindOfPermission(text, at)
    // Words of the host's are none that a model takes for heard.
    const heardOfReply = heard !== undefined && this.announcements.isAbout(heard, at, this.deps.limits.approvalMaxAgeMs) ? undefined : heard
    this.announcements.userSpoke(at)
    if (decision !== undefined) {
      this.breakIn({ heard, facts })
      this.leaveBehind(facts)
      this.cutPlace = undefined
      this.worker.decide(decision.ask.askId, decision.allow)
      this.first.notes.push(`${decisionNote(`${decision.allow ? 'approved' : 'refused'} the permission by voice`, decision.ask)} The host has confirmed it to them.`)
      this.confirm(turn, decision.allow ? 'Okay, approved.' : 'Okay, I told it no.', facts.speech)
      this.pump()
      return turn
    }
    const replaced = this.queuedSay
    if (replaced !== undefined) this.dropQueued(replaced)
    // Queued before the interrupt, so nothing else can be next when the running turn ends. What the words mean depends on what was heard.
    const queued: QueuedSay = { turn, text, isChat, at, heard: heardOfReply ?? replaced?.heard, facts }
    this.queuedSay = queued
    this.breakIn({ heard, facts })
    Object.assign(queued, this.meaningOf(text, own, heardOfReply, facts), this.planFor(queued))
    this.pump()
    return turn
  }

  /**
   * What the user's words call for, once it is known what they had heard before.
   * @param text - the words.
   * @param seq - their line in the conversation.
   * @param heard - as for {@link say}.
   * @param facts - likewise.
   */
  private meaningOf(text: string, seq: number, heard: string | undefined, { unheard }: SayFacts): Pick<Utterance, 'isMeant' | 'isReply'> {
    const at = this.recap.findIndex(line => line.seq === seq)
    const [earlier, before] = [this.recap[at - 2], this.recap[at - 1]]
    // Of several avatars the conversation has only what was heard; see `takeIn`.
    const wasHeard = this.others.length > 0 || (unheard !== true && (heard === undefined || asksSomething(heard)))
    const isReply = before?.who === 'voice' && before.asks === true && before.isHost !== true && wasHeard
    const isAgreed = isReply && agrees(text) && offersWork(before.text, earlier?.who === 'voice' ? earlier.text : '')
    return { ...isReply ? { isReply: true } : {}, ...meansWork(text) || isAgreed ? { isMeant: true } : {} }
  }

  /**
   * Take what the client tells of the turns, before what it says with that.
   * @param lines - as `readPageRecord` in `turn-record.ts` gives them.
   */
  played(lines: readonly PageLine[]): void {
    this.announcements.played(lines, Date.now())
    // One that was cut off is made once more, like any news. What the user says over it may settle it before that.
    const ask = this.worker.asks.find(({ askId }) => this.announcements.isCut(askId))
    if (ask?.kind === 'permission') this.remindOnce(ask.askId)
  }

  /**
   * Who answers something the user said, while several avatars talk.
   * @param turn - the turn, from {@link say}.
   * @returns the place and the avatar; undefined with one.
   */
  answering(turn: number): { place: Place; avatar: string } | undefined {
    const waiting = this.queuedSay?.turn === turn ? this.seatOf(this.queuedSay) : this.live?.id === turn ? this.live.seat : this.first
    return waiting.speaker === undefined ? undefined : { place: waiting.place, avatar: waiting.speaker.memory.id }
  }

  /**
   * The first of a turn has become audible, which is when another avatar may prepare what follows it.
   * @param turn - the turn.
   */
  sounds(turn: number): void {
    if (this.others.length === 0 || turn <= this.sounding || turn > this.turnSeq) return
    this.sounding = turn
    this.pump()
  }

  /** The choice of the avatars, or what they are, may be different: have the processes know it before somebody speaks. */
  avatarsChanged(): void {
    if (wordOf(this.chosenPair()) !== this.pairWord) this.pump()
  }

  /**
   * The user speaks, or has stopped the voice: whoever is speaking is cut off, and what they say to each other is over.
   * @param said - what came with their words. Nothing is answered before that is taken in, however soon the turn ends; the caller sees to it then.
   */
  private breakIn(said?: Pick<QueuedSay, 'heard' | 'facts'>): void {
    this.endExchange()
    if (this.live !== undefined) this.cutPlace = this.live.seat.place
    this.isTakingIn = said !== undefined
    this.interruptCurrent()
    if (said !== undefined && this.others.length > 0) this.takeIn(said.heard, said.facts)
    this.isTakingIn = false
  }

  /**
   * Take in what became of the reply before an utterance, once that reply is over.
   * @returns how many utterances without an answer are not to be brought up again.
   */
  private leaveBehind({ stopped, unheard }: SayFacts): number {
    if (stopped === true) {
      const { length } = this.unanswered
      this.unanswered = []
      for (const seat of this.seats) {
        seat.cutOff = undefined
        seat.unheard = undefined
        seat.notes = [...seat.notes.filter(note => note !== STOPPED_NOTE), STOPPED_NOTE]
      }
      return length
    }
    // Of several avatars it is known by the turn who was not heard; see `takeIn`.
    if (unheard === true && this.others.length === 0 && this.first.lastReply.spoke) this.first.unheard = { acted: this.first.lastReply.acted }
    return 0
  }

  /** Give up on answering an utterance by itself, before the model was given it. It may go along with the next one. */
  private dropQueued(say: QueuedSay): void {
    const settled = this.leaveBehind(say.facts)
    // What the next one tells is about the reply to this one, which there is none of.
    this.first.lastReply = { spoke: false, acted: false }
    const { cue, follows } = say
    if (cue?.kind !== 'both') this.unanswered.push({ ...utteranceOf(say), ...cue?.kind === 'passed' ? { isHanded: true } : {} })
    this.queuedSay = undefined
    this.emit('turn-end', { turn: say.turn, interrupted: true, ...follows === undefined ? {} : { follows } })
    this.deps.record.turn({ turn: say.turn, kind: 'reply', speech: say.facts.speech, settled, endedAt: Date.now(), interrupted: true, ...follows === undefined ? {} : { follows } })
  }

  /**
   * Stop a reply. The worker is not affected. News is held for a moment,
   * because an interrupt means the user has begun to speak.
   * @param turn - the turn to stop; one that is already over needs nothing.
   */
  interrupt(turn: number): void {
    if (this.queuedSay !== undefined && (this.queuedSay.turn === turn || this.queuedSay.follows !== undefined)) this.dropQueued(this.queuedSay)
    this.endExchange()
    this.userAt = Date.now()
    this.releaseNews()
    this.holdTimer = setTimeout(() => {
      this.holdTimer = undefined
      this.pump()
    }, this.deps.limits.newsHoldMs)
    // What one of several avatars goes on with by itself is over as well, though the client may not have heard of it yet.
    if (this.live?.id === turn || this.live?.follows !== undefined) this.breakIn()
  }

  /**
   * Take a decision or an answer given with the buttons.
   * @param askId - the request.
   * @param reply - `allow` decides a permission or, when false, declines a question; `answers` answers a question.
   * @returns false when the request is not open or the reply does not fit it.
   */
  answer(askId: string, reply: { allow: boolean } | { answers: unknown }): boolean {
    const ask = this.worker.asks.find(candidate => candidate.askId === askId)
    if (ask === undefined) return false
    const taken = 'allow' in reply ? this.worker.decide(askId, reply.allow) : this.worker.answer(askId, reply.answers)
    if (taken) {
      const what = 'answers' in reply ? 'answered the question' : reply.allow ? 'approved the permission' : ask.kind === 'question' ? 'declined the question' : 'refused the permission'
      this.first.notes.push(decisionNote(`${what} with the buttons`, ask))
    }
    return taken
  }

  /**
   * Hand the worker what the user typed: as the answer to its oldest pending
   * question, or as a task when it has none. A pending permission stays pending.
   * @param text - the typed text, not empty.
   * @returns what it was taken as.
   */
  sendWorker(text: string): 'task' | 'answer' {
    this.userAt = Date.now()
    const question = this.worker.asks.find(ask => ask.kind === 'question')
    const answered = question !== undefined && this.worker.answer(question.askId, text) ? question.detail : undefined
    // The worker logs its tasks by itself.
    if (answered === undefined) this.worker.send({ text, effort: '', isTyped: true })
    else this.addLog('task', text, answered)
    this.noteTyped(typedNote(text, answered))
    return answered === undefined ? 'task' : 'answer'
  }

  /** Stop the worker's turn, its queued tasks and its background work. */
  stopWorker(): void {
    if (this.worker.stop()) this.first.notes.push('The user stopped the worker with the button.')
  }

  /**
   * Replace the front process, because what it is started with has changed: at
   * once between two turns, otherwise when the running turn is over.
   * @param places - whose; only the first has one while one avatar talks.
   */
  renewFront(places: readonly Place[] = [1]): void {
    const seats = this.seats.filter(({ place }) => places.includes(place))
    if (seats.length === 0) return
    for (const seat of seats) Object.assign(seat, { isStale: true, isGone: false, failures: seat === this.first ? seat.failures : 0 })
    this.pump()
  }

  /**
   * End all processes. No event is sent after this.
   * @returns when they are gone.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.live !== undefined) this.recordTurn(this.live, true)
    clearTimeout(this.holdTimer)
    clearTimeout(this.pauseTimer)
    clearTimeout(this.othersTimer)
    clearTimeout(this.exchange?.timer)
    const fronts = this.seats.map((seat) => {
      const { front, turn } = seat
      clearTimeout(seat.idleTimer)
      clearTimeout(turn?.watchdog)
      clearTimeout(turn?.filler)
      seat.front = undefined
      return front?.close(turn === undefined ? [] : [interruptRequest()])
    })
    await Promise.all([...fronts, this.worker.dispose(), ...this.retiring])
  }

  private emit<K extends keyof VoiceEvents>(event: K, payload: VoiceEvents[K]): void {
    if (!this.disposed) this.deps.emit(event, payload)
  }

  /** Report something that went wrong, now or to the next client. */
  private fail(message: string, fatal: boolean): void {
    const problem = { message, fatal }
    if (fatal || (this.deps.listeners() === 0 && this.problem?.fatal !== true)) this.problem = problem
    this.emit('error', problem)
  }

  private conversation(): VoiceEvents['conversation'] {
    const running = this.live?.source === 'reply' ? this.live : undefined
    const reply = this.queuedSay !== undefined
      ? { turn: this.queuedSay.turn, begun: false }
      : running === undefined ? undefined : { turn: running.id, begun: running.sentences > 0 }
    return {
      lines: this.recap.map(({ who, text, avatar, place }) => ({ who, text, ...avatar === undefined || place === undefined ? {} : { avatar, place } })),
      ...reply === undefined ? {} : { reply: { ...reply, ...this.answering(reply.turn) } },
    }
  }

  private noteTyped(note: string): void {
    this.first.typed = [...this.first.typed, note].slice(-MAX_TYPED_NOTES)
  }

  private addLog(kind: WorkerLogKind, text: string, detail?: string): void {
    const entry = this.workerLog.add(kind, text, detail)
    if (entry !== undefined) this.emit('worker-log', entry)
  }

  /** The avatars that are to talk, of whom the client can play all; undefined for one. */
  private chosenPair(): Pair | undefined {
    const pair = this.voices > 1 ? this.deps.pair?.() : undefined
    return pair === undefined || this.voices > 2 ? pair : [pair[0], pair[1]]
  }

  /** What the avatar of a place remembers. */
  private memoryOf({ speaker }: Seat<Turn>): AvatarMemory | undefined {
    return speaker === undefined ? this.deps.memory() : speaker.memory
  }

  /** Its persona. */
  private personaOf({ speaker }: Seat<Turn>): string {
    return speaker === undefined ? this.deps.persona() : speaker.persona
  }

  /** Who that is, for the record of the tokens. */
  private whoSits(seat: Seat<Turn>): Who {
    const avatar = this.memoryOf(seat)?.id ?? ''
    return seat.speaker === undefined ? { avatar, name: nameIn(this.deps.persona()) } : { place: seat.place, avatar, name: seat.speaker.name }
  }

  /** What the avatars in the other places are called, in their order; none with one avatar. */
  private namesBeside(seat: Seat<Turn>): string[] {
    return this.seats.flatMap(other => other === seat || other.speaker === undefined ? [] : [other.speaker.name])
  }

  /** The avatars in the other places that can speak, the one in front that has been silent longest. */
  private besides(seat: Seat<Turn>): Named[] {
    return bySilence(this.standing()).flatMap((place) => {
      const other = this.seats[place - 1]
      return other === undefined || other === seat || other.isGone || other.speaker === undefined ? [] : [{ place, name: other.speaker.name }]
    })
  }

  /** Who is to answer a waiting utterance. */
  private seatOf({ plan }: QueuedSay): Seat<Turn> {
    return this.others.find(({ place, isGone }) => place === plan?.place && !isGone) ?? this.first
  }

  /**
   * Take in which avatars are to talk, between two turns. When anything about them is different that their processes were told, all begin
   * anew with what was said so far; another voice needs nothing.
   */
  private seatPair(): void {
    const pair = this.chosenPair()
    const word = wordOf(pair)
    const { first, others: before } = this
    first.speaker = pair?.[0]
    if (word === this.pairWord) {
      for (const seat of before) seat.speaker = pair?.[seat.place - 1]
      return
    }
    this.pairWord = word
    this.endExchange()
    this.cutPlace = undefined
    first.isStale = true
    this.others = []
    for (const seat of before) {
      const { front } = seat
      clearTimeout(seat.idleTimer)
      // Whatever it still says is no concern of anybody's.
      seat.front = undefined
      this.retire(front)
    }
    if (pair === undefined) return
    this.others = ([2, 3] as const).flatMap((place) => {
      const speaker = pair[place - 1]
      return speaker === undefined ? [] : [Object.assign(newSeat<Turn>(place), { speaker, ...before.some(seat => seat.place === place) ? { why: 'choice' as const } : {} })]
    })
    this.startOthersSoon()
  }

  /** Start the processes of the other avatars a little after that of the first, one after the other, unless one is needed before. */
  private startOthersSoon(): void {
    clearTimeout(this.othersTimer)
    this.othersTimer = setTimeout(() => {
      const [next, ...more] = this.others.filter(({ front, isGone }) => front === undefined && !isGone)
      if (next === undefined || this.disposed) return
      this.startFront(next)
      if (more.length > 0) this.startOthersSoon()
    }, SECOND_AFTER_MS)
  }

  /** Start a front process, which takes the place of the one before for the reason that is noted in the seat. */
  private startFront(seat: Seat<Turn>): void {
    const { why, speaker } = seat
    if (why !== undefined) {
      const { tokens, grown } = seat.context
      this.deps.log(`fresh front process (${why}${seat.place === 1 ? '' : `, ${PLACE_NAMES[seat.place]} avatar`})${tokens === undefined ? '' : `: the one before read ${tokens} tokens for a reply, ${grown} more than for its first`}`)
      this.deps.record.fresh(this.turnSeq, why, tokens, speaker === undefined ? undefined : seat.place)
    }
    clearTimeout(seat.idleTimer)
    const persona = this.personaOf(seat)
    const sounds = this.soundKinds(seat)
    Object.assign(seat, {
      why: 'ended', context: new FrontContext(), known: undefined, isUsed: false, isStale: false, recapDue: this.recap.length > 0, read: this.lineSeq, corrections: [], hasOutside: false,
      character: { persona, hasRules: persona !== '' }, voiced: { sounds: sounds.join(), hasRules: sounds.length > 0 },
    } satisfies Partial<Seat<Turn>>)
    const [other, third] = this.seats.flatMap(({ speaker: one }) => one === undefined || one === speaker ? [] : [{ name: one.name, about: one.about }])
    // It counts what the process still says after another one has taken its place, because that was paid for as well.
    const usage = new UsageReader(() => seat.turn?.who ?? this.whoSits(seat), this.deps.recordUsage)
    const front: WorkerProcess = this.deps.startFront(
      { persona, sounds },
      (message) => {
        usage.read(message)
        if (seat.front === front) this.receive(seat, message)
      },
      (exit) => {
        usage.end()
        if (seat.front === front) this.onFrontExit(seat, exit)
      },
      speaker === undefined || other === undefined ? undefined : { place: seat.place, me: speaker.name, others: third === undefined ? [other] : [other, third] },
    )
    seat.front = front
  }

  /** Have a front process end that is in no seat any more. Its exit is planned, so it counts as no failure. */
  private retire(front: WorkerProcess | undefined): void {
    if (front === undefined) return
    const gone: Promise<void> = front.close().finally(() => { this.retiring.delete(gone) })
    this.retiring.add(gone)
  }

  /** Put a new front process in the old one's place. */
  private replaceFront(seat: Seat<Turn>, why: FreshWhy): void {
    const { front } = seat
    seat.why = why
    if (seat !== this.first && why === 'choice') {
      // The first may begin anew as well, and is needed sooner.
      seat.front = undefined
      this.startOthersSoon()
    } else this.startFront(seat)
    this.retire(front)
  }

  /** Start the next turn, if nobody is speaking and something is waiting; otherwise see to the processes themselves. */
  private pump(): void {
    if (this.disposed || this.isTakingIn) return
    const isFree = this.seats.every(({ turn }) => turn === undefined)
    // Of several the one that was cut off may still be ending its turn while another one begins, but not when one is to begin anew.
    if (!isFree && (this.others.length === 0 || this.live !== undefined || this.seats.some(({ isStale }) => isStale) || wordOf(this.chosenPair()) !== this.pairWord)) return
    if (isFree) {
      this.seatPair()
      for (const seat of this.seats) {
        // One that died is started again by the next utterance, as ever.
        if (seat.isStale && seat.front !== undefined) this.replaceFront(seat, 'choice')
      }
    }
    if (this.queuedSay !== undefined) {
      const seat = this.seatOf(this.queuedSay)
      if (seat.turn === undefined) this.startReply(this.queuedSay, seat)
      return
    }
    const { first } = this
    // The user is speaking.
    if (first.front === undefined || this.holdTimer !== undefined) return
    const mayTell = !this.chatOnly && this.deps.listeners() > 0
    if (this.exchange !== undefined && this.goOn(this.exchange, mayTell)) return
    if (mayTell && first.turn === undefined) {
      for (let next = this.dueNews(); next !== undefined; next = this.dueNews()) {
        if (this.startNews(next)) return
      }
    }
    for (const seat of this.seats) {
      if (seat.front === undefined || seat.turn !== undefined || seat.context.grown <= this.deps.limits.freshTokens) continue
      // News that is about to be told is told by the process that knows what it is about.
      if (seat !== first || !(mayTell && this.news.length > 0)) this.replaceFront(seat, 'long')
    }
  }

  /** Take the news out of the queue that is to be told now. What waits for a pause has {@link pump} called again when that is due. */
  private dueNews(): QueuedNews | undefined {
    clearTimeout(this.pauseTimer)
    const now = Date.now()
    const { newsHoldMs, newsMaxWaitMs } = this.deps.limits
    const urgent = this.news.findIndex(({ item }) => isUrgent(item))
    const answered = Math.max(now, this.announcements.lastAt + newsHoldMs * PAUSES_TO_ANSWER)
    const waits = this.news.map(({ item, wanted, since }) =>
      Math.max(item.kind === 'ask' ? now : answered, wanted ? now : Math.min(this.userAt + newsHoldMs, since + newsMaxWaitMs)) - now)
    const at = urgent === -1 ? waits.indexOf(0) : urgent
    if (at !== -1) return this.news.splice(at, 1)[0]
    if (waits.length > 0) this.pauseTimer = setTimeout(() => { this.pump() }, Math.min(...waits))
    return undefined
  }

  /** Have a front process replaced once nothing has been said to it for so long that Claude would have to read all of it anew. */
  private awaitCold(seat: Seat<Turn>): void {
    clearTimeout(seat.idleTimer)
    if (this.disposed || !seat.isUsed) return
    seat.idleTimer = setTimeout(() => {
      // The end of a turn that runs by now begins the wait anew.
      if (seat.turn === undefined && seat.front !== undefined) this.replaceFront(seat, 'cold')
    }, this.deps.limits.freshIdleMs)
  }

  /**
   * Decide who answers something the user said, by the rules in `two-voices.ts`.
   * @param say - the utterance, after {@link takeIn}.
   * @returns what the rules say, and the note for the one that answers in place of another.
   */
  private planFor({ text, isChat, facts, heard }: QueuedSay): Pick<QueuedSay, 'plan' | 'cue' | 'from'> {
    const { first, others } = this
    if (others.length === 0) return {}
    const now = Date.now()
    const isWorkOwed = first.cutOff !== undefined || this.unanswered.some(({ isHanded }) => isHanded === true)
    // Words that were passed on are the first's, whomever they had named.
    const earlier = this.unanswered.filter(({ at, isHanded }) => isHanded !== true && now - at <= this.deps.limits.unansweredMs)
    const plan = this.rules.plan({
      ...this.standing(),
      texts: [...facts.stopped === true ? [] : earlier.map(said => said.text), text],
      isOwed: !isChat && facts.stopped !== true && (isWorkOwed || this.worker.asks.some(({ kind }) => kind === 'question')),
      brokeIn: this.cutPlace !== undefined || heard !== undefined || facts.stopped === true,
      waits: !isChat && this.worker.asks.some(({ kind }) => kind === 'permission'),
    })
    const isAlone = others.every(({ isGone }) => isGone)
    const missing = others.find(({ place, isGone }) => isGone && place === plan.place)
    if (missing === undefined && !isAlone) return { plan }
    return { plan: { place: 1, then: 'nothing' }, ...missing === undefined ? {} : { cue: { kind: 'instead' }, from: missing.speaker?.name } }
  }

  /** How the talk of several avatars stands, for the rules. */
  private standing(): Standing {
    const { first, others } = this
    const last = this.recap.findLast(({ who }) => who === 'voice')
    return {
      names: this.seats.map(({ speaker }) => speaker?.name ?? ''),
      last: last?.place === undefined ? undefined : { place: last.place, isNews: last.isNews === true, asked: last.asks === true },
      cut: this.cutPlace,
      isOwed: first.cutOff !== undefined,
      ...others.length < 2 ? {} : {
        heard: this.seats.map(({ place }) => this.recap.findLast(line => line.who === 'voice' && line.place === place)?.seq ?? 0),
        asker: this.asker,
        // When all are gone the first answers in place of whoever would have.
        gone: others.every(({ isGone }) => isGone) ? [] : others.flatMap(({ place, isGone }) => isGone ? [place] : []),
      },
    }
  }

  /** Which avatar has asked the user something, and not another avatar, when they were last spoken to; the latest of several. */
  private get asker(): Place | undefined {
    const until = this.recap.slice(0, this.recap.findLastIndex(({ who }) => who === 'voice') + 1)
    const spoken = until.slice(until.findLastIndex(({ who }) => who === 'you') + 1)
    // What a turn ends with is what counts.
    return spoken.findLast((line, index) => line.asks === true && line.isNews !== true && line.turn !== spoken[index + 1]?.turn
      && !this.seats.some(({ speaker }) => speaker !== undefined && speaker.name !== line.by && speaksTo(line.text, speaker.name)))?.place
  }

  /**
   * What one of several avatars has said becomes what the user has heard of it: the record of the talk is set right, and so are the models
   * that take something for said.
   * @param heard - what was audible of the turn that the user spoke over.
   * @param facts - which turn that was, and which never sounded.
   */
  private takeIn(heard: string | undefined, { cut, dropped = [] }: SayFacts): void {
    // One that was cut off before the client had heard of it is in no list of the client's.
    const reached = Math.max(this.sounding, cut ?? 0)
    const silent = [...dropped, ...this.spoken.filter(({ id, interrupted }) => interrupted && id > reached).map(({ id }) => id)]
    if (cut !== undefined) {
      if (heard !== undefined) this.setHeard(cut, heard)
      this.cutPlace = this.spoken.find(({ id }) => id === cut)?.place ?? this.cutPlace
    }
    for (const id of new Set(silent)) if (id !== cut) this.setHeard(id, '')
  }

  /** Set right what was heard of one turn; '' for nothing. */
  private setHeard(id: number, heard: string): void {
    const lines = this.recap.filter(({ who, turn }) => who === 'voice' && turn === id)
    const text = lines.map(line => line.text).join(' ')
    let left = wordsIn(heard).length
    if (lines.length === 0 || left >= wordsIn(text).length) return
    const { seq, avatar, isHost, by = '' } = lines[0] as KeptLine
    for (const line of lines) {
      const words = wordsIn(line.text)
      if (left >= words.length) left -= words.length
      else {
        if (left > 0) Object.assign(line, { text: `${words.slice(0, left).join(' ')} …`, asks: false })
        else this.recap.splice(this.recap.indexOf(line), 1)
        left = 0
      }
    }
    const turn = this.spoken.find(spoken => spoken.id === id)
    for (const seat of this.seats) {
      // It is told the whole talk anew, as it is by then.
      if (seat.recapDue) continue
      if (seat.speaker?.memory.id !== avatar || isHost === true) {
        // What the host has said in its voice its own model does not take for said.
        if (seat.read >= seq && seat.speaker?.memory.id !== avatar) seat.corrections.push(otherUnheardNote(by, text, heard))
      } else if (wordsIn(heard).length > 0) seat.corrections.push(heardNote(heard))
      // News is told again, of which the model learns by itself.
      else if (turn?.isNews === false) {
        seat.unheard = { acted: turn.acted }
        seat.corrections.push(neverSaidNote(text, this.namesBeside(seat).join(' and for '), turn.acted))
      }
    }
  }

  /** What was said since one of several avatars has spoken, for its model; nothing with one. */
  private sinceNote(seat: Seat<Turn>, asked: readonly Utterance[]): string[] {
    if (seat.speaker === undefined) return []
    const own = seat.speaker.memory.id
    const lines = this.recap.filter(line => line.seq > seat.read && line.avatar !== own && (line.who === 'voice' || !asked.some(({ at }) => at === line.at)))
    seat.hasOutside ||= lines.some(({ isOutside }) => isOutside)
    return sinceNote(lines)
  }

  /**
   * Take what is still to be told to a model, for its next message.
   * @returns it, to be put back when the model never gets that message; see {@link closeTurn}.
   */
  private take(seat: Seat<Turn>, isChat: boolean): NonNullable<Turn['took']> {
    const { notes, corrections, typed, cutOff, toldChatOnly } = seat
    Object.assign(seat, { notes: [], corrections: [], typed: [], cutOff: undefined, toldChatOnly: isChat } satisfies Partial<Seat<Turn>>)
    return { notes, corrections, typed, cutOff, toldChatOnly }
  }

  private startReply(say: QueuedSay, seat: Seat<Turn>): void {
    this.queuedSay = undefined
    if (seat.front === undefined) this.startFront(seat)
    const settled = this.leaveBehind(say.facts)
    const now = Date.now()
    const { chatOnly } = this
    const { cutOff, unheard } = seat
    // Nothing for the worker is lost on the one that has no part in it.
    const unanswered = seat !== this.first ? this.unanswered.filter(({ isHanded }) => isHanded !== true) : this.unanswered
    this.unanswered = this.unanswered.filter(said => !unanswered.includes(said))
    const isChat = chatOnly || say.isChat
    const ago = ({ at }: Utterance): number => now - at
    const isTooOld = (ms: number): boolean => ms > this.deps.limits.unansweredMs
    // Said in Chat only and never answered, it is no part of what this reply may act on.
    const passed = isChat ? [] : unanswered.filter(said => said.isChat)
    const old = unanswered.filter(said => !passed.includes(said) && isTooOld(ago(said)))
    const earlier = unanswered.filter(said => !passed.includes(said) && !old.includes(said))
    // What the user has heard promised is still owed to them, however long ago it was.
    const tooOld = cutOff !== undefined && unheard !== undefined && isTooOld(now - cutOff.saidAt) ? now - cutOff.saidAt : undefined
    const again = chatOnly ? 'once Chat only is off' : 'after this reply'
    const boss = seat === this.first ? undefined : this.first.speaker?.name
    // Without this the model tells the cut-off news in this reply, and the host tells it again after.
    const untold = boss !== undefined
      ? []
      : this.news.some(news => news.again)
        ? [`You were cut off while telling news. The host brings it up again ${again}, so leave it out here.`]
        : this.news.some(news => news.unheard)
          ? [`The user may not have heard the last news you told. The host brings it up again ${again}, so leave it out here.`]
          : []
    const waiting = this.news.filter(news => news.item.kind !== 'ask' && (boss !== undefined || (!news.again && !news.unheard))).map(({ item }) => item)
    const memory = this.memoryOf(seat)
    const mode = this.chatOnlyFor(seat, isChat, passed.length > 0)
    const texts = [...earlier, say].map(({ text }) => text)
    if (!isChat && texts.some(mayMeanWork)) for (const news of this.news) news.wanted = true
    // With work still owed, or words that belong to Chat only, a tag may have to be carried out or must not be thought of.
    const offered = memory === undefined || mode !== undefined || cutOff !== undefined || say.follows !== undefined ? undefined : this.passageFor(texts, memory, now)
    const recap = this.recapNote([...earlier, say], now, seat)
    const isFirst = seat.speaker === undefined || this.beginning !== undefined
    const opening = this.openingOf(memory)
    const worker = this.worker.brief()
    seat.hasOutside ||= this.tellsOutside(worker, opening) || offered !== undefined
    const took = this.take(seat, isChat)
    const notes = [
      ...took.corrections,
      ...recap.length > 0 ? recap : this.sinceNote(seat, [...unanswered, say]),
      ...took.typed,
      ...took.notes,
      ...cutOff === undefined ? [] : [cutOffNote({ ...cutOff, tooOld })],
      ...passed.map(({ text }) => chatNote(text)),
      ...old.map(said => oldWordsNote(said.text, ago(said))),
      ...untold,
      ...waiting.length === 0 ? [] : [waitingNote(jobsOf(waiting), chatOnly, boss)],
      ...openingNote(opening, isFirst ? this.returning(now) : undefined, isFirst),
      ...offered === undefined ? [] : [offeredNote(offered)],
      ...this.cueFor(say, seat),
    ]
    const said = [...earlier, say].map(one => ({ ...utteranceOf(one), isChat }))
    const facts: Turn['facts'] = { speech: say.facts.speech, earlier: earlier.map(ago), old: old.map(ago), settled }
    const known = knownFrom(toldOf({ worker, chatOnly: mode, boss }), now)
    const { cue, follows, handed } = say
    if (follows === undefined) {
      this.rules.began()
      this.cutPlace = undefined
    }
    // Several avatars are told of what was not heard as soon as that is known; see `takeIn`.
    const heard = seat.speaker === undefined ? { heard: say.heard, unheard } : { heard: undefined }
    this.startTurn({
      id: say.turn, seat, source: 'reply', news: undefined, said, facts, isChat, memory, opens: memory !== undefined, offered, hasRecap: recap.length > 0, known,
      startedAt: follows === undefined ? say.at : now, took, read: this.lineSeq, follows, part: cue?.kind === 'followed' ? undefined : cue?.kind, then: say.plan?.then ?? 'nothing',
      rest: say.plan?.rest, handed, isOwed: cutOff?.isMeant === true && !cutOff.usedWeb && tooOld === undefined,
    }, buildSayMessage({ texts, earlier: facts.earlier, ...heard, notes, chatOnly: mode, worker, known: seat.known, boss, now }))
  }

  /** What there is to say about Chat only to a model. `isMixed`: the message also has words that were said in it. */
  private chatOnlyFor(seat: Seat<Turn>, isChat: boolean, isMixed = false): ChatOnly | undefined {
    return this.chatOnly ? 'on' : isChat ? 'late' : seat.toldChatOnly || isMixed ? 'over' : undefined
  }

  /** The note on what an answer is to be while several avatars talk, if there is anything to say of it. */
  private cueFor({ plan, cue, from = '' }: QueuedSay, seat: Seat<Turn>): string[] {
    const what: Cue | undefined = cue ?? (plan === undefined || plan.then === 'nothing'
      ? undefined
      : plan.then === 'discuss' ? { kind: 'discuss', line: 1, of: linesOf(1 + (plan.rest?.length ?? 1)) } : { kind: 'followed' })
    return what === undefined || this.namesBeside(seat).length === 0 ? [] : [cueNote(what, from)]
  }

  /**
   * Have words of the user's answered by one of several avatars in a turn that the host begins by itself.
   * @param said - the words, oldest first. All but the last are put with those that got no answer, and go along.
   * @param isChat - whether they belong to Chat only.
   * @param before - the turn in which another one was given them, and what that one is called.
   * @param plan - who answers, and what comes then.
   * @param cue - why.
   * @param isTainted - whether that turn had anything from the web or a file.
   * @returns the utterance to queue, or undefined when there are no words.
   */
  private askAgain(
    said: readonly Utterance[], isChat: boolean, before: { turn: number; by: string | undefined }, plan: Plan, cue: Cue, isTainted: boolean,
  ): QueuedSay | undefined {
    const last = said.at(-1)
    if (last === undefined) return undefined
    this.unanswered = [...said.slice(0, -1), ...this.unanswered.filter(({ at }) => !said.some(one => one.at === at))]
    this.turnSeq += 1
    this.deps.record.began(this.turnSeq, Date.now())
    return { ...last, isChat, turn: this.turnSeq, heard: undefined, facts: {}, plan, cue, from: before.by, follows: before.turn, handed: isTainted ? 'passed' : undefined }
  }

  /** Have the first answer the user's words in place of another one that did not, or that passes them on. Whoever was to answer after that one still does. */
  private askFirst(turn: Turn, isTainted: boolean): void {
    const { said, isChat, id, seat, passes, then } = turn
    const rest = then === 'both' ? this.stillDue(turn.rest ?? [], [1, seat.place]) : []
    const plan: Plan = rest.length === 0 ? { place: 1, then: 'nothing' } : { place: 1, then, rest }
    this.queuedSay = this.askAgain(said, isChat, { turn: id, by: seat.speaker?.name }, plan, { kind: passes && !isChat ? 'passed' : 'instead' }, isTainted)
  }

  /** Those of some places that can speak and have not had their say. */
  private stillDue(rest: readonly Place[], had: readonly Place[]): Place[] {
    return rest.filter(place => !had.includes(place) && this.seats[place - 1]?.isGone === false)
  }

  /**
   * After a turn of one of several avatars: pass the user's words on, let the first answer in place of one that has nothing to say, or
   * have another one go on.
   */
  private follow(turn: Turn, hasFailed: boolean): void {
    if (this.others.length === 0 || turn.interrupted || turn.source === 'news') return
    const { id, seat, part, said, isChat } = turn
    // What one of them has read stands behind all that they say of it.
    const isTainted = hasReadMore(turn) || this.exchange?.isTainted === true
    if (seat !== this.first && ((turn.passes && !isChat) || (part === undefined && turn.sentences === 0))) {
      this.endExchange()
      this.askFirst(turn, isTainted)
      return
    }
    // It was switched on after that one had written it.
    if (turn.passes) this.noteNotHanded(seat)
    const { exchange } = this
    if (exchange !== undefined && (part === 'add' || part === 'discuss') && turn.sentences > 0) this.rules.spoke()
    const line = exchange?.line ?? 1
    const text = this.recap.filter(({ who, turn: of }) => who === 'voice' && of === id).map(one => one.text).join(' ')
    const others = this.besides(seat)
    const planned = exchange?.kind ?? turn.then
    const all = others.map(({ place }) => place)
    const rest = exchange?.rest ?? (planned === 'discuss' ? [seat.place, ...turn.rest ?? all] : turn.rest ?? all)
    // Of several answers to the user the next one comes, whatever this one says.
    const due = planned === 'both' ? this.stillDue(rest, [seat.place]) : []
    const isDiscussed = planned === 'discuss'
    const called = isDiscussed ? spokenTo(text, others.filter(({ place }) => rest.includes(place))) : due.length > 0 ? undefined : this.rules.answers(line, text, others)
    // Whoever is spoken to answers, whatever was to come of the user's words.
    const kind = called !== undefined && (planned === 'nothing' || planned === 'both') ? 'add' : planned
    const next = due[0] ?? called ?? (kind === 'both' ? undefined : all.find(place => !isDiscussed || rest.includes(place)))
    // One of several that says nothing keeps nobody else from answering.
    const isSilent = turn.sentences === 0 && (exchange === undefined || due.length === 0)
    const isOver = kind === 'nothing' || next === undefined || hasFailed || isSilent
      // Something was handed over, or the user was asked whether it should be.
      || (kind !== 'both' && (turn.actions > 0 || turn.refused !== undefined))
      || (kind === 'discuss' && line >= linesOf(rest.length))
      || (kind === 'add' && called === undefined && (exchange !== undefined || turn.usedWeb || turn.lookup !== undefined || asksSomething(text)))
    if (isOver) {
      this.endExchange()
      return
    }
    clearTimeout(exchange?.timer)
    this.exchange = {
      kind, line, ...turn.sentences === 0 && exchange !== undefined ? { turn: exchange.turn, by: exchange.by } : { turn: id, by: seat.speaker?.name ?? '' },
      said: exchange?.said ?? said, isChat, next, rest: kind === 'both' ? due : rest, isSpokenTo: called !== undefined,
      hasFirst: exchange?.hasFirst ?? (seat === this.first || rest.includes(1)), isTainted,
      timer: setTimeout(() => {
        this.endExchange()
        this.pump()
      }, this.deps.limits.turnTimeoutMs),
    }
  }

  /**
   * Have the next of several avatars speak, once the user hears the one before.
   * @param exchange - what they are at.
   * @param mayTell - whether news may be told.
   * @returns false when it is over, because something else is more important.
   */
  private goOn(exchange: Exchange, mayTell: boolean): boolean {
    const seat = this.seats[exchange.next - 1]
    const isNewsFirst = mayTell && this.news.some(({ item, wanted }) => wanted || isUrgent(item))
    // Whatever is said after a request keeps the user's yes from counting.
    const isAsked = !this.chatOnly && this.worker.asks.some(({ kind }) => kind === 'permission')
    if (seat === undefined || seat.isGone || this.others.every(({ isGone }) => isGone) || this.deps.listeners() === 0 || isNewsFirst || isAsked) {
      this.endExchange()
      return false
    }
    if (this.sounding < exchange.turn || seat.turn !== undefined) return true
    clearTimeout(exchange.timer)
    exchange.line += 1
    if (exchange.kind === 'both') {
      const plan: Plan = { place: exchange.next, then: 'nothing' }
      const say = this.askAgain(exchange.said, exchange.isChat, exchange, plan, { kind: 'both', of: this.seats.length }, exchange.isTainted)
      if (say !== undefined) this.startReply(say, seat)
    } else this.startLine(exchange, exchange.kind, seat)
    return true
  }

  /** What they say to each other is over; it is the user's turn. */
  private endExchange(): void {
    const { exchange } = this
    if (exchange === undefined) return
    clearTimeout(exchange.timer)
    this.exchange = undefined
    this.rules.ended(exchange.kind === 'discuss', exchange.rest)
  }

  /** Have one of several avatars say something to another, or about what another has said. */
  private startLine({ line, turn: follows, by, rest, isChat: wasChat, isSpokenTo, isTainted }: Exchange, kind: 'add' | 'discuss', seat: Seat<Turn>): void {
    if (seat.front === undefined) this.startFront(seat)
    const now = Date.now()
    const isChat = this.chatOnly || wasChat
    const mode = this.chatOnlyFor(seat, isChat)
    const memory = this.memoryOf(seat)
    const recap = this.recapNote([], now, seat)
    const { cutOff } = seat
    const took = this.take(seat, isChat)
    // It answers nothing of the user's, so what is owed to them stays for a turn that does.
    seat.cutOff = cutOff
    const boss = seat === this.first ? undefined : this.first.speaker?.name
    const worker = this.worker.brief()
    const opening = this.openingOf(memory)
    seat.hasOutside ||= this.tellsOutside(worker, opening)
    const notes = [
      ...took.corrections,
      ...recap.length > 0 ? recap : this.sinceNote(seat, []),
      ...took.typed,
      ...took.notes,
      ...openingNote(opening, undefined, false),
    ]
    this.turnSeq += 1
    this.deps.record.began(this.turnSeq, now)
    this.startTurn({
      id: this.turnSeq, seat, source: 'reply', news: undefined, said: [], facts: {}, isChat, memory, opens: memory !== undefined, offered: undefined, hasRecap: recap.length > 0,
      known: knownFrom(toldOf({ worker, chatOnly: mode, boss }), now), startedAt: now, took: { ...took, cutOff: undefined }, read: this.lineSeq, follows, part: kind, then: 'nothing',
      rest: undefined, handed: isTainted ? 'passed' : undefined, isOwed: false,
    }, buildLineMessage({ notes, chatOnly: mode, worker, known: seat.known, boss, now },
      cueNote(kind === 'add' ? { kind, isLast: line === MOST_LINES, isSpokenTo } : { kind, line, of: linesOf(rest.length) }, by)))
  }

  /** What an avatar begins a talk with, as long as it has not. */
  private openingOf(memory: AvatarMemory | undefined): Opening | undefined {
    return memory === undefined || this.opened.has(memory.id) ? undefined : memory.opening()
  }

  /** Whether a message with the worker's state and that opening has words in it that somebody else than the user may have written. */
  private tellsOutside({ activity }: WorkerBrief, opening: Opening | undefined): boolean {
    return this.hasWorkerWords || activity !== undefined || (opening?.diary.length ?? 0) > 0
  }

  /** How the user comes back, for the first message of a talk; undefined for any other. */
  private returning(now: number): Return | undefined {
    if (this.beginning === undefined) return undefined
    const { before } = this.beginning
    if (before === undefined) return { now, missed: [] }
    return {
      now,
      away: now - before,
      // The page may have been open all the time, and nobody in the room.
      missed: jobsOf(this.told.filter(({ at }) => at - before >= AWAY_MS && now - at >= AWAY_MS).map(({ item }) => item)),
    }
  }

  /** The passage that the user's words are about, if there is one that may come along with them. */
  private passageFor(texts: readonly string[], memory: AvatarMemory, now: number): Passage | undefined {
    if (this.worker.asks.length > 0 || texts.some(mayMeanWork)) return undefined
    const began = performance.now()
    const passage = broughtToMind(texts.join(' '), memory.passages(), dayOf(now)).find(one => !this.given.has(passageKey(memory, one)))
    if (passage !== undefined) this.deps.log(`something remembered comes along, found in ${(performance.now() - began).toFixed(1)} ms`)
    return passage
  }

  /** Begin telling one news item; false when nothing is under way with it: it is no longer news, or the host has told it by itself. */
  private startNews(news: QueuedNews): boolean {
    const now = Date.now()
    const { item, again, unheard } = news
    const worker = this.worker.brief()
    const { first: seat } = this
    const { known: before } = seat
    // It says neither the day nor whether the worker has a conversation from before.
    let known: Known | undefined = { ...knownFrom(worker, now), day: before?.day ?? '', remembers: before?.remembers ?? false }
    let message: string
    if (item.kind === 'ask') {
      const ask = this.worker.asks.find(candidate => candidate.askId === item.askId)
      if (ask === undefined) return false
      if (ask.spoken !== undefined) {
        this.announce(ask.askId, ask.spoken, news)
        return false
      }
      message = buildAskNews(ask, now, news, worker.task, (worker.tasks ?? []).filter(({ state }) => state === 'working' || state === 'delivered').map(({ text }) => text))
      known = undefined
    } else if (item.kind === 'notice') {
      message = buildNoticeNews(item.text, worker, { again, unheard, known: before }, now)
    } else {
      message = buildResultNews(item, worker, { maxResultChars: this.deps.limits.maxResultChars, again, unheard, known: before }, now)
    }
    this.turnSeq += 1
    this.deps.record.began(this.turnSeq, now)
    seat.hasOutside = true
    const facts: Turn['facts'] = { waited: now - news.since, again: news.again || news.unheard }
    // A request has nothing beside it, and a fresh process is told all that was said with its first reply.
    const since = item.kind === 'ask' || seat.recapDue ? undefined : this.sinceNote(seat, this.unanswered)
    this.startTurn({
      id: this.turnSeq, seat, source: 'news', news, said: [], facts, isChat: false, memory: undefined, opens: false, offered: undefined, hasRecap: false, known, startedAt: now,
      took: undefined, read: since === undefined ? seat.read : this.lineSeq, follows: undefined, part: undefined, then: 'nothing', rest: undefined, handed: undefined, isOwed: false,
    }, newsAfter(message, since ?? []))
    return true
  }

  private startTurn(
    turn: Pick<Turn, 'id' | 'seat' | 'source' | 'news' | 'said' | 'facts' | 'isChat' | 'memory' | 'opens' | 'offered' | 'hasRecap' | 'known' | 'startedAt' | 'took' | 'read' | 'follows' | 'part' | 'then' | 'rest' | 'handed' | 'isOwed'>,
    content: string,
  ): void {
    const { seat } = turn
    const persona = this.personaOf(seat)
    const { persona: known, hasRules } = seat.character
    // Beside a request there is to be nothing but what it asks for.
    const isTold = persona !== known && turn.news?.item.kind !== 'ask'
    if (isTold) seat.character = { persona: undefined, hasRules }
    const sounds = this.soundKinds(seat)
    const { voiced: before } = seat
    const isSoundTold = sounds.join() !== before.sounds && turn.news?.item.kind !== 'ask'
    if (isSoundTold) seat.voiced = { ...before, sounds: undefined }
    const started: Turn = {
      ...turn,
      who: this.whoSits(seat),
      persona: isTold ? persona : undefined,
      sounds: isSoundTold ? sounds : undefined,
      parser: new ReplyParser(seat.speaker !== undefined),
      passes: false,
      hasFailed: false,
      sentences: 0,
      actions: 0,
      refused: undefined,
      rightedAfter: undefined,
      acted: false,
      usedWeb: false,
      streamed: false,
      interrupted: false,
      unheard: false,
      tokens: undefined,
      loginFailed: false,
      lookup: undefined,
      sentAt: Date.now(),
      firstTokenAt: undefined,
      firstSentenceAt: undefined,
      filler: undefined,
      watchdog: undefined,
    }
    seat.turn = started
    this.giveMurmur()
    // While one of several avatars goes on by itself there is no wait to fill: the one before is still heard.
    if (turn.source === 'reply' && turn.follows === undefined) {
      started.filler = setTimeout(() => {
        this.makeSound(started, from => this.soundLimits.whileThinking(from), true)
      }, Math.max(0, turn.startedAt + THINKING_AFTER_MS - Date.now()))
    }
    this.ask(started, [
      ...isTold ? [personaNote(persona, hasRules)] : [],
      ...isSoundTold ? [soundNote(sounds, before.hasRules)] : [],
      content,
    ].join('\n'))
  }

  /** Give the model a message of a turn, and time to answer it. */
  private ask(turn: Turn, content: string): void {
    const { seat } = turn
    this.watch(turn, this.deps.limits.turnTimeoutMs, () => {
      if (seat !== this.first) {
        this.isTakingIn = true
        this.interruptCurrent()
        this.otherFailed(seat, turn, 'it did not answer in time')
        this.isTakingIn = false
        this.pump()
        return
      }
      this.fail('The voice model did not answer in time.', false)
      this.interruptCurrent()
    })
    seat.front?.send({ type: 'user', message: { role: 'user', content } })
  }

  private watch(turn: Turn, ms: number, onTimeout: () => void): void {
    clearTimeout(turn.watchdog)
    turn.watchdog = setTimeout(onTimeout, ms)
  }

  /**
   * Cut off the turn being generated. The client is told at once; the next turn
   * starts when the CLI reports the end of this one.
   */
  private interruptCurrent(): void {
    const turn = this.live
    if (turn === undefined) return
    const { seat } = turn
    turn.interrupted = true
    this.closeTurn(turn)
    // A front process that ignores an interrupt would block every later turn.
    this.watch(turn, this.deps.limits.stopGraceMs, () => {
      const stuck = seat.front
      this.onFrontExit(seat, { code: null, detail: 'it did not react to an interrupt', expected: false })
      void stuck?.close()
    })
    seat.front?.send(interruptRequest())
  }

  /** Write a turn into the record as it stands. */
  private recordTurn(turn: Turn, interrupted: boolean): void {
    this.deps.record.turn({
      ...turn.facts, turn: turn.id, kind: turn.source, askedAt: turn.sentAt, firstTokenAt: turn.firstTokenAt, firstSentenceAt: turn.firstSentenceAt,
      endedAt: Date.now(), sentences: turn.sentences, interrupted, web: turn.usedWeb, recalledAt: turn.lookup?.answeredAt, context: turn.tokens,
      ...turn.seat.speaker === undefined ? {} : { place: turn.seat.place, follows: turn.follows },
    })
  }

  /** Announce the end of a turn, log it, and put back what it left unsaid. */
  private closeTurn(turn: Turn): void {
    clearTimeout(turn.filler)
    const { seat, follows } = turn
    this.emit('turn-end', { turn: turn.id, interrupted: turn.interrupted, ...follows === undefined ? {} : { follows } })
    this.recordTurn(turn, turn.interrupted)
    const since = (at: number | undefined): string => at === undefined ? '-' : `${at - turn.startedAt} ms`
    this.deps.log(`turn ${turn.id} ${turn.source}${seat.speaker === undefined ? '' : ` of avatar ${seat.place}${follows === undefined ? '' : `, after turn ${follows}`}`}: first token ${since(turn.firstTokenAt)}, first sentence ${since(turn.firstSentenceAt)}, `
      + `${turn.sentences} sentences in ${since(Date.now())}${turn.interrupted ? ', interrupted' : ''}${turn.isChat ? ', chat only' : ''}${turn.usedWeb ? ', web' : ''}`
      + (turn.lookup?.answeredAt === undefined ? '' : `, looked something up after ${since(turn.lookup.answeredAt)}`)
      + (turn.tokens === undefined ? '' : `, ${turn.tokens} tokens read`))
    if (this.others.length > 0) {
      this.spoken = [...this.spoken, { id: turn.id, place: seat.place, isNews: turn.news !== undefined, acted: turn.acted, interrupted: turn.interrupted }].slice(-MAX_SPOKEN)
      if (turn.interrupted && turn.firstTokenAt === undefined && turn.took !== undefined) putBack(seat, turn.took)
    }
    if (turn.news !== undefined) {
      this.settleNews(turn, turn.news)
      return
    }
    if (turn.refused !== undefined && (turn.rightedAfter === undefined || turn.sentences === turn.rightedAfter)) seat.notes.push(refusedNote(turn.refused))
    seat.lastReply = { spoke: turn.sentences > 0 || (turn.interrupted && turn.firstTokenAt !== undefined), acted: turn.acted }
    if (!turn.interrupted) return
    if (turn.firstTokenAt === undefined || turn.passes) {
      // What they have said to each other, and another answer to the same words, is not missed.
      if (turn.part === 'both' && !turn.passes) return
      const isHanded = !turn.isChat && (turn.passes || turn.part === 'passed')
      this.unanswered.push(...turn.said.map(said => ({ ...said, isChat: turn.isChat, ...isHanded ? { isHanded: true as const } : {} })))
    // "On it." may have been spoken while its task tag was still being written, or the first of several.
    } else if (!turn.isChat && seat === this.first && turn.part !== 'add' && turn.part !== 'discuss' && (turn.acted || turn.actions === 0)) {
      seat.cutOff = { saidAt: turn.startedAt, unfinished: turn.parser.unfinished, usedWeb: turn.usedWeb, acted: turn.acted, isMeant: isMeant(turn) }
    } else if (seat.speaker !== undefined && turn.sentences === 0) seat.corrections.push(CUT_SHORT_NOTE)
  }

  /** The model has begun to answer, so it has the message. */
  private began(turn: Turn): void {
    if (turn.firstTokenAt !== undefined) return
    const { seat } = turn
    turn.firstTokenAt = Date.now()
    seat.isUsed = true
    seat.read = turn.read
    if (turn.hasRecap) seat.recapDue = false
    if (turn.known !== undefined) seat.known = turn.known
    if (turn.source === 'reply') {
      seat.unheard = undefined
      this.beginning = undefined
    }
    if (turn.memory !== undefined && turn.opens) this.opened.add(turn.memory.id)
    if (turn.memory !== undefined && turn.offered !== undefined) this.given.add(passageKey(turn.memory, turn.offered))
    const { persona, sounds } = turn
    if (persona !== undefined) seat.character = { persona, hasRules: seat.character.hasRules || persona !== '' }
    if (sounds !== undefined) seat.voiced = { sounds: sounds.join(), hasRules: seat.voiced.hasRules || sounds.length > 0 }
  }

  /** Queue the news of a turn that is over again, or keep it for a while as told. */
  private settleNews(turn: Turn, { item, again, unheard, since }: QueuedNews): void {
    if (turn.unheard) {
      this.news.unshift({ item, again: false, unheard: true, wanted: false, since })
      return
    }
    // A question nobody has heard of yet would block the worker for good, so it
    // is queued until it has been announced once.
    const unannounced = item.kind === 'ask' && !this.announcements.has(item.askId)
    if (turn.interrupted && (!again || unannounced)) this.news.unshift({ item, again: true, unheard, wanted: false, since })
    else this.told = [...this.told, { turn: turn.id, item, at: Date.now(), isSettled: false }].slice(-MAX_TOLD)
  }

  private receive(seat: Seat<Turn>, message: ClaudeMessage): void {
    const { turn } = seat
    if (message['type'] === 'control_request') {
      void this.onToolRequest(seat, message)
      return
    }
    if (message['type'] === 'user') this.addresses.read(message)
    if (turn === undefined) return
    switch (message['type']) {
      case 'stream_event': {
        const event = field(message, 'event')
        if (seat.context.read(event)) turn.tokens = seat.context.tokens
        const delta = field(event, 'delta')
        const text = delta?.['type'] === 'text_delta' ? delta['text'] : undefined
        if (typeof text === 'string') {
          turn.streamed = true
          this.feed(turn, text)
        } else this.onBlock(turn, field(event, 'content_block') ?? {})
        break
      }
      case 'assistant': {
        if (message['error'] === 'authentication_failed') turn.loginFailed = true
        if (message['error'] !== undefined) break
        for (const block of contentBlocks(message)) {
          if (block['type'] === 'tool_use') this.onBlock(turn, block)
          // A message the CLI wrote itself has no deltas before it. The line break keeps it apart from the next one.
          else if (!turn.streamed && typeof block['text'] === 'string') this.feed(turn, `${block['text']}\n`)
        }
        break
      }
      case 'result':
        this.onFrontResult(turn, message)
        break
      default:
        break
    }
  }

  /** A block of a message begins, which may be a call of a tool. */
  private onBlock(turn: Turn, block: Record<string, unknown>): void {
    if (block['type'] !== 'tool_use') return
    this.addresses.calls(block)
    this.onWebCall(turn)
  }

  /**
   * The front process asks whether it may use a tool. It does so before every page. Nothing else needs a permission that it could have.
   * It stands still until it has an answer, so it gets one in any case.
   */
  private async onToolRequest(seat: Seat<Turn>, message: ClaudeMessage): Promise<void> {
    const { front, turn } = seat
    const request = field(message, 'request')
    const respond = (response: Record<string, unknown>): void => { front?.send({ type: 'control_response', response: { request_id: message['request_id'], ...response } }) }
    if (request?.['subtype'] !== 'can_use_tool') {
      respond({ subtype: 'error', error: `voice-agent does not handle ${String(request?.['subtype'])}` })
      return
    }
    const input = field(request, 'input') ?? {}
    const isWanted = turn?.source === 'reply' && !turn.interrupted
    const url = request['tool_name'] === 'WebFetch' && isWanted ? await this.addresses.allowed(input['url']).catch(() => undefined) : undefined
    respond({ subtype: 'success', response: url === undefined ? { behavior: 'deny', message: NOT_OPENED } : { behavior: 'allow', updatedInput: { ...input, url } } })
  }

  private feed(turn: Turn, text: string): void {
    if (turn.interrupted || text === '') return
    this.began(turn)
    this.handle(turn, turn.parser.push(text))
  }

  /**
   * The model uses the web. What it said before goes out now, because no more text
   * comes until it has the result, and what it writes after belongs to no tag of before.
   */
  private onWebCall(turn: Turn): void {
    if (turn.interrupted) return
    if (turn.source === 'news') {
      this.interruptCurrent()
      return
    }
    this.began(turn)
    turn.streamed = false
    turn.seat.hasOutside = true
    if (!turn.usedWeb) {
      turn.usedWeb = true
      this.watch(turn, this.deps.limits.webTimeoutMs, () => {
        this.speak(turn, WEB_TOO_SLOW, 'neutral')
        turn.seat.notes.push(`That took too long, so the host stopped you and told the user: "${WEB_TOO_SLOW}"`)
        this.interruptCurrent()
      })
    }
    if (turn.parser.unfinished !== undefined) this.isRefused(turn, undefined)
    this.handle(turn, turn.parser.end())
  }

  private handle(turn: Turn, events: readonly ReplyEvent[]): void {
    for (const event of events) {
      if (event.type === 'sentence') {
        // It waits for the answer to its lookup, so this is a guess.
        if (turn.lookup !== undefined && turn.lookup.answeredAt === undefined) turn.lookup.unsaid = true
        else this.speak(turn, event.text, event.mood)
      } else if (event.type === 'sound') {
        const kind = turn.news?.item.kind
        if (kind === 'ask' || (turn.lookup !== undefined && turn.lookup.answeredAt === undefined)) continue
        this.makeSound(turn, from => this.soundLimits.choose(event.kind, from, event.mood === 'concerned' || kind === 'failed'))
      } else if (turn.source === 'reply') this.act(turn, event)
    }
  }

  private speak(turn: Turn, text: string, mood: SentenceMood): void {
    const now = Date.now()
    clearTimeout(turn.filler)
    turn.firstSentenceAt ??= now
    this.emit('sentence', { turn: turn.id, index: turn.sentences, text, source: turn.source, mood, ...speakerMark(turn.seat, turn.follows) })
    turn.sentences += 1
    this.remember('voice', text, turn.isChat, now, turn)
    this.announcements.speaks(turn.id)
    if (this.deps.listeners() === 0) turn.unheard = true
    const item = turn.news?.item
    if (item?.kind === 'ask' && !turn.unheard && !this.announcements.has(item.askId)) this.announcements.add(item.askId, { turn: turn.id, text: '', asks: false, at: now })
  }

  /** The kinds of sounds that the avatar of a place has now. */
  private soundKinds(seat: Seat<Turn>): SoundKind[] {
    return kindsOf(this.memoryOf(seat)?.sounds() ?? [])
  }

  /**
   * Have the avatar that speaks make a sound.
   * @param turn - the turn it belongs to.
   * @param choose - gives the recording, or undefined for no sound. It is not asked while nobody listens.
   * @param isThinking - whether it fills the wait for the first sentence.
   */
  private makeSound(turn: Turn, choose: (from: Recordings) => string | undefined, isThinking = false): void {
    const avatar = turn.memory ?? this.memoryOf(turn.seat)
    if (avatar === undefined || this.deps.listeners() === 0) return
    const file = choose({ avatar: avatar.id, files: avatar.sounds() })
    if (file === undefined) return
    // One is enough to fill the wait.
    clearTimeout(turn.filler)
    this.emit('sound', { turn: turn.id, index: turn.sentences, source: turn.source, avatar: avatar.id, file, ...isThinking ? { thinking: true } : {}, ...speakerMark(turn.seat, turn.follows) })
  }

  /** The client has murmured with the recording it was given. */
  murmured(): void {
    if (this.murmur === undefined) return
    this.soundLimits.heard(this.murmur.file)
    this.murmur = undefined
    this.giveMurmur()
  }

  /** See that the client has something to murmur with that the avatar has which would answer now. */
  private giveMurmur(): void {
    const next = this.others.length === 0 ? 1 : this.rules.answerer(this.standing())
    const memory = this.memoryOf(this.others.find(({ place, isGone }) => place === next && !isGone) ?? this.first)
    const files = memory?.sounds() ?? []
    const { murmur: given } = this
    if (given !== undefined && given.avatar === memory?.id && files.includes(given.file)) return
    const file = memory === undefined ? undefined : this.soundLimits.murmur({ avatar: memory.id, files })
    this.murmur = memory === undefined || file === undefined ? undefined : { avatar: memory.id, file }
    if (given !== undefined || this.murmur !== undefined) this.emit('murmur', this.murmur ?? {})
  }

  /** Whether a tag that a reply has come to is not to be carried out. The model is told once for each reply. `tag` is undefined for one that is not finished. */
  private isRefused(turn: Turn, tag: 'task' | 'answer' | 'stop' | undefined): boolean {
    if (turn.refused === 'opposite') return true
    const isAsked = !turn.seat.hasOutside || isMeant(turn) || (tag === 'answer' && turn.said.some(({ isReply }) => isReply)) || (tag === 'stop' && turn.said.some(({ text }) => meansStop(text)))
    const why = this.obstacle(turn) ?? (turn.part === 'add' || turn.part === 'discuss' ? this.others.length > 1 ? 'among' : 'between' : isAsked ? undefined : 'unasked')
    turn.refused ??= why
    return why !== undefined
  }

  /** Why nothing the model writes from here on in a reply is carried out; undefined when it is. */
  private obstacle(turn: Turn): Exclude<keyof typeof REFUSED, 'between' | 'among' | 'unasked' | 'opposite'> | undefined {
    return turn.isChat ? 'chat' : turn.usedWeb ? 'web' : turn.lookup?.found === true ? 'recall' : turn.offered !== undefined ? 'offered' : turn.handed
  }

  /** Answer the lookup of a reply whose message is over, and have the model go on with it. */
  private answerLookup(turn: Turn, lookup: Lookup): void {
    const began = performance.now()
    const found = turn.usedWeb ? 'web' : turn.memory?.recall(lookup.words) ?? []
    this.deps.log(`turn ${turn.id}: ${found === 'web' ? 'nothing looked up after the web' : `${found.length} passages found`} in ${(performance.now() - began).toFixed(1)} ms`)
    lookup.answeredAt = Date.now()
    lookup.found = found !== 'web' && found.length > 0
    turn.seat.hasOutside ||= lookup.found
    if (turn.memory !== undefined && found !== 'web') for (const passage of found) this.given.add(passageKey(turn.memory, passage))
    lookup.before = turn.sentences
    // Another message follows, which the CLI may give as a whole.
    turn.streamed = false
    this.ask(turn, lookupNote(found, lookup.unsaid))
  }

  /** Write a line of a reply into the diary of the avatar that speaks. */
  private writeDown(turn: Turn, line: string): void {
    if (turn.memory === undefined) return
    const day = dayOf(Date.now())
    const { seat } = turn
    if (seat.diary.day !== day) seat.diary = { day, lines: 0 }
    const { diary } = seat
    const why = this.obstacle(turn) ?? (diary.lines >= MAX_DIARY_LINES ? 'full' : undefined)
    const refuse = (reason: keyof typeof NOT_KEPT): void => { if (!seat.notes.includes(NOT_KEPT[reason])) seat.notes.push(NOT_KEPT[reason]) }
    if (why !== undefined) {
      refuse(why)
      return
    }
    // Counted at once, because several can come in one reply.
    diary.lines += 1
    void turn.memory.remember(line).then((noted) => {
      if (noted !== 'written') diary.lines -= 1
      if (noted === 'secret') refuse('secret')
    })
  }

  /** Carry out one tag of a reply. */
  private act(turn: Turn, event: Exclude<ReplyEvent, { type: 'sentence' } | { type: 'sound' }>): void {
    if (event.type === 'recall') {
      turn.lookup ??= { words: event.text, unsaid: false, answeredAt: undefined, found: false, before: 0 }
      return
    }
    if (event.type === 'remember') {
      this.writeDown(turn, event.text)
      return
    }
    const { seat } = turn
    if (seat !== this.first) {
      // It can do nothing for the worker, so whatever it writes for it means that the first is to.
      if (turn.part !== undefined && (turn.part !== 'both' || this.exchange?.hasFirst !== false)) return
      if (!turn.isChat) turn.passes = true
      else this.noteNotHanded(seat)
      return
    }
    if (event.type === 'pass') return
    turn.actions += 1
    if (this.isRefused(turn, event.type)) return
    switch (event.type) {
      case 'task':
        this.worker.send({ text: event.text, effort: event.effort ?? '' })
        turn.acted = true
        break
      case 'answer': {
        const ask = this.worker.asks.find(candidate => candidate.kind === 'question' && candidate.openedAt <= turn.sentAt)
        const words = turn.said.map(({ text }) => text)
        if (ask !== undefined && isOpposite(event.text, words.at(-1) ?? '')) {
          turn.refused = 'opposite'
          break
        }
        const answer = answerFor(event.text, ask?.detail ?? '', ask?.options ?? [])
        if (ask === undefined || answer === undefined || !this.worker.answer(ask.askId, withOwnWords(answer, words.join(' ')))) seat.notes.push('No question was pending, so your last answer went nowhere.')
        else turn.acted = true
        break
      }
      case 'stop':
        if (!this.worker.stop()) seat.notes.push('Nothing was running when you tried to stop the worker.')
        else turn.acted = true
        break
      default:
        event satisfies never
    }
  }

  /** Have an avatar other than the first told that Chat only kept the user's words from the first one. */
  private noteNotHanded({ notes }: Seat<Turn>): void {
    if (!notes.includes(NOT_HANDED)) notes.push(NOT_HANDED)
  }

  private onFrontResult(turn: Turn, message: ClaudeMessage): void {
    clearTimeout(turn.watchdog)
    const { seat } = turn
    const failure = message['is_error'] === true ? resultText(message) : undefined
    // One that hangs until it is cut off, or fails each time, is no better than one that dies.
    if (seat === this.first || (!turn.interrupted && failure === undefined)) seat.failures = 0
    if (!turn.interrupted && failure === undefined) {
      this.handle(turn, turn.parser.end())
      const { lookup } = turn
      if (lookup !== undefined && lookup.answeredAt === undefined) {
        this.answerLookup(turn, lookup)
        return
      }
      if (lookup !== undefined && lookup.before === turn.sentences) {
        this.speak(turn, NOTHING_SAID, 'neutral')
        seat.notes.push(`You said nothing after you had looked something up, so the host told the user: "${NOTHING_SAID}"`)
      }
      if (turn.refused !== undefined && seat === this.first && !turn.isChat && !this.worker.asks.some(({ kind }) => kind === 'permission')) {
        if (turn.rightedAfter === undefined) {
          turn.rightedAfter = turn.sentences
          turn.streamed = false
          this.ask(turn, setRightNote(REFUSED[turn.refused], turn.refused === 'opposite'))
          return
        }
        if (turn.rightedAfter === turn.sentences) {
          const told = turn.refused === 'opposite' ? NOT_SURE : NOT_PASSED_ON
          this.speak(turn, told, 'neutral')
          seat.notes.push(`${refusedNote(turn.refused)} You did not tell the user, so the host did: "${told}"`)
        }
      }
    }
    seat.turn = undefined
    if (!turn.interrupted) {
      const hasLogin = !turn.loginFailed && (failure === undefined || !CLAUDE_LOGIN_FAILURE.test(failure.slice(0, 200)))
      if (failure !== undefined && seat !== this.first && hasLogin) {
        this.closeTurn(turn)
        this.awaitCold(seat)
        this.otherFailed(seat, turn, clipLine(failure, 200))
        this.pump()
        return
      }
      if (failure !== undefined) {
        if (!hasLogin) this.reportLogin()
        else this.fail(`The voice model failed: ${clipLine(failure, 200)}`, false)
      }
      this.closeTurn(turn)
      this.follow(turn, failure !== undefined)
      if (this.others.length > 0) this.giveMurmur()
    }
    this.awaitCold(seat)
    this.pump()
  }

  /**
   * An avatar other than the first has not come to an end of a turn. The talk goes on: words of the user's that it has said nothing to are answered
   * by the first, and after {@link MAX_FRONT_FAILURES} times in a row it is left out.
   * @param seat - its place.
   * @param turn - the turn, which is over; undefined for none.
   * @param why - what happened, for the log.
   * @param wasCutOff - whether the user had cut the turn off before, so that nothing is missed.
   */
  private otherFailed(seat: Seat<Turn>, turn: Turn | undefined, why: string, wasCutOff = false): void {
    this.deps.log(`the ${PLACE_NAMES[seat.place]} avatar failed: ${why}`)
    // One that hangs and then does not react to the interrupt has failed once.
    if (turn?.hasFailed === true) return
    if (turn !== undefined) turn.hasFailed = true
    seat.failures += 1
    const { exchange } = this
    const due = exchange?.kind === 'both' && !wasCutOff ? this.stillDue(exchange.rest, [seat.place]) : []
    // Whoever else was asked answers all the same.
    if (exchange !== undefined && due[0] !== undefined) Object.assign(exchange, { next: due[0], rest: due } satisfies Partial<Exchange>)
    else this.endExchange()
    if (turn !== undefined && !wasCutOff && turn.part === undefined && turn.sentences === 0 && this.queuedSay === undefined) this.askFirst(turn, hasReadMore(turn))
    if (seat.failures < MAX_FRONT_FAILURES || seat.isGone) return
    seat.isGone = true
    const { length } = this.others
    this.fail(length === 1 ? SECOND_GONE : this.others.every(({ isGone }) => isGone) ? ALL_GONE : oneGone(seat.place), false)
  }

  /** A front process died. The next utterance starts it once more; a second death ends the session, or with another avatar than the first only its part. */
  private onFrontExit(seat: Seat<Turn>, exit: ClaudeExit): void {
    clearTimeout(seat.idleTimer)
    seat.front = undefined
    const { turn } = seat
    this.deps.log(`front process ended (exit code ${String(exit.code)})${exit.detail === '' ? '' : `: ${clipLine(exit.detail, 200)}`}`)
    const wasCutOff = turn?.interrupted === true
    if (turn !== undefined) {
      clearTimeout(turn.watchdog)
      seat.turn = undefined
      if (!turn.interrupted) {
        turn.interrupted = true
        this.closeTurn(turn)
      }
      if (turn.loginFailed) this.reportLogin()
    }
    if (seat !== this.first) {
      this.otherFailed(seat, turn, 'its process ended', wasCutOff)
      this.pump()
      return
    }
    seat.failures += 1
    if (seat.failures >= MAX_FRONT_FAILURES) {
      const why = exit.detail === '' ? `exit code ${String(exit.code)}` : clipLine(exit.detail, 200)
      this.fail(`The voice model keeps stopping (${why}). Start voice again.`, true)
      return
    }
    // An utterance waiting for an interrupted turn restarts the process now.
    if (this.queuedSay !== undefined) this.pump()
    else if (turn !== undefined && turn.source === 'reply' && !turn.loginFailed) {
      this.fail('The voice model stopped. Say that again.', false)
    }
  }

  private reportLogin(): void {
    if (this.loginReported) return
    this.loginReported = true
    this.fail(this.deps.signIn(), true)
  }

  /** Read an utterance as the decision on the one pending permission, by the rules in the module header. */
  private permissionDecision(text: string, heard: string | undefined, now: number): { ask: Ask; allow: boolean } | undefined {
    const pending = this.worker.asks.filter(ask => ask.kind === 'permission')
    const said = pending.length === 0 ? undefined : spokenDecision(text)
    if (said === undefined) return undefined
    const [ask] = pending
    if (ask === undefined || pending.length > 1) {
      this.first.notes.push('Several permissions are pending, so a spoken yes or no cannot say which one it means. The user has to use the buttons.')
      return undefined
    }
    const { approvalMinDelayMs, approvalMaxAgeMs } = this.deps.limits
    const { announcements } = this
    const counts = said === 'no'
      ? announcements.isRefusal(ask.askId, heard, now, approvalMinDelayMs)
      : this.isByVoice(ask) && announcements.isConsent(ask.askId, heard, now, [approvalMinDelayMs, approvalMaxAgeMs])
    if (counts) return { ask, allow: said === 'yes' }
    this.first.notes.push(`The user's "${said}" was not counted for the permission, because ${
      said === 'yes' && !this.isByVoice(ask) ? 'that one takes a button on the screen' : 'they had not just heard the request to its end'}. The request is still pending.`)
    return undefined
  }

  /** Whether a spoken yes can settle a request. For a question it is the spoken answer, which the model passes on. */
  private isByVoice({ kind, spoken }: Ask): boolean {
    return kind === 'question' || (this.deps.limits.approveByVoice && spoken?.exactly !== undefined)
  }

  /** The part of an ask the client sees. */
  private publicAsk(ask: Ask): VoiceEvents['ask'] {
    const { openedAt: _openedAt, spoken: _spoken, ...shown } = ask
    return { ...shown, byVoice: this.isByVoice(ask) }
  }

  /**
   * The user's words have settled no permission. Have the host bring the oldest one up again at the next pause: after a yes in any case, since that may have been
   * meant for it, and otherwise once, because they are speaking of something else.
   */
  private remindOfPermission(text: string, now: number): void {
    const ask = this.worker.asks.find(({ kind }) => kind === 'permission')
    if (ask === undefined || !this.announcements.has(ask.askId)) return
    // It is about to be heard anyway.
    if (this.announcements.isComing(ask.askId, now, this.deps.limits.approvalMaxAgeMs)) return
    if (spokenDecision(text) === 'yes') this.announceAgain(ask.askId)
    else this.remindOnce(ask.askId)
  }

  private remindOnce(askId: string): void {
    if (this.reminded.has(askId)) return
    this.reminded.add(askId)
    this.announceAgain(askId)
  }

  /** Line up a request that was announced already, for the next pause, unless it is there. */
  private announceAgain(askId: string): void {
    if (this.news.some(({ item }) => item.kind === 'ask' && item.askId === askId)) return
    this.news.push({ item: { kind: 'ask', askId, reminds: true }, again: false, unheard: false, wanted: false, since: Date.now() })
  }

  /** Tell the user of a permission, in words that no model has had a part in. A yes counts only for what they say. */
  private announce(askId: string, request: SpokenRequest, { item, again, unheard, since }: QueuedNews): void {
    const { first: seat } = this
    const now = Date.now()
    const isOneOfSeveral = this.worker.asks.filter(({ kind }) => kind === 'permission').length > 1
    const asks = !isOneOfSeveral && request.exactly !== undefined && this.deps.limits.approveByVoice
    const text = announcementOf(request, isOneOfSeveral ? 'several' : asks ? 'ask' : 'screen')
    this.turnSeq += 1
    const turn = this.turnSeq
    this.deps.record.began(turn, now)
    this.sayAsHost(turn, text, 'news')
    this.announcements.add(askId, { turn, text, asks, at: now })
    if (this.others.length > 0) this.spoken = [...this.spoken, { id: turn, place: seat.place, isNews: true, acted: false, interrupted: false }].slice(-MAX_SPOKEN)
    const isRepeated = again || unheard || (item.kind === 'ask' && item.reminds === true)
    this.deps.record.turn({ turn, kind: 'news', waited: now - since, again: isRepeated, sentences: 1, endedAt: now, ...seat.speaker === undefined ? {} : { place: seat.place } })
  }

  /** Speak a fixed confirmation as a turn of its own, after the request that caused it is answered. */
  private confirm(turn: number, text: string, speech: Speech | undefined): void {
    const { first: seat } = this
    // The model did not write it, so it is no reply the model could take for heard.
    seat.lastReply = { spoke: false, acted: false }
    this.sayAsHost(turn, text, 'reply')
    this.deps.record.turn({ turn, kind: 'confirm', speech, endedAt: Date.now(), ...seat.speaker === undefined ? {} : { place: seat.place } })
  }

  /** Say something in the voice of the first avatar that no model has written, as a turn of its own. It is about the work. */
  private sayAsHost(turn: number, text: string, source: Turn['source']): void {
    const { first: seat } = this
    // What the user says next is likely to be for the first avatar too.
    this.remember('voice', text, false, Date.now(), { id: turn, seat, source: 'news', news: undefined }, true)
    const send = (): void => {
      this.emit('sentence', { turn, index: 0, text, source, mood: 'neutral', ...speakerMark(seat, undefined) })
      this.emit('turn-end', { turn, interrupted: false })
    }
    this.announcements.speaks(turn)
    // The answer to the user's words tells the client their turn, and is to be there first.
    if (source === 'reply') setImmediate(send)
    else send()
  }

  private queueNews(item: NewsItem): void {
    this.news.push({ item, again: false, unheard: false, wanted: false, since: Date.now() })
    this.pump()
  }

  private onAskClosed(askId: string): void {
    this.announcements.drop(askId)
    this.reminded.delete(askId)
    this.emit('ask-closed', { askId })
    const about = (news: QueuedNews | undefined): boolean => news?.item.kind === 'ask' && news.item.askId === askId
    if (about(this.live?.news)) this.interruptCurrent()
    const kept = this.news.filter(news => !about(news))
    this.news.splice(0, this.news.length, ...kept)
    // The one that is left may have been announced as one of several, or before another one.
    const [left, ...more] = this.worker.asks.filter(ask => ask.kind === 'permission')
    if (left !== undefined && more.length === 0 && this.announcements.has(left.askId) && this.isByVoice(left) && !this.announcements.isOpen(left.askId)) {
      this.announceAgain(left.askId)
      this.pump()
    }
  }

  private releaseNews(): void {
    clearTimeout(this.holdTimer)
    this.holdTimer = undefined
  }

  /** Keep a line of the conversation. `of` is the turn in which an avatar said it, and `isHost` that no model has written it. */
  private remember(who: ConversationLine['who'], text: string, isChat: boolean, at: number, of?: Pick<Turn, 'id' | 'seat' | 'source' | 'news'>, isHost = false): void {
    this.lineSeq += 1
    const speaker = of?.seat.speaker
    this.recap.push({
      who, text: clipLine(text, RECAP_LINE_CAP), isChat, at, seq: this.lineSeq,
      ...of === undefined ? {} : { asks: asksSomething(text) || of.news?.item.kind === 'ask', isHost, isOutside: isHost || of.seat.hasOutside },
      ...of === undefined || speaker === undefined ? {} : { turn: of.id, place: of.seat.place, avatar: speaker.memory.id, by: speaker.name, isNews: of.source === 'news' },
    })
    if (this.recap.length > RECAP_LINES) this.recap.shift()
  }

  /**
   * What was said so far, for a front process that does not know it. It is due until the model has begun to answer a message that had it.
   * @param asked - the utterances that the message itself has. Something may have been said between them.
   * @param now - epoch ms.
   * @param seat - whose process it is.
   */
  private recapNote(asked: readonly Utterance[], now: number, seat: Seat<Turn>): string[] {
    if (!seat.recapDue) return []
    const told = this.told.findLast(({ item }) => item.kind !== 'ask')
    // The user may ask about it, and only the process before had read it. The others tell no news.
    const report = seat !== this.first || told === undefined || told.item.kind === 'ask' || now - told.at > NEWS_FRESH_MS ? '' : told.item.text
    const own = this.memoryOf(seat)?.id
    // Before there were several, whatever was said was said by the first.
    const before = seat === this.first ? undefined : this.first.speaker?.name
    const lines = this.recap.filter(line => line.who === 'voice' || !asked.some(({ at }) => at === line.at))
    seat.hasOutside ||= report !== '' || lines.some(({ isOutside }) => isOutside)
    return recapNote(lines.map(line => ({ ...line, by: line.avatar === undefined ? before : line.avatar === own ? undefined : line.by })), report, this.namesBeside(seat))
  }
}

/** Everything that the processes of several avatars are told of them, to compare it by; '' for one avatar. */
function wordOf(pair: Pair | undefined): string {
  return pair === undefined ? '' : JSON.stringify(pair.flatMap(one => one === undefined ? [] : [[one.memory.id, one.name, one.persona, one.about]]))
}

/** Whether the model had more before it than the user's words, so that nothing it wrote for the worker counts, nor what comes of it. */
function hasReadMore({ usedWeb, lookup, offered }: Turn): boolean {
  return usedWeb || lookup?.found === true || offered !== undefined
}

/** What an event says of the avatar that speaks, while several talk. */
function speakerMark({ speaker, place }: Seat<Turn>, follows: number | undefined): SpeakerMark {
  return speaker === undefined ? {} : { place, avatar: speaker.memory.id, voice: speaker.voice, ...follows === undefined ? {} : { follows } }
}

/** Words as they are counted where somebody was cut off. */
function wordsIn(text: string): string[] {
  return text.split(/\s+/).filter(word => word !== '')
}

/** Have a model told with its next message what was in one that it never began to answer, since the CLI may have dropped that. */
function putBack(seat: Seat<Turn>, { notes, corrections, typed, cutOff, toldChatOnly }: NonNullable<Turn['took']>): void {
  seat.notes.unshift(...notes)
  seat.corrections.unshift(...corrections)
  seat.typed.unshift(...typed)
  seat.cutOff ??= cutOff
  seat.toldChatOnly ||= toldChatOnly
}

/** Tells one passage of one avatar from another. A lookup may cut it elsewhere, so only its beginning counts. */
function passageKey({ id }: AvatarMemory, { from, about, text }: Passage): string {
  return JSON.stringify([id, from, about, text.slice(0, 80)])
}

/** Whether news is told at once, and not at the next pause. */
function isUrgent(item: NewsItem): boolean {
  return (item.kind === 'ask' && item.reminds !== true) || item.kind === 'failed' || (item.kind === 'notice' && item.urgent === true)
}

/** The work that some news is about. */
function jobsOf(items: readonly NewsItem[]): string[] {
  return items.flatMap(item => item.kind === 'finished' || item.kind === 'failed' ? item.tasks : [])
}

/** The note on a tag of the last reply that was not carried out, for a model that has not been told yet. */
function refusedNote(why: keyof typeof REFUSED): string {
  return `What you wrote to the worker in your last reply did not reach it, because ${REFUSED[why]}. Do not say that it was passed on.${
    why === 'chat' ? '' : ' If the user may want it, offer it, and write the tag only when they say so.'}`
}

/** The note on something said in Chat only that got no answer. */
function chatNote(text: string): string {
  return `While Chat only was on the user said this and got no answer: "${clipLine(neutralize(text), RECAP_LINE_CAP)}". It was only talk.`
}

/** The user's words, without how they are to be answered. */
function utteranceOf({ text, at, isChat, isHanded, isMeant, isReply }: Utterance): Utterance {
  return { text, at, isChat, ...isHanded === true ? { isHanded } : {}, ...isMeant === true ? { isMeant } : {}, ...isReply === true ? { isReply } : {} }
}

/** Whether the user's words that a turn answers call for work, or those before that are still owed some. */
function isMeant({ said, isOwed }: Turn): boolean {
  return isOwed || said.some(one => one.isMeant)
}

/** The request that ends the running turn. */
function interruptRequest(): ClaudeMessage {
  return { type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }
}

/** An object-valued field, or undefined. */
function field(value: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
  const inner = value?.[key]
  return inner !== null && typeof inner === 'object' && !Array.isArray(inner) ? inner as Record<string, unknown> : undefined
}

/** The blocks of an assistant message. */
function contentBlocks(message: ClaudeMessage): Record<string, unknown>[] {
  const content: unknown = field(message, 'message')?.['content']
  return Array.isArray(content) ? content.filter((block): block is Record<string, unknown> => block !== null && typeof block === 'object') : []
}

/** Why a turn failed, in the CLI's words. */
function resultText(message: ClaudeMessage): string {
  if (typeof message['result'] === 'string' && message['result'] !== '') return message['result']
  const errors = message['errors']
  return Array.isArray(errors) ? errors.filter(error => typeof error === 'string').join('; ') : String(message['subtype'])
}
