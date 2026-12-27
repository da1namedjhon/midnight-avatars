/**
 * The file in which the setup keeps what it has to know the next time, `setup.json`. Several write to it: `setup.ts` how far the user is, and
 * `claude-home.ts` where Claude Code was found. Each changes only what is its own.
 * @module setup/note
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * Read it.
 * @param path - the file.
 * @returns what is in it, unchecked; nothing when it is not there or damaged. Going through the setup once more, or looking once more, does no harm.
 */
export function readNote(path: string): Record<string, unknown> {
  try {
    const note: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return typeof note === 'object' && note !== null && !Array.isArray(note) ? note as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/**
 * Change something in it.
 * @param path - the file.
 * @param change - the new values; `undefined` takes one out, and what is not named stays.
 * @throws when it cannot be written.
 */
export function changeNote(path: string, change: Readonly<Record<string, unknown>>): void {
  mkdirSync(dirname(path), { recursive: true })
  // Under another name first, so that a PC that goes off meanwhile leaves no half file.
  writeFileSync(`${path}.new`, `${JSON.stringify({ ...readNote(path), ...change }, null, 2)}\n`)
  renameSync(`${path}.new`, path)
}
