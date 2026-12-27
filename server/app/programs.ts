/**
 * Starts other programs, and sees to it that none of them stays when it is ended or when the app ends.
 *
 * Ending a program ends what it has started as well. That also happens to every program that still runs when the app ends, in good
 * order or by an error of its own. When the app is killed it can do nothing any more, and then the guard does it (`guard.ts`).
 *
 * Two things stay in every case: what the user can see, such as a browser or an editor that Claude Code has opened
 * (`host/process-tree.ts` says how that is told), and what has detached itself, a process whose starter had ended before. Windows does
 * not know any longer where that belongs.
 *
 * Adapted from an MIT-licensed project, see NOTICE.md. The guard is our own.
 * @module app/programs
 */

import { spawn } from 'node:child_process'
import type { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { scrubbedParentEnv } from '../host/platform.ts'
import type { CollectedOutput, OutputMode, SubprocessHandle, SubprocessRuntime, SubprocessSpec } from '../host/platform.ts'
import { addFound, leftOf } from '../host/process-tree.ts'
import type { Root } from '../host/process-tree.ts'
import { endAll, endLeft, listProcesses, listProcessesNow } from '../host/windows-processes.ts'
import { Guard } from './guard.ts'

/** How long ending all programs may take when the app ends. Windows gives a closed window 5 s in all. */
const CLOSE_MS = 3000
/** How long the end of a program may wait to learn what came from it. Without that only the program itself is ended at first. */
const LIST_MS = 2000

/** A program that was started another way and is looked after here all the same. */
export interface AdoptedProgram {
  /** End it and what it started, as `terminate()` of a program does that was started here. */
  terminate(): void
  /** It has ended. */
  forget(): void
}

/**
 * The environment for a program: that of the app without keys and passwords, and what is asked for over it. Windows does not
 * tell `Path` from `PATH`, so an entry replaces one that differs only in that.
 * @param extra - the entries that win; `undefined` takes a name out.
 * @returns the environment.
 */
export function childEnv(extra: Readonly<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  const replaced = new Set(Object.keys(extra).map(name => name.toUpperCase()))
  const kept = Object.entries(scrubbedParentEnv()).filter(([name]) => !replaced.has(name.toUpperCase()))
  return { ...Object.fromEntries(kept), ...extra }
}

/** Keeps the last bytes of a stream. */
export class OutputTail implements CollectedOutput {
  private readonly maxBytes: number
  private chunks: Buffer[] = []
  /** Bytes in {@link chunks}. */
  private kept = 0
  /** Bytes that have come in all. */
  private total = 0

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes
  }

  push(chunk: Buffer): void {
    this.total += chunk.length
    this.kept += chunk.length
    this.chunks.push(chunk)
    while (this.kept > this.maxBytes) {
      const first = this.chunks[0] as Buffer
      const excess = this.kept - this.maxBytes
      if (first.length <= excess) this.chunks.shift()
      else this.chunks[0] = first.subarray(excess)
      this.kept -= Math.min(first.length, excess)
    }
  }

  readFrom(fromByte: number): { readonly text: string } {
    return { text: Buffer.concat(this.chunks).subarray(Math.max(0, fromByte - (this.total - this.kept))).toString('utf8') }
  }
}

/** A program that runs. */
interface Running {
  /** When it was started. */
  root: Root
  /** Resolves when it has ended. */
  gone: Promise<void>
  /** Somebody has ended it, and what came from it is being looked for. */
  isEnding: boolean
}

/** All programs of the app. */
export class Programs implements SubprocessRuntime {
  private readonly guard: Guard
  /** What runs, by process id. */
  private readonly running = new Map<number, Running>()
  /** Resolves once nothing is left of some that have been ended. */
  private readonly endings = new Set<Promise<void>>()
  private isClosing = false

  /** @param warn - hears of what does not work. */
  constructor(warn: (message: string) => void) {
    this.guard = new Guard(warn)
  }

  spawn(spec: SubprocessSpec): SubprocessHandle {
    if (this.isClosing) throw new Error('the app is ending')
    spec.signal?.throwIfAborted()
    const [program = '', ...args] = spec.argv
    if (program === '') throw new Error('there is no program to start')
    const { stdin, stdout, stderr } = spec.stdio
    const asked = Date.now()
    const child = spawn(program, args, {
      cwd: spec.cwd,
      env: childEnv(spec.env),
      stdio: [stdin === 'ignore' ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const pid = child.pid ?? -1

    const keep = (mode: OutputMode, stream: Readable): OutputTail | undefined => {
      if (mode === 'pipe') return undefined
      const tail = new OutputTail(mode.maxBytes)
      stream.on('data', (chunk: Buffer) => { tail.push(chunk) })
      return tail
    }
    const [keptOut, keptErr] = [keep(stdout, child.stdout as Readable), keep(stderr, child.stderr as Readable)]
    // Whoever writes to it learns from `done` that the program has ended; without a listener it would end the app.
    child.stdin?.on('error', () => undefined)
    if (typeof stdin === 'object') child.stdin?.end(stdin.data)

    const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      let drain: ReturnType<typeof setTimeout> | undefined
      child.on('error', (error) => { if (pid === -1) reject(error) })
      child.on('exit', () => {
        this.forget(pid)
        // Something it started may still have its output, and would keep the streams from closing for ever.
        drain = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
        }, spec.graceMs)
      })
      child.on('close', (exitCode, signal) => {
        clearTimeout(drain)
        spec.signal?.removeEventListener('abort', terminate)
        resolve({ exitCode, signal })
      })
    })
    // Whoever does not ask how it went must not bring the app down with that.
    done.catch(() => undefined)

    const terminate = (): void => { this.terminate(pid) }
    if (pid !== -1) {
      this.watch(pid, asked, new Promise((resolve) => { child.on('exit', () => { resolve() }) }))
      spec.signal?.addEventListener('abort', terminate, { once: true })
    }
    return {
      pid,
      stdin: stdin === 'pipe' ? child.stdin ?? undefined : undefined,
      stdout: stdout === 'pipe' ? child.stdout ?? undefined : undefined,
      stderr: stderr === 'pipe' ? child.stderr ?? undefined : undefined,
      collected: { ...keptOut === undefined ? {} : { stdout: keptOut }, ...keptErr === undefined ? {} : { stderr: keptErr } },
      done,
      terminate,
    }
  }

  /**
   * Look after a program that was not started here, as one in a terminal is.
   * @param pid - its process id.
   * @param asked - when it was asked for, epoch ms.
   * @returns how to end it, and what to call when it has ended.
   */
  adopt(pid: number, asked: number): AdoptedProgram {
    let over = (): void => {}
    this.watch(pid, asked, new Promise((resolve) => { over = resolve }))
    return {
      terminate: () => { this.terminate(pid) },
      forget: () => {
        this.forget(pid)
        over()
      },
    }
  }

  /**
   * End every program, and start no more.
   * @returns when they are gone, or after {@link CLOSE_MS}.
   */
  async close(): Promise<void> {
    this.isClosing = true
    const gone = [...this.running.values()].map(program => program.gone)
    if (gone.length > 0) this.end([...this.running.keys()])
    if (this.endings.size > 0) await Promise.race([Promise.all([...this.endings, ...gone]), sleep(CLOSE_MS, undefined, { ref: false })])
    await this.guard.farewell()
  }

  /** The same in the last moment of the app, when nothing can be waited for any more. */
  closeNow(): void {
    this.isClosing = true
    if (this.running.size === 0) return
    const left = leftOf(new Map([...this.running].map(([pid, { root }]) => [pid, root])), listProcessesNow(CLOSE_MS))
    endAll([...this.running.keys()].map(pid => ({ pid })))
    endAll(left.filter(({ pid }) => !this.running.has(pid)))
    this.running.clear()
  }

  /** To be called as soon as it is there: the time of the call is what tells it from a later one with its number. */
  private watch(pid: number, asked: number, gone: Promise<void>): void {
    const root = { asked, known: Date.now() }
    this.running.set(pid, { root, gone, isEnding: false })
    this.guard.watch(pid, root)
  }

  private forget(pid: number): void {
    const program = this.running.get(pid)
    this.running.delete(pid)
    // One that is being ended may still have left something.
    if (program?.isEnding === false) this.guard.forget(pid, program.root)
  }

  private terminate(pid: number): void {
    if (this.running.get(pid)?.isEnding === false) this.end([pid])
  }

  private end(pids: readonly number[]): void {
    const ending = this.endWithAll(pids).finally(() => { this.endings.delete(ending) })
    this.endings.add(ending)
  }

  /**
   * End programs and what came from them.
   * @param pids - programs that run.
   * @returns when nothing is left of them, or when that cannot be learned; then the guard looks again at the end of the app.
   */
  private async endWithAll(pids: readonly number[]): Promise<void> {
    const roots = new Map<number, Root>()
    for (const pid of pids) {
      const program = this.running.get(pid)
      if (program === undefined) continue
      program.isEnding = true
      roots.set(pid, program.root)
    }
    // Before they are ended: who came from whom can be told only as long as those in between are there.
    const found = leftOf(roots, await listProcesses(LIST_MS)).filter(({ pid }) => !roots.has(pid))
    addFound(roots, found)
    for (const { pid } of found) this.guard.watch(pid, roots.get(pid) as Root)
    // Once one has ended, its number may be another program's.
    endAll(pids.filter(pid => this.running.get(pid)?.root === roots.get(pid)).map(pid => ({ pid })))
    endAll(found)
    if (await endLeft(roots)) for (const [pid, root] of roots) this.guard.forget(pid, root)
  }
}
