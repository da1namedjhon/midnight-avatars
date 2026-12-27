/**
 * The guard as the app sees it: a small process beside it that ends the app's programs when the app is killed and cannot do it
 * itself. What it does and what it cannot do is said in `guard-process.ts`.
 *
 * It is started with the first program and not before. It does not belong to the app's own programs, or Windows would end it
 * together with them, and it has no window. When somebody ends it, the next program brings a new one.
 * @module app/guard
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { scrubbedParentEnv } from '../host/platform.ts'
import type { Root } from '../host/process-tree.ts'

/** Told of every program that starts and ends, and of what has come from one that is being ended. */
export class Guard {
  private readonly warn: (message: string) => void
  /** The programs that run, by process id. */
  private readonly running = new Map<number, Root>()
  private child: ChildProcess | undefined
  private isOver = false

  /** @param warn - hears when there can be no guard. */
  constructor(warn: (message: string) => void) {
    this.warn = warn
  }

  /**
   * A program runs.
   * @param pid - its process id.
   * @param root - its times, which tell it from a later one with its number.
   */
  watch(pid: number, root: Root): void {
    if (pid <= 0 || this.isOver) return
    this.running.set(pid, root)
    if (this.child === undefined) this.start()
    else this.tellOf(pid, root)
  }

  /** It has ended, and nothing is left of it. Another one that has got its number meanwhile stays known. */
  forget(pid: number, root: Root): void {
    if (this.running.get(pid) !== root) return
    this.running.delete(pid)
    this.tell(`-${pid}`)
  }

  /**
   * The app ends in good order. When it has ended all its programs itself, the guard has nothing left to do.
   * @returns when the guard has been told that. One that is not told before the app is gone looks for itself what is left.
   */
  async farewell(): Promise<void> {
    if (this.isOver) return
    this.isOver = true
    if (this.running.size > 0) return
    const input = this.child?.stdin
    if (input?.writable !== true) return
    await new Promise<void>((resolve) => {
      input.on('close', resolve)
      input.end('.\n', () => { resolve() })
    })
  }

  private start(): void {
    const child = spawn(process.execPath, [fileURLToPath(new URL('guard-process.ts', import.meta.url))], {
      // Not where the app was started, or that folder could not be deleted while the guard runs.
      cwd: homedir(),
      env: scrubbedParentEnv(),
      stdio: ['pipe', 'ignore', 'ignore'],
      // What keeps Windows from ending it with the app.
      detached: true,
      windowsHide: true,
    })
    this.child = child
    child.on('error', (error) => {
      this.child = undefined
      this.warn(`nothing would end the programs of the app if it were killed: ${String(error)}`)
    })
    child.on('exit', () => { if (this.child === child) this.child = undefined })
    // It may be gone already when it is told something.
    child.stdin?.on('error', () => undefined)
    // It must not keep the app from ending.
    child.unref()
    const input = child.stdin as (NonNullable<typeof child.stdin> & { unref?: () => void }) | null
    input?.unref?.()
    for (const [pid, root] of this.running) this.tellOf(pid, root)
  }

  private tellOf(pid: number, { asked, known, isFound }: Root): void {
    this.tell(`${isFound === true ? '*' : '+'}${pid} ${asked} ${known}`)
  }

  private tell(line: string): void {
    this.child?.stdin?.write(`${line}\n`)
  }
}
