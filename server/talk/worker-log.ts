/**
 * What the worker did, as short entries for the client's log view: the tasks it
 * was given, what it wrote, its tool calls, their output, and how each stretch
 * of work ended. Each of the worker's helpers has a log of the same kind; see
 * `worker-helpers.ts`.
 *
 * ## Bounds
 *
 * The worker's own entries travel on the event stream that also carries speech,
 * and the kept ones are repeated to every client that connects. So each entry is
 * clipped, and the ring is bounded by count and by the characters its entries
 * take as JSON, which is what a replay writes to the socket. Only the entry
 * being added is serialized, never the whole ring.
 *
 * ## Text
 *
 * Entries are plain text: escape sequences and control characters are taken
 * out, and of a line that redraws itself, as progress bars do, only the last
 * state is kept. It is still untrusted text, so a client must not render it as
 * markup.
 *
 * @module talk/worker-log
 */

import { stripVTControlCharacters } from 'node:util'
import { clipMiddle } from './prompt.ts'

/**
 * What an entry is: a task handed over or an answer typed, something Claude
 * wrote, a tool call, a tool's output, a tool call or a turn that failed, or the
 * end of some work.
 */
export type WorkerLogKind = 'task' | 'text' | 'tool' | 'output' | 'error' | 'done'

/** One entry of the log. */
export interface WorkerLogEntry {
  /** Counts up by one within a session, starting at 1. */
  id: number
  kind: WorkerLogKind
  text: string
  /** The command, path or address of a tool call; the task that was withdrawn; the question a typed answer was given to, on a `task`. */
  detail?: string
}

/** Most characters of an entry's text, by kind. */
const TEXT_CAPS: Readonly<Record<WorkerLogKind, number>> = {
  task: 8000, text: 8000, tool: 200, output: 2000, error: 2000, done: 200,
}
/** Most characters of an entry's detail. */
const DETAIL_CAP = 2000
/** Most entries kept. */
export const LOG_MAX_ENTRIES = 200
/** Most characters the kept entries may take as JSON; a quarter of what the stream may hold back for one client. */
export const LOG_MAX_CHARS = 65_536

/** A window title or another string sequence, which `stripVTControlCharacters` removes only in part. */
const STRING_SEQUENCE = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
/** Control characters other than line breaks and tabs. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

/**
 * Turn terminal output into plain text, in time linear in its length.
 * @param raw - text as a tool or the model wrote it.
 * @returns the text without escape sequences, control characters, or blank lines at its ends.
 */
export function plainText(raw: string): string {
  return stripVTControlCharacters(raw.replace(STRING_SEQUENCE, ''))
    .split('\n')
    .map((line) => {
      const drawn = line.trimEnd()
      return drawn.slice(drawn.lastIndexOf('\r') + 1)
    })
    .join('\n')
    .replace(CONTROL, '')
    .replace(/^\n+/, '')
    .trimEnd()
}

/** The recent log of the worker, or of one of its helpers. */
export class WorkerLog {
  private readonly kept: { entry: WorkerLogEntry; chars: number }[] = []
  private chars = 0
  private lastId = 0

  /** The kept entries, oldest first. */
  get entries(): WorkerLogEntry[] {
    return this.kept.map(({ entry }) => entry)
  }

  /** The characters the kept entries take as JSON. */
  get size(): number {
    return this.chars
  }

  /**
   * Add an entry, dropping the oldest ones over the bounds.
   * @param kind - what it is.
   * @param text - its text, cleaned and clipped here.
   * @param detail - its detail, treated the same way; an empty one is left out.
   * @returns the entry, or undefined when nothing of the text is left.
   */
  add(kind: WorkerLogKind, text: string, detail = ''): WorkerLogEntry | undefined {
    const shown = clipMiddle(plainText(text), TEXT_CAPS[kind])
    if (shown === '') return undefined
    const more = clipMiddle(plainText(detail), DETAIL_CAP)
    this.lastId += 1
    const entry: WorkerLogEntry = { id: this.lastId, kind, text: shown, ...(more === '' ? {} : { detail: more }) }
    const chars = JSON.stringify(entry).length
    this.kept.push({ entry, chars })
    this.chars += chars
    while (this.kept.length > LOG_MAX_ENTRIES || this.chars > LOG_MAX_CHARS) this.dropOldest()
    return entry
  }

  /** Give up the oldest entry; nothing happens when there is none. */
  dropOldest(): void {
    this.chars -= this.kept.shift()?.chars ?? 0
  }
}
