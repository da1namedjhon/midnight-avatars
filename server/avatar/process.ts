/**
 * One Python process of the talking face in WSL: the service that draws, or one that
 * makes the files of a face (`maker.ts`).
 *
 * They run with no network at all (`unshare --net`) and as the user, so neither
 * the downloaded code nor an uploaded picture can reach anything outside this
 * computer. Those with models on the graphics card give the memory back
 * by ending: nothing here pauses a model.
 *
 * The service ends when its stdin closes, whatever it is doing, also when the app
 * itself is killed. {@link FaceProcess.close} relies on that and only then kills, by
 * the Linux pid the script prints first: killing `wsl.exe` alone would leave the
 * Linux process running for a while.
 *
 * @module avatar/process
 */
import { join } from 'node:path'
import { APP_DIR, isOwnLinux, LINUX_NAME, shellPath } from '../host/places.ts'
import type { SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import { within } from '../talk/claude-process.ts'
import { shellQuote, wslCommand } from '../talk/wsl-command.ts'

/** Where the service is installed. */
export interface FaceTarget {
  readonly wslExe: string
  /** The Linux of WSL that it is installed in. */
  readonly distro: string
  /** Linux path that it is installed in; one that starts with `~/` is in the home folder of the Linux user. */
  readonly root: string
  /** Windows path of the folder `avatar-engine`, which has the scripts. */
  readonly code: string
}

/**
 * Say where the engine is, by the settings.
 * @param settings - of the talking face. With no `distro` in them it is the Linux of the app.
 * @returns it.
 */
export function faceTarget({ wslExe, distro, root }: Pick<FaceTarget, 'wslExe' | 'distro' | 'root'>): FaceTarget {
  return { wslExe, distro: distro === '' || isOwnLinux(distro) ? LINUX_NAME : distro, root, code: join(APP_DIR, 'avatar-engine') }
}

/** How a process ended. */
export interface FaceExit {
  readonly code: number | null
  /** The last of its stderr, for the log. It names no uploaded file: the scripts are given neutral names only. */
  readonly detail: string
  /** Whether {@link FaceProcess.close} ended it. */
  readonly expected: boolean
}

export interface FaceProcessOptions {
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  readonly target: FaceTarget
  /** Which script, and its arguments. */
  readonly script: 'serve.py' | 'prepare.py' | 'bring.py'
  readonly args: readonly string[]
  /** Windows-side working directory of `wsl.exe`; any existing directory. */
  readonly hostCwd: string
  /** How long closing stdin may take to end it before it is killed. */
  readonly graceMs: number
  /** Receives stdout after the pid line. */
  readonly onData: (chunk: Buffer) => void
  /** Called once, when the process is gone. */
  readonly onExit: (exit: FaceExit) => void
}

/** What the script exits with when it finds no engine that it can work with. */
export const NOT_INSTALLED = 47
const STDERR_TAIL = 4096
/** The pid line is a few digits; a stream without one is not ours. */
const PID_LINE_CAP = 256

/**
 * A Windows path as WSL sees it.
 * @param path - an absolute path on a drive.
 * @returns the path under `/mnt`; anything else unchanged.
 */
export function linuxPath(path: string): string {
  const drive = /^([a-z]):[\\/]/i.exec(path)?.[1]
  return drive === undefined ? path : `/mnt/${drive.toLowerCase()}/${path.slice(3).replaceAll('\\', '/')}`
}

/**
 * What the user can do when a script finds no engine. For the app's own Linux this is what the setup does not know of, because it has it noted as there.
 * @param distro - the Linux it was looked for in.
 * @returns sentences for the page.
 */
export function installHint(distro: string): string {
  return isOwnLinux(distro)
    ? 'The face is not complete any more. Remove it in the setup, and install it there again.'
    : `The settings say that the avatar engine is in your Linux ${distro}, but it is not there, or has no engines for this graphics card. `
      + 'Take "distro" out of them, under "parts", "voice-face", start the app again, and install the face in its setup.'
}

/**
 * The argv that starts one of the scripts. It prints the Linux pid as a line of
 * its own, which stays that of Python: neither `exec` nor `unshare` forks.
 * @param target - where the service is.
 * @param script - which script.
 * @param args - its arguments.
 * @returns argv for the subprocess service.
 */
export function faceArgv(target: FaceTarget, script: FaceProcessOptions['script'], args: readonly string[]): string[] {
  const python = shellPath(`${target.root}/ditto/env/bin/python`)
  const command = [
    'unshare --user --map-current-user --net --',
    python, '-I -u', shellQuote(`${linuxPath(target.code)}/${script}`), '--root', shellPath(target.root), ...args.map(shellQuote),
  ].join(' ')
  return [
    ...wslCommand(target), '--cd', '/', '-e', 'bash', '-c',
    `[ -x ${python} ] || exit ${NOT_INSTALLED}; echo $$; exec ${command}`,
  ]
}

/** A running script. Construction spawns it; a spawn failure arrives through `onExit`. */
export class FaceProcess {
  private readonly options: FaceProcessOptions
  private readonly handle: SubprocessHandle | undefined
  /** Settles when the process is gone and `onExit` has been called. */
  readonly gone: Promise<void>
  private pid: number | undefined
  private head: Buffer | undefined = Buffer.alloc(0)
  private closing: Promise<void> | undefined
  private over = false

  constructor(options: FaceProcessOptions) {
    this.options = options
    try {
      this.handle = options.subprocess.spawn({
        argv: faceArgv(options.target, options.script, options.args),
        cwd: options.hostCwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: STDERR_TAIL } },
        graceMs: options.graceMs,
        // wsl.exe reports its own errors in UTF-16 unless this is set.
        env: { WSL_UTF8: '1' },
      })
    } catch (error: unknown) {
      this.gone = Promise.resolve().then(() => { this.finish(null, String(error)) })
      return
    }
    // A write racing the end fails with EPIPE; unhandled it would take the app down. The exit is what counts.
    this.handle.stdin?.on('error', () => {})
    this.handle.stdout?.on('data', (chunk: Buffer) => { this.receive(chunk) })
    this.handle.stdout?.on('error', () => { /* As above. */ })
    this.gone = this.handle.done.then(
      (outcome) => { this.finish(outcome.exitCode, this.handle?.collected.stderr?.readFrom(0).text ?? '') },
      (error: unknown) => { this.finish(null, String(error)) },
    )
  }

  /**
   * Write to the script.
   * @param bytes - what to write.
   * @returns false when it is gone or going.
   */
  write(bytes: Buffer): boolean {
    const stdin = this.handle?.stdin
    if (this.over || this.closing !== undefined || stdin === undefined || stdin.destroyed || stdin.writableEnded) return false
    stdin.write(bytes)
    return true
  }

  /**
   * End it, and with it everything it holds. Repeated calls share one ending.
   * @param now - kill it without waiting for it to notice, which all but the service need: they do not read stdin.
   * @returns when it is gone, or could not be killed.
   */
  close(now = false): Promise<void> {
    if (this.closing === undefined) {
      this.closing = this.shutDown(now)
      this.handle?.stdin?.end()
    }
    return this.closing
  }

  private async shutDown(now: boolean): Promise<void> {
    if (!now && await within(this.gone, this.options.graceMs)) return
    await this.kill()
    if (await within(this.gone, this.options.graceMs)) return
    this.handle?.terminate()
    await within(this.gone, this.options.graceMs)
  }

  /** Kill the Linux process, if its pid is known and still that of this script. */
  private async kill(): Promise<void> {
    if (this.pid === undefined || this.over) return
    const { target, subprocess, hostCwd, graceMs, script } = this.options
    const kill = `grep -qa ${script} /proc/${this.pid}/cmdline 2>/dev/null && kill -KILL ${this.pid}; true`
    try {
      const killer = subprocess.spawn({
        argv: [...wslCommand(target), '-e', 'bash', '-c', kill],
        cwd: hostCwd,
        stdio: { stdin: 'ignore', stdout: { maxBytes: STDERR_TAIL }, stderr: { maxBytes: STDERR_TAIL } },
        graceMs,
        env: { WSL_UTF8: '1' },
      })
      await within(killer.done.then(() => undefined, () => undefined), graceMs)
    } catch {
      // The handle's own termination comes next.
    }
  }

  private receive(chunk: Buffer): void {
    if (this.head === undefined) {
      this.options.onData(chunk)
      return
    }
    this.head = Buffer.concat([this.head, chunk])
    const end = this.head.indexOf('\n')
    if (end < 0 && this.head.length < PID_LINE_CAP) return
    const pid = Number(this.head.toString('latin1', 0, Math.max(end, 0)))
    if (Number.isInteger(pid) && pid > 1) this.pid = pid
    const rest = this.head.subarray(end + 1)
    this.head = undefined
    if (rest.length > 0) this.options.onData(rest)
  }

  private finish(code: number | null, detail: string): void {
    if (this.over) return
    this.over = true
    this.options.onExit({ code, detail: detail.trim(), expected: this.closing !== undefined })
  }
}
