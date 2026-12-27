/**
 * The requests of a Claude Code in a terminal. Each waits in its hook and on the
 * screen at once, and the first answer counts.
 *
 * One answered on the screen gives no sign of its own, and its hook goes on
 * waiting. So a request is taken for answered when the call it is about has run,
 * and when the worker finds that it cannot be waiting any more
 * ({@link TerminalAsks.closeOf}). Its hook is then let go without a decision,
 * which changes nothing on the screen.
 *
 * Requests and the mod's events come on two streams, and either can be late. So
 * what ends a request is compared with it by the times both were written at: the
 * end of one turn must not close a request of the next.
 *
 * @module talk/terminal-asks
 */

import { AskBook } from './worker-asks.ts'
import type { AskDecision, AskRequest } from './worker-asks.ts'
import { record, text } from './worker-text.ts'
import type { Ask, WorkerCallbacks } from './worker.ts'

/** What {@link TerminalAsks} needs from its worker. */
export interface TerminalAsksOptions extends Pick<WorkerCallbacks, 'onAsk' | 'onAskClosed'> {
  /** The folder Claude Code works in, as it knows it. */
  cwd: string
  /** Have a waiting hook print something; `{}` decides nothing. */
  answer: (id: string, output: Record<string, unknown>) => void
  /** The set of open asks changed. */
  onChange: () => void
}

/** A tool call whose end has not come. */
interface Call {
  /** The helper that made it; undefined for Claude itself. */
  agentId: string | undefined
  tool: string
  input: string
}

/** The tools that run a shell command. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell'])

/** What a permission hook prints to decide. */
function hookOutput(decision: Record<string, unknown>): Record<string, unknown> {
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }
}

/** The open requests of one terminal. */
export class TerminalAsks {
  private readonly options: TerminalAsksOptions
  private readonly book: AskBook
  private readonly calls = new Map<string, Call>()
  /** Who made each open request, and about which call. */
  private readonly askers = new Map<string, { agentId: string | undefined; call: string | undefined; at: number }>()
  /** When the last turn of each helper, and Claude's own, ended. */
  private readonly ends = new Map<string | undefined, number>()

  constructor(options: TerminalAsksOptions) {
    this.options = options
    this.book = new AskBook({
      cwd: options.cwd,
      onAsk: options.onAsk,
      onAskClosed: options.onAskClosed,
      respond: (request, decision) => { this.respond(request, decision) },
      onChange: options.onChange,
    })
  }

  /** Requests waiting for the user, oldest first. */
  get asks(): Ask[] {
    return this.book.asks
  }

  /** The shell command Claude itself runs and waits for; undefined when there is none. */
  get ownCommand(): string | undefined {
    const call = [...this.calls.values()].find(({ agentId, tool }) => agentId === undefined && SHELL_TOOLS.has(tool))
    return call === undefined ? undefined : text(record(JSON.parse(call.input))['command'])
  }

  /**
   * Whether Claude itself waited for an answer, and not only a helper.
   * @param at - when.
   * @returns whether a request made by then is still open.
   */
  hadOwn(at: number): boolean {
    return [...this.askers.values()].some(asker => asker.agentId === undefined && asker.at <= at)
  }

  /**
   * See `VoiceWorker.decide`.
   * @param askId - the request.
   * @param allow - the user's decision.
   * @returns whether it was taken.
   */
  decide(askId: string, allow: boolean): boolean {
    return this.book.decide(askId, allow)
  }

  /**
   * See `VoiceWorker.answer`.
   * @param askId - the question.
   * @param answers - the user's answer.
   * @returns whether it was taken.
   */
  answer(askId: string, answers: unknown): boolean {
    return this.book.answer(askId, answers)
  }

  /**
   * A tool was called. Its request, if it needs one, comes after this.
   * @param id - the call.
   * @param agentId - the helper that made it; undefined for Claude itself.
   * @param tool - the tool's name.
   * @param input - the call's input.
   */
  onCall(id: string, agentId: string | undefined, tool: string, input: Record<string, unknown>): void {
    this.calls.set(id, { agentId, tool, input: JSON.stringify(input) })
  }

  /**
   * A tool call is over, so a request about it has been answered.
   * @param id - the call.
   */
  onCallDone(id: string): void {
    this.calls.delete(id)
    for (const [request, { call }] of [...this.askers]) if (call === id) this.release(request)
  }

  /**
   * Take a request from the hook.
   * @param id - the hook's id for it.
   * @param request - the hook's input.
   * @param at - when the hook wrote it.
   */
  open(id: string, request: Record<string, unknown>, at: number): void {
    const agentId = text(request['agent_id'])
    if (at <= (this.ends.get(agentId) ?? 0)) {
      this.options.answer(id, {})
      return
    }
    const tool = text(request['tool_name']) ?? 'a tool'
    const input = record(request['tool_input'])
    const taken = new Set([...this.askers.values()].map(({ call }) => call))
    const calls = [...this.calls].filter(([call, made]) => made.agentId === agentId && made.tool === tool && !taken.has(call))
    // The mod shortens a very long input, so an exact match may be missing.
    const call = calls.find(([, made]) => made.input === JSON.stringify(input)) ?? calls[0]
    this.askers.set(id, { agentId, call: call?.[0], at })
    this.book.open({ id, tool, input })
  }

  /**
   * Close the requests of one helper, or Claude's own, because they cannot be waiting any more.
   * @param agentId - the helper; undefined for Claude itself.
   * @param at - since when; later requests stay open.
   * @returns whether one of them was closed without its call having run.
   */
  closeOf(agentId: string | undefined, at: number): boolean {
    let isUnrun = false
    for (const [id, asker] of [...this.askers]) {
      if (asker.agentId !== agentId || asker.at > at) continue
      isUnrun ||= asker.call !== undefined && this.calls.has(asker.call)
      this.release(id)
    }
    return isUnrun
  }

  /**
   * The turn of one helper, or Claude's own, is over, and with it every call and
   * request made in it. A call that was interrupted gets no end of its own.
   * @param agentId - the helper; undefined for Claude itself.
   * @param at - when it ended.
   */
  onTurnEnd(agentId: string | undefined, at: number): void {
    this.ends.set(agentId, at)
    this.closeOf(agentId, at)
    for (const [id, call] of [...this.calls]) if (call.agentId === agentId) this.calls.delete(id)
  }

  /**
   * Refuse a request because the work is being stopped, which ends the turn it belongs to.
   * @param id - the hook's id for it, whether it has been taken or not.
   */
  turnDown(id: string): void {
    this.options.answer(id, hookOutput({ behavior: 'deny', message: 'The user stopped the work.', interrupt: true }))
    this.drop(id)
  }

  /** Refuse every open request, as {@link TerminalAsks.turnDown} does. */
  turnDownAll(): void {
    for (const id of [...this.askers.keys()]) this.turnDown(id)
  }

  /**
   * Forget a request whose hook has ended.
   * @param id - the hook's id for it.
   */
  drop(id: string): void {
    this.askers.delete(id)
    this.book.close(id)
  }

  /** Forget everything, because the terminal is gone. */
  clear(): void {
    this.calls.clear()
    this.ends.clear()
    this.askers.clear()
    this.book.closeAll()
  }

  /** Let a hook go that needs no answer any more. */
  private release(id: string): void {
    this.options.answer(id, {})
    this.drop(id)
  }

  /** Pass on what the user decided through the voice agent. */
  private respond({ id }: AskRequest, decision: AskDecision): void {
    this.askers.delete(id)
    // An unchanged input is left out, so that an approval can only be of what was asked.
    this.options.answer(id, hookOutput(decision.behavior === 'deny' ? { ...decision } : { behavior: 'allow', ...(decision.answered ? { updatedInput: decision.input } : {}) }))
  }
}
