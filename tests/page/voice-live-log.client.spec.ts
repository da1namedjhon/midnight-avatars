// The worker's log as the page keeps it: what it takes, what it drops, and what
// ends and restarts it. It is module state, so each case imports a fresh module.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkerLogEntry } from '../../page/voice-live-host.ts'

type Log = typeof import('../../page/voice-live-log.ts')
let log: Log

const entry = (id: number, text = 'x', detail = ''): WorkerLogEntry => ({ id, kind: 'output', text, detail })
const ids = (): number[] => log.getWorkerLog().entries.map(one => one.id)

beforeEach(async () => {
  vi.resetModules()
  log = await import('../../page/voice-live-log.ts')
})

describe('the worker’s log', () => {
  it('takes entries only while a session runs', () => {
    log.addWorkerLog(entry(1))
    expect(log.getWorkerLog()).toEqual({ live: false, open: false, entries: [] })
    log.beginWorkerLog()
    log.addWorkerLog(entry(1))
    log.endWorkerLog()
    log.addWorkerLog(entry(2))
    expect(ids()).toEqual([1])
    expect(log.getWorkerLog()).toMatchObject({ live: false, open: true })
  })

  it('takes an entry once, however often it is sent, and lets ids skip', () => {
    log.beginWorkerLog()
    for (const id of [1, 2, 1, 2, 3, 7, 5]) log.addWorkerLog(entry(id))
    expect(ids()).toEqual([1, 2, 3, 7])
  })

  it('drops the oldest over its count', () => {
    log.beginWorkerLog()
    for (let id = 1; id <= log.LOG_MAX_ENTRIES + 10; id += 1) log.addWorkerLog(entry(id))
    expect(ids()).toHaveLength(log.LOG_MAX_ENTRIES)
    expect(ids()[0]).toBe(11)
  })

  it('drops the oldest over its size, and always keeps the newest', () => {
    log.beginWorkerLog()
    const half = 'x'.repeat(log.LOG_MAX_CHARS / 4)
    for (let id = 1; id <= 5; id += 1) log.addWorkerLog(entry(id, half, half))
    expect(ids()).toEqual([4, 5])
    log.addWorkerLog(entry(6, 'x'.repeat(log.LOG_MAX_CHARS + 1)))
    expect(ids()).toEqual([6])
    log.addWorkerLog(entry(7))
    expect(ids()).toEqual([7])
  })

  it('starts the next session empty and with a fresh budget', () => {
    log.beginWorkerLog()
    log.addWorkerLog(entry(9, 'x'.repeat(log.LOG_MAX_CHARS)))
    log.endWorkerLog()
    log.beginWorkerLog()
    expect(log.getWorkerLog()).toEqual({ live: true, open: true, entries: [] })
    log.addWorkerLog(entry(1))
    log.addWorkerLog(entry(2))
    expect(ids()).toEqual([1, 2])
  })

  it('tells its readers of a change and of nothing else', () => {
    let calls = 0
    const stop = log.subscribeWorkerLog(() => { calls += 1 })
    log.endWorkerLog()
    log.closeWorkerLog()
    expect(calls).toBe(0)
    log.beginWorkerLog()
    log.addWorkerLog(entry(1))
    expect(calls).toBe(2)
    const before = log.getWorkerLog()
    log.addWorkerLog(entry(1))
    expect(log.getWorkerLog()).toBe(before)
    stop()
    log.closeWorkerLog()
    expect(calls).toBe(2)
  })

  it('has a pane from the start of a session until it is closed', () => {
    expect(log.getWorkerLog()).toMatchObject({ open: false })
    log.beginWorkerLog()
    log.addWorkerLog(entry(1))
    log.endWorkerLog()
    expect(log.getWorkerLog()).toMatchObject({ open: true })
    log.closeWorkerLog()
    expect(log.getWorkerLog()).toMatchObject({ open: false })
  })
})
