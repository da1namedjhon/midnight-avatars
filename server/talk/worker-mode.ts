/**
 * How much the worker may do without asking the user.
 *
 * These are permission modes of Claude Code, under its own names, and the user has chosen one of them:
 *
 * - `auto`: Claude Code decides by itself what goes through, and asks about the rest;
 * - `acceptEdits`: it changes files in its folder, and asks before commands, except for those that only move files about there;
 * - `default`: it asks before every change, and before every command that does more than read. Newer versions list it as `manual`.
 *
 * Its other modes are left out on purpose: one lets everything through, one refuses without asking anybody, and one only plans.
 * None of them can be set, and should one get here all the same, the mode that asks most takes its place ({@link modeArgs}).
 *
 * The mode goes along on the command line, which counts more than the one the user has set in Claude Code for all sessions. Their
 * rules for single tools and commands, which are there too, hold in every mode.
 *
 * ## When `auto` is not to be had
 *
 * Not every version, model and plan has it, and an organization can switch it off. Claude Code then starts in `default`, without an
 * error, and names the mode only in passing. A version that does not know the word at all ends with an error. In both cases the
 * work goes on and asks more than the user has chosen, never less, and they are told so ({@link WorkerMode}).
 *
 * @module talk/worker-mode
 */

import type { WorkerCallbacks } from './worker.ts'

/** The modes that can be chosen, the one that asks least first. */
export const WORKER_MODES = ['auto', 'acceptEdits', 'default'] as const

/** One of them. */
export type Mode = typeof WORKER_MODES[number]

/** What Claude Code calls the mode in which it asks before everything. */
const ASKS_ALWAYS: ReadonlySet<unknown> = new Set(['default', 'manual'])
/** How a version without the mode refuses it. */
const IS_REFUSED = /--permission-mode\b[^\n]*(?:\binvalid\b|\bchoices\b)/i
const NOT_AUTO = 'Claude Code does not decide by itself now, although that is chosen. It asks before every change instead. '
  + 'Its version, the model, your plan or your organization may not offer it.'

/**
 * The arguments that set the mode.
 * @param mode - the mode; anything that is none of {@link WORKER_MODES} counts as the one that asks most.
 * @returns them.
 */
export function modeArgs(mode: Mode): string[] {
  return ['--permission-mode', WORKER_MODES.includes(mode) ? mode : 'default']
}

/** The mode of one talk, from its start to its end, whichever kind of worker does the work. */
export class WorkerMode {
  private readonly to: Pick<WorkerCallbacks, 'onLog' | 'onNews'>
  private mode: Mode
  private isTold = false

  /**
   * @param chosen - what the user has chosen.
   * @param to - who tells them that it is not to be had.
   */
  constructor(chosen: Mode, to: Pick<WorkerCallbacks, 'onLog' | 'onNews'>) {
    this.mode = chosen
    this.to = to
  }

  /** What to start Claude Code in now. */
  get current(): Mode {
    return this.mode
  }

  /**
   * Take the mode that a running Claude Code names.
   * @param reported - as it came; undefined when it named none.
   */
  report(reported: unknown): void {
    if (this.mode === 'auto' && ASKS_ALWAYS.has(reported)) this.tell()
  }

  /**
   * Take the end of a Claude Code that did not get to start.
   * @param detail - what it said.
   * @returns whether it was because of the mode. Then another one is to be used from now on, which it has.
   */
  isRefused(detail: string): boolean {
    if (this.mode !== 'auto' || !IS_REFUSED.test(detail)) return false
    this.mode = 'default'
    this.tell()
    return true
  }

  private tell(): void {
    if (this.isTold) return
    this.isTold = true
    this.to.onLog('error', NOT_AUTO)
    this.to.onNews({ kind: 'notice', text: NOT_AUTO })
  }
}
