/**
 * When the user last said something to the voice.
 *
 * A greeting can then know how long they were away, also after a restart of the server or
 * the PC. The file has that time and nothing else. It is written at once, because the server is ended without a warning,
 * but not for every sentence: nothing here is told more exactly than in tens of minutes.
 *
 * @module talk/last-talk
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { record, text } from './worker-text.ts'

/** Least time between two writes, in ms. */
const WRITE_MS = 60_000

/** The time of the user's last words, across restarts. */
export class LastTalk {
  private readonly path: string
  private readonly log: (message: string) => void
  private spokeAt: number | undefined
  private writtenAt = -Infinity

  /**
   * Read the file. A missing one means that they never spoke; one that cannot be used is logged and means the same.
   * @param path - the file.
   * @param log - writes one warning line.
   */
  constructor(path: string, log: (message: string) => void) {
    this.path = path
    this.log = log
    this.spokeAt = this.load()
  }

  /** Epoch ms of the user's last words; undefined when nothing is known of any. */
  get at(): number | undefined {
    return this.spokeAt
  }

  /**
   * The user has said something.
   * @param at - epoch ms.
   */
  spoke(at: number): void {
    this.spokeAt = at
    if (Math.abs(at - this.writtenAt) < WRITE_MS) return
    this.writtenAt = at
    const temp = `${this.path}.tmp`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      writeFileSync(temp, `${JSON.stringify({ at: new Date(at).toISOString() })}\n`, 'utf8')
      renameSync(temp, this.path)
    } catch (error: unknown) {
      this.log(`when the user last spoke could not be written down, so a greeting after a restart does not know it: ${String(error)}`)
    }
  }

  private load(): number | undefined {
    try {
      const at = Date.parse(text(record(JSON.parse(readFileSync(this.path, 'utf8')))['at']) ?? '')
      if (!Number.isNaN(at)) return at
      this.log(`${this.path} does not say when the user last spoke`)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`when the user last spoke cannot be read: ${String(error)}`)
    }
    return undefined
  }
}
