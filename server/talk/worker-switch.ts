/**
 * The background session, first as `claude -p` and then in a terminal.
 *
 * In a folder that Claude Code knows, work starts at once with `print-worker.ts`. Meanwhile `terminal-check.ts`
 * finds out whether the installed Claude Code works in a terminal the way
 * `terminal-worker.ts` needs it to. When it does, that worker takes over as soon
 * as nothing runs, and goes on with the same Claude Code session. When it does
 * not, or a terminal does not come up later, the print worker does the work for
 * the rest of this voice session, and the user is told why. Claude Code updates
 * itself, so a terminal started later can turn out to be another version; that
 * one is checked in the same way before it is used.
 *
 * Either of them begins with the conversation from before when there is one; see
 * `last-conversation.ts`, which both are given.
 *
 * Only one of the two exists at a time, because both write the same session.
 * What is handed over between them waits here for the seconds that takes, and the
 * view says so.
 *
 * ## A folder that is not trusted yet
 *
 * `claude -p` follows what it finds in its folder without asking whether the user
 * trusts it (`folder-trust.ts`). So the print worker is given nothing before that
 * is known, and tasks wait here:
 *
 * - while the terminal may still come, for the terminal, where Claude Code asks.
 *   They go in there;
 * - once it cannot, for the user to tell the app that they trust the folder, or to
 *   have a trial pass in the setup. They are told so, and it is looked at again
 *   and again for as long as a task waits. Without the terminal that is so from the
 *   beginning.
 *
 * @module talk/worker-switch
 */

import type { FolderTrust } from './folder-trust.ts'
import { clipLine } from './prompt.ts'
import type { WorkerBrief } from './prompt.ts'
import type { TaskRecord } from './task-record.ts'
import type { TerminalFailure } from './terminal-worker.ts'
import type { HelperLogView } from './worker-helpers.ts'
import { STARTING_TEXT } from './worker-view.ts'
import type { Ask, VoiceWorker, WorkerCallbacks, WorkerTask, WorkerView } from './worker.ts'

/** Whether the installed Claude Code can be used in a terminal: its version, or why not in words for the user. */
export type TerminalVerdict = { isUsable: true; version: string } | { isUsable: false; reason: string }

/** What {@link SwitchingWorker} needs from whoever makes it. */
export interface SwitchingWorkerOptions extends WorkerCallbacks {
  /** What became of every task; both workers write into it too. */
  record: TaskRecord
  /** Make the worker without a terminal, to go on with `resume` when that is given. */
  createPrint: (callbacks: WorkerCallbacks, resume: string | undefined) => VoiceWorker
  /** Make the worker with one, for the version of Claude Code that was found usable. */
  createTerminal: (callbacks: WorkerCallbacks, resume: string | undefined, version: string, onFail: (failure: TerminalFailure) => void) => VoiceWorker
  /** How it stands with the folder they work in. */
  trust: Pick<FolderTrust, 'isSeen' | 'isGiven'>
  /** What says whether the terminal can be used; undefined when it is not wanted. */
  terminal: {
    /** Find that out, and `note` when it takes a while. The signal ends it with this worker. It never rejects. */
    check: (note: (text: string) => void, signal: AbortSignal) => Promise<TerminalVerdict>
    /** Whether the last trial has passed, without trying anything. */
    hasPassed: () => boolean
  } | undefined
}

/** Longest task text shown to the client. */
const TASK_VIEW_CAP = 200
/** Longest task text named to the user. */
const EXCERPT_CAP = 80
/** Time between two looks whether a folder is trusted by now. */
const LOOK_MS = 500
/** Why a task waits, in words for the user. */
export const TERMINAL_FIRST = 'Claude Code starts in its terminal first, where it can ask you whether you trust the folder. The task goes in after that.'
export const NOT_TRUSTED = 'Without its terminal, Claude Code does not ask whether you trust the folder it works in. '
  + 'If you do, say so in the setup: open that from the voice settings, press Change beside the folder, and tick the sentence there.'

/** The background session, with or without a terminal. */
export class SwitchingWorker implements VoiceWorker {
  private readonly options: SwitchingWorkerOptions
  private readonly abort = new AbortController()
  /** Settles with the check, which has something of its own to end. */
  private checked: Promise<void>
  private current: VoiceWorker
  /** Counts workers; what an earlier one still says is ignored. */
  private count = 0
  /** The version whose terminal takes over once nothing runs. */
  private due: string | undefined
  /** One worker is being ended to make room for the next; tasks wait in `queued`. */
  private changing: Promise<void> | undefined
  private queued: WorkerTask[] = []
  /** The current worker is the one with a terminal. */
  private isTerminal = false
  /** Whether the terminal can still take over: that is being found out or is known, it cannot unless a trial passes, or it is over with it. */
  private outlook: 'open' | 'untried' | 'over'
  /** The last trial had passed when that was last looked at. Only one that passes after a failed check is worth another. */
  private hadPassed = false
  /** Looks whether a task that waits for the user's trust can go in; undefined while none does. */
  private looking: ReturnType<typeof setInterval> | undefined
  private disposed = false

  constructor(options: SwitchingWorkerOptions) {
    this.options = options
    this.outlook = options.terminal === undefined ? 'over' : 'open'
    this.current = options.createPrint(this.callbacks(), undefined)
    this.checked = this.check()
  }

  /** Whether the current worker may be given a task, as far as its folder is concerned. */
  private get mayWork(): boolean {
    const { trust } = this.options
    return this.isTerminal || (this.outlook === 'open' ? trust.isSeen : trust.isGiven)
  }

  /** Why tasks wait here. */
  private get reason(): string {
    if (this.changing !== undefined || this.mayWork) return STARTING_TEXT
    return this.outlook === 'open' ? TERMINAL_FIRST : NOT_TRUSTED
  }

  get busy(): boolean {
    return this.queued.length > 0 || this.current.busy
  }

  get asks(): Ask[] {
    return this.current.asks
  }

  view(): WorkerView {
    return this.withQueue(this.current.view())
  }

  helperLog(id: string, after: number): HelperLogView | undefined {
    return this.current.helperLog(id, after)
  }

  brief(): WorkerBrief {
    const brief = this.current.brief()
    return this.queued.length === 0 ? brief : { ...brief, state: 'working', task: this.queued.at(-1)?.text, held: this.reason, tasks: this.options.record.brief() }
  }

  send(task: WorkerTask): void {
    if (this.disposed) return
    if (this.changing === undefined && this.queued.length === 0 && this.mayWork) this.current.send(task)
    else {
      this.queued.push({ ...task, entry: task.entry ?? this.options.record.add(task) })
      this.options.onView(this.view())
      this.handOver()
    }
  }

  stop(): boolean {
    if (this.queued.length === 0) return this.current.stop()
    this.stopLooking()
    if (this.changing === undefined) this.current.stop()
    for (const { text, entry } of this.queued.splice(0)) {
      if (entry !== undefined) this.options.record.move([entry], 'withdrawn')
      this.options.onLog('done', 'Withdrawn', text)
    }
    this.options.onView(this.view())
    return true
  }

  decide(askId: string, allow: boolean): boolean {
    return this.current.decide(askId, allow)
  }

  answer(askId: string, answers: unknown): boolean {
    return this.current.answer(askId, answers)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.stopLooking()
    this.abort.abort()
    this.queued = []
    await Promise.all([this.current.dispose(), this.changing, this.checked])
  }

  /** The callbacks of the next worker, which end with it. */
  private callbacks(): WorkerCallbacks {
    this.count += 1
    const { count, options } = this
    const isCurrent = (): boolean => this.count === count
    return {
      onView: (view) => {
        if (!isCurrent()) return
        options.onView(this.withQueue(view))
        if (this.due !== undefined) this.switchWhenIdle()
      },
      onAsk: (ask) => { if (isCurrent()) options.onAsk(ask) },
      onAskClosed: (askId) => { if (isCurrent()) options.onAskClosed(askId) },
      onLog: (kind, text, detail) => { if (isCurrent()) options.onLog(kind, text, detail) },
      onNews: (news) => { if (isCurrent()) options.onNews(news) },
      onTyped: (task) => { if (isCurrent()) options.onTyped(task) },
      onLoginFailure: () => { if (isCurrent()) options.onLoginFailure() },
    }
  }

  /** What waits here is work too. */
  private withQueue(view: WorkerView): WorkerView {
    const task = this.queued.at(-1)
    return task === undefined ? view : { ...view, state: 'working', task: clipLine(task.text, TASK_VIEW_CAP), held: { reason: this.reason } }
  }

  /** Have the terminal take over, or say why it cannot. */
  private async check(): Promise<void> {
    const { terminal } = this.options
    if (terminal === undefined) return
    const verdict = await terminal.check((text) => { if (!this.disposed) this.options.onLog('done', text) }, this.abort.signal)
    if (this.disposed) return
    if (verdict.isUsable) {
      this.due = verdict.version
      this.switchWhenIdle()
      return
    }
    this.outlook = 'untried'
    this.hadPassed = terminal.hasPassed()
    this.tell(`The live terminal is not available, so the plain log is shown. ${verdict.reason}`)
    this.handOver()
  }

  /** Give the current worker what waits, once it may have it. While that takes the user, they are told, and it is looked at again. */
  private handOver(): void {
    if (this.disposed || this.changing !== undefined) return
    const [first] = this.queued
    if (first === undefined || this.mayWork) {
      this.stopLooking()
      if (first === undefined) return
      for (const task of this.queued.splice(0)) this.current.send(task)
      this.options.onView(this.view())
    } else if (this.outlook !== 'open' && this.looking === undefined) {
      this.looking = setInterval(() => { this.look() }, LOOK_MS)
      this.looking.unref()
      this.options.onView(this.view())
      this.options.onNews({ kind: 'notice', text: `The task "${clipLine(first.text, EXCERPT_CAP)}" is waiting. ${NOT_TRUSTED} Then it goes in by itself.`, urgent: true })
    }
  }

  /** Something waits for the user's trust: see whether they have said it, or a trial of the terminal has passed meanwhile. */
  private look(): void {
    const { trust, terminal } = this.options
    const hasPassed = this.outlook === 'untried' && terminal?.hasPassed() === true
    const isNews = hasPassed && !this.hadPassed
    this.hadPassed = hasPassed
    if (isNews && !trust.isGiven) {
      this.stopLooking()
      this.outlook = 'open'
      this.checked = this.check()
      this.options.onView(this.view())
    } else this.handOver()
  }

  private stopLooking(): void {
    clearInterval(this.looking)
    this.looking = undefined
  }

  /** Go over to the terminal once the print worker has said everything about its work. */
  private switchWhenIdle(): void {
    setImmediate(() => {
      const { due } = this
      if (due === undefined || this.disposed || this.changing !== undefined || this.current.busy) return
      this.due = undefined
      const old = this.current
      const { sessionId } = old.view()
      this.change(old.dispose(), () => this.options.createTerminal(this.callbacks(), sessionId, due, (failure) => { this.onFail(failure) }), true)
    })
  }

  /** Go back to the print worker, and give it what the terminal did not get. A new version of Claude Code is tried out first; anything else is for good. */
  private onFail({ reason, isNewVersion, tasks, sessionId, closed }: TerminalFailure): void {
    if (this.disposed) return
    this.queued.unshift(...tasks)
    this.outlook = isNewVersion ? 'open' : 'over'
    this.change(closed, () => this.options.createPrint(this.callbacks(), sessionId), false)
    if (isNewVersion) this.checked = this.check()
    else this.tell(`The live terminal is off until voice is started again, and the plain log is shown. ${reason}`)
  }

  /** Put another worker in place once the last one is gone. */
  private change(gone: Promise<void>, create: () => VoiceWorker, isTerminal: boolean): void {
    const change = gone.then(() => {
      if (this.changing === change) this.changing = undefined
      if (this.disposed) return
      this.current = create()
      this.isTerminal = isTerminal
      this.handOver()
      this.options.onView(this.view())
    })
    this.changing = change
    this.options.onView(this.view())
  }

  private tell(text: string): void {
    this.options.onLog('error', text)
    this.options.onNews({ kind: 'notice', text })
  }
}
