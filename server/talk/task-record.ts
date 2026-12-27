/**
 * What the worker was given in one voice session, and what became of each task.
 * A task keeps its entry when another worker takes over, so this is the one place
 * that knows what waits, what is worked on and what is finished. The front model
 * is told from it ({@link TaskRecord.brief}).
 *
 * That Claude Code has a task does not mean that Claude has seen it: one that
 * comes while Claude works is shown to it with its next request. The report on a
 * request comes at its end, so the first after the task may be on a request that
 * was under way before it. With the second Claude has seen it.
 *
 * @module talk/task-record
 */

import type { TaskBrief, TaskState } from './prompt.ts'
import { doneNumbers, numbered, numberedTyped } from './worker-note.ts'
import type { WorkerTask } from './worker.ts'

/** One task. */
export interface TaskEntry {
  readonly number: number
  /** The instruction as it was given. */
  readonly text: string
  /** The instruction as Claude Code gets it. */
  readonly sent: string
  readonly state: TaskState
}

/** An entry as only this module changes it. */
interface OwnEntry extends TaskEntry {
  state: TaskState
  /** When it came to this state. */
  at: number
  /** Claude's requests that have ended since Claude Code has it. */
  steps: number
}

/** Tasks that are over and are kept, and for how long they are told of. */
const MAX_OVER = 8
const TELL_OVER_MS = 60 * 60_000
/** Most tasks that are not over and are kept. */
const MAX_OPEN = 40
/** So many of Claude's requests end before it has certainly seen a task. */
const STEPS_TO_SEE = 2

/** What Claude Code has. */
const TAKEN: ReadonlySet<TaskState> = new Set(['delivered', 'working'])
/** What is still to come to something. */
const OPEN: ReadonlySet<TaskState> = new Set(['waiting', ...TAKEN])

/** The tasks of one voice session. */
export class TaskRecord {
  /** Oldest first. */
  private entries: OwnEntry[] = []
  private count = 0

  /**
   * Write down a task the worker is given.
   * @param task - the instruction, and whether the user typed it.
   * @returns its entry; it waits until it is moved on.
   */
  add({ text, isTyped }: Pick<WorkerTask, 'text' | 'isTyped'>): TaskEntry {
    this.count += 1
    return this.keep({ number: this.count, text, sent: (isTyped === true ? numberedTyped : numbered)(this.count, text), state: 'waiting', at: Date.now(), steps: 0 })
  }

  /**
   * Write down a task the user gave Claude Code themselves, in the terminal.
   * @param text - what they typed, which has no number in it.
   * @returns its entry.
   */
  typed(text: string): TaskEntry {
    this.count += 1
    return this.keep({ number: this.count, text, sent: text, state: 'delivered', at: Date.now(), steps: 0 })
  }

  /**
   * Say what became of tasks. One that is over stays as it is, except that one
   * that was not confirmed may arrive after all.
   * @param entries - the tasks.
   * @param state - their new state.
   */
  move(entries: readonly TaskEntry[], state: TaskState): void {
    for (const entry of this.entries) {
      if (!entries.includes(entry) || entry.state === state || !(OPEN.has(entry.state) || entry.state === 'unconfirmed')) continue
      entry.state = state
      entry.at = Date.now()
      entry.steps = 0
    }
    this.trim()
  }

  /** One of Claude's own requests has ended. */
  onStep(): void {
    for (const entry of this.entries) {
      if (entry.state !== 'delivered') continue
      entry.steps += 1
      if (entry.steps >= STEPS_TO_SEE) this.move([entry], 'working')
    }
  }

  /** The tasks Claude Code has that are not over, oldest first. */
  get taken(): TaskEntry[] {
    return this.entries.filter(({ state }) => TAKEN.has(state))
  }

  /**
   * Find a task by its number.
   * @param number - as Claude names it.
   * @returns its entry, also when it is over; undefined for one that Claude Code was not given, or that is not kept any more.
   */
  find(number: number): TaskEntry | undefined {
    return this.entries.find(entry => entry.number === number && entry.state !== 'waiting')
  }

  /**
   * Find the tasks that Claude calls done.
   * @param text - what it wrote.
   * @returns those of them that it has and that were not over yet.
   */
  doneIn(text: string): TaskEntry[] {
    const numbers = new Set(doneNumbers(text))
    return numbers.size === 0 ? [] : this.taken.filter(({ number }) => numbers.has(number))
  }

  /**
   * What the front model is told: all that is not over, and what was over lately.
   * @returns the tasks, oldest first.
   */
  brief(): TaskBrief[] {
    const now = Date.now()
    return this.entries.filter(({ state, at }) => OPEN.has(state) || now - at < TELL_OVER_MS).map(({ number, text, state, at }) => ({ number, text, state, at }))
  }

  private keep(entry: OwnEntry): TaskEntry {
    this.entries.push(entry)
    this.trim()
    return entry
  }

  private trim(): void {
    const open = this.entries.filter(({ state }) => OPEN.has(state)).slice(-MAX_OPEN)
    const over = this.entries.filter(({ state }) => !OPEN.has(state)).sort((a, b) => a.at - b.at).slice(-MAX_OVER)
    if (open.length + over.length < this.entries.length) this.entries = this.entries.filter(entry => open.includes(entry) || over.includes(entry))
  }
}
