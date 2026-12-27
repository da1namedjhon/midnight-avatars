/**
 * Sees to it that only one program of the app fetches or removes at a time: the running app, or the setup on the command line.
 * Two that write the same file would spoil it.
 *
 * It is a file that Windows gives to one at a time. Whoever has it open is at it, and nobody else can open it, not even to read. Windows closes it
 * and takes it away when that program ends, however it ends. So of several that begin at once one gets it, and a file that is left over all the
 * same, after the power went off, belongs to nobody. `setup/start-app.ps1` keeps its own lock in the same way.
 * @module setup/lock
 */

import { closeSync, constants, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Only for the one that opens it, and gone when that one closes it. libuv knows both on Windows, and Node hands them on but has no names for them. */
const [EXLOCK, TEMPORARY] = [0x10000000, 0x40]
/** How often, and with what pause, it is tried: a program that looks for viruses may have it for a moment. */
const [ATTEMPTS, PAUSE_MS] = [10, 100]

/** Another program is at it, with a sentence that says so. */
export class BusyError extends Error {
  constructor() {
    super('Another setup of this app is at work, in a window or on a command line. Let it finish, or end it there.')
  }
}

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? ''

/** The lock, for one program. */
export class SetupLock {
  private readonly path: string
  /** The open file, while this program has it. */
  private file: number | undefined
  /** How many things this program is at. */
  private taken = 0

  /** @param path - the file. */
  constructor(path: string) {
    this.path = path
  }

  /** @returns whether another program is at it. */
  isElsewhere(): boolean {
    if (this.file !== undefined) return false
    try {
      closeSync(openSync(this.path, 'r'))
      return false
    } catch (error) {
      return codeOf(error) === 'EBUSY'
    }
  }

  /**
   * Take it. Within one program it can be taken several times.
   * @throws {BusyError} when another program has it.
   */
  async take(): Promise<void> {
    mkdirSync(dirname(this.path), { recursive: true })
    // This program may take it for something else meanwhile.
    for (let attempt = 1; this.file === undefined; attempt += 1) {
      try {
        this.file = openSync(this.path, constants.O_RDWR | constants.O_CREAT | EXLOCK | TEMPORARY)
      } catch (error) {
        const code = codeOf(error)
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(code)) throw error
        if (attempt === ATTEMPTS) throw code === 'EBUSY' ? new BusyError() : error
        await sleep(PAUSE_MS)
      }
    }
    this.taken += 1
  }

  /** Give it back, once for each time it was taken. */
  release(): void {
    this.taken -= 1
    if (this.taken > 0 || this.file === undefined) return
    closeSync(this.file)
    this.file = undefined
  }
}
