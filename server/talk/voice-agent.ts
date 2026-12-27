/**
 * Live voice front end: a model that talks and can look things up on the web, and
 * a background Claude Code session that does the work. The user's words go to the
 * front model at once; its reply is cut into sentences and pushed to the browser as
 * each one completes, so speech starts while the rest is still being generated.
 * Work is handed to the worker as a written brief with an effort to match, and what
 * the worker finishes or asks comes back as spoken news. Neither ever waits for the
 * other. In Chat only the two are kept apart. On "Double" and "Triple" there are two or three front models, one for each avatar; see Two or three avatars below.
 *
 * Both are the Claude Code that the user has installed and logged in to themselves, on this PC or in WSL. This app has no login of its own.
 *
 * The parts live beside this file:
 *
 * - `session.ts`: turns, interruption, news and permission rules
 * - `seat.ts` and `two-voices.ts`: what belongs to each of several avatars, and the rules for who of them speaks
 * - `worker.ts`: the background session as the conversation sees it. Two kinds
 *   exist: `terminal-worker.ts`, a Claude Code in a terminal the user sees, and
 *   `print-worker.ts`, a `claude -p` with only a log. `worker-switch.ts` begins
 *   with the second and goes over to the first when `terminal-check.ts` has found
 *   that the installed Claude Code allows it; `terminal-trial.ts` has that for the
 *   setup too, and `claude-start.ts` how Claude Code is started for both
 * - `folder-trust.ts`: in which folders the second may work, because it never asks
 *   whether the user trusts them
 * - `worker-mode.ts`: how much that session may do without asking
 * - `terminal-link.ts`, `terminal-sender.ts`, `terminal-tasks.ts`,
 *   `terminal-asks.ts`, `terminal-input.ts` and `mod/`: the terminal, the only
 *   place that types into it and the rules for that, the tasks and requests
 *   between the two sides, the user's keyboard, and what runs inside Claude Code
 * - `worker-log.ts`: what that session did, for the client's log view
 * - `worker-helpers.ts`: that session's sub-agents, and what each of them did
 * - `worker-asks.ts`, `worker-text.ts`, `worker-view.ts`: what both kinds share
 * - `reply-parser.ts`: tags and sentences out of the token stream
 * - `prompt.ts`: what the front model is told, and the yes/no phrases
 * - `wishes.ts`: whether the user's words ask for work, for a stop, or agree to an offer
 * - `spoken-request.ts` and `announcements.ts`: in which words the host asks for a permission, and when a spoken yes counts for one
 * - `web-addresses.ts`: which pages the front model may open
 * - `claude-process.ts`: spawning, driving and ending a CLI
 * - `claude-place.ts`: where Claude Code runs and everything that depends on it. `place-windows.ts`, with `find-claude.ts`,
 *   `spool-channel.ts` and `host/windows-processes.ts`, is this PC itself, and `place-wsl.ts` is WSL
 * - `last-conversation.ts`: which conversation the worker had last, and how it
 *   goes on with it
 * - `model-choice.ts`: which models and efforts the two run on, and the user's choices
 * - `front-context.ts`: how much the front model reads again for each reply
 * - `last-talk.ts`: when the user last spoke, for a greeting that knows it
 * - `brought-to-mind.ts`: which memory of an avatar the user's words are about
 * - `turn-record.ts`: the local record of the turns, without their words
 * - `usage-record.ts`: the local record of the tokens that the front models use
 * - `vad-files.ts`: the voice activity detector's files for the browser
 *
 * ## Routes
 *
 * Every route answers 403 to a request that did not come straight from this PC
 * ({@link isLocalRequest}), because the worker can run shell commands. Bodies are JSON.
 *
 * - `POST /voice-agent/start` `{ resume?, session?, left?, double?, triple? }` ->
 *   `{ session, resumed }`: without `resume` it starts everything new. It ends
 *   any earlier session, whose clients get a fatal `error`, and forgets the
 *   conversation Claude Code had. With `resume: true` it hands the running session
 *   over; see Handing over below. When there is none it starts one whose worker
 *   goes on with that conversation; see Lifetime. `resumed` says only whether a
 *   running session was handed over. With a `session` as well it hands over that
 *   one or answers 404, and never starts one. `left` is `{ seen, untold }`, what the page before
 *   had not finished telling (`Unfinished` in `session.ts`). `double: true` says that the page can play two avatars, and
 *   `triple: true` that it can play three; without them the first one talks alone, or the first two, whatever is chosen.
 * - `GET /voice-agent/current?session=` -> `{ running }`: whether that session
 *   still runs, also under an id it had before. Changes nothing.
 * - `POST /voice-agent/stop` `{ session }` -> `{ ok }`: ends both processes. The
 *   conversation of Claude Code stays for the next start.
 * - `POST /voice-agent/say` `{ session, text, heard?, chat?, unheard?, stopped?, cut?, dropped? }`
 *   -> `{ turn, place?, avatar? }`: `heard` is what was audible of a reply the user spoke over.
 *   Leave it out when nothing was interrupted; an empty string means nothing had
 *   been heard. `chat` is `true` when Chat only was on at some moment while it was
 *   said, whatever it is by now. `unheard` is `true` when the page dropped the
 *   reply before it, because the user went on speaking before any of it sounded,
 *   and `stopped` when the user has pressed Stop since the utterance before.
 *   Neither has a part in whether a spoken yes counts; `heard` has, and what the header below tells. The rest is for several avatars; see below.
 * - `POST /voice-agent/chat-only` `{ session, on }` -> `{ ok }`: switches Chat only.
 *   While it is on, nothing that is said reaches the worker and nothing of the
 *   worker is told; see `session.ts`. A `mode` event says what it is. It is off in
 *   a new session, and a page that takes a session over finds it as it was.
 * - `POST /voice-agent/interrupt` `{ session, turn }` -> `{ ok }`: stops that
 *   reply, never the worker.
 * - `POST /voice-agent/sounding` `{ session, turn }` -> `{ ok }`: the first of that turn has become audible. Only several avatars need it.
 * - `POST /voice-agent/answer` `{ session, askId, allow }` or
 *   `{ session, askId, answers }` -> `{ ok }`: `answers` is the answer text, or
 *   a map from question text to answer.
 * - `POST /voice-agent/worker/send` `{ session, text }` -> `{ ok, as }`: what the
 *   user typed, straight to the worker, which is started when it is not running.
 *   `as` is `answer` when a question was pending, which the text then answers,
 *   and `task` otherwise. It never decides a permission.
 * - `POST /voice-agent/worker/stop` `{ session }` -> `{ ok }`: interrupts the
 *   worker, withdraws the tasks it does not have yet and ends its background commands.
 *
 *   The `worker` event names the worker's terminal when it has one. The page
 *   shows that with the routes of `terminal.ts`, and what the user types there is
 *   a task like any other.
 *
 * - `GET /voice-agent/worker/agent?session=&id=&after=` -> `{ state, entries }`:
 *   what one of the worker's sub-agents did. `id` is one the `worker` event
 *   lists, `state` is `running`, `done`, `failed` or `stopped`, and `entries` are
 *   those with an id over `after` (0 when it is left out), in the form of
 *   `worker-log` events. An agent whose log is no longer kept answers 404. These
 *   logs are never sent as events: a client asks again for as long as it shows
 *   one that is running.
 * - `GET /voice-agent/stream?session=`: server-sent events, listed with their
 *   payloads in `session.ts` (`VoiceEvents`). A new connection first gets the
 *   mode, the worker's state, every pending request, the recent conversation, what the avatar
 *   can murmur with, and the worker's recent log. A client that reads too slowly misses `worker-log`
 *   entries before it misses anything else; their ids then skip.
 * - `GET /voice-agent/config` -> `{ frontModel, frontEffort, workerModel, workerEffort }`,
 *   each `{ value, default, options }`: the models and their efforts. An empty
 *   `workerEffort` has the talking model choose one for each task. Needs no session.
 * - `POST /voice-agent/config` with any of those four as strings -> as `GET`:
 *   changes them, for this session and every later one. Only values listed in
 *   `options` are taken. The talking model changes with the next reply, in a
 *   new process that is told the conversation so far; the working model changes
 *   with the first task given while the worker is idle, in the same Claude Code
 *   session. The worker's effort holds from the next task on. One that joins running
 *   work can raise the effort of that and does not lower it. Nothing that is running is cut off.
 *   With `?double=1` both also have `secondModel` and `secondEffort`, those of the second avatar, and with `?triple=1` also `thirdModel` and
 *   `thirdEffort`. None of them follows another one; `model-choice.ts` has what holds until they are chosen.
 * - `GET /voice/vad/<file>`: see `vad-files.ts`.
 *
 * Every POST that names a session may bring a header `x-voice-record`, in which the
 * page tells when it began to play a reply and what else became of the turns, in
 * numbers; see `turn-record.ts`. It is written into the record. A recording it has murmured with is followed by another, and a spoken
 * yes to a permission counts only when it has told that the request became audible and was not cut off; see `announcements.ts`.
 *
 * A `start` answers 503 while no folder is set for the work, or Claude Code is not there; `error` then says what to do about it. An unknown session answers 404, one that was handed over 410, a malformed body
 * 400, an oversized one 413. Events of a turn can arrive before the answer to the
 * `say` that caused it.
 *
 * ## Lifetime
 *
 * One session exists at a time. It ends on `stop`, on the next `start` without
 * `resume`, and when the server ends; nothing else ends it. Without a client
 * it goes on for as long as that takes, with both processes and all that the worker
 * runs, and what there is to tell waits for the next one.
 *
 * The conversation of Claude Code outlasts it, and the server and the PC:
 * the next `start` with `resume: true` goes on with it, or with a copy when another
 * Claude Code has it open. Only a `start` without `resume` forgets it. The talking
 * model begins anew each time, and is told that Claude Code knows more than it does.
 * Work that was cut off waits until it is asked for.
 *
 * ## The avatar
 *
 * The talking model takes on the persona of the avatar that is chosen, shown or not; the
 * worker never learns of it. The avatars are the business of `avatar/voice-face.ts`, and what the
 * two parts tell each other goes through `avatar/voice-avatar.ts`. The user
 * counts as being in a conversation while a page has the stream of the session, and for
 * `pageGraceMs` after the last one, so that a reload is no break. A `start` that names no session while the user is in none
 * begins another talk, with the hello that belongs to it, also when it takes up a session that is still there.
 *
 * What an avatar remembers comes from there as well: how its story and diary are looked up and written is in `session.ts`,
 * the files are the business of `avatar/memory.ts`. The page gets no event about it, the record has only
 * when a lookup was answered, and the log has no word of it.
 *
 * ## Two or three avatars
 *
 * Which ones talk is the business of `avatar/voice-face.ts`, as is the voice of each. A page says in every `start` how many it can play. While several talk:
 *
 * - `sentence` and `sound` events have `place` (1 for the first avatar, 2 for the second, 3 for the third), `avatar` (its id) and `voice` (`''` for the default
 *   one). The page speaks a sentence with that `voice` and not with the one that is saved with the avatar.
 * - The host begins turns by itself: a line of the one about what another has said, a further answer to "you both" or "all of you", or the answer of
 *   the first to words that another one has passed on. Their `sentence`, `sound` and `turn-end` events have `follows`, the turn they go on from. Such
 *   a turn is a reply (`source` is `reply`), and is played after the one it follows, before any news. It may end without a sentence.
 * - The answer of `say` has the `place` and `avatar` of the one that answers. When another one has to in the end, the events say so.
 * - In a `conversation` event a line of an avatar has its `place` and `avatar`, and so has `reply`.
 * - The page posts `sounding` as soon as the first sentence of any turn becomes audible, or is shown when nothing is played. Without that nobody
 *   goes on after an answer.
 * - When the user speaks for long enough to count, or presses Stop, the page posts `interrupt` at once with the turn that sounds, or the last one that
 *   did, also when it has its `turn-end`: that ends all that the host would go on with. What arrives of a turn with `follows` after that is not played.
 * - With the next `say` it tells what was heard: `cut` is the turn that the user spoke over and `heard` what was audible of it, and `dropped` are the replies
 *   of which something had arrived and nothing has sounded. `unheard` means nothing here. All that the page does not name counts as heard. A `heard`
 *   without `cut` has a part only in whether a spoken yes counts.
 * - Chat only is one switch for all.
 *
 * ## Handing over
 *
 * A session that is handed over gets another id. Whatever the page before still
 * sends under the old one is refused, so it can neither end the session nor speak
 * in it. Its streams end with an `error` that says `moved`, and so does one it
 * opens later: it may have been without a connection at that moment.
 *
 * @module talk/voice-agent
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import type { Context, WebRoute } from '../host/platform.ts'
import { isLocalRequest } from '../host/local-request.ts'
import { TALK_DIR, VAD_MODEL_PATH } from '../host/places.ts'
import z from '../host/schema.ts'
import { chosenMemory, chosenPair, chosenPersona, provideTalking, watchAvatars } from '../avatar/voice-avatar.ts'
import { CLAUDE_WAYS } from './claude-place.ts'
import type { ClaudePlace, PipedRun } from './claude-place.ts'
import { ClaudeProcess, frontArgs, sessionSetup, within, workerArgs } from './claude-process.ts'
import type { ClaudeProcessOptions } from './claude-process.ts'
import { placeOf, terminalsOf, trialOptions } from './claude-start.ts'
import { FolderTrust, StartedFolders } from './folder-trust.ts'
import { EarlierConversation, LastConversation } from './last-conversation.ts'
import { LastTalk } from './last-talk.ts'
import { FRONT_EFFORTS, ModelChoice, RunModel, WORKER_EFFORTS } from './model-choice.ts'
import type { ModelSettings } from './model-choice.ts'
import { PrintWorker } from './print-worker.ts'
import { frontInstructions } from './prompt.ts'
import { VoiceSession } from './session.ts'
import type { SayFacts, SessionDeps, Unfinished, VoiceEvents } from './session.ts'
import { TaskRecord } from './task-record.ts'
import { checkTerminal, trialState } from './terminal-check.ts'
import { TerminalLink } from './terminal-link.ts'
import type { TerminalLinkOptions } from './terminal-link.ts'
import { TerminalWorker } from './terminal-worker.ts'
import type { TerminalTimings } from './terminal-worker.ts'
import { readPageRecord, RecordFile, TurnRecord } from './turn-record.ts'
import type { Speech } from './turn-record.ts'
import type { Place } from './two-voices.ts'
import { Helpers } from './worker-helpers.ts'
import { onnxRuntimeDir, serveVadFile, VAD_ROUTE, vadFiles } from './vad-files.ts'
import { WORKER_MODES, WorkerMode } from './worker-mode.ts'
import { noteSettings } from './worker-note.ts'
import { SwitchingWorker } from './worker-switch.ts'
import type { VoiceWorker, WorkerCallbacks } from './worker.ts'

export const name = 'voice-agent'

/** Required services: the web server, and what starts every child process. */
export const inject = ['webServer', 'subprocess']

/** How the worker's terminal is driven, and how a new version of Claude Code is tried out. */
export interface TerminalConfig extends TerminalTimings {
  /** File keeping which version passed; empty means `terminal-check.json` in the app's own folder (`TALK_DIR` in `host/places.ts`). */
  trialPath: string
  /** Model the trial runs on. */
  trialModel: string
  /** How long a trial may take. */
  trialMs: number
}

/** The settings: which CLI to run, where, and the timings of a session. */
export interface Config {
  /**
   * Where Claude Code runs: on this PC itself, or in WSL for somebody who has it there; see `claude-place.ts`. When the user's settings name neither this nor
   * `claudeBin`, the app finds it and fills in all three, `distro` as well, also while it runs; see `../setup/claude-home.ts`. A talk keeps those it has begun with.
   */
  claudeOn: typeof CLAUDE_WAYS[number]
  /**
   * The Claude Code CLI; empty has it looked for. On Windows it is the path of `claude.exe`, or of the `claude.cmd` that npm has made; in WSL a Linux path,
   * absolute or beginning with `~/`.
   */
  claudeBin: string
  /** `wsl.exe` to spawn when Claude Code runs in WSL. */
  wslExe: string
  /** The Linux of WSL that has the CLI and its login then. The app fills it in when it is empty and the user has only one; see `place-wsl.ts`. */
  distro: string
  /**
   * Whether Claude Code gets a key of the user's own that is set in the environment, which then counts more than their Claude plan. Read anew for every talk;
   * see `claude-place.ts`.
   */
  useOwnKey: boolean
  /** Model that holds the conversation, unless the user chose another; see `modelsPath`. */
  frontModel: string
  /** Reasoning effort of the front model; empty leaves the CLI's default. As above, the default of a choice. Talk and hand-overs are as good at the lowest. */
  frontEffort: typeof FRONT_EFFORTS[number]
  /** Empty working directory of the front process; empty means `front-cwd` in `TALK_DIR`. */
  frontCwd: string
  /** Model that does the work; empty leaves the CLI's default. As above, the default of a choice. */
  workerModel: string
  /** Reasoning effort of every task; empty has the front model choose it for each. As above, the default of a choice. */
  workerEffort: typeof WORKER_EFFORTS[number]
  /** File keeping the user's own model choices; empty means `models.json` in `TALK_DIR`. */
  modelsPath: string
  /** File keeping which conversation Claude Code had last; empty means `conversation.json` in `TALK_DIR`. */
  conversationPath: string
  /** File keeping when the user last spoke; empty means `last-talk.json` beside that one. */
  talkPath: string
  /** Working directory of the worker; in WSL as a Linux path. It is the user's to choose, so voice does not start while it is empty. A talk stays in the one it has begun in. */
  workerCwd: string
  /** The same folder, once the user has told the app that they trust it. It counts where Claude Code cannot ask them; see `folder-trust.ts`. */
  trustedCwd: string
  /** File keeping in which folders Claude Code has started in its terminal; empty means `folders.json` in `TALK_DIR`. */
  foldersPath: string
  /** How much the worker may do without asking, read anew for every talk; see `worker-mode.ts`. */
  workerMode: typeof WORKER_MODES[number]
  /** Whether the worker runs in a terminal the user sees and can type into, or is only logged. */
  workerView: 'terminal' | 'log'
  terminal: TerminalConfig
  /** How long a process may take to obey an interrupt or a closed stdin before it is killed. */
  stopGraceMs: number
  /** How long the front model may take to finish one turn. */
  turnTimeoutMs: number
  /** How long a turn may go on, in place of that, from the moment the front model turns to the web. */
  webTimeoutMs: number
  /**
   * How long after it was said an utterance that got no answer still goes along with
   * the next one. An older one is only mentioned to the front model as context.
   */
  unansweredMs: number
  /**
   * How long the user must have been quiet before they are told that something is done; when they speak about work
   * themselves, it comes right after the reply to that. After an interrupt, which
   * means that they are speaking, all news waits as long for their utterance to arrive.
   */
  newsHoldMs: number
  /** After how long such news is told even if they never pause. */
  newsMaxWaitMs: number
  /**
   * By how many tokens a talk may grow before a fresh front process goes on with it. Each reply costs what
   * the whole talk has grown to.
   */
  freshTokens: number
  /**
   * How long the front model may have been left alone before a fresh process goes on with the talk. Claude's prompt cache lasts an hour,
   * and after that the whole talk would be read at the full price once more.
   */
  freshIdleMs: number
  /** How long the user still counts as being in a conversation after its last page has gone; a page that is reloaded is back by then. */
  pageGraceMs: number
  /** Whether a spoken yes can allow what the worker asks for. Without it only the buttons do, and the keys in its terminal. A spoken no refuses in any case. */
  approveByVoice: boolean
  /**
   * Least time between announcing a permission and accepting a spoken yes or no
   * to it. An utterance arrives here a second or two after it was spoken (end
   * of speech, then recognition), so a shorter time would accept a "yes" that
   * was said before the announcement could be heard.
   */
  approvalMinDelayMs: number
  /** How long after an announcement has begun to sound a spoken yes to it is accepted. */
  approvalMaxAgeMs: number
  /** Least time between two updates of the worker's activity label. */
  activityIntervalMs: number
  /** The most characters of a worker's report passed to the front model. */
  maxResultChars: number
  /** File the times of every turn are written to, without any words; empty keeps no record. */
  recordPath: string
  /** Size in bytes over which that file becomes the one older file beside it, and a new one begins. */
  recordMaxBytes: number
  /** File the tokens of every message of the front models are written to, without any words; empty keeps none. */
  usagePath: string
  /** Silero VAD v5 model file served to the browser; empty means `VAD_MODEL_PATH` in `host/places.ts`. */
  vadModelPath: string
}

/** Runtime schema for {@link Config}. */
export const Config: z<Config> = z.object({
  claudeOn: z.union(CLAUDE_WAYS).default('windows')
    .description('Where Claude Code runs: on this PC itself (windows), or in WSL (wsl) for somebody who has it installed there.'),
  claudeBin: z.string().default('')
    .description('Path of the Claude Code CLI: claude.exe on Windows, or a Linux path when it runs in WSL. Empty has it looked for where its installer puts it, and on Windows in the search path too.'),
  wslExe: z.string().min(1).default('wsl.exe')
    .description('wsl.exe to spawn when Claude Code runs in WSL.'),
  distro: z.string().default('')
    .description('Name of the Linux that has Claude Code and its login, when that runs in WSL. It may be empty when there is only one, not counting that of the app.'),
  useOwnKey: z.boolean().default(false)
    .description('Whether Claude Code gets a key of your own that is set as an environment variable, and bills that instead of your Claude plan.'),
  frontModel: z.string().min(1).default('opus')
    .description('Model that holds the conversation.'),
  frontEffort: z.union(FRONT_EFFORTS).default('low')
    .description('Reasoning effort of the front model; empty leaves the CLI default.'),
  frontCwd: z.string().default('')
    .description('Empty working directory of the front process; empty means front-cwd in the talk folder of the app.'),
  workerModel: z.string().default('')
    .description('Model that does the work; empty leaves the CLI default.'),
  workerEffort: z.union(WORKER_EFFORTS).default('')
    .description('Reasoning effort of every task; empty has the front model choose it for each.'),
  modelsPath: z.string().default('')
    .description('File keeping the model choices made in the voice settings; empty means models.json in the talk folder of the app.'),
  conversationPath: z.string().default('')
    .description('File keeping which conversation Claude Code had last; empty means conversation.json in the talk folder of the app.'),
  talkPath: z.string().default('')
    .description('File keeping when the user last spoke to the voice; empty means last-talk.json beside the conversation file.'),
  workerCwd: z.string().default('')
    .description('Folder the worker works in; a Linux path when Claude Code runs in WSL. Voice does not start while it is empty.'),
  trustedCwd: z.string().default('')
    .description('The same folder, once the user has told the app that they trust it. The app sets it from what they say on the page.'),
  foldersPath: z.string().default('')
    .description('File keeping in which folders Claude Code has started in its terminal; empty means folders.json in the talk folder of the app.'),
  workerMode: z.union(WORKER_MODES).default('auto')
    .description('How much the worker may do without asking, by Claude Code\'s own names: auto, it decides by itself; acceptEdits, it changes files and asks before commands; default, it asks before every change.'),
  workerView: z.union(['terminal', 'log'] as const).default('terminal')
    .description('Whether the worker runs in a terminal the user sees and can type into, or is only logged.'),
  terminal: z.object({
    trialPath: z.string().default('')
      .description('File keeping which version of Claude Code passed its trial; empty means terminal-check.json in the talk folder of the app.'),
    trialModel: z.string().min(1).default('haiku')
      .description('Model a new version of Claude Code is tried out on.'),
    trialMs: z.natural().min(1).default(60_000)
      .description('How long such a trial may take.'),
    commandMs: z.natural().min(1).default(3000)
      .description('How long the mod inside Claude Code may take to answer.'),
    keyMs: z.natural().min(1).default(500)
      .description('How long a key may take to come back from the prompt box, before the box counts as not having the keyboard.'),
    receiptMs: z.natural().min(1).default(700)
      .description('How long the receipt of a task may take after Enter.'),
    quietMs: z.natural().default(300)
      .description('How long the user must have done nothing at the terminal before a task is put into its prompt box.'),
    startMs: z.natural().min(1).default(15_000)
      .description('How long Claude Code may take to start before the user is told to look at the terminal.'),
    idleMs: z.natural().default(300)
      .description('How long Claude Code must be idle before its work counts as over.'),
    heldNewsMs: z.natural().default(6000)
      .description('How long a task waits before the user is told why.'),
    retryMs: z.natural().min(1).default(1000)
      .description('Time between two attempts to hand over a task that waits.'),
    contactMs: z.natural().min(1).default(60_000)
      .description('How long Claude Code may give no sign of life, although it is asked for one, before its terminal is given up.'),
  }),
  stopGraceMs: z.natural().min(1).default(3000)
    .description('How long a process may take to obey an interrupt or a closed stdin before it is killed.'),
  turnTimeoutMs: z.natural().min(1).default(30_000)
    .description('How long the front model may take to finish one turn.'),
  webTimeoutMs: z.natural().min(1).default(40_000)
    .description('How long a turn may go on, in place of that, once the front model has turned to the web.'),
  unansweredMs: z.natural().default(30_000)
    .description('How long an utterance that got no answer still goes along with the next one; an older one is only mentioned as context.'),
  newsHoldMs: z.natural().default(6000)
    .description('How long the user must have been quiet before finished work is told, and how long any news waits after an interrupt for their words.'),
  newsMaxWaitMs: z.natural().default(90_000)
    .description('After how long finished work is told even if the user never pauses.'),
  freshTokens: z.natural().min(1).default(20_000)
    .description('By how many tokens a talk may grow before a fresh front process, which is told the talk so far in short, goes on with it.'),
  freshIdleMs: z.natural().min(1).default(55 * 60_000)
    .description('How long nothing may have been said before a fresh front process goes on with the talk; the prompt cache lasts an hour.'),
  pageGraceMs: z.natural().default(60_000)
    .description('How long the user still counts as being in a conversation after its last page has gone, so that its avatar stays.'),
  approveByVoice: z.boolean().default(true)
    .description('Whether a spoken yes can allow what the worker asks for; without it only the buttons do.'),
  approvalMinDelayMs: z.natural().default(2500)
    .description('Least time between announcing a permission and accepting a spoken yes or no to it.'),
  approvalMaxAgeMs: z.natural().min(1).default(60_000)
    .description('How long after an announcement has begun to sound a spoken yes to it is accepted.'),
  activityIntervalMs: z.natural().default(1000)
    .description('Least time between two updates of the worker activity label.'),
  maxResultChars: z.natural().min(200).default(3000)
    .description('The most characters of a worker report passed to the front model.'),
  recordPath: z.string().default('')
    .description('File the times of every turn are written to, without any words; empty keeps no record.'),
  recordMaxBytes: z.natural().min(1).default(1_000_000)
    .description('Size in bytes over which that file becomes the one older file beside it, and a new one begins.'),
  usagePath: z.string().default('')
    .description('File the tokens of every message of the front models are written to, without any words; empty keeps none.'),
  vadModelPath: z.string().default('')
    .description('Silero VAD v5 model file served to the browser; empty means the one in the models folder of the app.'),
})

/** Interval between SSE comment heartbeats, which keep a stream from being closed as idle. */
const STREAM_PING_MS = 15_000
/** Most characters held for a client that stopped reading before it is disconnected. */
const STREAM_BACKLOG_CAP = 262_144
/** Characters held for a client over which it is sent no more log entries, so the log alone never costs it the stream its speech is on. */
const STREAM_LOG_BACKLOG_CAP = STREAM_BACKLOG_CAP / 2
/** How long a worker waits for the session before it, which may still have the conversation. */
const ENDING_MS = 10_000
/** What a page is told when another has its session now. */
const MOVED = 'Voice was taken over by another window or by a reload of the page.'
/** The header a page sends its part of the record in. */
const RECORD_HEADER = 'x-voice-record'
/** Size in bytes over which the record of the tokens begins a new file, with one older beside it; each has room for about 25000 messages. */
const USAGE_MAX_BYTES = 8_000_000
/** Largest request body accepted (bytes). */
export const BODY_CAP = 65_536

/** What `start` says while the user has not said where the work is to be done. */
const NO_FOLDER = 'Voice needs a folder to work in. Choose one on this page, then start voice again.'

/** One connected client. */
interface ClientStream {
  res: ServerResponse
  /** Frames held back while the socket is backed up. */
  pending: string
  /** True while a `drain` is awaited. */
  blocked: boolean
}

/** Write a JSON response body and end the request. */
function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Read a request body, or undefined when it is over the cap; the rest is drained so the refusal arrives. */
function readBody(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolvePromise, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > BODY_CAP) chunks.length = 0
      else chunks.push(chunk)
    })
    req.on('end', () => { resolvePromise(size > BODY_CAP ? undefined : Buffer.concat(chunks).toString('utf8')) })
    req.on('error', reject)
  })
}

/** Parse a JSON object body; anything else is undefined, an empty body is `{}`. */
function jsonObject(raw: string): Record<string, unknown> | undefined {
  if (raw.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** A string field, or undefined when it is absent or another type. */
function stringField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key]
  return typeof value === 'string' ? value : undefined
}

/** The `left` field of a `start` body, or undefined when it is absent or not of its form. */
function unfinishedField(body: Record<string, unknown>): Unfinished | undefined {
  const value = body['left']
  if (value === null || typeof value !== 'object') return undefined
  const { seen, untold } = value as Record<string, unknown>
  if (typeof seen !== 'number' || !Array.isArray(untold)) return undefined
  return { seen, untold: untold.filter(turn => typeof turn === 'number') }
}

/** The `cut` and `dropped` fields of a `say` body; a part that is not of its form is left out. */
function unheardFields(body: Record<string, unknown>): Pick<SayFacts, 'cut' | 'dropped'> {
  const { cut, dropped } = body
  return {
    ...typeof cut === 'number' ? { cut } : {},
    ...Array.isArray(dropped) ? { dropped: dropped.filter(turn => typeof turn === 'number') } : {},
  }
}

/** Whether a request comes from a page that knows of a second avatar, and whether of a third. An older one is told nothing about them. */
function known(req: IncomingMessage): [withSecond: boolean, withThird: boolean] {
  const { searchParams } = new URL(req.url ?? '/', 'http://x')
  const withThird = searchParams.get('triple') === '1'
  return [withThird || searchParams.get('double') === '1', withThird]
}

/** Which avatars a change of the models is about. */
function placesOf(changed: readonly (keyof ModelSettings)[]): Place[] {
  return [
    ...changed.includes('frontModel') || changed.includes('frontEffort') ? [1 as const] : [],
    ...changed.includes('secondModel') || changed.includes('secondEffort') ? [2 as const] : [],
    ...changed.includes('thirdModel') || changed.includes('thirdEffort') ? [3 as const] : [],
  ]
}

/** One session with its clients. */
interface Live {
  session: VoiceSession
  /** What the page that has the session names it by. */
  id: string
  /** What the pages it was handed over from named it by. */
  formerIds: Set<string>
  streams: Set<ClientStream>
  record: TurnRecord
}

/**
 * Install the voice-agent and VAD routes.
 * @param ctx - context carrying the web server and subprocess services.
 * @param config - the validated CLI location, models and timings.
 * @param takeBackTrust - told when the user has said no to Claude Code in a folder they had told the app to trust. It is not to count again.
 * @param inTheWay - says why there is no Claude Code to talk with, as sentences; undefined when there is one. It is asked before the settings are read for a
 *   new talk, and may have changed there where Claude Code runs.
 * @returns whether a session runs, also when no page has it. It keeps the Claude Code it has begun with.
 */
export function apply(ctx: Context, config: Config, takeBackTrust: () => void = () => {}, inTheWay: () => string | undefined = () => undefined): () => boolean {
  const frontCwd = config.frontCwd === '' ? join(TALK_DIR, 'front-cwd') : config.frontCwd
  mkdirSync(frontCwd, { recursive: true })
  const warn = (message: string): void => { ctx.logger.warn(`voice-agent: ${message}`) }
  const modelsPath = config.modelsPath === '' ? join(TALK_DIR, 'models.json') : config.modelsPath
  const models = new ModelChoice(modelsPath, config, warn)
  /** Whether a second avatar is to talk with the user, and whether a third is. */
  const isDouble = (): boolean => chosenPair() !== undefined
  const isTriple = (): boolean => chosenPair()?.[2] !== undefined
  const conversationPath = config.conversationPath === '' ? join(TALK_DIR, 'conversation.json') : config.conversationPath
  const kept = new LastConversation(conversationPath, (message) => {
    ctx.logger.warn(`voice-agent: ${message}`)
  })
  const started = new StartedFolders(config.foldersPath === '' ? join(TALK_DIR, 'folders.json') : config.foldersPath, warn)
  const lastTalk = new LastTalk(config.talkPath === '' ? join(dirname(conversationPath), 'last-talk.json') : config.talkPath, (message) => {
    ctx.logger.warn(`voice-agent: ${message}`)
  })
  /** The models in words, for the log. */
  const modelsText = (): string => {
    const { frontModel, frontEffort, workerModel, workerEffort, secondModel, secondEffort, thirdModel, thirdEffort } = models.current
    const at = (effort: string): string => effort === '' ? '' : ` at ${effort} effort`
    return `${frontModel}${at(frontEffort)} talks, `
      + (isDouble() ? `${secondModel}${at(secondEffort)} is the second voice, ` : '')
      + (isTriple() ? `${thirdModel}${at(thirdEffort)} is the third, ` : '')
      + `${workerModel === '' ? 'the default model' : workerModel}${at(workerEffort)} works`
  }
  const files = vadFiles(onnxRuntimeDir(), config.vadModelPath === '' ? VAD_MODEL_PATH : config.vadModelPath)
  const recordFile = config.recordPath === '' ? undefined : new RecordFile(config.recordPath, config.recordMaxBytes, (message) => {
    ctx.logger.warn(`voice-agent: ${message}`)
  })

  const usageFile = config.usagePath === '' ? undefined : new RecordFile(config.usagePath, USAGE_MAX_BYTES, warn, 'the tokens')

  let live: Live | undefined
  /** When a page last had the session, or was about to connect to it, in epoch ms. */
  let lastPageAt = 0
  /** Set on disposal, so a request already being read cannot start a session after it. */
  let disposed = false
  /** Sessions still shutting down; disposal waits for them too. */
  const ending = new Set<Promise<void>>()

  const startProcess = (place: ClaudePlace, run: PipedRun, onMessage: ClaudeProcessOptions['onMessage'], onExit: ClaudeProcessOptions['onExit']): ClaudeProcess =>
    new ClaudeProcess({ subprocess: ctx.subprocess, place, run, graceMs: config.stopGraceMs, onMessage, onExit })

  /** Write one frame, waiting out a backed-up socket; a client too far behind is dropped and reconnects. */
  const push = (stream: ClientStream, frame: string): void => {
    if (stream.res.destroyed) return
    if (stream.blocked) {
      stream.pending += frame
      if (stream.pending.length > STREAM_BACKLOG_CAP) stream.res.destroy()
      return
    }
    if (stream.res.write(frame)) return
    stream.blocked = true
    stream.res.once('drain', () => {
      stream.blocked = false
      const held = stream.pending
      stream.pending = ''
      if (held !== '') push(stream, held)
    })
  }

  const frame = (event: string, payload: unknown): string => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`

  /** Disconnect every client of a session, with a last event if there is one. */
  const dismiss = (dismissed: Live, farewell: VoiceEvents['error'] | undefined): void => {
    for (const stream of dismissed.streams) {
      if (farewell !== undefined) push(stream, frame('error', farewell))
      stream.res.end()
    }
    dismissed.streams.clear()
  }

  /** End a session; `farewell` is sent to its clients as a fatal error first. */
  const end = (ended: Live, farewell?: string): Promise<void> => {
    if (live === ended) live = undefined
    dismiss(ended, farewell === undefined ? undefined : { message: farewell, fatal: true })
    const done = ended.session.dispose().catch((error: unknown) => {
      ctx.logger.warn(`voice-agent: session did not end cleanly: ${String(error)}`)
    }).finally(() => { ending.delete(done) })
    ending.add(done)
    return done
  }

  /** The background session of one voice session, which keeps the folder and the Claude Code it has begun with. */
  const createWorker = (terminals: TerminalLinkOptions, cwd: string, callbacks: WorkerCallbacks): VoiceWorker => {
    const { place } = terminals
    // A talk keeps the mode it has begun with.
    const mode = new WorkerMode(config.workerMode, callbacks)
    // One worker can take over from another within a session, which must not lose these.
    const shared = {
      model: new RunModel(() => models.current.workerModel),
      mode,
      effort: () => models.current.workerEffort,
      helpers: new Helpers(),
      record: new TaskRecord(),
      earlier: new EarlierConversation({
        ...callbacks,
        kept,
        cwd,
        lookUp: async (id, signal) => {
          await within(Promise.all(ending), ENDING_MS)
          return place.lookUp(id, signal)
        },
      }),
      cwd,
      activityIntervalMs: config.activityIntervalMs,
    }
    const trust = new FolderTrust({
      started,
      folder: cwd,
      on: place.at,
      said: () => config.workerCwd === cwd ? config.trustedCwd === cwd : undefined,
      unsay: () => {
        if (config.trustedCwd !== cwd) return
        config.trustedCwd = ''
        try {
          takeBackTrust()
        } catch (error: unknown) {
          warn(`that the user does not trust the folder any more could not be kept: ${String(error)}`)
        }
      },
    })
    const createPrint = (to: WorkerCallbacks, resume: string | undefined): VoiceWorker => new PrintWorker({
      ...to,
      ...shared,
      resume,
      start: (model, effort, session, onMessage, onExit) => startProcess(place, {
        role: 'worker',
        cwd,
        args: [...workerArgs(model, effort, session, mode.current), '--settings', JSON.stringify(noteSettings(place))],
        env: sessionSetup(session).env,
      }, onMessage, onExit),
    })
    return new SwitchingWorker({
      ...callbacks,
      record: shared.record,
      createPrint,
      createTerminal: (to, resume, version, onFail) => new TerminalWorker({
        ...to,
        ...shared,
        resume,
        version,
        trust,
        timings: config.terminal,
        open: (run, handlers) => {
          const { env, settings } = sessionSetup(run.session)
          return new TerminalLink(terminals, { ...run, mode: mode.current, env, settings: { ...settings, ...noteSettings(place) }, cwd }, handlers)
        },
        onFail,
      }),
      trust,
      terminal: config.workerView === 'log' ? undefined : {
        check: (note, signal) => checkTerminal(trialOptions(ctx, config, terminals), note, signal),
        hasPassed: () => trialState(trialOptions(ctx, config, terminals)).terminal === 'works',
      },
    })
  }

  /** A front model of a session, for the avatar in one of the places. It is told the folder of the worker, and runs in another. */
  const startFront = (claude: ClaudePlace, cwd: string): SessionDeps['startFront'] => (character, onMessage, onExit, beside) => {
    const { place = 1 } = beside ?? {}
    const { frontModel, frontEffort, secondModel, secondEffort, thirdModel, thirdEffort } = models.current
    const [model, effort] = ({ 1: [frontModel, frontEffort], 2: [secondModel, secondEffort], 3: [thirdModel, thirdEffort] } as const)[place]
    const args = frontArgs(model, effort, frontInstructions(cwd, character, beside))
    return startProcess(claude, { role: 'front', cwd: frontCwd, args }, onMessage, onExit)
  }

  /**
   * Start a session, and end the one that runs.
   * @param isFresh - whether the worker starts with a new conversation, and not with the one it had.
   * @param voices - how many voices the page can play.
   */
  const start = (isFresh: boolean, voices: number): Live => {
    if (live !== undefined) void end(live, 'Voice was started in another window.')
    if (isFresh) kept.forget()
    // Both are kept for the whole talk, also when the user chooses others meanwhile.
    const cwd = config.workerCwd
    const terminals = terminalsOf(ctx, config)
    const streams = new Set<ClientStream>()
    const mark = randomUUID().slice(0, 8)
    const record = new TurnRecord(mark, (line) => { recordFile?.append(line) })
    const session = new VoiceSession({
      limits: config,
      record,
      recordUsage: ({ at, ...used }) => { usageFile?.append({ at: new Date(at).toISOString(), session: mark, ...used }) },
      persona: chosenPersona,
      memory: chosenMemory,
      pair: chosenPair,
      voices,
      lastTalk,
      signIn: () => terminals.place.signIn(),
      startFront: startFront(terminals.place, cwd),
      createWorker: callbacks => createWorker(terminals, cwd, callbacks),
      emit: (event, payload) => {
        const text = frame(event, payload)
        for (const stream of streams) {
          if (event === 'worker-log' && stream.pending.length > STREAM_LOG_BACKLOG_CAP) continue
          push(stream, text)
        }
      },
      listeners: () => streams.size,
      log: (message) => { ctx.logger.info(`voice-agent: ${message}`) },
    })
    live = { session, id: randomUUID(), formerIds: new Set(), streams, record }
    lastPageAt = Date.now()
    return live
  }

  /** What is missing for a session, in words for the user; undefined when nothing is. */
  const missing = (): string | undefined => {
    const why = inTheWay()
    return config.workerCwd === '' ? NO_FOLDER : why ?? placeOf(ctx.subprocess, config).problem(config.workerCwd)
  }

  /** Whether this is, or was before it was handed over, the id of a session. */
  const isNamed = (watched: Live, id: string): boolean => watched.id === id || watched.formerIds.has(id)

  /** Whether the user is in a conversation; see The avatar above. */
  const isTalking = (): boolean => live !== undefined && (live.streams.size > 0 || Date.now() - lastPageAt < config.pageGraceMs)

  /** Take the session from whatever page has it, for the one that asks. `isNewTalk` when the user was in none; `voices` is how many it can play. */
  const handOver = (watched: Live, left: Unfinished | undefined, isNewTalk: boolean, voices: number): void => {
    dismiss(watched, { message: MOVED, fatal: true, moved: true })
    watched.formerIds.add(watched.id)
    watched.id = randomUUID()
    lastPageAt = Date.now()
    watched.session.resume(left, isNewTalk, voices)
    ctx.logger.info('voice-agent: another page goes on with the session')
  }

  const beginStream = (res: ServerResponse): void => {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    })
  }

  const openStream = (watched: Live, res: ServerResponse): void => {
    beginStream(res)
    const stream: ClientStream = { res, pending: '', blocked: false }
    push(stream, ': connected\n\n')
    for (const { event, payload } of watched.session.snapshot()) push(stream, frame(event, payload))
    watched.streams.add(stream)
    const ping = setInterval(() => { push(stream, ': ping\n\n') }, STREAM_PING_MS)
    ping.unref()
    res.on('close', () => {
      clearInterval(ping)
      watched.streams.delete(stream)
      if (watched === live) lastPageAt = Date.now()
    })
    watched.session.clientConnected()
  }

  /** Refuse everything that did not come from this PC, before the handler sees it. */
  const register = (route: WebRoute): () => void => ctx.webServer.register({
    ...route,
    handler: (req, res) => {
      if (!isLocalRequest(req)) {
        sendJson(res, 403, { error: 'voice-agent: only requests made on this PC are served' })
        return undefined
      }
      return route.handler(req, res)
    },
  })

  /** The JSON object a request carries, or undefined once the request has been refused. */
  const bodyOf = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> => {
    const raw = await readBody(req)
    if (raw === undefined) {
      sendJson(res, 413, { error: `voice-agent: body over ${BODY_CAP} bytes` })
      return undefined
    }
    const body = jsonObject(raw)
    if (body === undefined) sendJson(res, 400, { error: 'voice-agent: the body must be a JSON object' })
    else if (disposed) sendJson(res, 503, { error: 'voice-agent: shutting down' })
    else return body
    return undefined
  }

  /** Refuse a request that does not name the current session. */
  const refuseSession = (res: ServerResponse, id: unknown): void => {
    if (typeof id === 'string' && live?.formerIds.has(id) === true) sendJson(res, 410, { error: MOVED })
    else sendJson(res, 404, { error: 'voice-agent: no such session' })
  }

  /** Register one GET route; `handler` gets the query. */
  const getAny = (path: string, handler: (query: URLSearchParams, res: ServerResponse) => void): void => {
    ctx.effect(() => register({
      kind: 'exact',
      path,
      handler: (req, res) => {
        if (req.method === 'GET') handler(new URL(req.url ?? '/', 'http://x').searchParams, res)
        else sendJson(res, 405, { error: `voice-agent: use GET ${path}` })
      },
    }), `voice-agent: ${path}`)
  }

  /** Register one GET route whose query names the current session. */
  const get = (path: string, handler: (watched: Live, query: URLSearchParams, res: ServerResponse) => void): void => {
    getAny(path, (query, res) => {
      const id = query.get('session')
      if (live === undefined || id !== live.id) refuseSession(res, id)
      else handler(live, query, res)
    })
  }

  /** Register one POST route; `handler` gets the body and the request's headers. */
  const postAny = (path: string, handler: (body: Record<string, unknown>, res: ServerResponse, headers: IncomingHttpHeaders) => void | Promise<void>): void => {
    ctx.effect(() => register({
      kind: 'exact',
      path,
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: `voice-agent: use POST ${path}` })
          return
        }
        const body = await bodyOf(req, res)
        if (body !== undefined) await handler(body, res, req.headers)
      },
    }), `voice-agent: ${path}`)
  }

  /**
   * Register one POST route whose body names the current session. What the page brings
   * for the record is written first; `handler` gets the part about the utterance it sends.
   */
  const post = (
    path: string, handler: (watched: Live, body: Record<string, unknown>, res: ServerResponse, speech: Speech | undefined) => void | Promise<void>,
  ): void => {
    postAny(path, async (body, res, headers) => {
      if (live === undefined || body['session'] !== live.id) {
        refuseSession(res, body['session'])
        return
      }
      const { speech, lines } = readPageRecord(headers[RECORD_HEADER])
      live.record.page(lines)
      live.session.played(lines)
      if (lines.some(({ kind }) => kind === 'murmured')) live.session.murmured()
      await handler(live, body, res, speech)
    })
  }

  ctx.effect(() => provideTalking(isTalking), 'voice-agent: talking')
  ctx.effect(() => watchAvatars(() => { live?.session.avatarsChanged() }), 'voice-agent: avatars')

  ctx.effect(() => async () => {
    disposed = true
    if (live !== undefined) void end(live)
    await Promise.all(ending)
    await Promise.all([recordFile?.settled(), usageFile?.settled()])
  }, 'voice-agent: session')

  postAny('/voice-agent/start', (body, res) => {
    const { resume, session: wanted } = body
    if ((resume !== undefined && typeof resume !== 'boolean') || (wanted !== undefined && typeof wanted !== 'string')) {
      sendJson(res, 400, { error: 'voice-agent: expected { resume?, session?, left?, double?, triple? }' })
      return
    }
    const voices = body['triple'] === true ? 3 : body['double'] === true ? 2 : 1
    // One that runs already is handed over whatever is missing for another.
    const problem = resume === true && live !== undefined ? undefined : missing()
    if (problem !== undefined) {
      sendJson(res, 503, { error: problem })
      return
    }
    if (resume !== true) {
      sendJson(res, 200, { session: start(true, voices).id, resumed: false })
      return
    }
    const running = live
    // A page that names its session comes back by itself, and nobody has asked for another one.
    if (wanted !== undefined && (running === undefined || !isNamed(running, wanted))) {
      refuseSession(res, wanted)
      return
    }
    if (running !== undefined) handOver(running, unfinishedField(body), wanted === undefined && !isTalking(), voices)
    sendJson(res, 200, { session: (running ?? start(false, voices)).id, resumed: running !== undefined })
  })

  getAny('/voice-agent/current', (query, res) => {
    sendJson(res, 200, { running: live !== undefined && isNamed(live, query.get('session') ?? '') })
  })

  post('/voice-agent/stop', async (watched, _body, res) => {
    await end(watched)
    sendJson(res, 200, { ok: true })
  })

  post('/voice-agent/say', (watched, body, res, speech) => {
    const text = stringField(body, 'text')?.trim() ?? ''
    if (text === '') {
      sendJson(res, 400, { error: 'voice-agent: expected { session, text, heard?, chat?, unheard?, stopped?, cut?, dropped? }' })
      return
    }
    const turn = watched.session.say(text, stringField(body, 'heard'), {
      beganInChat: body['chat'] === true, unheard: body['unheard'] === true, stopped: body['stopped'] === true, speech, ...unheardFields(body),
    })
    sendJson(res, 200, { turn, ...watched.session.answering(turn) })
  })

  post('/voice-agent/sounding', (watched, body, res) => {
    const { turn } = body
    if (typeof turn !== 'number') {
      sendJson(res, 400, { error: 'voice-agent: expected { session, turn }' })
      return
    }
    watched.session.sounds(turn)
    sendJson(res, 200, { ok: true })
  })

  post('/voice-agent/chat-only', (watched, body, res) => {
    const { on } = body
    if (typeof on !== 'boolean') {
      sendJson(res, 400, { error: 'voice-agent: expected { session, on }' })
      return
    }
    watched.session.setChatOnly(on)
    sendJson(res, 200, { ok: true })
  })

  post('/voice-agent/interrupt', (watched, body, res) => {
    const turn = body['turn']
    if (typeof turn !== 'number') {
      sendJson(res, 400, { error: 'voice-agent: expected { session, turn }' })
      return
    }
    watched.session.interrupt(turn)
    sendJson(res, 200, { ok: true })
  })

  post('/voice-agent/answer', (watched, body, res) => {
    const askId = stringField(body, 'askId')
    const { allow, answers } = body
    if (askId === undefined || (typeof allow !== 'boolean' && answers === undefined)) {
      sendJson(res, 400, { error: 'voice-agent: expected { session, askId, allow } or { session, askId, answers }' })
      return
    }
    if (!watched.session.answer(askId, typeof allow === 'boolean' ? { allow } : { answers })) {
      sendJson(res, 409, { error: 'voice-agent: that request is no longer open, or the answer does not fit it' })
      return
    }
    sendJson(res, 200, { ok: true })
  })

  post('/voice-agent/worker/send', (watched, body, res) => {
    const text = stringField(body, 'text')?.trim() ?? ''
    if (text === '') {
      sendJson(res, 400, { error: 'voice-agent: expected { session, text }' })
      return
    }
    sendJson(res, 200, { ok: true, as: watched.session.sendWorker(text) })
  })

  post('/voice-agent/worker/stop', (watched, _body, res) => {
    watched.session.stopWorker()
    sendJson(res, 200, { ok: true })
  })

  get('/voice-agent/worker/agent', (watched, query, res) => {
    const id = query.get('id') ?? ''
    const after = query.get('after') ?? '0'
    if (id === '' || !/^\d{1,15}$/.test(after)) {
      sendJson(res, 400, { error: 'voice-agent: expected ?session=&id=&after=, where after is an entry id' })
      return
    }
    const log = watched.session.helperLog(id, Number(after))
    if (log === undefined) sendJson(res, 404, { error: 'voice-agent: no such agent' })
    else sendJson(res, 200, log)
  })

  getAny('/voice-agent/stream', (query, res) => {
    const id = query.get('session')
    if (live !== undefined && id === live.id) {
      openStream(live, res)
    } else if (id !== null && live?.formerIds.has(id) === true) {
      // An event, because a page cannot read the answer of a stream that is refused.
      beginStream(res)
      res.end(frame('error', { message: MOVED, fatal: true, moved: true }))
    } else {
      refuseSession(res, id)
    }
  })

  ctx.effect(() => register({
    kind: 'exact',
    path: '/voice-agent/config',
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        sendJson(res, 405, { error: 'voice-agent: use GET or POST /voice-agent/config' })
        return
      }
      if (req.method === 'POST') {
        const body = await bodyOf(req, res)
        if (body === undefined) return
        const request = models.read(body)
        if (typeof request === 'string') {
          sendJson(res, 400, { error: `voice-agent: ${request}` })
          return
        }
        let changed: (keyof ModelSettings)[]
        try {
          changed = models.choose(request)
        } catch (error: unknown) {
          ctx.logger.warn(`voice-agent: the model choice could not be saved: ${String(error)}`)
          sendJson(res, 500, { error: 'voice-agent: the choice could not be saved, so nothing changed' })
          return
        }
        if (changed.length > 0) ctx.logger.info(`voice-agent: ${modelsText()}`)
        // The worker looks at its model whenever it is handed a task.
        const places = placesOf(changed)
        if (places.length > 0) live?.session.renewFront(places)
      }
      sendJson(res, 200, models.view(...known(req)))
    },
  }), 'voice-agent: /voice-agent/config')

  ctx.effect(() => register({
    kind: 'prefix',
    path: VAD_ROUTE,
    handler: (req, res) => serveVadFile(files, req, res),
  }), `voice-agent: ${VAD_ROUTE}`)

  const problem = missing()
  if (problem !== undefined) warn(problem)
  else ctx.logger.info(`voice-agent: ${modelsText()} in ${config.workerCwd}`)
  return () => live !== undefined
}
