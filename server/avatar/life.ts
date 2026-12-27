/**
 * What the page moves a face by: a small depth picture, and where its head and eyes are in every
 * picture of its clip.
 *
 * `avatar-engine/life/make.py` finds that out once for each clip, on the processor, and puts it into
 * the folder `life` beside the clip. It counts for the clip it was made from and for no other, so a
 * clip that is replaced is looked at anew. Every mood of a face goes by the same.
 *
 * It is made in the background, for one face after the other, and only while nothing else is going on
 * ({@link LivesOptions.busy}); when something begins, it is ended within seconds and tried again later.
 * A clip that the program finds to be no good for it is not tried again. A face for which anything else
 * went wrong, or which took too long, is left alone until the next start. Without it, and where the
 * program or its model is not installed, a face simply moves as its clip does.
 *
 * @module avatar/life
 */
import { closeSync, mkdirSync, openSync, readSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shellPath } from '../host/places.ts'
import type { SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import { within } from '../talk/claude-process.ts'
import { shellQuote, wslCommand } from '../talk/wsl-command.ts'
import type { Face } from './faces.ts'
import { linuxPath, NOT_INSTALLED } from './process.ts'

/** The version of the files; `make.py` and the page (`voice-face-life.ts`) know it as well. */
const FORMAT = 1
/** The two files, by the name that the page asks for them with. */
const FILES = { life: { file: 'life.json', type: 'application/json' }, depth: { file: 'depth.png', type: 'image/png' } } as const
export type LifeName = keyof typeof FILES
/** Written in place of the others when the clip is no good for them. */
const FAILED = 'failed.json'
/** What a file begins with: its version, and the size of the clip it is about. */
const BEGIN = /^\{"format":(\d+),"clip":(\d+),/
const BEGIN_BYTES = 64
const STDERR_TAIL = 4096
/** How long the program may take to end by itself; it does so at once. */
const GRACE_MS = 3_000
/** One face takes one to three minutes, and longer while the computer is busy. */
const LONGEST_MS = 1_200_000
/** How often it is asked, while one is made, whether something has begun: not everything that does says so. */
const WATCH_MS = 5_000

/**
 * Whether a name is one of a file in here.
 * @param name - as the page asked.
 * @returns whether it is.
 */
export function isLife(name: string): name is LifeName {
  return Object.hasOwn(FILES, name)
}

export interface LivesOptions {
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** Where WSL is, and the Linux path that the face service is installed in, which may start with `~/`. */
  readonly target: { readonly wslExe: string; readonly distro: string; readonly root: string }
  /** Windows path of the folder `avatar-engine/life`. */
  readonly code: string
  /** Windows-side working directory; any existing one. */
  readonly hostCwd: string
  /** The faces there are. */
  faces(): readonly Pick<Face, 'id' | 'kind'>[]
  /** The folder of a face that its clip lies in. */
  home(id: string): string
  /**
   * Whether something is going on that needs the processor more, or that changes a face.
   * @param making - whether one is being made, which has the memory for it already.
   */
  busy(making: boolean): boolean
  /** How long to wait before one is made, and before it is looked again whether something is still going on. */
  readonly waitMs: number
  /** A face has got it. */
  onMade(): void
  log(message: string): void
}

/** The program at work on one face. */
interface Making {
  readonly handle: SubprocessHandle
  readonly gone: Promise<void>
  /** Settles when it has been ended; undefined while nobody asked for that. */
  ending: Promise<void> | undefined
}

/** What tells one clip from another, as in `hd.json`: the size of its pictures. Undefined when there is none. */
const clipSize = (home: string): number | undefined => statSync(join(home, 'baked', 'clip.npz'), { throwIfNoEntry: false })?.size

export class FaceLives {
  private readonly options: LivesOptions
  /** Which clip a file is about, as long as the file is the same one. */
  private readonly known = new Map<string, { readonly mark: string; readonly clip: number | undefined }>()
  /** Faces that are not tried again before the next start, by the size of their clip. */
  private readonly given = new Map<string, number | undefined>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Making | undefined
  /** How many change the files of a face right now. */
  private held = 0
  /** Nothing is installed that could make it. */
  private isMissing = false
  /** This is over. */
  private off = false

  constructor(options: LivesOptions) {
    this.options = options
  }

  /**
   * Whether the page can move a face.
   * @param id - the face.
   * @returns whether there is what it needs, made from the clip that the face has now.
   */
  has(id: string): boolean {
    return this.isAbout(id, FILES.life.file)
  }

  /**
   * One of the files.
   * @param id - the face.
   * @param name - which one.
   * @returns its path and type; undefined when the face has none for its clip.
   */
  file(id: string, name: LifeName): { readonly path: string; readonly type: string } | undefined {
    return this.has(id) ? { path: join(this.options.home(id), 'life', FILES[name].file), type: FILES[name].type } : undefined
  }

  /**
   * Something may have changed: have it made in a while for faces that have none, and end what is being made
   * when something else is going on.
   */
  look(): void {
    if (this.off || this.isMissing) return
    if (this.running !== undefined) {
      if (this.options.busy(true)) void this.stop()
      return
    }
    this.timer ??= this.later()
  }

  /** What it needs may have been installed since: look for it once more, also for faces that were given up. */
  again(): void {
    this.isMissing = false
    this.given.clear()
    this.look()
  }

  /**
   * Change the files of a face, while none is being read here.
   * @param work - what changes them.
   */
  async without(work: () => Promise<void>): Promise<void> {
    this.held += 1
    await this.stop()
    try {
      await work()
    } finally {
      this.held -= 1
      this.look()
    }
  }

  /** End what is being made. Nothing is begun afterwards. */
  async dispose(): Promise<void> {
    this.off = true
    clearTimeout(this.timer)
    await this.stop()
  }

  /** End the program, and wait until it is gone. Repeated calls share one ending. */
  private async stop(): Promise<void> {
    const { running } = this
    if (running === undefined) return
    running.ending ??= this.end(running)
    await running.ending
  }

  private async end({ handle, gone }: Making): Promise<void> {
    handle.stdin?.end()
    if (await within(gone, GRACE_MS)) return
    handle.terminate()
    await within(gone, GRACE_MS)
  }

  private later(): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timer = undefined
      this.next()
    }, this.options.waitMs)
    timer.unref()
    return timer
  }

  /** Begin with the first face that has none; wait while something else is going on. */
  private next(): void {
    const { options } = this
    if (this.off || this.isMissing || this.running !== undefined) return
    const face = options.faces().find(({ id, kind }) => kind === 'video' && this.lacks(id))
    if (face === undefined) return
    if (this.held > 0 || options.busy(false)) {
      this.timer ??= this.later()
      return
    }
    this.make(face.id)
  }

  /** Whether a face has a clip, but not this for it, and nothing that says why. */
  private lacks(id: string): boolean {
    const clip = clipSize(this.options.home(id))
    return clip !== undefined && this.given.get(id) !== clip && !this.has(id) && !this.isAbout(id, FAILED)
  }

  /** Whether a file is there, of this version, and about the clip that the face has now. */
  private isAbout(id: string, file: string): boolean {
    const home = this.options.home(id)
    const path = join(home, 'life', file)
    const about = statSync(path, { throwIfNoEntry: false })
    if (about === undefined) return false
    const mark = `${about.mtimeMs} ${about.size}`
    let known = this.known.get(path)
    if (known?.mark !== mark) {
      known = { mark, clip: beginsWith(path) }
      this.known.set(path, known)
    }
    return known.clip !== undefined && known.clip === clipSize(home)
  }

  private make(id: string): void {
    const { subprocess, target, code, hostCwd, home, waitMs, log } = this.options
    const folder = home(id)
    const clip = clipSize(folder)
    const python = shellPath(`${target.root}/ditto/env/bin/python`)
    const model = shellPath(`${target.root}/life/depth.onnx`)
    // No network, and behind everything else that wants the processor.
    const command = [
      'unshare --user --map-current-user --net -- nice -n 19',
      python, '-I -u', shellQuote(`${linuxPath(code)}/make.py`), '--root', shellPath(target.root), '--face', shellQuote(linuxPath(folder)),
    ].join(' ')
    let said = ''
    let handle: SubprocessHandle
    try {
      handle = subprocess.spawn({
        argv: [
          ...wslCommand(target), '--cd', '/', '-e', 'bash', '-c',
          `[ -x ${python} ] && [ -f ${model} ] || exit ${NOT_INSTALLED}; exec ${command}`,
        ],
        cwd: hostCwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: STDERR_TAIL } },
        graceMs: GRACE_MS,
        // wsl.exe reports its own errors in UTF-16 unless this is set.
        env: { WSL_UTF8: '1' },
      })
    } catch (error) {
      this.off = true
      log(`faces are not looked at: ${String(error)}`)
      return
    }
    // It may be gone already when its stdin is closed.
    handle.stdin?.on('error', () => {})
    handle.stdout?.on('data', (chunk: Buffer) => { said = `${said}${chunk.toString('utf8')}`.slice(-STDERR_TAIL) })
    handle.stdout?.on('error', () => { /* As above. */ })
    let late = false
    const cap = setTimeout(() => {
      late = true
      void this.stop()
    }, LONGEST_MS)
    cap.unref()
    const watch = setInterval(() => { this.look() }, Math.min(WATCH_MS, waitMs))
    watch.unref()
    const over = (code: number | null, detail: string): void => {
      clearTimeout(cap)
      clearInterval(watch)
      const asked = this.running?.ending !== undefined
      this.running = undefined
      const last = lastOf(said)
      if (code === NOT_INSTALLED) this.isMissing = true
      else if (last?.['type'] === 'done' && this.has(id)) {
        log(`a face can be moved live now${last['eyes'] === true ? '' : ', but for its eyes'}`)
        this.options.onMade()
      } else if (last?.['type'] === 'error') {
        const message = String(last['message'])
        log(`a face cannot be moved live: ${message}`)
        // Anything else, such as a full disk, can be over by the next start. An older program never says what it was about.
        if (last['about'] === 'clip') this.giveUp(folder, clip, message)
        this.given.set(id, clip)
      } else if (late || !asked) {
        log(late ? 'looking at a face took too long' : `looking at a face ended with ${String(code)}: ${detail.trim().slice(-300)}`)
        this.given.set(id, clip)
      }
      this.look()
    }
    this.running = {
      handle,
      gone: handle.done.then(
        ({ exitCode }) => { over(exitCode, handle.collected.stderr?.readFrom(0).text ?? '') },
        (error: unknown) => { over(null, String(error)) },
      ),
      ending: undefined,
    }
  }

  /** Remember over a restart that it cannot be made from this clip. */
  private giveUp(home: string, clip: number | undefined, message: string): void {
    try {
      mkdirSync(join(home, 'life'), { recursive: true })
      writeFileSync(join(home, 'life', FAILED), JSON.stringify({ format: FORMAT, clip, message }))
    } catch {
      // It is tried again after the next start then.
    }
  }
}

/** The size of the clip that a file is about, by its first bytes; undefined for one of another version, or none of ours. */
function beginsWith(path: string): number | undefined {
  try {
    const file = openSync(path, 'r')
    try {
      const bytes = Buffer.alloc(BEGIN_BYTES)
      const [, format, clip] = BEGIN.exec(bytes.toString('latin1', 0, readSync(file, bytes, 0, BEGIN_BYTES, 0))) ?? []
      return Number(format) === FORMAT ? Number(clip) : undefined
    } finally {
      closeSync(file)
    }
  } catch {
    // It was removed a moment ago.
    return undefined
  }
}

/** The last line that is a JSON object. */
function lastOf(text: string): Readonly<Record<string, unknown>> | undefined {
  for (const line of text.split('\n').reverse()) {
    try {
      const said: unknown = JSON.parse(line)
      if (typeof said === 'object' && said !== null) return said as Record<string, unknown>
    } catch {
      // Not a whole line of its own.
    }
  }
  return undefined
}
