/**
 * The worker's requests that wait for the user. Each request of the CLI is one
 * {@link AskGroup}: a permission is one ask, and an `AskUserQuestion` with
 * several questions is one ask per question, answered to the CLI together.
 *
 * A request leaves the book when it is decided here, and also when the worker
 * reports that it is over ({@link AskBook.close}). A decision on one that has
 * left changes nothing, whoever it comes from.
 *
 * @module talk/worker-asks
 */

import { spokenRequest } from './spoken-request.ts'
import type { Ask, WorkerCallbacks } from './worker.ts'
import { answerFor, permissionText, questionsOf } from './worker-text.ts'

/** A request as the CLI makes it. */
export interface AskRequest {
  /** The request's id, unique within the session. */
  id: string
  tool: string
  input: Record<string, unknown>
  /** Why it is asked, in the CLI's words. */
  reason?: unknown
}

/** The CLI request behind one or more asks. */
export interface AskGroup {
  request: AskRequest
  asks: Ask[]
  /** Answers so far, by question text. */
  answers: Record<string, string>
}

/** What the CLI is told about a request; `input` is present when it changes what the tool is called with. */
export type AskDecision =
  | { behavior: 'allow'; answered: boolean; input: Record<string, unknown> }
  | { behavior: 'deny'; message: string }

/** What {@link AskBook} needs from its worker. */
export interface AskBookOptions extends Pick<WorkerCallbacks, 'onAsk' | 'onAskClosed'> {
  /** The folder the worker works in, as the worker knows it. */
  cwd: string
  /** Tell the CLI; the group has not left the book yet. */
  respond: (request: AskRequest, decision: AskDecision) => void
  /** The set of open asks changed. */
  onChange: () => void
}

/** The requests waiting for the user. */
export class AskBook {
  private readonly options: AskBookOptions
  private groups: AskGroup[] = []

  constructor(options: AskBookOptions) {
    this.options = options
  }

  /** The open asks, oldest first. */
  get asks(): Ask[] {
    return this.groups.flatMap(group => group.asks)
  }

  /** The CLI requests behind them, oldest first. */
  get requests(): AskRequest[] {
    return this.groups.map(group => group.request)
  }

  /**
   * Take a request. One that asks nothing is refused at once.
   * @param request - the CLI's request.
   */
  open(request: AskRequest): void {
    const openedAt = Date.now()
    const { id, tool, input, reason } = request
    const asks: Ask[] = tool === 'AskUserQuestion'
      ? questionsOf(input).map(({ question, header, options }, index) => ({
          askId: `${id}.${index}`,
          kind: 'question',
          title: header,
          detail: question,
          ...(options.length === 0 ? {} : { options }),
          openedAt,
        }))
      : [{ askId: id, kind: 'permission', ...permissionText({ tool_name: tool, input, decision_reason: reason }), spoken: spokenRequest(tool, input, this.options.cwd), openedAt }]
    if (asks.length === 0) {
      this.options.respond(request, { behavior: 'deny', message: 'The question was empty.' })
      return
    }
    this.groups.push({ request, asks, answers: {} })
    for (const ask of asks) this.options.onAsk(ask)
  }

  /**
   * Allow or refuse a request.
   * @param askId - the request; refusing a question declines to answer it.
   * @param allow - the user's decision.
   * @returns false when no such request is open, or a question was "allowed" without an answer.
   */
  decide(askId: string, allow: boolean): boolean {
    const found = this.find(askId)
    if (found === undefined || (allow && found.ask.kind === 'question')) return false
    this.respond(found.group, allow
      ? { behavior: 'allow', answered: false, input: found.group.request.input }
      : { behavior: 'deny', message: found.ask.kind === 'question' ? 'The user declined to answer.' : 'The user said no.' })
    return true
  }

  /**
   * Answer a question. The CLI is told once every question of its request has an answer.
   * @param askId - the question.
   * @param answers - see {@link answerFor}.
   * @returns false when no such question is open or the answer is empty.
   */
  answer(askId: string, answers: unknown): boolean {
    const found = this.find(askId)
    if (found === undefined || found.ask.kind !== 'question') return false
    const { ask, group } = found
    const answer = answerFor(answers, ask.detail, ask.options ?? [])
    if (answer === undefined) return false
    group.answers[ask.detail] = answer
    if (group.asks.length === 1) {
      this.respond(group, { behavior: 'allow', answered: true, input: { ...group.request.input, answers: group.answers } })
      return true
    }
    group.asks = group.asks.filter(other => other !== ask)
    this.options.onAskClosed(askId)
    this.options.onChange()
    return true
  }

  /**
   * Drop a request that is over without a decision made here.
   * @param id - the CLI's id for it; an unknown one is ignored.
   * @returns whether it was open.
   */
  close(id: string): boolean {
    const group = this.groups.find(candidate => candidate.request.id === id)
    if (group === undefined) return false
    this.groups = this.groups.filter(other => other !== group)
    for (const ask of group.asks) this.options.onAskClosed(ask.askId)
    return true
  }

  /** Drop every request. */
  closeAll(): void {
    for (const { id } of this.requests) this.close(id)
  }

  private respond(group: AskGroup, decision: AskDecision): void {
    this.options.respond(group.request, decision)
    this.close(group.request.id)
    this.options.onChange()
  }

  private find(askId: string): { ask: Ask; group: AskGroup } | undefined {
    for (const group of this.groups) {
      const ask = group.asks.find(candidate => candidate.askId === askId)
      if (ask !== undefined) return { ask, group }
    }
    return undefined
  }
}
