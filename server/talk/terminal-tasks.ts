/**
 * The tasks a terminal worker has been given and Claude Code does not have yet.
 * They are handed to `terminal-sender.ts` one at a time and in order. One that
 * cannot be handed over stays the first, and is tried again when something
 * changes and from time to time. The view says why it waits, and after a while
 * the user is told, so that no task is lost without a word.
 *
 * No task waits for another one's work, end or receipt. It waits only for what
 * cannot be helped: that Claude Code is there, that nothing else has the keyboard,
 * and that the task before it has left the prompt box. A receipt that is late is
 * waited for beside that ({@link TerminalTasks.claim}).
 *
 * All that Claude does at one time has one effort. A task that joins running work
 * can raise it and never lowers it, so that no work is done with less thought than
 * was asked for it. The effort falls again with the first task after a rest.
 *
 * They outlive the terminal: when it ends, the next one is given them.
 *
 * @module talk/terminal-tasks
 */

import { clipLine } from './prompt.ts'
import { WORKER_EFFORTS } from './model-choice.ts'
import type { TaskEntry, TaskRecord } from './task-record.ts'
import { isSameText } from './terminal-sender.ts'
import type { Delivery, HoldReason, Task, TerminalSender } from './terminal-sender.ts'
import { STARTING_TEXT } from './worker-view.ts'
import type { WorkerCallbacks, WorkerTask } from './worker.ts'

/** How long tasks wait, in milliseconds. */
export interface TaskTimings {
  /** Before the user is told that one waits. */
  heldNewsMs: number
  /** Between two attempts while nothing changes. */
  retryMs: number
  /** For the receipt of a task after Enter, before the box is looked at. The user is told only much later that there was none. */
  receiptMs: number
}

/** A task that Claude Code does not have yet. */
export interface HeldTask extends Task {
  entry: TaskEntry
  /** The effort it named. The one it is run at depends on the work it joins. */
  asked: string
}

/** What {@link TerminalTasks} needs from its worker. */
export interface TerminalTasksOptions extends Pick<WorkerCallbacks, 'onLog' | 'onNews'> {
  timings: TaskTimings
  /** What became of every task. */
  record: TaskRecord
  /** The sender of the running terminal; undefined while it takes no task. */
  sender: () => Pick<TerminalSender, 'deliver'> | undefined
  /** The effort of the work under way; undefined when there is none. */
  effortInUse: () => string | undefined
  /** Claude Code has a task now. */
  onTaken: (task: HeldTask) => void
  /** The user is being told of a request, which explains why a task waits. */
  isAsking: () => boolean
  /** A task has waited so long that the user is about to be told. True when they need not be, because the worker sees to it. */
  onHeld: (why: HoldReason) => boolean
  /** What the view shows of the tasks may have changed. */
  onChange: () => void
}

/** How long the view shows that a task was refused. */
const REFUSED_VIEW_MS = 20_000
/** Longest excerpt of a task in a notice. */
const EXCERPT_CAP = 80
/** An attempt that touches the prompt box takes keys from the user for a moment, so it is made this many times less often. */
const RARELY = 3
/** A receipt is given up after this many times the wait for a prompt one. */
const LATE = 5

/** Why a task waits, in words for the user. */
export const HOLD_TEXT: Readonly<Record<HoldReason, string>> = {
  starting: 'Claude Code has not started yet. The terminal may be asking something first.',
  trust: 'Claude Code asks in its terminal whether you trust the folder it is to work in. Only you can answer that, there in the terminal.',
  dialog: 'Something is open in the terminal and has to be closed or answered there first.',
  keyboard: 'Something other than the prompt box has the keyboard in the terminal. It has to be closed there first.',
  typing: 'The prompt box in the terminal is being typed in.',
  paste: 'The prompt box in the terminal holds something pasted. It has to be sent or removed first.',
  agent: 'An agent is open in the terminal. The main view has to be opened there first.',
  silent: 'Claude Code in the terminal does not take it.',
  stopped: 'The work is being stopped.',
}

/**
 * Find the effort that does right by all of some tasks.
 * @param efforts - theirs; empty for one that names none.
 * @returns the highest.
 */
export function highestEffort(efforts: readonly string[]): string {
  const rank = (effort: string): number => (WORKER_EFFORTS as readonly string[]).indexOf(effort)
  return efforts.reduce((highest, effort) => rank(effort) > rank(highest) ? effort : highest, '')
}

/** The tasks on their way to one session. */
export class TerminalTasks {
  private readonly options: TerminalTasksOptions
  /** Oldest first. The first stays here while it is being handed over. */
  private waiting: HeldTask[] = []
  /** The one being handed over. It is no longer in `waiting` once it has arrived or was stopped. */
  private delivering: HeldTask | undefined
  /** Tasks the mod has accepted under an open dialog, which Claude Code takes when that is closed. */
  private pending: HeldTask[] = []
  /** Tasks that were stopped after they had been sent off. Claude Code may start them all the same. */
  private withdrawn: string[] = []
  /** Tasks that were typed and not confirmed. Their receipts may still come; `timer` is gone once the user was told that none did. */
  private unconfirmed: { task: HeldTask; timer: ReturnType<typeof setTimeout> | undefined }[] = []
  /** Why the first task waits, since when, and whether the user knows. */
  private hold: { why: HoldReason; since: number; isTold: boolean } | undefined
  /** Claude Code asks whether the folder is trusted, and has not started. */
  private isAskingForTrust = false
  /** Why the last task was not handed over at all. */
  private refusal: string | undefined
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private refusalTimer: ReturnType<typeof setTimeout> | undefined
  /** Counts terminals; what comes back from an earlier one is ignored. */
  private terminals = 0

  constructor(options: TerminalTasksOptions) {
    this.options = options
  }

  /** How many tasks Claude Code does not have yet. */
  get count(): number {
    return this.waiting.length + this.pending.length + this.unconfirmed.filter(({ timer }) => timer !== undefined).length
  }

  /** The tasks no terminal has been given, oldest first. */
  get left(): WorkerTask[] {
    return this.waiting.map(({ entry, asked }) => ({ text: entry.text, effort: asked, entry }))
  }

  /** Why a task waits, in words for the user; undefined when none does. */
  get holdText(): string | undefined {
    if (this.hold !== undefined) return HOLD_TEXT[this.hold.why]
    return this.waiting.length > 0 && this.options.sender() === undefined ? STARTING_TEXT : undefined
  }

  /** What the view shows: why a task waits, for a while why one was refused, or that Claude Code asks something before the first. */
  get reason(): string | undefined {
    return this.holdText ?? this.refusal ?? (this.isAskingForTrust ? HOLD_TEXT.trust : undefined)
  }

  /**
   * Take a task.
   * @param entry - its place in the record.
   * @param effort - how hard to think about it; empty for the level of what runs, or Claude Code's own.
   */
  add(entry: TaskEntry, effort: string): void {
    this.waiting.push({ entry, text: entry.sent, asked: effort, effort, isEntered: false, isOut: false })
    this.setRefusal(undefined)
    if (this.isAskingForTrust) this.holdForTrust()
  }

  /** Hand over the first task, if none is being handed over. */
  pump(): void {
    const sender = this.options.sender()
    const [task] = this.waiting
    if (sender === undefined || this.delivering !== undefined || task === undefined) return
    task.effort = highestEffort([this.options.effortInUse() ?? '', ...this.pending.map(({ effort }) => effort), task.asked])
    this.delivering = task
    clearTimeout(this.retryTimer)
    const { terminals } = this
    void sender.deliver(task).then((delivery) => {
      if (this.terminals !== terminals) return
      this.delivering = undefined
      // One that was stopped on its way is no longer the first. If it got through all the same, the stop ends it.
      if (this.waiting[0] === task) this.onDelivery(task, delivery)
      else if (delivery.kind === 'pending' || delivery.kind === 'unconfirmed') this.withdrawn.push(task.text)
      if (this.hold === undefined) this.pump()
      this.options.onChange()
    })
  }

  /** The task being handed over has arrived. Its turn can begin and end before the prompt box is back in order. */
  onReceipt(): void {
    const task = this.delivering
    if (task === undefined) return
    if (this.waiting[0] === task) {
      this.waiting.shift()
      this.hold = undefined
    }
    // One that was stopped after its Enter runs too, until the stop that follows ends it.
    this.options.onTaken(task)
  }

  /**
   * Take a prompt that came from the prompt box without being waited for.
   * @param prompt - its text.
   * @returns the task from here that it is: one confirmed late, or one the
   *   user sent with their own Enter while it could not be taken out of the box.
   *   Undefined when it is none.
   */
  claim(prompt: string): HeldTask | undefined {
    const late = this.unconfirmed.find(({ task }) => isSameText(task.text, prompt))
    if (late !== undefined) {
      clearTimeout(late.timer)
      this.unconfirmed = this.unconfirmed.filter(other => other !== late)
      return late.task
    }
    const stuck = this.waiting.find(task => task.isEntered && isSameText(task.text, prompt))
    if (stuck !== undefined) this.waiting = this.waiting.filter(task => task !== stuck)
    return stuck
  }

  /**
   * Whether a prompt is a task that was stopped after it had been sent off.
   * @param prompt - its text.
   * @returns true until its turn has begun; see {@link TerminalTasks.isWithdrawn}.
   */
  wasStopped(prompt: string): boolean {
    return this.withdrawn.some(text => isSameText(text, prompt))
  }

  /**
   * Whether a turn that begins is of a task that was stopped before.
   * @param prompt - the turn's prompt.
   * @returns true once for each such task.
   */
  isWithdrawn(prompt: string): boolean {
    const at = this.withdrawn.findIndex(text => isSameText(text, prompt))
    if (at >= 0) this.withdrawn.splice(at, 1)
    return at >= 0
  }

  /** Take back every task Claude Code does not have. */
  withdraw(): void {
    const out = [...this.unconfirmed.filter(({ timer }) => timer !== undefined).map(({ task }) => task), ...this.pending]
    const entries = [...out, ...this.waiting].map(({ entry }) => entry)
    for (const { text } of entries) this.options.onLog('done', 'Withdrawn', text)
    this.options.record.move(entries, 'withdrawn')
    this.withdrawn.push(...out.map(({ text }) => text))
    this.forgetReceipts()
    this.waiting = []
    this.pending = []
    this.hold = undefined
    this.setRefusal(undefined)
  }

  /** Claude Code takes long to start; say so, and what waits for it. */
  onSlowStart(): void {
    if (this.waiting.length === 0) {
      this.options.onNews({ kind: 'notice', text: `${HOLD_TEXT.starting} Please look at the terminal.`, urgent: true })
      return
    }
    this.setHold('starting')
    this.tellHold()
  }

  /** Claude Code asks whether the user trusts the folder, and starts only after that. Nobody else can answer, so they are told at once. */
  onTrustQuestion(): void {
    this.isAskingForTrust = true
    if (this.waiting.length > 0) this.holdForTrust()
    else this.options.onNews({ kind: 'notice', text: HOLD_TEXT.trust, urgent: true })
  }

  /** They have answered it. */
  onTrustAnswered(): void {
    if (this.isAskingForTrust) this.hold = undefined
    this.isAskingForTrust = false
  }

  /** Try again soon, because the user has just done something in the terminal. */
  hurry(): void {
    if (this.hold !== undefined) this.retry(this.options.timings.retryMs / 2)
  }

  /**
   * The terminal is gone. Tasks it was not given stay for the next one.
   * @returns those that are lost with it. One that may have arrived is among
   *   them, because it must not run twice.
   */
  onTerminalEnd(): TaskEntry[] {
    const unconfirmed = this.unconfirmed.filter(({ timer }) => timer !== undefined).map(({ task }) => task)
    const lost = [...unconfirmed, ...this.pending, ...this.waiting.filter(task => task.isOut)].map(({ entry }) => entry)
    this.waiting = this.waiting.filter(task => !task.isOut)
    this.terminals += 1
    this.delivering = undefined
    this.pending = []
    this.withdrawn = []
    this.forgetReceipts()
    this.hold = undefined
    this.isAskingForTrust = false
    clearTimeout(this.retryTimer)
    return lost
  }

  /** Do nothing more. */
  dispose(): void {
    this.onTerminalEnd()
    clearTimeout(this.refusalTimer)
  }

  private forgetReceipts(): void {
    for (const { timer } of this.unconfirmed) clearTimeout(timer)
    this.unconfirmed = []
  }

  /** Go on waiting for the receipt of a task that has left the prompt box. */
  private awaitReceipt(task: HeldTask): void {
    const timer = setTimeout(() => {
      late.timer = undefined
      this.options.record.move([task.entry], 'unconfirmed')
      this.refuse(task, 'It was typed into the terminal, but Claude Code did not confirm it. Please look at the terminal before giving it again.')
      this.options.onChange()
    }, this.options.timings.receiptMs * LATE)
    timer.unref()
    const late: TerminalTasks['unconfirmed'][number] = { task, timer }
    this.unconfirmed.push(late)
  }

  private onDelivery(task: HeldTask, delivery: Delivery): void {
    if (delivery.kind !== 'held') {
      this.waiting.shift()
      this.hold = undefined
    }
    switch (delivery.kind) {
      case 'sent':
        this.options.onTaken(task)
        break
      case 'unconfirmed':
        this.awaitReceipt(task)
        break
      case 'refused':
        this.options.record.move([task.entry], 'refused')
        this.refuse(task, `It was not handed over: ${delivery.why}.`)
        break
      case 'held': {
        const { retryMs } = this.options.timings
        this.setHold(delivery.why)
        this.retry(delivery.why === 'dialog' || delivery.why === 'typing' ? retryMs : retryMs * RARELY)
        break
      }
      case 'pending':
        this.pending.push(task)
        this.setHold('dialog')
        void delivery.outcome.then((outcome) => { this.onPending(task, outcome) })
        break
      default:
        delivery satisfies never
    }
  }

  /** Take what became of a task that was accepted under an open dialog. */
  private onPending(task: HeldTask, outcome: Delivery): void {
    if (!this.pending.includes(task)) return
    this.pending = this.pending.filter(other => other !== task)
    this.hold = undefined
    if (outcome.kind === 'sent') this.options.onTaken(task)
    else this.waiting.unshift(task)
    this.pump()
    this.options.onChange()
  }

  private retry(ms: number): void {
    clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => {
      this.checkHold()
      this.pump()
    }, ms)
    this.retryTimer.unref()
  }

  /** Have the tasks wait for the answer, and tell the user what waits for it. */
  private holdForTrust(): void {
    // What they were told before, that it takes long, is something else.
    if (this.hold?.why !== 'trust') this.hold = undefined
    this.setHold('trust')
    this.tellHold()
  }

  private setHold(why: HoldReason): void {
    this.hold = { why, since: this.hold?.since ?? Date.now(), isTold: this.hold?.isTold ?? false }
    this.checkHold()
  }

  /** Tell the user once a task has waited long enough to need them. */
  private checkHold(): void {
    if (this.hold !== undefined && Date.now() - this.hold.since >= this.options.timings.heldNewsMs) this.tellHold()
  }

  private tellHold(): void {
    const task = this.waiting[0] ?? this.pending[0]
    if (this.hold === undefined || this.hold.isTold || task === undefined || this.options.isAsking()) return
    this.hold.isTold = true
    if (this.options.onHeld(this.hold.why)) return
    this.options.onNews({ kind: 'notice', text: `The task "${clipLine(task.entry.text, EXCERPT_CAP)}" is waiting. ${HOLD_TEXT[this.hold.why]} Then it goes in by itself.`, urgent: true })
  }

  /** Tell the user that a task will not be handed over. */
  private refuse({ entry }: HeldTask, why: string): void {
    this.setRefusal(why)
    this.options.onLog('error', why, entry.text)
    this.options.onNews({ kind: 'notice', text: `About the task "${clipLine(entry.text, EXCERPT_CAP)}": ${why}`, urgent: true })
  }

  private setRefusal(why: string | undefined): void {
    clearTimeout(this.refusalTimer)
    this.refusal = why
    if (why === undefined) return
    this.refusalTimer = setTimeout(() => {
      this.refusal = undefined
      this.options.onChange()
    }, REFUSED_VIEW_MS)
    this.refusalTimer.unref()
  }
}
