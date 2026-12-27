/**
 * Puts tasks into the terminal's prompt box, and stops what runs there. This is
 * the only module that writes keys of its own to the terminal; everything else
 * that reaches it was typed by the user.
 *
 * ## No key of the host may answer a dialog
 *
 * Enter approves whatever a permission dialog has selected, so it is written in
 * one place ({@link TerminalSender.press}) and only when all of this holds:
 *
 * - Claude Code last said that it is idle or busy, not that it waits;
 * - no sub-agent's transcript is on screen, whose message box would take it;
 * - the mod has put the task into the prompt box and read it back unchanged;
 * - the prompt box has the keyboard. This is asked, not concluded: the host
 *   writes {@link KEY_CHECK}, which no dialog knows, and the mod reports the key
 *   only when it arrives at the prompt box. Claude Code 2.1.355 has dialogs that
 *   change no state and refuse no fill, such as its offer to teach auto mode
 *   about the environment, and only this tells of them.
 *
 * A dialog can still open in the instant between that answer and the Enter. Then
 * it matters that the box holds text: Claude Code 2.1.355 takes the Enter as
 * sending that text, and leaves the dialog open. An Enter with the box empty
 * approves. So Enter is never written for an empty text, and at most once for a
 * task ({@link Task.isEntered}): a second one would find the box empty. When the
 * receipt does not come, the task is taken out of the box and handed over by the
 * mod instead, which needs no key. `terminal-check.ts` tries this out for every
 * version of Claude Code.
 *
 * When any of it is unknown or changes on the way, the task is held: the box is
 * put back as it was, and the caller tries again later.
 *
 * ## The user at the same keyboard
 *
 * What the user has half typed is kept by the mod and put back afterwards. What
 * they do at the keyboard or with the mouse while a task is in the box is kept by
 * `terminal-input.ts` and follows it. So no click can open an agent between the
 * last look and Enter. It is dropped when a dialog has opened in the meantime,
 * because it was not meant for that.
 *
 * ## One at a time
 *
 * Deliveries and stops run one after another ({@link TerminalSender.queue}). A
 * stop cancels the delivery it follows, which then gives up before its Enter.
 *
 * @module talk/terminal-sender
 */

import { setTimeout as sleep } from 'node:timers/promises'
import { until } from './claude-process.ts'
import { UserInput } from './terminal-input.ts'
import type { ModEvent, TerminalLink } from './terminal-link.ts'
import { text } from './worker-text.ts'

/** What Claude Code last said about itself and its screen. */
export interface ScreenState {
  /** `unknown` until it has said anything. */
  status: 'idle' | 'busy' | 'waiting' | 'unknown'
  /** The sub-agent whose transcript is on screen; undefined for the main one. */
  agentId: string | undefined
}

/**
 * Follow the screen through the mod's events.
 * @param screen - what was known before.
 * @param event - the event.
 * @returns what is known now.
 */
export function screenAfter(screen: ScreenState, event: ModEvent): ScreenState {
  switch (event.type) {
    // It says nothing of its state until the first turn, and takes prompts by then.
    case 'session.start': return screen.status === 'unknown' ? { ...screen, status: 'idle' } : screen
    case 'session.state': {
      const { status } = event
      return { ...screen, status: status === 'idle' || status === 'busy' || status === 'waiting' ? status : 'unknown' }
    }
    case 'view': return { ...screen, agentId: text(event['agentId']) }
    default: return screen
  }
}

/** A task on its way to Claude Code. */
export interface Task {
  text: string
  /** The effort to run it at; empty for the session's own level. */
  effort: string
  /** Enter has been written for it, so it never is again. */
  isEntered: boolean
  /** It was sent off, by Enter or by the mod, and it is not known yet whether it arrived. */
  isOut: boolean
}

/** Why a task cannot be handed over now. */
export type HoldReason =
  /** Claude Code has not started yet. */
  | 'starting'
  /** It asks before that whether the user trusts the folder. The sender does not know; `terminal-worker.ts` sees it. */
  | 'trust'
  /** A dialog or a menu is open. */
  | 'dialog'
  /** Something that is no dialog to Claude Code has the keyboard, such as an offer or the transcript view. */
  | 'keyboard'
  /** The user typed or pasted into the box at the same moment. */
  | 'typing'
  /** The box holds something pasted, which would be lost. */
  | 'paste'
  /** A sub-agent's transcript is open, and Claude Code takes no task past it now. */
  | 'agent'
  /** The mod did not answer. */
  | 'silent'
  /** A stop came first. */
  | 'stopped'

/** What became of a task. */
export type Delivery =
  /** Claude Code has it. */
  | { kind: 'sent' }
  /** Enter was written and the box is empty, but no receipt has come yet. It must not be sent again. */
  | { kind: 'unconfirmed' }
  /** Not sent. */
  | { kind: 'held'; why: HoldReason }
  /** Claude Code will not take it. */
  | { kind: 'refused'; why: string }
  /** A dialog opened as the mod handed it over; Claude Code decides when that is closed. */
  | { kind: 'pending'; outcome: Promise<Delivery> }

/** What has to be stopped. Read anew at every step. */
export interface Running {
  /** The main turn that runs. */
  turnId: string | undefined
  /** Prompts were taken while it ran, and may still wait for its end. */
  isQueued: boolean
  /** Background commands and sub-agents. */
  tasks: readonly string[]
}

/** The sender's waiting times, in milliseconds. */
export interface SenderTimings {
  /** For the mod to answer. */
  commandMs: number
  /** For a key to come back from the prompt box. */
  keyMs: number
  /** For the receipt of a task after Enter, before the box is looked at. */
  receiptMs: number
  /** Without anything from the user before the box is touched. */
  quietMs: number
}

/** What {@link TerminalSender} needs from its worker. */
export interface TerminalSenderOptions {
  link: Pick<TerminalLink, 'write' | 'command'>
  timings: SenderTimings
  /** What is on the screen now. */
  screen: () => ScreenState
}

const ENTER = '\r'
const UP = '\u001b[A'
const ESCAPE = '\u001b'
/** F12, which nothing in Claude Code is bound to. `mod/hooks/register.js` listens for it. */
export const KEY_CHECK = '\u001b[24~'
/** Longest wait for the user to pause; what they do after it is kept as well. */
const LONGEST_QUIET_MS = 2000
/** Turns one stop ends: the running one, and those that queued prompts start by themselves. */
const MAX_STOPPED_TURNS = 6
/** How long a turn may take to end after Escape. */
const TURN_END_MS = 2000
/** How long after a turn's end a queued prompt may start the next. */
const NEXT_TURN_MS = 200
/** Characters of a very long task that are compared with its receipt; the mod shortens those by their middle. */
const COMPARED = 20_000

/** Waits for one event that fits. */
interface Expectation {
  fits: (event: ModEvent) => boolean
  arrived: ModEvent | undefined
  wake: () => void
}

/**
 * Whether a receipt is for a task.
 * @param a - the text of one.
 * @param b - the text of the other.
 * @returns true when they are the same but for line ends and what the mod cuts out of very long ones.
 */
export function isSameText(a: string, b: string): boolean {
  const [one, two] = [a, b].map(value => value.replaceAll('\r\n', '\n').trim())
  return one === two || (one !== undefined && one.length > COMPARED && one.slice(0, COMPARED) === two?.slice(0, COMPARED))
}

/** Delivers tasks to one terminal, and stops it. */
export class TerminalSender {
  private readonly options: TerminalSenderOptions
  /** The end of the last thing that was queued. */
  private last: Promise<unknown> = Promise.resolve()
  private expected: Expectation[] = []
  /** Counts stops; a delivery that began before the latest one gives up. */
  private stops = 0
  private readonly user: UserInput
  /** A task is still in the box, or the user's draft is still out of it, because putting things back was refused. */
  private owesRestore: { isSent: boolean } | undefined

  constructor(options: TerminalSenderOptions) {
    this.options = options
    this.user = new UserInput((data) => { if (data !== '') options.link.write(data) }, options.timings.quietMs)
  }

  /**
   * Take what the page of the user sends.
   * @param data - the bytes.
   * @returns whether the user did something, and not only moved the mouse.
   */
  onInput(data: string): boolean {
    return this.user.take(data)
  }

  /**
   * Take an event of the mod, before the worker acts on it.
   * @param event - the event.
   * @returns whether it is the receipt of the task being delivered.
   */
  onEvent(event: ModEvent): boolean {
    const found = this.expected.find(({ fits }) => fits(event))
    if (found === undefined) return false
    this.expected = this.expected.filter(other => other !== found)
    found.arrived = event
    found.wake()
    return event.type === 'prompt.submit'
  }

  /** Have the delivery that is under way give up, if it has not written Enter yet. */
  cancel(): void {
    this.stops += 1
  }

  /**
   * Hand a task over.
   * @param task - the task; marked when Enter is written for it.
   * @returns what became of it.
   */
  deliver(task: Task): Promise<Delivery> {
    const stops = this.stops
    return this.queue(() => this.handOver(task, () => this.stops !== stops))
  }

  /**
   * Put the user's draft back if that is still owed. Call it when a dialog may have closed.
   * @returns when it has been tried.
   */
  settle(): Promise<void> {
    if (this.owesRestore === undefined) return Promise.resolve()
    return this.queue(async () => { await this.payRestore() })
  }

  /**
   * Stop everything that runs: take queued prompts back, interrupt the turn, end background work.
   * @param running - what runs now.
   * @returns whether the mod had to end a turn, because no key could be written.
   *   A shell command that Claude was waiting for goes on in the background
   *   then, and Claude Code names it only at the end of the next turn.
   */
  stop(running: () => Running): Promise<boolean> {
    this.cancel()
    return this.queue(async () => {
      let isAborted = false
      for (let count = 0; count < MAX_STOPPED_TURNS; count += 1) {
        // The requests were refused just before this, which closes their dialogs.
        await until(() => this.options.screen().status !== 'waiting', TURN_END_MS)
        const { turnId, isQueued } = running()
        if (turnId === undefined) break
        const isOver = (): boolean => running().turnId !== turnId
        if (!await this.interrupt(isQueued, isOver)) {
          isAborted = true
          await this.command({ op: 'abort', turnId })
        }
        await until(isOver, TURN_END_MS)
        await until(() => running().turnId !== undefined, NEXT_TURN_MS)
      }
      for (const task of running().tasks) await this.command({ op: 'stop-task', task })
      return isAborted
    })
  }

  /** Run something once everything before it is over. */
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.last.then(work)
    this.last = result.catch(() => undefined)
    return result
  }

  private command(command: Parameters<TerminalLink['command']>[0]): Promise<Record<string, unknown> | undefined> {
    return this.options.link.command(command, this.options.timings.commandMs)
  }

  private async handOver(task: Task, isCancelled: () => boolean): Promise<Delivery> {
    const why = this.obstacle(isCancelled)
    if (why !== undefined && why !== 'agent') return { kind: 'held', why }
    const slash = /^\/([\w:.-]+)(?:\s|$)/.exec(task.text)?.[1]
    if (slash !== undefined) {
      const command = await this.command({ op: 'command', name: slash })
      if (command === undefined) return { kind: 'held', why: 'silent' }
      // Such a command opens a menu or changes the user's settings, and gives no receipt.
      if (command['source'] === 'builtin') return { kind: 'refused', why: `/${slash} is a command of Claude Code itself, and only the user may type it, in the terminal` }
    }
    if (why === 'agent') return this.byMod(task, 'agent', isCancelled)
    if (task.isEntered) return this.byMod(task, 'silent', isCancelled)
    const typed = await this.withBox(() => this.byBox(task, isCancelled))
    return typeof typed === 'string' ? this.byMod(task, typed, isCancelled) : typed
  }

  /** Why no key may be written and no task handed over, as far as is known without asking. */
  private obstacle(isCancelled: () => boolean): HoldReason | undefined {
    if (isCancelled()) return 'stopped'
    const { status, agentId } = this.options.screen()
    if (status === 'unknown') return 'starting'
    if (status === 'waiting') return 'dialog'
    return agentId === undefined ? undefined : 'agent'
  }

  /** Hand a task over through the prompt box, or say why the mod has to do it. */
  private async byBox(task: Task, isCancelled: () => boolean): Promise<Delivery | 'agent' | 'paste' | 'silent'> {
    const owed = await this.payRestore()
    if (owed !== undefined) return { kind: 'held', why: owed }
    const loaded = await this.command({ op: 'load', text: task.text, effort: task.effort })
    if (loaded?.['isFilled'] !== true) {
      switch (loaded?.['refusal']) {
        // It may still be put in, once the mod gets to it.
        case undefined: await this.putBack(false); return { kind: 'held', why: 'silent' }
        case 'agent-open': return 'agent'
        case 'draft-has-paste': return 'paste'
        default: return { kind: 'held', why: 'dialog' }
      }
    }
    const shown = text(loaded['text']) ?? ''
    const receipt = this.expect(event => event.type === 'prompt.submit' && event['origin'] === 'composer' && isSameText(text(event['text']) ?? '', shown))
    try {
      const why = loaded['isIntact'] === true ? await this.press(task, shown, isCancelled) : 'typing'
      if (why !== undefined) {
        await this.putBack(false)
        return { kind: 'held', why }
      }
      if (await receipt.within(this.options.timings.receiptMs)) return await this.sent()
      // The answer comes after everything the mod has reported by now.
      const box = await this.command({ op: 'read' })
      if (receipt.arrived()) return await this.sent()
      if (box !== undefined && isSameText(text(box['text']) ?? '', shown) && shown !== '') {
        task.isOut = false
        const owed = await this.putBack(false)
        return owed === undefined ? 'silent' : { kind: 'held', why: owed }
      }
      // The box is free for the next task. A receipt that is only late is no reason to keep that waiting.
      await this.putBack(true)
      return receipt.arrived() ? { kind: 'sent' } : { kind: 'unconfirmed' }
    } finally {
      receipt.end()
    }
  }

  private async sent(): Promise<Delivery> {
    await this.putBack(true)
    return { kind: 'sent' }
  }

  /**
   * Write the one Enter of a task that stands in the prompt box, if the rules in
   * the module header allow it. Between the last look at the state and the key
   * nothing else runs.
   * @returns why not, or undefined when it was written.
   */
  private async press(task: Task, shown: string, isCancelled: () => boolean): Promise<HoldReason | undefined> {
    const why = this.obstacle(isCancelled) ?? await this.keyboardIsElsewhere(shown) ?? this.obstacle(isCancelled)
    if (why !== undefined) return why
    if (task.isEntered) return 'silent'
    if (shown.trim() === '') return 'typing'
    task.isEntered = true
    task.isOut = true
    this.options.link.write(ENTER)
    return undefined
  }

  /**
   * Ask where a key goes, by writing one.
   * @param shown - what the prompt box must hold.
   * @returns why Enter must not follow, or undefined when the prompt box has the keyboard.
   */
  private async keyboardIsElsewhere(shown: string): Promise<HoldReason | undefined> {
    const answer = this.expect(event => event.type === 'key-check')
    try {
      this.options.link.write(KEY_CHECK)
      if (!await answer.within(this.options.timings.keyMs)) return 'keyboard'
      const seen = answer.arrived()
      if (seen?.['agentId'] != null) return 'agent'
      if (seen?.['status'] !== 'idle' && seen?.['status'] !== 'busy') return 'dialog'
      return isSameText(text(seen['text']) ?? '', shown) ? undefined : 'typing'
    } finally {
      answer.end()
    }
  }

  /** Hand a task over without the prompt box, because of `because`. */
  private async byMod(task: Task, because: HoldReason, isCancelled: () => boolean): Promise<Delivery> {
    const why = this.obstacle(isCancelled)
    if (why !== undefined && why !== 'agent') return { kind: 'held', why }
    const read = (result: Record<string, unknown> | undefined): Delivery => {
      if (result === undefined) return { kind: 'unconfirmed' }
      if (result['drop'] === undefined && result['error'] === undefined) return { kind: 'sent' }
      task.isOut = false
      // After a stop Claude Code takes only typed text, until the user or a task has typed some.
      return { kind: 'held', why: because }
    }
    task.isOut = true
    const outcome = this.options.link.command({ op: 'submit', text: task.text, effort: task.effort }).then(read)
    const first = await Promise.race([outcome, sleep(this.options.timings.commandMs, undefined, { ref: false })])
    return first ?? { kind: 'pending', outcome }
  }

  /**
   * End the running turn with Escape, and before that take the prompts back that
   * wait for its end, because Escape would send them.
   * @returns false when no key may be written, so that the mod has to end it.
   */
  private async interrupt(isQueued: boolean, isOver: () => boolean): Promise<boolean> {
    if (this.obstacle(() => false) !== undefined) return false
    return this.withBox(async () => {
      if (await this.payRestore() !== undefined) return false
      if (isQueued) {
        const loaded = await this.command({ op: 'load', text: '', effort: '' })
        if (loaded?.['isFilled'] !== true) return false
      }
      const mayType = async (shown?: string): Promise<boolean> => {
        if (this.obstacle(() => false) !== undefined) return false
        const box = shown ?? text((await this.command({ op: 'read' }))?.['text']) ?? ''
        return await this.keyboardIsElsewhere(box) === undefined && this.obstacle(() => false) === undefined
      }
      let isEnded = isOver()
      if (!isEnded && isQueued && await mayType('')) {
        this.options.link.write(UP)
        await until(async () => (text((await this.command({ op: 'read' }))?.['text']) ?? '') !== '', this.options.timings.keyMs)
        await this.command({ op: 'clear' })
      }
      isEnded = isOver()
      if (!isEnded && await mayType(isQueued ? '' : undefined) && !isOver()) {
        this.options.link.write(ESCAPE)
        isEnded = await until(isOver, TURN_END_MS)
      }
      if (isQueued) await this.putBack(false)
      return isEnded
    })
  }

  /** Use the prompt box while what the user does waits. */
  private async withBox<T>(use: () => Promise<T>): Promise<T> {
    await until(() => this.user.isQuiet, LONGEST_QUIET_MS)
    this.user.hold()
    try {
      return await use()
    } finally {
      this.user.release(this.options.screen().status === 'waiting')
    }
  }

  /**
   * Take a task out of the prompt box and put the user's draft back.
   * @param isSent - whether the task has left the box by itself.
   * @returns why that was not possible now, or undefined when it is done. It is owed until then.
   */
  private async putBack(isSent: boolean): Promise<HoldReason | undefined> {
    const restored = await this.command({ op: 'restore', isSent })
    this.owesRestore = restored?.['isRestored'] === true ? undefined : { isSent }
    if (this.owesRestore === undefined) return undefined
    return restored === undefined ? 'silent' : 'dialog'
  }

  private async payRestore(): Promise<HoldReason | undefined> {
    return this.owesRestore === undefined ? undefined : this.putBack(this.owesRestore.isSent)
  }

  /** Watch for an event from now on. */
  private expect(fits: Expectation['fits']): { within: (ms: number) => Promise<boolean>; arrived: () => ModEvent | undefined; end: () => void } {
    const expectation: Expectation = { fits, arrived: undefined, wake: () => {} }
    this.expected.push(expectation)
    return {
      within: ms => new Promise((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          resolve(expectation.arrived !== undefined)
        }
        const timer = setTimeout(done, ms)
        expectation.wake = done
        if (expectation.arrived !== undefined) done()
      }),
      arrived: () => expectation.arrived,
      end: () => { this.expected = this.expected.filter(other => other !== expectation) },
    }
  }
}
