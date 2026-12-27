/**
 * What the live voice session's worker has done, for the pane that shows it: the
 * entries the host sends, whether voice is still on here with the session they belong
 * to, and whether there is a pane.
 *
 * A store of its own rather than a field of the one in `voice-live.ts`: entries
 * arrive for as long as the worker works, and nothing but the pane should be
 * drawn again for one of them. It is module state for the reason the session is:
 * the page can go out of view and come back without losing any of it.
 */

import type { WorkerLogEntry } from './voice-live-host.ts'

/** What the pane draws. */
export interface WorkerLogView {
  /** Whether voice is on here with the session the entries belong to, so that more can come. */
  readonly live: boolean
  /** Whether there is a pane at all: from the start of a session until its log is closed. */
  readonly open: boolean
  /** The newest entries, oldest first. */
  readonly entries: readonly WorkerLogEntry[]
}

/** Most entries kept of one log. */
export const LOG_MAX_ENTRIES = 300
/** Most characters the kept entries of one log may hold between them. */
export const LOG_MAX_CHARS = 200_000

/** The newest entries of one log. */
export interface KeptEntries {
  /** Oldest first. */
  readonly entries: readonly WorkerLogEntry[]
  /** Characters they hold. */
  readonly chars: number
}

/** A log before its first entry. */
export const NO_ENTRIES: KeptEntries = { entries: [], chars: 0 }

let state: WorkerLogView = { live: false, open: false, entries: [] }
let kept = NO_ENTRIES
const listeners = new Set<() => void>()

/**
 * The log as it stands.
 * @returns the snapshot, unchanged in identity until something moves.
 */
export function getWorkerLog(): WorkerLogView {
  return state
}

/**
 * Subscribe to the log.
 * @param listener - called after every change.
 * @returns the unsubscribe.
 */
export function subscribeWorkerLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setState(patch: Partial<WorkerLogView>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener()
}

/** Characters one entry holds. */
function sizeOf(entry: WorkerLogEntry): number {
  return entry.text.length + entry.detail.length
}

/**
 * Add entries to a log and drop its oldest ones over either limit. The newest is
 * always kept, whatever its size.
 * @param log - the log so far.
 * @param added - the entries, oldest first; one no newer than the last kept is one the log has had.
 * @returns the log with them, or the same object when none of them is new.
 */
export function keepEntries(log: KeptEntries, added: readonly WorkerLogEntry[]): KeptEntries {
  const entries = [...log.entries]
  let { chars } = log
  for (const entry of added) {
    if (entry.id <= (entries.at(-1)?.id ?? 0)) continue
    entries.push(entry)
    chars += sizeOf(entry)
  }
  if (entries.length === log.entries.length) return log
  let from = 0
  for (const entry of entries) {
    if (entries.length - from <= LOG_MAX_ENTRIES && (chars <= LOG_MAX_CHARS || from === entries.length - 1)) break
    chars -= sizeOf(entry)
    from += 1
  }
  return { entries: entries.slice(from), chars }
}

/** A voice session has started: drop the last one's log and show the pane. */
export function beginWorkerLog(): void {
  kept = NO_ENTRIES
  setState({ live: true, open: true, entries: [] })
}

/**
 * Take one entry off the host's stream, which repeats the recent ones after a
 * reconnect.
 * @param entry - the entry.
 */
export function addWorkerLog(entry: WorkerLogEntry): void {
  if (!state.live) return
  const next = keepEntries(kept, [entry])
  if (next === kept) return
  kept = next
  setState({ entries: kept.entries })
}

/** Voice has ended here, so no more entries come; those that are there stay readable. */
export function endWorkerLog(): void {
  if (state.live) setState({ live: false })
}

/** Take the pane away, until voice is started again. It ends nothing at the host. */
export function closeWorkerLog(): void {
  if (state.open) setState({ open: false })
}
