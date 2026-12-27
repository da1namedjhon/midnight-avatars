/**
 * The agents the live voice session's worker has started, for the pane that lists
 * them and the badge that counts them: how each stands, which one is on show in
 * place of the worker itself, and what was read of what each did.
 *
 * The host names the agents on its event stream, with the times they started and
 * ended; the page counts the seconds between by itself ({@link hostNow}). What an
 * agent does is asked for ({@link followAgent}), and only for the one on show. It
 * is module state, and apart from the store in `voice-live.ts`, for the reasons
 * the worker's log is; the list stays when voice ends here, so what was read stays
 * readable.
 */

import { VoiceHostError } from './voice-live-host.ts'
import type { AgentLogPage, AgentState, HelperBatch, WorkerHelper, WorkerStatus } from './voice-live-host.ts'
import { keepEntries, NO_ENTRIES } from './voice-live-log.ts'
import type { KeptEntries } from './voice-live-log.ts'

/** Where an agent stands here; `left` for one that was running when voice ended on this page, while the host kept it. */
export type LiveAgentState = AgentState | 'left'

/** One agent, running or over. */
export interface LiveAgent extends WorkerHelper {
  readonly state: LiveAgentState
  /** When it ended, or was left, on the host's clock; absent while it runs, and from an older host. */
  readonly endedAt?: number
}

/** The agents of the session, or of the last one once voice has ended. */
export interface AgentsView {
  /** The running ones, oldest first, then the ones that are over, the last to end first. */
  readonly agents: readonly LiveAgent[]
  /** How many more are running than {@link agents} holds. */
  readonly moreRunning: number
  /** How many more are over, whose logs the host has dropped. */
  readonly moreEnded: number
  /** The latest ones that ran beside one another; absent before the first, and from an older host. */
  readonly batch?: HelperBatch
  /** The agent on show; '' for the worker itself. */
  readonly chosen: string
}

/** What was read of one agent. */
export interface AgentLog extends KeptEntries {
  /** Whether the host has answered for it at all. */
  readonly read: boolean
  /** Why the last request failed; '' once one has not. */
  readonly problem: string
}

/** How long after one answer the next request goes out. */
export const POLL_MS = 1_000

const NONE: AgentsView = { agents: [], moreRunning: 0, moreEnded: 0, chosen: '' }
const UNREAD: AgentLog = { ...NO_ENTRIES, read: false, problem: '' }

let state = NONE
let logs: ReadonlyMap<string, AgentLog> = new Map()
/**
 * How far the host's clock is ahead of the page's, in ms, as the session's reports
 * tell it; null before one has. Each arrives a little late, which only makes the
 * difference look smaller, so the largest one seen is the nearest to the truth.
 */
let ahead: number | null = null
const listeners = new Set<() => void>()

/**
 * The agents as they stand.
 * @returns the snapshot, unchanged in identity until one of them moves.
 */
export function getLiveAgents(): AgentsView {
  return state
}

/**
 * What was read of one agent.
 * @param id - the agent.
 * @returns the snapshot, unchanged in identity until more is read.
 */
export function getAgentLog(id: string): AgentLog {
  return logs.get(id) ?? UNREAD
}

/**
 * Subscribe to the agents and to what is read of them.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeLiveAgents(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function changed(): void {
  for (const listener of [...listeners]) listener()
}

function setLog(id: string, log: AgentLog): void {
  logs = new Map(logs).set(id, log)
  changed()
}

/**
 * What the host's clock says now, for the time an agent has been running.
 * @returns epoch ms.
 */
export function hostNow(): number {
  return Date.now() + (ahead ?? 0)
}

/** The end of an agent of which the host has not said when it ended; none when it does not tell times. */
function endedNow(startedAt: number | undefined): { endedAt?: number } {
  return startedAt === undefined ? {} : { endedAt: hostNow() }
}

/** A voice session has started: forget the last one's agents and show the worker itself. */
export function beginLiveAgents(): void {
  state = NONE
  logs = new Map()
  ahead = null
  changed()
}

/**
 * Take the agents off the worker's report. The one on show is kept when the
 * report no longer has it, so its log does not go while it is being read.
 * @param worker - the report.
 */
export function noteLiveAgents(worker: WorkerStatus): void {
  const { helpers = [], moreHelpers: moreRunning = 0, endedHelpers = [], moreEndedHelpers = 0, batch, now } = worker
  if (now !== undefined) ahead = Math.max(ahead ?? -Infinity, now - Date.now())
  const agents: LiveAgent[] = [...helpers.map(helper => ({ ...helper, state: 'running' as const })), ...endedHelpers]
  let moreEnded = moreEndedHelpers
  const { chosen } = state
  const before = state.agents.find(agent => agent.id === chosen)
  if (before !== undefined && !agents.some(agent => agent.id === chosen)) {
    agents.push(before.state === 'running' ? { ...before, state: 'done', ...endedNow(before.startedAt) } : before)
    // The host counts it among those it has dropped.
    moreEnded = Math.max(0, moreEnded - 1)
  }
  const next: AgentsView = { agents, moreRunning, moreEnded, chosen, ...batch === undefined ? {} : { batch } }
  if (JSON.stringify(next) === JSON.stringify(state)) return
  logs = new Map([...logs].filter(([id]) => agents.some(agent => agent.id === id)))
  state = next
  changed()
}

/**
 * Voice has ended here, and nothing more is heard of the agents.
 * @param over - whether the session ends on the host as well, and with it every agent that runs.
 */
export function endLiveAgents(over: boolean): void {
  const { batch } = state
  const running = over ? 'stopped' : 'left'
  state = {
    ...state,
    agents: state.agents.map(agent => agent.state === 'running' ? { ...agent, state: running, ...endedNow(agent.startedAt) } : agent),
    moreRunning: 0,
    moreEnded: state.moreEnded + state.moreRunning,
    // The host's own end of it stands, if it had one.
    ...batch === undefined ? {} : { batch: { endedAt: hostNow(), ...batch } },
  }
  changed()
}

/**
 * Put an agent, or the worker itself, on show.
 * @param id - the agent; '' for the worker.
 */
export function showLiveAgent(id: string): void {
  if (state.chosen === id) return
  state = { ...state, chosen: id }
  changed()
}

/**
 * Read what an agent does for as long as it runs: once now, and again a moment
 * after each answer. An agent that is over is read once. A request that fails is
 * made again, unless the host has said that no later one can succeed.
 * @param id - the agent.
 * @param read - asks the host for the entries after one, until the signal gives the request up.
 * @returns stops the reading and gives up a request that is under way.
 */
export function followAgent(id: string, read: (after: number, signal: AbortSignal) => Promise<AgentLogPage>): () => void {
  const stopped = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const poll = async (): Promise<void> => {
    try {
      const page = await read(getAgentLog(id).entries.at(-1)?.id ?? 0, stopped.signal)
      if (stopped.signal.aborted) return
      const log = getAgentLog(id)
      const kept = keepEntries(log, page.entries)
      if (kept !== log || !log.read || log.problem !== '') setLog(id, { entries: kept.entries, chars: kept.chars, read: true, problem: '' })
      // The stream can still list as running an agent that has just ended, and may be continued.
      if (page.state !== 'running' && state.agents.find(agent => agent.id === id)?.state !== 'running') return
    } catch (error) {
      if (stopped.signal.aborted) return
      setLog(id, { ...getAgentLog(id), problem: error instanceof Error ? error.message : String(error) })
      if (error instanceof VoiceHostError && error.fatal) return
    }
    timer = setTimeout(() => { void poll() }, POLL_MS)
  }
  void poll()
  return () => {
    stopped.abort()
    clearTimeout(timer)
  }
}
