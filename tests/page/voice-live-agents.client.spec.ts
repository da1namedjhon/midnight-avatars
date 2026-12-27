// The worker's agents as the page keeps them: what the reports change, how long
// what was read is kept, and when the reading of one starts, repeats and stops.
// It is module state, so each case imports a fresh module graph.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentLogPage, WorkerLogEntry, WorkerStatus } from '../../page/voice-live-host.ts'

type Agents = typeof import('../../page/voice-live-agents.ts')
let agents: Agents
let hostError: typeof import('../../page/voice-live-host.ts').VoiceHostError

const named = (id: string) => ({ id, description: `do ${id}`, type: '', model: '' })
const ended = (id: string, state: 'done' | 'failed' | 'stopped' = 'done') => ({ ...named(id), state })
const report = (patch: Partial<WorkerStatus>): void => {
  agents.noteLiveAgents({ state: 'working', task: '', activity: '', sessionId: '', cwd: '', ...patch })
}
const listed = (): string[] => agents.getLiveAgents().agents.map(agent => `${agent.id} ${agent.state}`)
const entry = (id: number, text = 'x'): WorkerLogEntry => ({ id, kind: 'output', text, detail: '' })
const read = (id: string): number[] => agents.getAgentLog(id).entries.map(one => one.id)

/** One request, and the two ways it can come back. */
interface Asked {
  after: number
  signal: AbortSignal
  answer: (page: AgentLogPage) => Promise<void>
  fail: (error: Error) => Promise<void>
}

/** A host whose requests a case answers one by one. */
function asking() {
  const asked: Asked[] = []
  return {
    asked,
    read: (after: number, signal: AbortSignal) => new Promise<AgentLogPage>((resolve, reject) => {
      asked.push({
        after, signal,
        answer: async (page) => { resolve(page); await vi.advanceTimersByTimeAsync(0) },
        fail: async (error) => { reject(error); await vi.advanceTimersByTimeAsync(0) },
      })
    }),
  }
}

beforeEach(async () => {
  vi.resetModules()
  agents = await import('../../page/voice-live-agents.ts')
  hostError = (await import('../../page/voice-live-host.ts')).VoiceHostError
  vi.useFakeTimers()
  agents.beginLiveAgents()
})

afterEach(() => { vi.useRealTimers() })

describe('the list', () => {
  it('has the running ones first, and moves one behind them when it ends', () => {
    report({ helpers: [named('a'), named('b')], endedHelpers: [ended('z')] })
    expect(listed()).toEqual(['a running', 'b running', 'z done'])
    report({ helpers: [named('b')], endedHelpers: [ended('a', 'failed'), ended('z')], moreEndedHelpers: 1, moreHelpers: 2 })
    expect(listed()).toEqual(['b running', 'a failed', 'z done'])
    expect(agents.getLiveAgents()).toMatchObject({ moreRunning: 2, moreEnded: 1 })
  })

  it('tells nobody about a report that changes nothing in it', () => {
    const heard = vi.fn()
    agents.subscribeLiveAgents(heard)
    report({ helpers: [named('a')], activity: 'one' })
    report({ helpers: [named('a')], activity: 'two' })
    expect(heard).toHaveBeenCalledTimes(1)
    report({ helpers: [{ ...named('a'), model: 'claude-haiku-5-5' }] })
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('keeps the one on show when the report no longer has it, until another is chosen', () => {
    report({ helpers: [named('a')], endedHelpers: [ended('b', 'failed')] })
    agents.showLiveAgent('b')
    report({ helpers: [named('a')], moreEndedHelpers: 3 })
    expect(listed()).toEqual(['a running', 'b failed'])
    expect(agents.getLiveAgents().moreEnded).toBe(2)
    agents.showLiveAgent('a')
    report({})
    expect(listed()).toEqual(['a done'])
  })

  it.each([
    ['stopped when the session ends', true, 'a stopped'],
    ['left when it goes on at the host', false, 'a left'],
  ])('calls the running ones %s, and forgets them all when voice starts again', (_what, over, a) => {
    report({ helpers: [named('a')], endedHelpers: [ended('b')], moreHelpers: 1, moreEndedHelpers: 1 })
    agents.showLiveAgent('b')
    agents.endLiveAgents(over)
    expect(listed()).toEqual([a, 'b done'])
    expect(agents.getLiveAgents()).toMatchObject({ moreRunning: 0, moreEnded: 2, chosen: 'b' })
    agents.beginLiveAgents()
    expect(agents.getLiveAgents()).toEqual({ agents: [], moreRunning: 0, moreEnded: 0, chosen: '' })
  })
})

describe('the times', () => {
  const T0 = Date.UTC(2026, 11, 22, 17)
  beforeEach(() => { vi.setSystemTime(T0) })

  it('go by the host’s clock, however far off the page’s is', () => {
    expect(agents.hostNow()).toBe(T0)
    report({ now: T0 - 5_000 })
    expect(agents.hostNow()).toBe(T0 - 5_000)
    vi.setSystemTime(T0 + 2_000)
    expect(agents.hostNow()).toBe(T0 - 3_000)
    // The next session can be another host's.
    agents.beginLiveAgents()
    expect(agents.hostNow()).toBe(T0 + 2_000)
  })

  it('are not set back by a report that took long to arrive', () => {
    report({ now: T0 + 60_000 })
    report({ now: T0 + 56_000 })
    expect(agents.hostNow()).toBe(T0 + 60_000)
    report({ now: T0 + 60_040 })
    expect(agents.hostNow()).toBe(T0 + 60_040)
  })

  it('tell nobody about a clock that has only gone on', () => {
    const heard = vi.fn()
    report({ helpers: [{ ...named('a'), startedAt: T0 }], now: T0 })
    agents.subscribeLiveAgents(heard)
    vi.setSystemTime(T0 + 4_000)
    report({ helpers: [{ ...named('a'), startedAt: T0 }], now: T0 + 4_000 })
    expect(heard).not.toHaveBeenCalled()
  })

  it('end with the session for what still ran, and stay as they are for what was over', () => {
    report({
      helpers: [{ ...named('a'), startedAt: T0 - 9_000 }], endedHelpers: [{ ...ended('b'), startedAt: T0 - 8_000, endedAt: T0 - 2_000 }],
      batch: { count: 2, startedAt: T0 - 9_000 }, now: T0,
    })
    vi.setSystemTime(T0 + 1_000)
    agents.endLiveAgents(true)
    const view = agents.getLiveAgents()
    expect(view.agents.map(agent => agent.endedAt)).toEqual([T0 + 1_000, T0 - 2_000])
    expect(view.batch).toEqual({ count: 2, startedAt: T0 - 9_000, endedAt: T0 + 1_000 })

    agents.beginLiveAgents()
    report({ endedHelpers: [{ ...ended('b'), startedAt: T0, endedAt: T0 + 500 }], batch: { count: 1, startedAt: T0, endedAt: T0 + 500 } })
    agents.endLiveAgents(true)
    expect(agents.getLiveAgents().batch?.endedAt).toBe(T0 + 500)
  })

  it('end now for the one on show when the host has dropped it without a word', () => {
    report({ helpers: [{ ...named('a'), startedAt: T0 - 9_000 }], now: T0 })
    agents.showLiveAgent('a')
    report({ now: T0 })
    expect(agents.getLiveAgents().agents).toEqual([{ ...named('a'), state: 'done', startedAt: T0 - 9_000, endedAt: T0 }])
  })

  it('are none from an older host', () => {
    report({ helpers: [named('a')], endedHelpers: [ended('b')] })
    agents.endLiveAgents(true)
    for (const agent of agents.getLiveAgents().agents) expect(agent).not.toHaveProperty('endedAt')
    expect(agents.getLiveAgents()).not.toHaveProperty('batch')
  })
})

describe('what is read of an agent', () => {
  it('is asked for again a second after each answer, from the newest entry on', async () => {
    report({ helpers: [named('a')] })
    const { asked, read: ask } = asking()
    agents.followAgent('a', ask)
    expect(asked.map(one => one.after)).toEqual([0])
    expect(agents.getAgentLog('a').read).toBe(false)
    await vi.advanceTimersByTimeAsync(agents.POLL_MS * 5)
    expect(asked).toHaveLength(1)
    await asked[0]?.answer({ state: 'running', entries: [entry(1), entry(2)] })
    expect(read('a')).toEqual([1, 2])
    await vi.advanceTimersByTimeAsync(agents.POLL_MS - 1)
    expect(asked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.map(one => one.after)).toEqual([0, 2])
    const heard = vi.fn()
    agents.subscribeLiveAgents(heard)
    await asked[1]?.answer({ state: 'running', entries: [] })
    expect(heard).not.toHaveBeenCalled()
  })

  it('is not asked for again once both the answer and the report say it is over', async () => {
    report({ helpers: [named('a')] })
    const { asked, read: ask } = asking()
    agents.followAgent('a', ask)
    // The report still lists it, so it may be continued before the next one.
    await asked[0]?.answer({ state: 'done', entries: [entry(1)] })
    await vi.advanceTimersByTimeAsync(agents.POLL_MS)
    expect(asked).toHaveLength(2)
    report({ endedHelpers: [ended('a')] })
    await asked[1]?.answer({ state: 'done', entries: [] })
    await vi.advanceTimersByTimeAsync(agents.POLL_MS * 5)
    expect(asked).toHaveLength(2)
  })

  it('stops at once, dropping an answer that comes too late', async () => {
    report({ helpers: [named('a')] })
    const { asked, read: ask } = asking()
    const stop = agents.followAgent('a', ask)
    stop()
    expect(asked[0]?.signal.aborted).toBe(true)
    await asked[0]?.answer({ state: 'running', entries: [entry(1)] })
    expect(read('a')).toEqual([])
    const again = agents.followAgent('a', ask)
    again()
    await asked[1]?.fail(new Error('aborted'))
    await vi.advanceTimersByTimeAsync(agents.POLL_MS * 5)
    expect(asked).toHaveLength(2)
    expect(agents.getAgentLog('a').problem).toBe('')
  })

  it('is asked for again after a failure, unless no later request can succeed', async () => {
    report({ helpers: [named('a')] })
    const { asked, read: ask } = asking()
    agents.followAgent('a', ask)
    await asked[0]?.answer({ state: 'running', entries: [entry(1)] })
    await vi.advanceTimersByTimeAsync(agents.POLL_MS)
    await asked[1]?.fail(new hostError('unreachable', false))
    expect(agents.getAgentLog('a')).toMatchObject({ problem: 'unreachable', read: true })
    expect(read('a')).toEqual([1])
    await vi.advanceTimersByTimeAsync(agents.POLL_MS)
    await asked[2]?.answer({ state: 'running', entries: [] })
    expect(agents.getAgentLog('a').problem).toBe('')
    await vi.advanceTimersByTimeAsync(agents.POLL_MS)
    await asked[3]?.fail(new hostError('restart', true))
    await vi.advanceTimersByTimeAsync(agents.POLL_MS * 5)
    expect(asked).toHaveLength(4)
    expect(agents.getAgentLog('a').problem).toBe('restart')
  })

  it('is kept within the worker log’s limits, and for as long as the agent is listed', async () => {
    const { LOG_MAX_ENTRIES } = await import('../../page/voice-live-log.ts')
    report({ helpers: [named('a'), named('b')] })
    for (const id of ['a', 'b']) {
      const { asked, read: ask } = asking()
      const stop = agents.followAgent(id, ask)
      await asked[0]?.answer({ state: 'running', entries: Array.from({ length: LOG_MAX_ENTRIES + 5 }, (_, at) => entry(at + 1)) })
      stop()
    }
    expect(read('a')).toHaveLength(LOG_MAX_ENTRIES)
    expect(read('a')[0]).toBe(6)
    report({ helpers: [named('b')] })
    expect(read('a')).toEqual([])
    expect(read('b')).toHaveLength(LOG_MAX_ENTRIES)
  })
})
