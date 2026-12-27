/**
 * The background session as an interactive Claude Code in a terminal the user
 * sees and can type into. What it does is learned from the events of its mod,
 * never from the screen; `terminal-link.ts` carries them, and
 * `terminal-sender.ts` hands tasks over and stops what runs.
 *
 * ## Knowing when it is done
 *
 * Claude Code goes `idle` for some milliseconds between turns, and is `idle`
 * while only a background command runs. So work is over when it has been idle
 * for `idleMs` with no task between its receipt and its turn. What was said last
 * is then the report. While sub-agents run it stays `busy`, so their caller's
 * last word is the report, not the one before it waited. A background command
 * that still runs then keeps the worker busy, though the report is told.
 *
 * ## Several tasks at once
 *
 * Claude Code gets every task at once, whatever runs, and Claude is asked to do
 * separate ones side by side (`worker-note.ts`). So the end of one is told while
 * others go on: when Claude has it told with the tool the mod gives it, or calls it
 * done in its text by its number, and when its turn is over with nothing left running
 * and the next task begins another. What is left is told at rest. `task-record.ts`
 * keeps count of all of them.
 *
 * With the tool Claude also answers a question in the middle of its work. That is told
 * the moment the call is made ({@link TerminalWorker.onTell}), and Claude says whether
 * the task is over with it. What it repeats of it in its text is not told again.
 *
 * ## Tasks and requests
 *
 * Tasks wait in `terminal-tasks.ts` only until Claude Code can take them. When the
 * terminal ends by itself before that, a new one is started for them.
 *
 * A prompt the user types in the terminal is a task of theirs: it is logged,
 * the conversation is told of it, and what comes of it is told like any other.
 *
 * Requests are kept in `terminal-asks.ts`. One is over when its call has run,
 * when the turn it belongs to is, or when Claude Code has not been waiting for a
 * while. The last holds only for Claude's own: a helper's request does not make
 * Claude Code wait.
 *
 * ## Another model
 *
 * As with the print worker: the first task handed over while the worker is idle
 * ends the terminal and continues its session in a new one, with what the user
 * had half typed. `/model` is never typed, because it changes the user's own
 * default.
 *
 * ## The conversation from before
 *
 * Until the first turn the worker has no session of its own, and every terminal it
 * starts begins on what `last-conversation.ts` gives. When Claude Code ends there
 * without having started, the next terminal begins a new session. It may also ask
 * something before it goes on with a long conversation, and nobody may be at the
 * screen to answer. So when a task cannot go in for that, the terminal is given up,
 * and the print worker, which is asked nothing, goes on with the conversation. The
 * user who does something in the terminal is left to it.
 *
 * ## Whether the folder is trusted
 *
 * Claude Code asks that once for each folder before it starts, and only the user
 * can answer (`trust-question.ts`). The screen shows it to them, and they are told
 * at once that it is there. Tasks wait for as long as that takes. The print worker
 * does not take over meanwhile, because it is never asked and would work in the
 * folder all the same. For the same reason it is given nothing when Claude Code
 * ends at the question, which is what a no does: what waited is withdrawn, and with
 * the next task Claude Code asks again. That it has asked, started or been told no
 * goes to `folder-trust.ts`, which holds for whatever comes after this worker.
 *
 * ## Effort
 *
 * A task takes its effort along, and the mod applies it to every request made for
 * that task; see `mod/hooks/register.js`. So it changes without a restart, which
 * would end what runs in the terminal, and without `/effort`, which would change the
 * user's own default. While work runs `terminal-tasks.ts` only ever raises it.
 * What the user types in the terminal runs at the level their
 * session has.
 *
 * @module talk/terminal-worker
 */

import { randomUUID } from 'node:crypto'
import { CLAUDE_LOGIN_FAILURE } from '../host/claude-cli.ts'
import type { TerminalSize } from '../host/hosted-terminals.ts'
import type { SessionStart } from './claude-process.ts'
import type { FolderTrust } from './folder-trust.ts'
import type { EarlierConversation } from './last-conversation.ts'
import type { RunModel } from './model-choice.ts'
import { clipLine } from './prompt.ts'
import type { WorkerBrief } from './prompt.ts'
import { TerminalAsks } from './terminal-asks.ts'
import type { TaskEntry, TaskRecord } from './task-record.ts'
import type { LinkEnd, ModEvent, TerminalLink, TerminalLinkHandlers, TerminalRun } from './terminal-link.ts'
import { isSameText, screenAfter, TerminalSender } from './terminal-sender.ts'
import type { HoldReason, ScreenState, SenderTimings } from './terminal-sender.ts'
import { highestEffort, TerminalTasks } from './terminal-tasks.ts'
import type { TaskTimings } from './terminal-tasks.ts'
import { StartScreen } from './trust-question.ts'
import type { WorkerMode } from './worker-mode.ts'
import type { HelperEnd, HelperLogView, Helpers } from './worker-helpers.ts'
import { Told, withoutMarks } from './worker-note.ts'
import { ACTIVITY_CAP, activityLabel, record, text, toolDetail } from './worker-text.ts'
import { ViewPublisher } from './worker-view.ts'
import type { Ask, LogSink, VoiceWorker, WorkerCallbacks, WorkerTask, WorkerView } from './worker.ts'

/** The terminal worker's waiting times, in milliseconds. */
export interface TerminalTimings extends SenderTimings, TaskTimings {
  /** For Claude Code to start before the user is told to look at the terminal. */
  startMs: number
  /** For how long it is idle before its work counts as over. */
  idleMs: number
  /** Without a sign of life, although it was asked for one, before the terminal is given up. */
  contactMs: number
}

/** Why a terminal worker cannot go on, and what is left to do. */
export interface TerminalFailure {
  /** In words for the user. */
  reason: string
  /** It is only that Claude Code has updated itself since it was checked. */
  isNewVersion: boolean
  /** Tasks that Claude Code has not been given. */
  tasks: WorkerTask[]
  /** The session to go on with, if there is one. */
  sessionId: string | undefined
  /** Resolves when the terminal is gone and the session is free. */
  closed: Promise<void>
}

/** What {@link TerminalWorker} needs from whoever makes it. */
export interface TerminalWorkerOptions extends WorkerCallbacks {
  /** The model a terminal started now should run on. */
  model: RunModel
  /** Hears which mode it runs in; see `worker-mode.ts`. */
  mode?: Pick<WorkerMode, 'report'>
  /** The effort every task has to run at; empty when each names its own. */
  effort: () => string
  /** Start the terminal. */
  open: (run: Pick<TerminalRun, 'model' | 'session' | 'size'>, handlers: TerminalLinkHandlers) => Pick<TerminalLink, 'terminalId' | 'size' | 'write' | 'command' | 'answer' | 'close'>
  /** The CLI's working directory, as its place names folders. */
  cwd: string
  /** Least time between two updates that change only the activity. */
  activityIntervalMs: number
  timings: TerminalTimings
  /** The session's helpers; they outlive a worker that is replaced by another. */
  helpers: Helpers
  /** What became of every task; it outlives this worker too. */
  record: TaskRecord
  /** The version of Claude Code that is known to work in a terminal; no other is used. */
  version: string
  /** The session this voice session already has; undefined for none. */
  resume?: string | undefined
  /** What to go on with while there is none. */
  earlier: EarlierConversation
  /** Hears how it stands with the folder. */
  trust: Pick<FolderTrust, 'onAsked' | 'onStarted' | 'onRefused'>
  /** The terminal did not come up, so another kind of worker has to take over. This one does nothing more. */
  onFail: (failure: TerminalFailure) => void
}

/** The CLI in its terminal, from its start to its end. */
interface Run {
  link: ReturnType<TerminalWorkerOptions['open']>
  sender: TerminalSender
  /** The session it was started on. */
  session: SessionStart
  /** That is what the conversation from before gave, and no turn has begun in it. */
  isEarlier: boolean
  /** The user has done something in the terminal. */
  isTouched: boolean
  /** They have changed there how much it may do without asking. */
  hasOwnMode: boolean
  /** It has said that it started. */
  isStarted: boolean
  /** What it shows until then. */
  screen: StartScreen
  /** Whether it has asked before that if the user trusts the folder, and whether they have pressed Enter since. */
  trust: 'unasked' | 'asked' | 'answered'
  /** When the mod last said anything. */
  heardAt: number
  /** How often it was asked for a sign of life since. */
  pings: number
  /** What the user had half typed in the terminal before it. */
  draft: string
  startTimer: ReturnType<typeof setTimeout>
  pingTimer: ReturnType<typeof setInterval>
}

/** A command that runs in the background. */
interface BackgroundCommand {
  id: string
  description: string
}

/** How a main turn ended, as Claude Code names it. */
type TurnEnd = 'answer' | 'aborted' | 'refusal' | 'error'

/** Longest task text shown to the client. */
const TASK_VIEW_CAP = 200
/** Longest name of a model. */
const NAME_CAP = 60
const ENTER = '\r'
/** Shift+Tab, with which Claude Code goes on to its next mode. */
const NEXT_MODE = '\u001b[Z'
/** The tool a helper hands its report over with. */
const REPORT_TOOL = 'SubagentHandback'
/** A terminal that has not started after this many times its start time is given up. */
const START_PATIENCE = 4
/** How often per contact time the mod is asked for a sign of life. */
const PINGS = 4
/** How long a prompt may wait for its turn. One that a hook of the user's stops gets none. */
const TURN_START_MS = 10_000
/** How long Claude Code must not have been waiting before a request of its own counts as answered on the screen. */
const ANSWERED_MS = 1000
/** How long after the end of a helper's turn its report may come. */
const REPORT_MS = 1000
/** How long after Claude has called a task done it is told by itself, unless everything has come to rest by then. */
const DONE_MS = 1000
/** Terminals that may end by themselves without any work done in between before no other is started. */
const MAX_LOSSES = 3

/**
 * Background work that is counted, by the names of Claude Code: all that wakes
 * Claude when it ends, so that its end is heard of. Sub-agents are followed in
 * `worker-helpers.ts`.
 */
const BACKGROUND_TYPES: ReadonlySet<unknown> = new Set(['shell', 'monitor', 'workflow'])

/** How a helper ended, in the words of `agent.report`. */
function helperEnd(status: unknown): HelperEnd {
  return status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'stopped'
}

/** A background command as the mod names it, or nothing when it names none. */
function backgroundCommand(task: Record<string, unknown>): BackgroundCommand[] {
  const id = text(task['id'])
  return id === undefined ? [] : [{ id, description: text(task['description']) ?? 'a command' }]
}

/** Take a sign of life. */
function noteContact(run: Run): void {
  run.heardAt = Date.now()
  run.pings = 0
}

/** The background session, in a terminal. */
export class TerminalWorker implements VoiceWorker {
  private readonly options: TerminalWorkerOptions
  private readonly helpers: Helpers
  private readonly requests: TerminalAsks
  private readonly tasks: TerminalTasks
  private readonly publisher: ViewPublisher
  /** The running terminal; undefined after it has ended, until a task needs one. */
  private run: Run | undefined
  /** A new terminal has to wait: an earlier one is still ending, and both would write the same session, or it is being found out what to begin on. */
  private ending: Promise<void> | undefined
  /** The running terminal is about to make room for one on another model, and takes no task. */
  private isReplacing = false
  /** Terminals that ended by themselves since work was last finished. */
  private losses = 0
  /** The session to continue, once a prompt has made it one that can be. */
  private sessionId: string | undefined
  private size: TerminalSize | undefined

  // What Claude Code last said of itself.
  private screen: ScreenState = { status: 'unknown', agentId: undefined }
  private turnId: string | undefined
  /** Prompts were taken while the main turn ran. */
  private isQueued = false
  /** A prompt was taken and its turn has not begun; since when. */
  private promptedAt: number | undefined
  /** The prompt of the running turn, when the turn began before anything said that the prompt was taken. */
  private begun: string | undefined
  /** Background commands that run. Helpers are not among them. */
  private background: BackgroundCommand[] = []
  /** A stop has sent a command to the background that has not been named yet. */
  private hasStray = false
  private reportedModel: string | undefined

  // What has happened since the worker was last at rest.
  private taken: TaskEntry[] = []
  private report: string | undefined
  private outcome: TurnEnd | undefined
  /** Nothing went on in the background when the last turn ended, so its tasks were over with it. */
  private wasAlone = false
  /** Tasks that Claude has called done in its text, with what it said of them, until that is told. */
  private finished: { entries: TaskEntry[]; text: string }[] = []
  /** What was told last of them. */
  private lastTold: string | undefined
  /** What Claude has had told with its tool. */
  private readonly told = new Told()
  /** The tasks that go on after that. */
  private updated: TaskEntry[] = []
  /** A request of the running turn was closed on the screen without its call having run. */
  private isTurnedDown = false
  private lastSaid: string | undefined

  private task: string | undefined
  /** The effort of the work under way: what its task asked for, and once a request went out what that was sent with. */
  private effort = ''
  /** The highest effort that was asked for the work under way. The one above can still be that of a request from before it was raised. */
  private asked = ''
  private activity: string | undefined
  private since: number | undefined
  private failed = false
  private stopped = false
  private isStopping = false
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private disposed = false

  constructor(options: TerminalWorkerOptions) {
    this.options = options
    this.helpers = options.helpers
    this.sessionId = options.resume
    const onChange = (): void => { this.update() }
    this.requests = new TerminalAsks({
      cwd: options.cwd,
      onAsk: options.onAsk,
      onAskClosed: options.onAskClosed,
      answer: (id, output) => { this.run?.link.answer(id, output) },
      onChange,
    })
    this.tasks = new TerminalTasks({
      onLog: options.onLog,
      onNews: options.onNews,
      timings: options.timings,
      record: options.record,
      sender: () => this.run?.isStarted === true && !this.isReplacing ? this.run.sender : undefined,
      // Work whose turn has just ended is not over before it has been reported.
      effortInUse: () => this.isWorking() || this.outcome !== undefined || this.taken.length > 0 ? highestEffort([this.effort, this.asked]) : undefined,
      onTaken: ({ entry, effort }) => {
        this.setEffort(effort)
        this.task = entry.text
        this.onPrompt(entry)
      },
      isAsking: () => this.asks.length > 0,
      onHeld: why => this.leaveDialog(why),
      onChange,
    })
    this.publisher = new ViewPublisher(() => this.view(), options.onView, options.activityIntervalMs)
    this.start('')
  }

  get asks(): Ask[] {
    return this.requests.asks
  }

  get busy(): boolean {
    return this.tasks.count > 0 || this.isStopping || this.asks.length > 0 || this.background.length > 0 || this.isWorking()
  }

  view(): WorkerView {
    const activity = this.currentActivity()
    const { reason } = this.tasks
    const terminal = this.run?.link.terminalId
    const sessionId = this.sessionId ?? (this.run !== undefined && 'resume' in this.run.session ? this.run.session.resume : undefined)
    return {
      state: this.state(),
      cwd: this.options.cwd,
      ...(this.task === undefined ? {} : { task: clipLine(this.task, TASK_VIEW_CAP) }),
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(activity === undefined ? {} : { activity }),
      ...(this.reportedModel === undefined ? {} : { model: clipLine(this.reportedModel, NAME_CAP) }),
      ...(this.effort === '' || !this.isWorking() ? {} : { effort: clipLine(this.effort, NAME_CAP) }),
      ...(terminal === undefined ? {} : { terminal: { id: terminal } }),
      ...(reason === undefined ? {} : { held: { reason } }),
      ...this.helpers.view(),
    }
  }

  helperLog(id: string, after: number): HelperLogView | undefined {
    return this.helpers.log(id, after)
  }

  brief(): WorkerBrief {
    return {
      state: this.state(),
      task: this.task,
      activity: this.currentActivity(),
      since: this.since,
      stopped: this.stopped,
      held: this.tasks.holdText,
      tasks: this.options.record.brief(),
      asks: this.asks,
      remembers: this.options.earlier.isRemembered,
    }
  }

  send(task: WorkerTask): void {
    if (this.disposed) return
    const isFirst = !this.busy
    // While something runs it becomes the latest once Claude Code has it.
    if (!this.isWorking()) this.task = task.text
    this.take(task.text)
    this.tasks.add(task.entry ?? this.options.record.add(task), task.effort === '' && this.isWorking() ? '' : this.options.effort() || task.effort)
    if (this.run === undefined) this.start('')
    else if (isFirst && this.options.model.isStale) void this.replace(this.run)
    this.tasks.pump()
    this.update()
  }

  stop(): boolean {
    if (!this.busy) return false
    this.stopped = true
    this.tasks.withdraw()
    const { run } = this
    if (run === undefined) {
      this.update()
      return true
    }
    // Refused through their hooks, which also closes their dialogs.
    this.requests.turnDownAll()
    this.isStopping = true
    const hasRun = this.isWorking() || this.background.length > 0
    const command = this.requests.ownCommand
    void run.sender.stop(() => ({
      turnId: this.turnId,
      isQueued: this.isQueued,
      tasks: [...this.background.map(({ id }) => id), ...this.helpers.runningIds],
    })).then((isAborted) => { if (this.run === run) this.onStopped(hasRun, isAborted ? command : undefined) })
    this.update()
    return true
  }

  decide(askId: string, allow: boolean): boolean {
    return this.requests.decide(askId, allow)
  }

  answer(askId: string, answers: unknown): boolean {
    return this.requests.answer(askId, answers)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.publisher.dispose()
    this.options.earlier.cancel()
    const { run } = this
    this.forgetRun()
    this.tasks.dispose()
    await Promise.all([run?.link.close(), this.ending])
  }

  /**
   * Everything has been stopped. What a task given since then does is no part of it.
   * @param hasRun - whether anything ran.
   * @param stray - the shell command that goes on in the background all the same, until it is named.
   */
  private onStopped(hasRun: boolean, stray: string | undefined): void {
    this.isStopping = false
    // The mod drops the notices that they are over.
    this.background = []
    this.helpers.endAll('stopped', '')
    this.options.record.move(this.options.record.taken, 'stopped')
    this.forgetWork()
    if (hasRun) this.options.onLog('done', 'Stopped')
    if (stray !== undefined) {
      this.hasStray = true
      const notice = 'The work was stopped, but one shell command could not be ended, because something other than the main view is open in the terminal. It is ended after the next task.'
      this.options.onLog('error', notice, stray)
      this.options.onNews({ kind: 'notice', text: `${notice} The command is: ${clipLine(stray, ACTIVITY_CAP)}`, urgent: true })
    }
    this.tasks.pump()
    this.update()
  }

  /** Start a terminal for the session, once an earlier one is gone and it is known what to begin on. */
  private start(draft: string): void {
    if (this.run !== undefined || this.disposed) return
    if (this.ending !== undefined) {
      void this.ending.then(() => { this.start(draft) })
      return
    }
    if (this.sessionId !== undefined) this.open(draft, { resume: this.sessionId }, false)
    else if (!this.options.earlier.isDue) this.open(draft, { create: randomUUID() }, false)
    else {
      this.ending = this.options.earlier.find().then((found) => {
        this.ending = undefined
        this.open(draft, found ?? { create: randomUUID() }, found !== undefined)
      })
    }
  }

  /**
   * Open the terminal.
   * @param draft - what the user had half typed in the one before.
   * @param session - what to begin on.
   * @param isEarlier - whether the conversation from before gave that.
   */
  private open(draft: string, session: SessionStart, isEarlier: boolean): void {
    if (this.disposed) return
    const { timings } = this.options
    const handlers = {
      onTerminal: () => { if (isCurrent()) this.update() },
      onEvent: (event: ModEvent) => { if (isCurrent()) this.receive(run, event) },
      onInput: (data: string) => {
        if (!isCurrent()) return
        if (!run.sender.onInput(data)) return
        run.isTouched = true
        run.hasOwnMode ||= data.includes(NEXT_MODE)
        if (run.trust === 'asked' && data.includes(ENTER)) this.onTrustAnswer(run)
        this.tasks.hurry()
      },
      onOutput: (data: string) => { if (isCurrent() && !run.isStarted && run.trust !== 'asked' && run.screen.shows(data)) this.onTrustQuestion(run) },
      onEnd: (end: LinkEnd) => { if (isCurrent()) this.onEnd(run, end) },
    }
    const isCurrent = (): boolean => this.run === run
    const link = this.options.open({
      model: this.options.model.begin(this.sessionId !== undefined || isEarlier),
      session,
      size: this.size,
    }, handlers)
    const run: Run = {
      link,
      sender: new TerminalSender({ link, timings, screen: () => this.screen }),
      session,
      isEarlier,
      isTouched: false,
      hasOwnMode: false,
      isStarted: false,
      screen: new StartScreen(),
      trust: 'unasked',
      heardAt: Date.now(),
      pings: 0,
      draft,
      startTimer: setTimeout(() => { if (isCurrent()) this.onSlowStart(run, false) }, timings.startMs),
      pingTimer: setInterval(() => { if (isCurrent()) this.checkContact(run) }, timings.contactMs / PINGS),
    }
    run.startTimer.unref()
    run.pingTimer.unref()
    this.run = run
    this.update()
  }

  /** End an idle terminal and start another for the same session, taking what the user has half typed along. */
  private async replace(old: Run): Promise<void> {
    this.isReplacing = true
    const draft = old.isStarted ? text((await old.link.command({ op: 'read' }, this.options.timings.commandMs))?.['text']) ?? '' : ''
    if (this.run !== old) return
    this.forgetRun()
    this.ending = old.link.close().then(() => { this.ending = undefined })
    this.start(draft)
    this.update()
  }

  /**
   * Forget the terminal, and everything that holds only for it.
   * @returns the tasks that are lost with it.
   */
  private forgetRun(): TaskEntry[] {
    const { run } = this
    if (run !== undefined) {
      this.size = run.link.size ?? this.size
      clearTimeout(run.startTimer)
      clearInterval(run.pingTimer)
    }
    this.run = undefined
    this.isReplacing = false
    for (const timer of [...this.timers, this.idleTimer]) clearTimeout(timer)
    this.timers.clear()
    this.idleTimer = undefined
    this.screen = { status: 'unknown', agentId: undefined }
    this.turnId = undefined
    this.isQueued = false
    this.promptedAt = undefined
    this.begun = undefined
    this.background = []
    this.hasStray = false
    this.reportedModel = undefined
    this.effort = ''
    this.asked = ''
    this.isStopping = false
    this.requests.clear()
    this.activity = undefined
    this.lastSaid = undefined
    return this.tasks.onTerminalEnd()
  }

  /** It asks whether the user trusts the folder. That takes as long as it takes. */
  private onTrustQuestion(run: Run): void {
    run.trust = 'asked'
    run.screen.clear()
    clearTimeout(run.startTimer)
    this.options.trust.onAsked()
    this.tasks.onTrustQuestion()
    this.update()
  }

  /** The user has pressed Enter there. It starts now, or ends, or asks something else. */
  private onTrustAnswer(run: Run): void {
    run.trust = 'answered'
    this.tasks.onTrustAnswered()
    run.startTimer = setTimeout(() => { if (this.run === run) this.onSlowStart(run, false) }, this.options.timings.startMs)
    run.startTimer.unref()
    this.update()
  }

  /** It ended at that question, or right after it. */
  private onUntrusted(run: Run): void {
    const hadTasks = this.tasks.count > 0
    this.options.trust.onRefused()
    this.tasks.withdraw()
    this.forgetRun()
    this.ending = run.link.close().then(() => { this.ending = undefined })
    const notice = `Claude Code has ended at its question whether you trust the folder, so nothing is done there${hadTasks ? ', and what was waiting is withdrawn' : ''}. `
      + 'With the next task it asks again. You can choose another folder in the setup, which is in the voice settings.'
    this.options.onLog('error', notice)
    this.options.onNews({ kind: 'notice', text: notice, urgent: true })
    this.update()
  }

  /**
   * Claude Code has not said that it started. Something may be asked in the
   * terminal before it does, and whoever is answering that there is left to it.
   * @param run - the terminal.
   * @param isLast - whether to stop waiting for it.
   */
  private onSlowStart(run: Run, isLast: boolean): void {
    if (isLast && !run.isTouched) {
      this.giveUp('Claude Code did not start in the terminal.', run.link.close())
      return
    }
    if (!isLast) this.tasks.onSlowStart()
    run.startTimer = setTimeout(() => { if (this.run === run) this.onSlowStart(run, true) }, this.options.timings.startMs * (START_PATIENCE - 1))
    run.startTimer.unref()
    this.update()
  }

  /** Hand everything that is left to do to another kind of worker. */
  private giveUp(reason: string, closed: Promise<void>, isNewVersion = false): void {
    if (this.run?.isStarted !== true && this.run?.draft) this.options.onLog('error', 'This was typed in the terminal and not sent', this.run.draft)
    const tasks = this.tasks.left
    this.forgetRun()
    this.tasks.dispose()
    this.disposed = true
    this.publisher.dispose()
    this.options.onFail({ reason, isNewVersion, tasks, sessionId: this.sessionId, closed })
  }

  private onEnd(run: Run, end: LinkEnd): void {
    const why = end.exitCode === undefined ? end.detail : `Claude Code in the terminal ended (exit code ${end.exitCode}).`
    if (run.isStarted) this.lose(run, why, end.exitCode === 0)
    else if (run.trust !== 'unasked') this.onUntrusted(run)
    else if (run.isEarlier && end.exitCode !== undefined) {
      this.options.earlier.onRefused()
      this.forgetRun()
      this.ending = run.link.close().then(() => { this.ending = undefined })
      this.start(run.draft)
      this.update()
    } else this.giveUp(why, run.link.close())
  }

  /**
   * Give the terminal up when Claude Code asks something in it before it goes on with the conversation from before.
   * @param why - why a task has not gone in for a while.
   * @returns whether that is the reason.
   */
  private leaveDialog(why: HoldReason): boolean {
    const { run } = this
    if (run?.isEarlier !== true || run.isTouched || (why !== 'dialog' && why !== 'keyboard')) return false
    // A task that Claude Code takes when the dialog closes cannot be given to another.
    if (this.tasks.count > this.tasks.left.length) return false
    // Not from within the hand-over, whose tasks this takes along.
    setImmediate(() => { if (this.run === run) this.giveUp('Claude Code asks something there before it goes on with the earlier conversation.', run.link.close()) })
    return true
  }

  /**
   * Take the end of a terminal that had started.
   * @param run - the terminal.
   * @param why - what is known of it.
   * @param isPlanned - Claude Code was closed the way a person closes it.
   */
  private lose(run: Run, why: string, isPlanned: boolean): void {
    const { isStopping } = this
    const wasWorking = this.isWorking() || this.background.length > 0 || this.asks.length > 0
    const tasks = [...this.taken, ...this.forgetRun()]
    const lost = wasWorking || tasks.length > 0
    this.options.record.move([...tasks, ...this.options.record.taken], isStopping ? 'stopped' : 'failed')
    this.forgetWork()
    this.losses += 1
    this.ending = run.link.close().then(() => { this.ending = undefined })
    this.helpers.endAll(isStopping ? 'stopped' : 'failed', isStopping ? '' : 'The terminal this agent ran in has ended.')
    if (lost && !isStopping) {
      this.failed = true
      const report = `${why} The work that was running did not finish.`
      this.options.onLog('error', report)
      this.options.onLog('done', 'Failed')
      this.options.onNews({ kind: 'failed', tasks: tasks.map(({ text: words }) => words), text: report })
    } else if (isStopping) this.options.onLog('done', 'Stopped')
    else this.options.onLog(isPlanned ? 'done' : 'error', isPlanned ? 'Claude Code was closed in the terminal' : why)
    // Tasks it was not given are still to be done.
    if (this.losses >= MAX_LOSSES) this.giveUp('Claude Code in the terminal keeps ending.', this.ending)
    else if (this.tasks.count > 0) this.start('')
    this.update()
  }

  /**
   * Ask for a sign of life when there has been none for a while, and give the
   * terminal up when none comes. Time alone proves nothing: after the PC has slept,
   * the last sign is hours old in a terminal that is there and answers.
   */
  private checkContact(run: Run): void {
    const { contactMs, commandMs } = this.options.timings
    if (!run.isStarted) return
    const quiet = Date.now() - run.heardAt
    if (quiet < contactMs / PINGS) return
    if (quiet >= contactMs && run.pings >= PINGS - 1) {
      this.lose(run, 'Claude Code in the terminal stopped answering.', false)
      return
    }
    run.pings += 1
    void run.link.command({ op: 'ping' }, commandMs).then((answer) => { if (answer !== undefined) noteContact(run) })
  }

  /** A main turn runs, or is about to, or has just ended. */
  private isWorking(): boolean {
    return this.turnId !== undefined || this.screen.status === 'busy' || this.promptedAt !== undefined || this.idleTimer !== undefined
  }

  private state(): WorkerView['state'] {
    if (this.asks.length > 0) return 'asking'
    if (this.busy) return 'working'
    return this.failed ? 'failed' : 'idle'
  }

  private currentActivity(): string | undefined {
    if (this.isWorking()) return this.activity
    const command = this.background[0]
    return command === undefined ? undefined : clipLine(`In the background: ${command.description}`, ACTIVITY_CAP)
  }

  /** Tell the client, if there is something new. */
  private update(): void {
    if (this.disposed) return
    if (!this.busy) this.since = undefined
    this.publisher.update()
  }

  /** Take note of a task, whoever gave it. */
  private take(task: string): void {
    this.since ??= Date.now()
    this.failed = false
    this.stopped = false
    this.options.onLog('task', task)
  }

  /** Do something later, unless the terminal has ended by then. */
  private later(ms: number, act: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      act()
    }, ms)
    timer.unref()
    this.timers.add(timer)
  }

  /** Take the effort a task goes in at. */
  private setEffort(effort: string): void {
    // The first request that goes out for it will name the one in use.
    if (!this.isWorking()) this.effort = effort
    this.asked = this.isWorking() ? highestEffort([this.asked, effort]) : effort
  }

  /** Claude Code has taken a prompt; `entry` is the task it is, if any. */
  private onPrompt(entry: TaskEntry | undefined): void {
    if (entry !== undefined) {
      this.taken.push(entry)
      this.options.record.move([entry], 'delivered')
    }
    this.since ??= Date.now()
    if (entry !== undefined && this.begun !== undefined && isSameText(entry.sent, this.begun)) {
      this.begun = undefined
      this.onTasksBegin([entry])
    } else if (this.turnId !== undefined) this.isQueued = true
    else {
      this.promptedAt = Date.now()
      this.later(TURN_START_MS, () => {
        if (this.promptedAt === undefined || Date.now() - this.promptedAt < TURN_START_MS) return
        this.promptedAt = undefined
        this.watchIdle()
        this.update()
      })
    }
    this.watchIdle()
  }

  private receive(run: Run, event: ModEvent): void {
    noteContact(run)
    if (run.sender.onEvent(event)) this.tasks.onReceipt()
    else this.onEvent(run, event)
    this.watchIdle()
    this.update()
  }

  private onEvent(run: Run, event: ModEvent): void {
    const agentId = text(event['agentId'])
    const words = text(event['text']) ?? ''
    const before = this.screen
    this.screen = screenAfter(before, event)
    switch (event.type) {
      case 'session.start':
        this.onStarted(run, event)
        break
      case 'session.state':
        this.onState(run, before, event.t)
        break
      case 'view':
        this.tasks.pump()
        break
      case 'prompt.submit':
        this.onOwnPrompt(event, words)
        break
      case 'prompt.dropped':
        this.promptedAt = undefined
        this.options.record.move(this.taken.filter(({ sent }) => isSameText(sent, words)), 'refused')
        this.taken = this.taken.filter(({ sent }) => !isSameText(sent, words))
        this.options.onLog('error', `The task was not taken: ${text(event['drop']) ?? 'a hook stopped it'}`, words)
        break
      case 'turn.start':
        if (agentId === undefined) this.onTurnStart(run, event, words)
        else this.helpers.note(agentId, { description: undefined, type: undefined, caller: undefined, prompt: words }, false)
        break
      case 'said': {
        if (agentId === undefined) {
          this.lastSaid = words.trim()
          this.noteDone(words)
        }
        this.logOf(agentId)('text', words)
        break
      }
      case 'tell':
        this.onTell(event, words)
        break
      case 'turn.step': {
        if (agentId === undefined) this.options.record.onStep()
        const model = text(event['model'])
        // An answer the CLI wrote itself, such as an API error, names `<synthetic>`.
        if (model === undefined || model.startsWith('<')) break
        if (agentId === undefined) {
          this.reportedModel = model
          this.effort = text(event['effort']) ?? this.effort
        } else this.helpers.setModel(agentId, model)
        break
      }
      case 'turn.complete':
        if (agentId === undefined) this.onTurnEnd(event)
        else this.onHelperTurnEnd(run, agentId, event.t)
        break
      case 'agent.spawned':
        if (agentId === undefined || event['deny'] !== undefined) break
        this.helpers.note(agentId, {
          description: text(event['description']), type: text(event['subagentType']), caller: text(event['parentAgentId']), prompt: text(event['prompt']),
        }, false)
        if (text(event['model']) !== undefined) this.helpers.setModel(agentId, String(event['model']))
        break
      case 'agent.report':
        if (agentId === undefined) break
        this.requests.onTurnEnd(agentId, event.t)
        this.helpers.setOutcome(agentId, helperEnd(event['status']))
        break
      case 'tool.call':
        this.onToolCall(event, agentId)
        break
      case 'tool.done':
        this.onToolDone(event, agentId)
        break
      case 'background':
        if (!run.hasOwnMode) this.options.mode?.report(event['mode'])
        this.onBackground(run, (Array.isArray(event['tasks']) ? event['tasks'] : []).map(record)
          .filter(task => BACKGROUND_TYPES.has(task['type']) && task['status'] === 'running').flatMap(backgroundCommand))
        break
      case 'notice-dropped':
        this.background = this.background.filter(({ id }) => id !== event['task'])
        break
      case 'ask':
        if (!run.hasOwnMode) this.options.mode?.report(record(event['request'])['permission_mode'])
        if (this.isStopping) this.requests.turnDown(String(event['askId']))
        else this.requests.open(String(event['askId']), record(event['request']), event.t)
        break
      case 'ask-killed':
        this.requests.drop(String(event['askId']))
        break
      case 'session.end':
        // `/clear` goes on with a new session, whose id comes with its first turn.
        if (event['reason'] !== 'clear') break
        this.sessionId = undefined
        run.isEarlier = false
        this.options.earlier.onCleared()
        break
      case 'listen-ended':
        this.lose(run, 'The line to the terminal broke.', false)
        break
      default:
        // Answers to what the sender asked, and what a later version of the mod may add.
        break
    }
  }

  /** Where the steps of a helper, or of Claude itself, are logged. */
  private logOf(agentId: string | undefined): LogSink {
    return agentId === undefined ? this.options.onLog : (kind, words, detail) => { this.helpers.add(agentId, kind, words, detail) }
  }

  private onStarted(run: Run, event: ModEvent): void {
    this.options.trust.onStarted(run.trust !== 'unasked')
    const version = text(event['version']) ?? 'of an unknown version'
    if (version !== this.options.version) {
      this.giveUp(`Claude Code is ${version} now.`, run.link.close(), true)
      return
    }
    run.isStarted = true
    run.screen.clear()
    clearTimeout(run.startTimer)
    this.tasks.onTrustAnswered()
    const model = text(event['model'])
    this.options.model.report(model, this.sessionId === undefined && !run.isEarlier)
    this.reportedModel = model
    if (run.isEarlier) this.options.earlier.onStarted()
    if (run.draft !== '') void run.link.command({ op: 'put', text: run.draft }, this.options.timings.commandMs)
    this.tasks.pump()
  }

  private onState(run: Run, before: ScreenState, at: number): void {
    const { status } = this.screen
    if (before.status === 'waiting' && status !== 'waiting') {
      void run.sender.settle()
      this.later(ANSWERED_MS, () => { if (this.screen.status !== 'waiting' && this.requests.closeOf(undefined, at)) this.isTurnedDown = true })
    }
    if (status === 'waiting') this.later(this.options.timings.heldNewsMs, () => { this.tellDialog() })
    this.tasks.pump()
  }

  /** Tell the user that the terminal waits for them in the middle of the work, when no request says so. */
  private tellDialog(): void {
    if (this.screen.status !== 'waiting' || this.asks.length > 0 || this.turnId === undefined || this.tasks.count > 0) return
    this.options.onNews({ kind: 'notice', text: 'The work is waiting for something in the terminal. Please look at the terminal.', urgent: true })
  }

  /** Take a prompt that this worker is not waiting for: the user's own, or one that woke Claude. */
  private onOwnPrompt(event: ModEvent, words: string): void {
    if (event['origin'] !== 'composer') {
      this.onPrompt(undefined)
      return
    }
    if (this.tasks.wasStopped(words)) {
      this.onPrompt(undefined)
      return
    }
    const ours = this.tasks.claim(words)
    if (ours === undefined) {
      this.take(words)
      this.options.onTyped(words)
    }
    const entry = ours?.entry ?? this.options.record.typed(words)
    // What the user types is done at the level of their session, which the first request will name.
    this.setEffort(ours?.effort ?? '')
    this.task = entry.text
    this.onPrompt(entry)
  }

  private onTurnStart(run: Run, event: ModEvent, words: string): void {
    this.turnId = text(event['turnId'])
    this.begun = this.promptedAt === undefined ? words : undefined
    this.promptedAt = undefined
    this.sessionId = text(event['session']) ?? this.sessionId
    run.isEarlier = false
    if (this.sessionId !== undefined) this.options.earlier.onTurn(this.sessionId)
    this.since ??= Date.now()
    this.activity = undefined
    this.lastSaid = undefined
    this.isTurnedDown = false
    // The user ran a shell command with `!`; Claude is shown its output and answers it.
    if (words.startsWith('<bash-')) this.taken.push(this.options.record.typed('a shell command the user typed in the terminal'))
    const next = this.taken.filter(({ state }) => state === 'delivered')
    const named = next.filter(({ sent }) => words.includes(sent))
    this.onTasksBegin(named.length > 0 ? named : next)
    if (this.turnId !== undefined && this.tasks.isWithdrawn(words)) void run.link.command({ op: 'abort', turnId: this.turnId }, this.options.timings.commandMs)
  }

  /**
   * A turn has begun with these tasks. When the turn before it was over with all
   * that it had started, what came of that is told now: its report is not kept
   * beyond the end of this one.
   */
  private onTasksBegin(entries: readonly TaskEntry[]): void {
    if (entries.length === 0) return
    if (this.outcome !== undefined && this.wasAlone && (this.taken.length > entries.length || this.told.hasWords)) {
      this.taken = this.taken.filter(entry => !entries.includes(entry))
      this.finish(false)
      this.taken = [...entries]
      this.failed = false
      this.stopped = false
    }
    this.options.record.move(entries, 'working')
  }

  /** Take what Claude says as the report on the tasks it calls done in it. */
  private noteDone(words: string): void {
    const known = this.finished.flatMap(done => done.entries)
    const entries = this.options.record.doneIn(words).filter(entry => !known.includes(entry))
    if (entries.length === 0) return
    this.finished.push({ entries, text: words.trim() })
    this.later(DONE_MS, () => {
      this.tellDone()
      this.update()
    })
  }

  /** Tell of the tasks Claude has called done in its text, while others go on. */
  private tellDone(): void {
    for (const { entries, text: words } of this.finished.splice(0)) {
      this.close(entries)
      this.lastTold = words
      this.options.onNews({ kind: 'finished', tasks: entries.map(entry => entry.text), text: this.told.rest(words, true) })
    }
  }

  /** Take tasks as done. */
  private close(entries: readonly TaskEntry[]): void {
    this.taken = this.taken.filter(entry => !entries.includes(entry))
    this.options.record.move(entries, 'done')
  }

  /**
   * Tell the user at once what Claude has given its tool for that, whatever else goes on.
   * @param event - `task` is the number Claude named, null for none; `isDone`, whether the task is over with it.
   * @param given - what to tell.
   */
  private onTell(event: ModEvent, given: string): void {
    const { record: known } = this.options
    const words = withoutMarks(given).trim()
    const number = typeof event['task'] === 'number' ? event['task'] : undefined
    const entry = number === undefined ? undefined : known.find(number)
    const isDone = event['isDone'] === true
    this.options.onLog('text', words)
    this.told.add(words, number, isDone)
    // What Claude wrote before the call comes before it, unless it is the same, or only the mark of this task.
    this.finished = this.finished.filter(({ entries, text: written }) => {
      const isMark = withoutMarks(written).trim() === ''
      if (this.told.rest(written, true) !== '' || (isMark && entries.some(other => other !== entry))) return true
      this.close(entries)
      return false
    })
    this.tellDone()
    if (entry !== undefined && isDone) {
      this.close([entry])
      this.options.onNews({ kind: 'finished', tasks: [entry.text], text: words })
      return
    }
    if (entry !== undefined) {
      known.move([entry], 'working')
      this.updated.push(entry)
    }
    this.options.onNews({ kind: 'notice', text: words })
  }

  private onTurnEnd(event: ModEvent): void {
    this.turnId = undefined
    this.begun = undefined
    this.isQueued = false
    this.activity = undefined
    const answer = text(event['answer']) ?? ''
    const reason = event['reason']
    const end: TurnEnd = reason === 'aborted' || reason === 'refusal' || reason === 'error' ? reason : 'answer'
    const isTurnedDown = this.isTurnedDown || this.requests.hadOwn(event.t)
    // Escape on a permission dialog ends the turn like this.
    this.outcome = end === 'answer' && answer === '' && isTurnedDown ? 'aborted' : end
    this.report = answer
    this.wasAlone = this.helpers.runningIds.length === 0 && this.background.length === 0
    if (this.outcome === 'answer' && answer.trim() !== this.lastSaid) this.noteDone(answer)
    this.requests.onTurnEnd(undefined, event.t)
    if (answer.trim() !== this.lastSaid) this.options.onLog(end === 'answer' ? 'text' : 'error', answer)
  }

  /** A helper's turn is over. Its report follows, unless it was woken for something that needs none. */
  private onHelperTurnEnd(run: Run, id: string, at: number): void {
    this.requests.onTurnEnd(id, at)
    this.later(REPORT_MS, () => {
      void run.link.command({ op: 'agents' }, this.options.timings.commandMs).then((answer) => {
        if (this.run !== run || !Array.isArray(answer?.['agents'])) return
        const agent = answer['agents'].map(record).find(candidate => candidate['id'] === id)
        if (agent !== undefined && agent['status'] !== 'running' && agent['status'] !== 'waiting') this.helpers.setOutcome(id, agent['status'] === 'killed' ? 'stopped' : agent['status'] === 'failed' ? 'failed' : 'done')
        this.update()
      })
    })
  }

  /**
   * Take the list of what runs in the background, which comes at the end of a turn.
   * @param run - the terminal.
   * @param listed - what runs.
   */
  private onBackground(run: Run, listed: BackgroundCommand[]): void {
    const known = new Set(this.background.map(({ id }) => id))
    this.background = listed
    if (!this.hasStray) return
    this.hasStray = false
    // Every other command was named by the end of its call.
    for (const { id } of listed) if (!known.has(id)) void run.link.command({ op: 'stop-task', task: id }, this.options.timings.commandMs)
    this.background = listed.filter(({ id }) => known.has(id))
  }

  private onToolCall(event: ModEvent, agentId: string | undefined): void {
    const tool = text(event['tool']) ?? 'a tool'
    const input = record(event['input'])
    const id = text(event['id'])
    if (id !== undefined) this.requests.onCall(id, agentId, tool, input)
    this.activity = activityLabel(tool, input)
    const log = this.logOf(agentId)
    if (agentId !== undefined && tool === REPORT_TOOL) {
      log('text', text(input['message']) ?? '')
      return
    }
    const detail = toolDetail(tool, input)
    log('tool', this.activity, this.activity.endsWith(detail) ? '' : detail)
  }

  private onToolDone(event: ModEvent, agentId: string | undefined): void {
    const id = text(event['id'])
    if (id !== undefined) this.requests.onCallDone(id)
    // Only the end of a turn lists what runs in the background, and one that is stopped has none.
    this.background.push(...backgroundCommand(record(event['background'])))
    const isError = event['isError'] === true
    if (agentId === undefined && !isError) this.isTurnedDown = false
    if (event['tool'] === REPORT_TOOL && agentId !== undefined && !isError) return
    this.logOf(agentId)(isError ? 'error' : 'output', text(event['text']) ?? '')
  }

  /** Count the time without work, or stop counting it. */
  private watchIdle(): void {
    const isIdle = !this.isStopping && this.screen.status === 'idle' && this.turnId === undefined && this.promptedAt === undefined
    if (!isIdle) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
      return
    }
    if (this.idleTimer !== undefined || (this.outcome === undefined && this.taken.length === 0)) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      this.helpers.endAll(this.outcome === 'aborted' ? 'stopped' : 'done', '')
      this.finish(true)
      this.update()
    }, this.options.timings.idleMs)
    this.idleTimer.unref()
  }

  /** Forget what has happened since the last rest. */
  private forgetWork(): void {
    this.taken = []
    this.finished = []
    this.lastTold = undefined
    this.told.forgetWords()
    this.updated = []
    this.report = undefined
    this.outcome = undefined
    this.activity = undefined
  }

  /**
   * Log that work is over, and tell what came of it.
   * @param isAtRest - whether that is all there was; otherwise it is the tasks that were taken, and others follow.
   */
  private finish(isAtRest: boolean): void {
    const { report = '', outcome = 'answer', background } = this
    const { record: known } = this.options
    const last = report.trim()
    // What Claude said last is told with everything that is left. Before it comes what it said of others.
    const entries = [...new Set([...this.taken, ...this.finished.filter(({ text: words }) => words === last).flatMap(done => done.entries)])]
    this.finished = this.finished.filter(({ text: words }) => words !== last)
    this.tellDone()
    const left = entries.filter(({ state }) => state !== 'done')
    // Those that nothing was told of yet.
    const untold = left.filter(entry => !this.updated.includes(entry))
    const rest = this.told.rest(report, untold.length > 0)
    const isRepeated = rest === '' && withoutMarks(last) !== ''
    const isTold = last === this.lastTold || isRepeated
    const isNothingNew = isTold || (rest === '' && (this.told.hasWords || last !== ''))
    this.forgetWork()
    this.losses = 0
    // The time counts anew for a task that has yet to begin.
    if (!isAtRest || this.tasks.count > 0) this.since = Date.now()
    // A command that still runs in the background may be the rest of any task that Claude has not called done.
    const over = background.length > 0 && outcome === 'answer' ? known.doneIn(report) : isAtRest && background.length === 0 ? known.taken : left
    known.move(over, outcome === 'answer' ? 'done' : outcome === 'aborted' ? 'stopped' : 'failed')
    if (outcome === 'aborted') {
      this.stopped = true
      this.options.onLog('done', 'Stopped')
      return
    }
    this.failed = outcome !== 'answer'
    if (this.failed && CLAUDE_LOGIN_FAILURE.test(report.slice(0, 200))) this.options.onLoginFailure()
    this.options.onLog('done', this.failed ? 'Failed' : background.length > 0 || !isAtRest ? 'Finished this part, more is running' : 'Finished')
    const due = isRepeated ? untold : left
    if (isNothingNew && due.length === 0) return
    this.options.onNews({ kind: this.failed ? 'failed' : 'finished', tasks: due.map(({ text: words }) => words), text: isTold ? '' : rest })
  }
}
