/**
 * The background session as `claude -p`, with nothing on screen but the log. It
 * is what the voice agent uses when the terminal is switched off or does not
 * work; see `worker-switch.ts`. Started on the first task and kept warm; tasks
 * sent while it is busy are written to stdin at once, and Claude Code shows them to
 * Claude at its next step.
 *
 * ## Knowing when it is done
 *
 * One `result` does not mean one task: Claude Code folds tasks that arrive
 * during a turn into that turn, and wakes up by itself when background work
 * ends. So the worker counts what is outstanding instead of counting results:
 *
 * - every task carries a uuid, is `started` when the CLI echoes it back or
 *   reports `command_lifecycle: started`, and is done when the CLI reports it
 *   completed or cancelled, or when the turn it was started in ends;
 * - a turn runs from its `init` line to its `result` line;
 * - `background_tasks_changed` lists background commands and helpers.
 *
 * Only when all three are empty, and nothing is asked, is the worker idle.
 *
 * ## What is told before that
 *
 * There is no mod here, and so no tool with which Claude could have something told.
 * What it calls done by its number in the middle of a turn is told as soon as
 * something follows it, because only then is it known not to be the end of the turn,
 * which comes with the `result` line. `worker-note.ts` says how much of a text
 * arrives at all.
 *
 * ## Requests
 *
 * `can_use_tool` requests become asks. An `AskUserQuestion` with several
 * questions becomes one ask per question, answered to the CLI together.
 *
 * ## Another model
 *
 * A process keeps the model it was started with. When the user has chosen
 * another, the first task handed over while the worker is idle ends that
 * process and continues its session in a new one. A task handed over while it is
 * busy belongs to the running work and goes to the process that is doing it. The
 * new process waits for the old one to be gone, because both write the same
 * session, and the tasks wait with it.
 *
 * ## The conversation from before
 *
 * Until the first turn the worker has no session of its own. The first task then
 * waits until `last-conversation.ts` has said what to start the process on. When
 * the CLI cannot open that, it says so in a `result` line and ends without an
 * `init` line. Its tasks go to a new process with a new session. So they do, in
 * another mode and with the session as it was, when it ends because it does not know the mode; see `worker-mode.ts`.
 *
 * What the client is told is the model the running process names in its `init`
 * lines, never the setting: a setting can be an alias, and only the CLI knows
 * which version that stands for.
 *
 * ## Effort
 *
 * It is an argument of the process too. So a task handed over while work runs goes
 * in at once and runs at the effort of that work, also when it names another. At
 * rest a process with its effort takes the session over, as above, and one that
 * names none runs at the CLI's default.
 *
 * ## Helpers
 *
 * The client is also told which helpers (sub-agents) are running. Each is one
 * task of the CLI, with one id, so it is counted once wherever it is named, and
 * so is a helper that another helper started:
 *
 * - in the background, it runs for as long as `background_tasks_changed` lists
 *   it. That line is the whole list each time; shell commands are in it too, and
 *   `task_type` tells them apart;
 * - in the foreground, it runs from its `task_started` to its
 *   `task_notification`. It blocks what called it, so it is over at the latest
 *   when that turn or that helper is, should the second line be missing.
 *
 * Which model a helper runs on is read from its own messages. How it ended is
 * the `status` of its `task_notification`, in the background too, where that
 * line comes just before the list without it. The helpers that are over stay
 * known for the client; see `worker-helpers.ts`.
 *
 * ## The log
 *
 * What the user can read along is reported through `onLog` as it happens; see
 * `worker-log.ts`. Left out are thinking, echoed tasks, and hook and rate-limit
 * lines. The steps of a helper (a message with `parent_tool_use_id`) go to the
 * log of that helper instead, which {@link PrintWorker.helperLog} reads: they are no
 * part of this log, of the report that becomes news, or of what Claude is taken
 * to have said last. The call that started the helper is in this log.
 *
 * A helper hands its report over by calling a tool. The report is logged as the
 * helper's words, and the receipt it gets for it is not.
 *
 * @module talk/print-worker
 */

import { randomUUID } from 'node:crypto'
import type { ClaudeExit, ClaudeMessage, SessionStart } from './claude-process.ts'
import type { EarlierConversation } from './last-conversation.ts'
import type { RunModel } from './model-choice.ts'
import { clipLine } from './prompt.ts'
import type { TaskState, WorkerBrief } from './prompt.ts'
import type { TaskEntry, TaskRecord } from './task-record.ts'
import { AskBook } from './worker-asks.ts'
import type { AskDecision, AskRequest } from './worker-asks.ts'
import type { HelperEnd, HelperLogView, Helpers } from './worker-helpers.ts'
import { ACTIVITY_CAP, activityLabel, record, resultOutput, text, toolDetail } from './worker-text.ts'
import type { WorkerMode } from './worker-mode.ts'
import { Told, withoutMarks } from './worker-note.ts'
import { STARTING_TEXT, ViewPublisher } from './worker-view.ts'
import type { Ask, LogSink, VoiceWorker, WorkerCallbacks, WorkerTask, WorkerView } from './worker.ts'

/** The process surface the worker drives. */
export interface WorkerProcess {
  /** Write one protocol message; false when the process is gone. */
  send(message: ClaudeMessage): boolean
  /** Write last messages, then end the process. */
  close(farewell?: readonly ClaudeMessage[]): Promise<void>
}

/** What {@link PrintWorker} needs from whoever makes it. */
export interface PrintWorkerOptions extends WorkerCallbacks {
  /** The model a process started now should run on. */
  model: RunModel
  /** Hears which mode it runs in, and whether it knows the one that {@link PrintWorkerOptions.start} starts it in; see `worker-mode.ts`. */
  mode?: Pick<WorkerMode, 'report' | 'isRefused'>
  /** The effort every task has to run at; empty when each names its own. */
  effort: () => string
  /** Start the CLI on `model` at `effort`, each its default when empty, and on `session`, a new one when undefined. */
  start: (model: string, effort: string, session: SessionStart | undefined, onMessage: (message: ClaudeMessage) => void, onExit: (exit: ClaudeExit) => void) => WorkerProcess
  /** The CLI's working directory, as its place names folders. */
  cwd: string
  /** Least time between two updates that change only the activity. */
  activityIntervalMs: number
  /** The session's helpers; they outlive a worker that is replaced by another. */
  helpers: Helpers
  /** What became of every task; it outlives this worker too. */
  record: TaskRecord
  /** The session this voice session already has; undefined for none. */
  resume?: string | undefined
  /** What to go on with while there is none. */
  earlier: EarlierConversation
}

/** Longest task text shown to the client. */
const TASK_VIEW_CAP = 200
/** Longest name of a model. */
const NAME_CAP = 60
/** The tool a helper hands its report over with. */
const REPORT_TOOL = 'SubagentHandback'

/**
 * How a helper ended, in the words of its `task_notification`.
 * @param status - the line's `status`.
 * @returns the end, or undefined for a word this module does not know.
 */
function helperEnd(status: unknown): HelperEnd | undefined {
  switch (status) {
    case 'completed': return 'done'
    case 'failed': return 'failed'
    case 'stopped': case 'killed': return 'stopped'
    default: return undefined
  }
}

/** A task as the CLI takes it. */
function taskMessage(uuid: string, task: string): ClaudeMessage {
  return { type: 'user', uuid, message: { role: 'user', content: task } }
}

/** What a `result` line without a report says went wrong. */
function resultErrors(message: ClaudeMessage): string {
  return Array.isArray(message['errors']) ? message['errors'].filter(error => typeof error === 'string').join('\n') : ''
}

/** The content blocks of an assistant or user message; none when its content is plain text. */
function blocksOf(message: ClaudeMessage): Record<string, unknown>[] {
  const content = record(message['message'])['content']
  return Array.isArray(content) ? content.map(record) : []
}

/** The background session, as a `claude -p` process. */
export class PrintWorker implements VoiceWorker {
  private readonly options: PrintWorkerOptions
  private process: WorkerProcess | undefined
  private sessionId: string | undefined
  /** What a process started now begins on while `sessionId` is undefined; undefined for a new session. */
  private found: SessionStart | undefined
  /** The next process cannot be started yet, because the one before is still ending or `found` is being found; tasks wait in `held`. */
  private preparing: Promise<void> | undefined
  private held: { uuid: string; entry: TaskEntry }[] = []
  /** The effort of the process, running or about to be started. */
  private effort = ''
  /** True once the running process has reported its session; one that dies before that could not open it. */
  private sawInit = false
  /** Tasks sent and not known to be over, by uuid. */
  private readonly outstanding = new Map<string, { entry: TaskEntry; started: boolean; isStopped: boolean }>()
  /** Tasks the running turn has taken on. */
  private turnTasks: TaskEntry[] = []
  private turnRunning = false
  private background: { id: string; description: string }[] = []
  /** The helpers, running and over, by task id. */
  private readonly helpers: Helpers
  /** The calls helpers handed their reports over with, until each has got its receipt. */
  private readonly reportCalls = new Set<string>()
  /** The model the running process last named. */
  private reportedModel: string | undefined
  private readonly book: AskBook
  private failed = false
  private stopped = false
  /** The interrupt whose turn has not ended yet; that turn's end is not news. */
  private stopRequest: string | undefined
  private task: string | undefined
  private activity: string | undefined
  /** What the running turn logged last as Claude's own words; its `result` line repeats them. */
  private lastSaid: string | undefined
  /** The same when it calls a task done, until something follows it. */
  private marked: string | undefined
  /** What was told of the running turn. */
  private readonly told = new Told()
  private since: number | undefined
  private readonly publisher: ViewPublisher
  private disposed = false

  constructor(options: PrintWorkerOptions) {
    this.options = options
    this.helpers = options.helpers
    this.sessionId = options.resume
    this.book = new AskBook({
      cwd: options.cwd,
      onAsk: options.onAsk,
      onAskClosed: options.onAskClosed,
      respond: (request, decision) => { this.respond(request, decision) },
      onChange: () => { this.publish() },
    })
    this.publisher = new ViewPublisher(() => this.view(), options.onView, options.activityIntervalMs)
  }

  get asks(): Ask[] {
    return this.book.asks
  }

  get busy(): boolean {
    return this.outstanding.size > 0 || this.turnRunning || this.background.length > 0 || this.asks.length > 0
  }

  view(): WorkerView {
    const activity = this.currentActivity()
    return {
      state: this.state(),
      cwd: this.options.cwd,
      ...(this.task === undefined ? {} : { task: clipLine(this.task, TASK_VIEW_CAP) }),
      ...(this.sessionId === undefined ? {} : { sessionId: this.sessionId }),
      ...(activity === undefined ? {} : { activity }),
      ...(this.reportedModel === undefined ? {} : { model: clipLine(this.reportedModel, NAME_CAP) }),
      ...(this.effort === '' || !this.busy ? {} : { effort: this.effort }),
      ...(this.held.length === 0 ? {} : { held: { reason: STARTING_TEXT } }),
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
      held: this.held.length === 0 ? undefined : STARTING_TEXT,
      tasks: this.options.record.brief(),
      asks: this.asks,
      remembers: this.options.earlier.isRemembered,
    }
  }

  send(task: WorkerTask): void {
    if (this.disposed) return
    this.failed = false
    this.stopped = false
    this.options.onLog('task', task.text)
    this.give(task.entry ?? this.options.record.add(task), this.options.effort() || task.effort)
    this.publish()
  }

  /** Give a task to the process, which is replaced first when it is idle and does not fit any more. */
  private give(entry: TaskEntry, effort: string): void {
    if (!this.busy) {
      const isStale = effort !== this.effort || this.options.model.isStale
      this.effort = effort
      if (this.process !== undefined && isStale) this.replace(this.process)
      this.since = Date.now()
    }
    const uuid = randomUUID()
    this.outstanding.set(uuid, { entry, started: false, isStopped: false })
    this.task = entry.text
    if (this.process === undefined && this.preparing === undefined && this.isEarlierDue) this.prepare(Promise.resolve())
    if (this.preparing === undefined) this.deliver(uuid, entry)
    else this.held.push({ uuid, entry })
  }

  private deliver(uuid: string, entry: TaskEntry): void {
    this.options.record.move([entry], 'delivered')
    this.running().send(taskMessage(uuid, entry.sent))
  }

  /** Take back a task the process has not begun. */
  private withdraw(entry: TaskEntry): void {
    this.options.record.move([entry], 'withdrawn')
    this.options.onLog('done', 'Withdrawn', entry.text)
  }

  stop(): boolean {
    if (!this.busy) return false
    this.stopped = true
    if (this.process === undefined) {
      // Its tasks are still held here, so nothing has to be asked of a process.
      this.held = []
      for (const { entry } of this.outstanding.values()) this.withdraw(entry)
      this.outstanding.clear()
      this.publish()
      return true
    }
    for (const task of this.outstanding.values()) task.isStopped = true
    for (const message of this.stopMessages()) this.process.send(message)
    this.publish()
    return true
  }

  decide(askId: string, allow: boolean): boolean {
    return this.book.decide(askId, allow)
  }

  answer(askId: string, answers: unknown): boolean {
    return this.book.answer(askId, answers)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.publisher.dispose()
    this.options.earlier.cancel()
    const process = this.process
    this.process = undefined
    await Promise.all([process?.close(this.busy ? this.stopMessages() : []), this.preparing])
  }

  /** End an idle process, then hand the held tasks to a new one. */
  private replace(old: WorkerProcess): void {
    this.process = undefined
    this.forgetProcess('stopped', '')
    this.prepare(old.close())
  }

  /** Whether the next process has to begin on what the conversation from before gives. */
  private get isEarlierDue(): boolean {
    return this.sessionId === undefined && this.options.earlier.isDue
  }

  /** Hold the tasks until the process before is gone and it is known what the next one begins on, then give it them. */
  private prepare(gone: Promise<void>): void {
    const ready = async (): Promise<void> => {
      await gone
      this.found = this.isEarlierDue && !this.disposed ? await this.options.earlier.find() : undefined
      this.preparing = undefined
      if (this.disposed) return
      for (const { uuid, entry } of this.held.splice(0)) this.deliver(uuid, entry)
      this.publish()
    }
    this.preparing = ready()
  }

  /** The process, started when there is none. */
  private running(): WorkerProcess {
    this.process ??= this.start()
    return this.process
  }

  private start(): WorkerProcess {
    this.sawInit = false
    const session = this.sessionId === undefined ? this.found : { resume: this.sessionId }
    // Messages and the exit of a process that was replaced are not this one's.
    const process: WorkerProcess = this.options.start(
      this.options.model.begin(session !== undefined),
      this.effort,
      session,
      (message) => { if (this.process === process) this.receive(message) },
      (exit) => { if (this.process === process) this.onExit(exit) },
    )
    return process
  }

  private stopMessages(): ClaudeMessage[] {
    const messages: ClaudeMessage[] = []
    const control = (request: Record<string, unknown>): string => {
      const id = randomUUID()
      messages.push({ type: 'control_request', request_id: id, request })
      return id
    }
    for (const [uuid, task] of this.outstanding) {
      if (!task.started) control({ subtype: 'cancel_async_message', message_uuid: uuid })
    }
    if (this.turnRunning || this.outstanding.size > 0) this.stopRequest = control({ subtype: 'interrupt' })
    for (const task of this.background) control({ subtype: 'stop_task', task_id: task.id })
    return messages
  }

  private state(): WorkerView['state'] {
    if (this.asks.length > 0) return 'asking'
    if (this.busy) return 'working'
    return this.failed ? 'failed' : 'idle'
  }

  private currentActivity(): string | undefined {
    if (this.turnRunning) return this.activity
    const waiting = this.background[0]
    return waiting === undefined ? undefined : clipLine(`In the background: ${waiting.description}`, ACTIVITY_CAP)
  }

  /** Tell the client, if there is something new. */
  private publish(): void {
    if (this.disposed) return
    if (!this.busy) {
      this.since = undefined
      // Work in the background is over as well now, and with it the tasks that began it.
      this.options.record.move(this.options.record.taken, this.stopped ? 'stopped' : 'done')
    }
    this.publisher.update()
  }

  private receive(message: ClaudeMessage): void {
    switch (message['type']) {
      case 'system':
        this.onSystem(message)
        break
      case 'command_lifecycle':
        this.onLifecycle(text(message['command_uuid']), message['state'])
        break
      case 'user':
        if (message['isReplay'] === true) this.onLifecycle(text(message['uuid']), 'started')
        else this.onToolResults(message)
        break
      case 'assistant':
        this.onAssistant(message)
        break
      case 'control_request':
        this.onRequest(message)
        break
      case 'control_cancel_request':
        this.book.close(text(message['request_id']) ?? '')
        break
      case 'control_response':
        this.onControlResponse(record(message['response']))
        break
      case 'result':
        this.onResult(message)
        break
      default:
        // The protocol has other lines (rate limits, hooks); none changes the state.
        break
    }
    this.publish()
  }

  private onSystem(message: ClaudeMessage): void {
    switch (message['subtype']) {
      case 'init':
        this.options.model.report(text(message['model']), this.sessionId === undefined && this.found === undefined)
        this.reportedModel = text(message['model']) ?? this.reportedModel
        this.options.mode?.report(message['permissionMode'])
        this.sessionId = text(message['session_id']) ?? this.sessionId
        if (!this.sawInit) this.options.earlier.onStarted()
        this.sawInit = true
        this.found = undefined
        if (this.sessionId !== undefined) this.options.earlier.onTurn(this.sessionId)
        this.turnRunning = true
        this.activity = undefined
        this.since ??= Date.now()
        break
      case 'background_tasks_changed': {
        const tasks = (Array.isArray(message['tasks']) ? message['tasks'] : []).map(record)
        this.background = tasks.flatMap((task) => {
          const id = text(task['task_id'])
          return id === undefined ? [] : [{ id, description: text(task['description']) ?? 'a task' }]
        })
        for (const task of tasks) this.noteHelper(task, true)
        this.dropEndedHelpers(this.stopped ? 'stopped' : 'done')
        break
      }
      case 'task_started':
        this.noteHelper(message, false)
        this.dropEndedHelpers('done')
        break
      case 'task_notification': {
        const id = text(message['task_id'])
        const end = helperEnd(message['status'])
        if (id !== undefined && end !== undefined) this.helpers.setOutcome(id, end)
        break
      }
      default:
        // Progress of tasks and hooks, and what else the CLI tells about itself.
        break
    }
  }

  /**
   * Take a helper from a line that names it.
   * @param task - a `task_started` line or an entry of the background list.
   * @param listed - whether it is an entry of that list.
   */
  private noteHelper(task: Record<string, unknown>, listed: boolean): void {
    const id = text(task['task_id'])
    if (id === undefined || task['task_type'] !== 'local_agent') return
    if (task['ambient'] === true) {
      // The CLI's own housekeeping, which it asks its hosts not to show as activity.
      this.helpers.forget(id)
      return
    }
    this.helpers.note(id, {
      description: text(task['description']),
      type: text(task['subagent_type']),
      caller: text(task['parent_task_id']),
      prompt: text(task['prompt']),
    }, listed)
  }

  /**
   * End the helpers that are over by the rules in the module header, whether or not a line said so.
   * @param otherwise - how one ended when nothing says how.
   */
  private dropEndedHelpers(otherwise: HelperEnd): void {
    this.helpers.dropEnded(id => this.background.some(task => task.id === id), this.turnRunning, otherwise)
  }

  /**
   * Forget what holds only for the process that said it, because that process is gone or going.
   * @param end - how the helpers it still ran ended.
   * @param reason - why, for their logs; '' for no entry of its own.
   */
  private forgetProcess(end: HelperEnd, reason: string): void {
    this.background = []
    this.helpers.endAll(end, reason)
    this.reportCalls.clear()
    this.reportedModel = undefined
  }

  private onLifecycle(uuid: string | undefined, state: unknown): void {
    const task = uuid === undefined ? undefined : this.outstanding.get(uuid)
    if (uuid === undefined || task === undefined) return
    if (state === 'started') {
      if (!task.started) this.turnTasks.push(task.entry)
      task.started = true
      this.options.record.move([task.entry], 'working')
    } else if (state === 'completed' || state === 'cancelled') {
      this.outstanding.delete(uuid)
      // A task already started ends with its turn's own entry.
      if (state === 'cancelled' && !task.started) this.withdraw(task.entry)
    }
  }

  /**
   * The log a message belongs in.
   * @param message - an assistant or user message.
   * @returns the helper that sent it, undefined when Claude itself did; and what takes its entries.
   */
  private senderOf(message: ClaudeMessage): { helper: string | undefined; log: LogSink } {
    if (message['parent_tool_use_id'] == null) return { helper: undefined, log: this.options.onLog }
    const helper = text(message['agent_id']) ?? ''
    return { helper, log: (kind, words, detail) => { if (helper !== '') this.helpers.add(helper, kind, words, detail) } }
  }

  private onAssistant(message: ClaudeMessage): void {
    if (message['error'] === 'authentication_failed') this.options.onLoginFailure()
    const { helper, log } = this.senderOf(message)
    const model = text(record(message['message'])['model'])
    // A message the CLI wrote itself, such as an API error, names `<synthetic>`.
    if (helper !== undefined && model !== undefined && !model.startsWith('<')) this.helpers.setModel(helper, model)
    for (const block of blocksOf(message)) {
      if (helper === undefined) this.tellMarked()
      if (block['type'] === 'tool_use') {
        const tool = text(block['name']) ?? 'a tool'
        const input = record(block['input'])
        this.activity = activityLabel(tool, input)
        if (helper !== undefined && tool === REPORT_TOOL) {
          const call = text(block['id'])
          if (call !== undefined) this.reportCalls.add(call)
          log('text', text(input['message']) ?? '')
          continue
        }
        const detail = toolDetail(tool, input)
        log('tool', this.activity, this.activity.endsWith(detail) ? '' : detail)
      } else if (block['type'] === 'text') {
        const said = text(block['text']) ?? ''
        if (helper === undefined) {
          this.lastSaid = said.trim()
          if (message['error'] === undefined && this.options.record.doneIn(said).length > 0) this.marked = said
        }
        log(message['error'] === undefined ? 'text' : 'error', said)
      }
    }
  }

  /** Tell of the tasks that Claude has called done in the middle of its turn. */
  private tellMarked(): void {
    const { marked = '' } = this
    this.marked = undefined
    const entries = this.options.record.doneIn(marked)
    if (entries.length === 0) return
    this.options.record.move(entries, 'done')
    this.turnTasks = this.turnTasks.filter(entry => !entries.includes(entry))
    const words = withoutMarks(marked).trim()
    for (const { number } of entries) this.told.add(words, number, true)
    this.options.onNews({ kind: 'finished', tasks: entries.map(({ text: task }) => task), text: words })
  }

  private onToolResults(message: ClaudeMessage): void {
    const { log } = this.senderOf(message)
    for (const block of blocksOf(message)) {
      if (block['type'] !== 'tool_result') continue
      const failed = block['is_error'] === true
      if (this.reportCalls.delete(text(block['tool_use_id']) ?? '') && !failed) continue
      log(failed ? 'error' : 'output', resultOutput(block['content']))
    }
  }

  private onRequest(message: ClaudeMessage): void {
    const requestId = text(message['request_id'])
    const request = record(message['request'])
    if (requestId === undefined) return
    if (request['subtype'] !== 'can_use_tool') {
      // An unanswered request would block the CLI for good.
      this.process?.send({
        type: 'control_response',
        response: { subtype: 'error', request_id: requestId, error: `voice-agent does not handle ${String(request['subtype'])}` },
      })
      return
    }
    this.book.open({ id: requestId, tool: text(request['tool_name']) ?? 'a tool', input: record(request['input']), reason: request['decision_reason'] })
  }

  private onControlResponse(response: Record<string, unknown>): void {
    if (response['request_id'] !== this.stopRequest) return
    // The interrupted turn's result follows this line. With no turn running
    // there is none, and the next failure must not be taken for this stop.
    if (!this.turnRunning && ![...this.outstanding.values()].some(task => task.started)) this.stopRequest = undefined
  }

  /** Whether the process has not opened what the conversation from before gave, or not yet. */
  private get isOpening(): boolean {
    return !this.sawInit && this.sessionId === undefined && this.found !== undefined
  }

  private onResult(message: ClaudeMessage): void {
    if (this.isOpening) {
      // It could not open it. It ends by itself then, but the tasks must not depend on that.
      void this.process?.close()
      return
    }
    const said = this.lastSaid
    this.lastSaid = undefined
    const report = text(message['result']) ?? resultErrors(message)
    const wasStopped = this.stopRequest !== undefined && message['subtype'] === 'error_during_execution'
    // A turn that failed may not have come to its report.
    if (!wasStopped && report.trim() !== said) this.tellMarked()
    this.marked = undefined
    const tasks = this.turnTasks
    this.turnTasks = []
    this.turnRunning = false
    this.activity = undefined
    for (const [uuid, task] of this.outstanding) if (task.started) this.outstanding.delete(uuid)
    const failed = message['is_error'] === true || message['subtype'] !== 'success'
    this.dropEndedHelpers(wasStopped ? 'stopped' : failed ? 'failed' : 'done')
    this.stopRequest = undefined
    const rest = this.told.rest(report, tasks.length > 0)
    const isNothingNew = this.told.hasWords && rest === ''
    this.told.forgetWords()
    if (wasStopped) {
      this.options.record.move(tasks, 'stopped')
      this.options.onLog('done', 'Stopped')
      return
    }
    this.stopped = false
    this.failed = failed
    if (report.trim() !== said) this.options.onLog(this.failed ? 'error' : 'text', report)
    // Without a word of Claude's on it, what still runs in the background may be for any of them.
    this.options.record.move(this.options.record.doneIn(report), 'done')
    const end: TaskState | undefined = failed ? 'failed' : this.background.length === 0 ? 'done' : undefined
    if (end !== undefined) this.options.record.move(tasks, end)
    this.options.onLog('done', this.failed ? 'Failed' : this.busy ? 'Finished this part, more is running' : 'Finished')
    if (isNothingNew && tasks.length === 0) return
    this.options.onNews({ kind: this.failed ? 'failed' : 'finished', tasks: tasks.map(({ text: words }) => words), text: rest })
  }

  private onExit(exit: ClaudeExit): void {
    this.process = undefined
    // Before the conversation counts as one that cannot be opened: it was not even tried.
    if (!this.sawInit && this.options.mode?.isRefused(exit.detail) === true) {
      this.giveAgain()
      return
    }
    if (this.isOpening) {
      this.options.earlier.onRefused()
      this.giveAgain()
      return
    }
    const lost = this.busy
    const tasks = [...new Set([...this.turnTasks, ...[...this.outstanding.values()].map(task => task.entry)])]
    // A session that could not be resumed is not worth a second try.
    if (!this.sawInit) this.sessionId = undefined
    this.outstanding.clear()
    this.turnTasks = []
    this.turnRunning = false
    this.forgetProcess('failed', 'The Claude Code process this agent ran in has ended.')
    this.activity = undefined
    this.lastSaid = undefined
    this.marked = undefined
    this.told.forgetWords()
    this.stopRequest = undefined
    this.book.closeAll()
    if (lost) {
      this.failed = true
      const report = `The worker process ended unexpectedly (exit code ${String(exit.code)}). ${exit.detail}`.trim()
      this.options.onLog('error', report)
      this.options.onLog('done', 'Failed')
      this.options.record.move([...tasks, ...this.options.record.taken], 'failed')
      this.options.onNews({ kind: 'failed', tasks: tasks.map(({ text: words }) => words), text: report })
    }
    this.publish()
  }

  /** The process ended before it had begun: give what it was given to another one, which starts differently. */
  private giveAgain(): void {
    this.stopRequest = undefined
    for (const [uuid, task] of this.outstanding) {
      if (task.isStopped) {
        this.outstanding.delete(uuid)
        this.withdraw(task.entry)
      } else {
        this.options.record.move([task.entry], 'waiting')
        this.held.push({ uuid, entry: task.entry })
      }
    }
    this.prepare(Promise.resolve())
    this.publish()
  }

  private respond(request: AskRequest, decision: AskDecision): void {
    this.process?.send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: request.id,
        response: decision.behavior === 'allow' ? { behavior: 'allow', updatedInput: decision.input } : decision,
      },
    })
    if (request.tool === 'AskUserQuestion') this.activity = undefined
  }
}
