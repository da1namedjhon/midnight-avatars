/**
 * The worker's helpers (sub-agents): which are running, how the others ended,
 * and what each of them did. `worker.ts` reads the CLI's lines and reports here
 * what they say about a helper.
 *
 * ## Which line belongs to which helper
 *
 * A helper is one task of the CLI, and the task's id is the `agent_id` of every
 * message the helper sends, those of a helper that another helper started
 * included. `parent_tool_use_id` is no such key: it stays the call that first
 * started the helper, while a helper that is given more work later is started
 * again, under the same id, by another call.
 *
 * What a helper was asked to do is the `prompt` of its start line. Claude Code
 * 2.1.355 writes that line before any message of the helper. Should a message
 * come first, it is kept aside until the start line has come, and then follows
 * the prompt.
 *
 * ## Times
 *
 * Times are epoch ms on this host's clock. A helper has the start of its latest
 * run, and that run's end once it is over: one that is given more work counts
 * from zero again, as Claude Code counts it. A client whose clock may differ
 * compares them with {@link HelpersView.now}.
 *
 * The helpers that ran beside one another are a {@link BatchView | batch}: it
 * begins when a helper starts while none runs, takes in all that start before it
 * is over, and is over when none of them runs any more.
 *
 * ## Bounds
 *
 * A running helper is always kept. Of those that are over the last
 * {@link MAX_ENDED} are, for as long as the session lasts, and all logs together
 * hold at most {@link LOGS_MAX_CHARS}: the helpers that have been over longest go
 * first, then the oldest entries of the longest log.
 *
 * @module talk/worker-helpers
 */

import { clipLine } from './prompt.ts'
import { WorkerLog } from './worker-log.ts'
import type { WorkerLogEntry, WorkerLogKind } from './worker-log.ts'

/** How a helper ended. */
export type HelperEnd = 'done' | 'failed' | 'stopped'

/** One helper as the client shows it. */
export interface HelperView {
  /** The CLI's id for it. */
  id: string
  /** What it was started for, shortened. */
  description: string
  /** The kind of helper, such as `Explore`. */
  type?: string
  /** The full name of the model it runs on, once a message of its own has said so. */
  model?: string
  /** When its latest run started. */
  startedAt: number
}

/** A helper that is over. */
export interface EndedHelperView extends HelperView {
  state: HelperEnd
  /** When it ended. */
  endedAt: number
}

/** The latest batch of helpers; see the module header. */
export interface BatchView {
  /** How many helpers it has had. */
  count: number
  startedAt: number
  /** When the last of them ended; absent while one runs. */
  endedAt?: number
}

/** The helpers' part of the worker's state. A field that would be empty is absent. */
export interface HelpersView {
  /** The helpers running now, oldest first. */
  helpers?: HelperView[]
  /** How many more are running than `helpers` lists. */
  moreHelpers?: number
  /** The helpers that are over and still have a log, the last one to end first. */
  endedHelpers?: EndedHelperView[]
  /** How many more are over, whose logs are gone. */
  moreEndedHelpers?: number
  batch?: BatchView
  /** What this host's clock says as the view is made; present whenever a helper is listed. */
  now?: number
}

/** What a client that has a helper's log on show is sent. */
export interface HelperLogView {
  state: 'running' | HelperEnd
  /** The entries it does not have yet, oldest first. */
  entries: WorkerLogEntry[]
}

/** What a line of the CLI says about a helper; what it leaves out is undefined. */
export interface HelperFacts {
  description: string | undefined
  type: string | undefined
  /** The helper that started it; undefined when the turn did, too. */
  caller: string | undefined
  /** What it is to do; only a start line has it. */
  prompt: string | undefined
}

/** A helper and what is known of it. */
interface Helper {
  description: string
  type: string | undefined
  model: string | undefined
  caller: string | undefined
  /** It has been listed as a background task, so only that list says when it is over. */
  background: boolean
  /** The prompt it is working on is in its log. */
  prompted: boolean
  /** How the CLI said it ended. In the background it can still be listed then. */
  outcome: HelperEnd | undefined
  startedAt: number
  log: WorkerLog
}

/** Some helpers that ran beside one another; see the module header. */
interface Batch {
  /** By id, so that one given more work within it counts once. */
  ids: Set<string>
  startedAt: number
  /** Undefined while one of them runs. */
  endedAt: number | undefined
}

/** Longest description shown to the client. */
const DESCRIPTION_CAP = 80
/** Longest name of a model or of a kind of helper. */
const NAME_CAP = 60
/** Most running helpers listed for the client; the others are only counted. */
const MAX_LISTED = 12
/** Most helpers kept after their end. */
export const MAX_ENDED = 12
/** Most characters all helpers' logs may take as JSON between them. */
export const LOGS_MAX_CHARS = 1_000_000
/** Most senders not known to be helpers whose messages are kept aside. */
const MAX_UNNAMED = 4

/** The last entry of a helper's log, by how it ended. */
const END_TEXT: Readonly<Record<HelperEnd, string>> = { done: 'Finished', failed: 'Failed', stopped: 'Stopped' }

/** The helpers of one session. */
export class Helpers {
  /** By id, in the order they started. */
  private readonly running = new Map<string, Helper>()
  /** By id, in the order they ended. */
  private readonly ended = new Map<string, { helper: Helper; end: HelperEnd; endedAt: number }>()
  /** How many ended helpers have been dropped. */
  private dropped = 0
  /** The latest batch; undefined until a helper has run. */
  private batch: Batch | undefined
  /** The logs of senders that no line has named as a helper yet. */
  private readonly unnamed = new Map<string, WorkerLog>()

  /**
   * The state for the client.
   * @returns the running helpers and those still kept after their end.
   */
  view(): HelpersView {
    const helpers = [...this.running].slice(0, MAX_LISTED).map(([id, helper]) => shown(id, helper))
    const endedHelpers = [...this.ended].reverse().map(([id, { helper, end, endedAt }]) => ({ ...shown(id, helper), state: end, endedAt }))
    return {
      ...(helpers.length === 0 ? {} : { helpers }),
      ...(this.running.size === helpers.length ? {} : { moreHelpers: this.running.size - helpers.length }),
      ...(endedHelpers.length === 0 ? {} : { endedHelpers }),
      ...(this.dropped === 0 ? {} : { moreEndedHelpers: this.dropped }),
      ...(this.batch === undefined ? {} : { batch: batchView(this.batch) }),
      ...(helpers.length + endedHelpers.length === 0 ? {} : { now: Date.now() }),
    }
  }

  /** The helpers running now, by id, those the view only counts included. */
  get runningIds(): string[] {
    return [...this.running.keys()]
  }

  /**
   * What one helper did.
   * @param id - the helper.
   * @param after - the newest entry the client has; 0 for none.
   * @returns its state and the entries after that one, or undefined when no such helper is kept.
   */
  log(id: string, after: number): HelperLogView | undefined {
    const ended = this.ended.get(id)
    const helper = this.running.get(id) ?? ended?.helper
    return helper && { state: ended?.end ?? 'running', entries: helper.log.entries.filter(entry => entry.id > after) }
  }

  /**
   * Take a helper from a line that names it. The start line and the background
   * list come in either order. One that was over is running again when it is
   * named again, and its log goes on.
   * @param id - the helper.
   * @param facts - what the line says about it.
   * @param listed - whether the line is the background list.
   */
  note(id: string, facts: HelperFacts, listed: boolean): void {
    const helper = this.running.get(id) ?? this.begin(id)
    if (facts.description !== undefined) helper.description = clipLine(facts.description, DESCRIPTION_CAP)
    if (facts.type !== undefined) helper.type = clipLine(facts.type, NAME_CAP)
    helper.caller = facts.caller ?? helper.caller
    helper.background ||= listed
    if (listed) return
    if (facts.prompt !== undefined && !helper.prompted) {
      helper.prompted = true
      helper.log.add('task', facts.prompt)
    }
    this.takeEarly(id, helper)
    this.makeRoom()
  }

  /**
   * Take something a sender did. What still arrives from a helper that is over
   * is left out: it was stopped while a tool ran, and its last entry says so.
   * @param id - the sender.
   * @param kind - what it is.
   * @param text - its text, neither cleaned nor clipped yet.
   * @param detail - its detail, treated the same way.
   */
  add(id: string, kind: WorkerLogKind, text: string, detail?: string): void {
    if (this.ended.has(id)) return
    const helper = this.running.get(id)
    if (helper !== undefined) this.takeEarly(id, helper)
    const log = helper?.log ?? this.unnamed.get(id) ?? new WorkerLog()
    log.add(kind, text, detail)
    if (helper === undefined) {
      this.unnamed.set(id, log)
      const [oldest] = this.unnamed.keys()
      if (this.unnamed.size > MAX_UNNAMED && oldest !== undefined) this.unnamed.delete(oldest)
    }
    this.makeRoom()
  }

  /**
   * Take the model that one of a helper's messages names.
   * @param id - the sender.
   * @param model - the model's full name.
   */
  setModel(id: string, model: string): void {
    const helper = this.running.get(id)
    if (helper !== undefined) helper.model = clipLine(model, NAME_CAP)
  }

  /**
   * Take the CLI's word for how a helper ended. One in the foreground is over
   * with it.
   * @param id - the helper.
   * @param outcome - how it ended.
   */
  setOutcome(id: string, outcome: HelperEnd): void {
    const helper = this.running.get(id)
    if (helper === undefined) return
    helper.outcome = outcome
    if (!helper.background) this.end(id, helper, outcome)
  }

  /**
   * Forget a sender that turned out to be no helper.
   * @param id - the sender.
   */
  forget(id: string): void {
    this.unnamed.delete(id)
    if (!this.running.delete(id) || this.batch === undefined) return
    this.batch.ids.delete(id)
    if (this.batch.ids.size === 0) this.batch = undefined
    else if (this.running.size === 0) this.batch.endedAt = Date.now()
  }

  /**
   * End the helpers that are over, whether or not a line said so: in the
   * background when they are no longer listed, in the foreground when what they
   * hold up is over.
   * @param listed - whether a helper is on the background list.
   * @param turnRunning - whether the turn is still running.
   * @param otherwise - how a helper ended when neither the CLI nor the end of its caller tells.
   */
  dropEnded(listed: (id: string) => boolean, turnRunning: boolean, otherwise: HelperEnd): void {
    const before = new Map(this.running)
    for (const [id, helper] of before) {
      // A caller started before what it called, so it has been decided on by now.
      const caller = helper.caller !== undefined && before.has(helper.caller) ? helper.caller : undefined
      const held = caller === undefined ? turnRunning : this.running.has(caller)
      if (helper.background ? listed(id) : held) continue
      this.end(id, helper, this.ended.get(caller ?? '')?.end ?? otherwise)
    }
  }

  /**
   * End every running helper, because the process they ran in is gone.
   * @param end - how they ended.
   * @param reason - why, for their logs; '' for no entry of its own.
   */
  endAll(end: HelperEnd, reason: string): void {
    for (const [id, helper] of [...this.running]) {
      this.takeEarly(id, helper)
      helper.log.add('error', reason)
      this.end(id, helper, end)
    }
    this.unnamed.clear()
  }

  /** Put a helper among the running ones, with the log it has when it ran before. */
  private begin(id: string): Helper {
    const earlier = this.ended.get(id)?.helper
    this.ended.delete(id)
    const startedAt = Date.now()
    if (this.batch === undefined || this.running.size === 0) this.batch = { ids: new Set(), startedAt, endedAt: undefined }
    this.batch.ids.add(id)
    const helper: Helper = {
      description: earlier?.description ?? 'a task', type: earlier?.type, model: earlier?.model, log: earlier?.log ?? new WorkerLog(),
      caller: undefined, background: false, prompted: false, outcome: undefined, startedAt,
    }
    this.running.set(id, helper)
    return helper
  }

  private end(id: string, helper: Helper, otherwise: HelperEnd): void {
    const end = helper.outcome ?? otherwise
    this.takeEarly(id, helper)
    helper.log.add('done', END_TEXT[end])
    const endedAt = Date.now()
    this.running.delete(id)
    this.ended.set(id, { helper, end, endedAt })
    if (this.batch !== undefined && this.running.size === 0) this.batch.endedAt = endedAt
    this.makeRoom()
  }

  /** Move what a helper did before a line named it into its log. */
  private takeEarly(id: string, helper: Helper): void {
    for (const { kind, text, detail } of this.unnamed.get(id)?.entries ?? []) helper.log.add(kind, text, detail)
    this.unnamed.delete(id)
  }

  /** Bring what is kept back within the bounds in the module header. */
  private makeRoom(): void {
    const logs = (): WorkerLog[] => [
      ...[...this.running.values()].map(({ log }) => log), ...[...this.ended.values()].map(({ helper }) => helper.log), ...this.unnamed.values(),
    ]
    let size = logs().reduce((total, log) => total + log.size, 0)
    for (const [id, { helper }] of this.ended) {
      if (this.ended.size <= MAX_ENDED && size <= LOGS_MAX_CHARS) return
      this.ended.delete(id)
      this.dropped += 1
      size -= helper.log.size
    }
    while (size > LOGS_MAX_CHARS) {
      const longest = logs().reduce((most, log) => log.size > most.size ? log : most)
      size -= longest.size
      longest.dropOldest()
      size += longest.size
    }
  }
}

/** What the client sees of a helper. */
function shown(id: string, { description, type, model, startedAt }: Helper): HelperView {
  return { id, description, ...(type === undefined ? {} : { type }), ...(model === undefined ? {} : { model }), startedAt }
}

/** What the client sees of a batch. */
function batchView({ ids, startedAt, endedAt }: Batch): BatchView {
  return { count: ids.size, startedAt, ...(endedAt === undefined ? {} : { endedAt }) }
}
