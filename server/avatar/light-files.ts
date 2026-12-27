/**
 * The small files of a face, for a page in Light mode: its calm clip with fewer pixels, and its still picture.
 *
 * The clip the page plays otherwise has 4 to 10 MB, which a slow line takes minutes for. The small one has the
 * same pictures in the same order and at the same moments, so that a place in the one is that place in the other. The
 * ffmpeg of this PC makes it, on the processor, with two threads and behind everything else; it takes 5 to 20 seconds.
 *
 * They lie in the folder `light` beside the clip. `light.json` in it is written last, and names the size of the clip
 * they were made from, how large they are and what they consist of. So they count when they are whole and for that
 * clip, and for no other: when it is replaced they are made anew. The page asks for them by that name, and keeps them.
 *
 * It is made for every face in the background while nothing else goes on ({@link LightFilesOptions.busy}), and at once
 * for the one that a page in Light mode shows, or for each of several ({@link LightFiles.want}). When it fails, it is tried again after the
 * next start. Until then a page in Light mode has no face: the large files are never a way out.
 *
 * @module avatar/light-files
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { constants, setPriority } from 'node:os'
import { join } from 'node:path'
import type { SubprocessHandle, SubprocessRuntime } from '../host/platform.ts'
import type { Face } from './faces.ts'

/** Another number here has all of them made anew. */
const FORMAT = 1
const FOLDER = 'light'
const ABOUT = 'light.json'
const SOURCES = { picture: 'picture.jpg', idle: 'idle.webm' } as const
/** The files, by the name that the page asks for them with. */
const FILES = { picture: { file: 'picture.webp', type: 'image/webp' }, idle: { file: 'idle.webm', type: 'video/webm' } } as const
export type LightName = keyof typeof FILES

/** The width of both, for a page that shows the face 390 points wide, as a narrow one does. */
const WIDTH = 480
/**
 * What the clip may have at most, in bytes. Most do not need as much for {@link CLIP_QUALITY}. One that does, with
 * half a minute of moving hair, gets a little softer for it.
 */
const CLIP_BYTES = 370_000
const CLIP_QUALITY = 34
const PICTURE_QUALITY = 60
const FPS = 25
/** Longer than this it takes only if something is wrong. */
const LONGEST_MS = 300_000
const GRACE_MS = 2_000
const OUTPUT_TAIL = 4_096
/** How often it is asked, while one is made in the background, whether something has begun. */
const WATCH_MS = 5_000

/**
 * Whether a name is one of a file in here.
 * @param name - as the page asked.
 * @returns whether it is.
 */
export function isLight(name: string): name is LightName {
  return Object.hasOwn(FILES, name)
}

export interface LightFilesOptions {
  readonly subprocess: Pick<SubprocessRuntime, 'spawn'>
  /** The ffmpeg of this PC; '' for none, and then there are no such files. */
  readonly ffmpeg: string
  /** Any folder there is, to start it in. */
  readonly hostCwd: string
  /** The faces there are. */
  faces(): readonly Pick<Face, 'id' | 'kind' | 'frames'>[]
  /** The folder of a face that its clip lies in. */
  home(id: string): string
  /** Whether something is going on that needs the processor more, or that changes a face. */
  busy(): boolean
  /** How long to wait before one is made in the background, and before it is looked again whether something is still going on. */
  readonly waitMs: number
  /** A face has got them. */
  onMade(): void
  log(message: string): void
}

/** What `light.json` says. */
interface About {
  readonly format: number
  /** The size of the clip they were made from. */
  readonly clip: number
  readonly name: string
  /** The size of each file. */
  readonly bytes: Readonly<Partial<Record<LightName, number>>>
}

/** The work on one face. */
interface Making {
  readonly id: string
  /** Whether a page waits for it, so that nothing else ends it. */
  wanted: boolean
  /** What runs of it at the moment. */
  handle: SubprocessHandle | undefined
  stopped: boolean
  gone: Promise<void>
}

const sizeOf = (path: string): number | undefined => statSync(path, { throwIfNoEntry: false })?.size
/** What tells one clip from another, as in `hd.json`: the size of its pictures. Undefined when there is none. */
const clipOf = (home: string): number | undefined => sizeOf(join(home, 'baked', 'clip.npz'))

export class LightFiles {
  private readonly options: LightFilesOptions
  /** What was read of a `light.json`, as long as the file is the same one. */
  private readonly known = new Map<string, { readonly mark: string; readonly about: About | undefined }>()
  /** Faces that are not tried again before the next start, by the size of their clip. */
  private readonly given = new Map<string, number | undefined>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Making | undefined
  /** The faces that a page waits for, in the order they are made. */
  private wanted: readonly string[] = []
  /** How many change the files of a face right now. */
  private held = 0
  private off = false

  constructor(options: LightFilesOptions) {
    this.options = options
    this.off = options.ffmpeg === ''
  }

  /**
   * What names the small files of a face.
   * @param id - the face.
   * @returns the name, another one after every change of them; undefined when there are none for the clip it has now.
   */
  name(id: string): string | undefined {
    const home = this.options.home(id)
    const about = this.about(home)
    if (about === undefined || about.clip !== clipOf(home)) return undefined
    const whole = Object.entries(about.bytes).every(([name, bytes]) => isLight(name) && sizeOf(join(home, FOLDER, FILES[name].file)) === bytes)
    return whole ? about.name : undefined
  }

  /**
   * One of the files.
   * @param id - the face.
   * @param file - which one.
   * @param name - what the page knows them by.
   * @returns its path and type; undefined when the face has no such file, or others by now.
   */
  file(id: string, file: LightName, name: string): { readonly path: string; readonly type: string } | undefined {
    if (this.name(id) !== name) return undefined
    return { path: join(this.options.home(id), FOLDER, FILES[file].file), type: FILES[file].type }
  }

  /**
   * Have them made at once for these faces, one after the other, if they have none: a page waits for them.
   * @param ids - the faces, that of the first one first; empty when no page does.
   */
  want(ids: readonly string[]): void {
    this.wanted = ids
    if (this.off || this.held > 0) return
    const id = ids.find(one => this.running?.id === one || this.lacks(one))
    if (id === undefined) return
    if (this.running !== undefined) {
      if (this.running.id === id) this.running.wanted = true
      // The other one is made later.
      else void this.stop().then(() => { this.want(this.wanted) })
      return
    }
    const face = this.options.faces().find(one => one.id === id)
    if (face !== undefined) this.make(face, true)
  }

  /** Something may have changed: have them made in a while for faces that have none, and stop when something else goes on. */
  look(): void {
    if (this.off) return
    if (this.running !== undefined) {
      if (!this.running.wanted && this.options.busy()) void this.stop()
      return
    }
    this.timer ??= this.later()
  }

  /**
   * Change the files of a face, while none is being read or written here.
   * @param work - what changes them.
   */
  async without(work: () => Promise<void>): Promise<void> {
    this.held += 1
    await this.stop()
    try {
      await work()
    } finally {
      this.held -= 1
      this.want(this.wanted)
      this.look()
    }
  }

  /** End what is being made. Nothing is begun afterwards. */
  async dispose(): Promise<void> {
    this.off = true
    clearTimeout(this.timer)
    await this.stop()
  }

  private async stop(): Promise<void> {
    const { running } = this
    if (running === undefined) return
    running.stopped = true
    running.handle?.terminate()
    await running.gone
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
    if (this.off || this.running !== undefined) return
    const face = this.options.faces().find(({ id }) => this.lacks(id))
    if (face === undefined) return
    if (this.held > 0 || this.options.busy()) this.timer ??= this.later()
    else this.make(face, false)
  }

  /** Whether a face has no such files, and it is worth trying. */
  private lacks(id: string): boolean {
    const clip = clipOf(this.options.home(id))
    return clip !== undefined && !(this.given.has(id) && this.given.get(id) === clip) && this.name(id) === undefined
  }

  /** What is known of the files in the folder of a clip; undefined when they are not whole, or of another version. */
  private about(home: string): About | undefined {
    const path = join(home, FOLDER, ABOUT)
    const there = statSync(path, { throwIfNoEntry: false })
    if (there === undefined) return undefined
    const mark = `${there.mtimeMs} ${there.size}`
    let known = this.known.get(path)
    if (known?.mark !== mark) {
      known = { mark, about: read(path) }
      this.known.set(path, known)
    }
    return known.about
  }

  private make(face: Pick<Face, 'id' | 'kind' | 'frames'>, wanted: boolean): void {
    const { options } = this
    const home = options.home(face.id)
    const clip = clipOf(home)
    const making: Making = { id: face.id, wanted, handle: undefined, stopped: false, gone: Promise.resolve() }
    this.running = making
    const watch = setInterval(() => { this.look() }, Math.min(WATCH_MS, options.waitMs))
    watch.unref()
    making.gone = this.write(home, face, clip, making).then(
      () => true,
      (error: unknown) => {
        if (making.stopped) return false
        options.log(`no small files for Light mode: ${error instanceof Error ? error.message : String(error)}`)
        this.given.set(face.id, clip)
        return false
      },
    ).then((made) => {
      clearInterval(watch)
      this.running = undefined
      if (made) {
        options.log('a face has its small files for Light mode')
        options.onMade()
      }
      if (!making.stopped) this.want(this.wanted)
      this.look()
    })
  }

  /** Make both files, and say last that they are whole. */
  private async write(home: string, { kind, frames }: Pick<Face, 'kind' | 'frames'>, clip: number | undefined, making: Making): Promise<void> {
    const folder = join(home, FOLDER)
    // What says that they are whole goes first, and what is half made has other names.
    await rm(join(folder, ABOUT), { force: true, maxRetries: 10, retryDelay: 100 })
    mkdirSync(folder, { recursive: true })
    const part = (name: string): string => join(folder, `${name}.part`)
    const scale = ['-vf', `scale=${WIDTH}:-2:flags=area`]
    const done: LightName[] = ['picture']
    await this.run(making, ['-i', join(home, SOURCES.picture), ...scale, '-frames:v', '1', '-c:v', 'libwebp', '-quality', String(PICTURE_QUALITY), '-f', 'webp', part('picture')])
    if (kind === 'video') {
      // It plays forwards and backwards.
      const shown = 2 * frames
      const bits = Math.floor(CLIP_BYTES * 8 * FPS / shown)
      for (const pass of ['1', '2'] as const) {
        const said = await this.run(making, [
          '-threads', '2', '-i', join(home, SOURCES.idle), '-an', ...scale, '-fps_mode', 'passthrough',
          '-c:v', 'libvpx-vp9', '-b:v', String(bits), '-crf', String(CLIP_QUALITY), '-g', '9999', '-pix_fmt', 'yuv420p',
          '-deadline', 'good', '-cpu-used', pass === '1' ? '4' : '2', '-row-mt', '1', '-threads', '2',
          '-pass', pass, '-passlogfile', join(folder, 'pass'), '-progress', 'pipe:1',
          ...pass === '1' ? ['-f', 'null', '-'] : ['-f', 'webm', part('idle')],
        ])
        // The first pass only looks, and says of itself that it has none.
        if (pass === '1') continue
        const count = Number(/^frame=\s*(\d+)/.exec(said.slice(said.lastIndexOf('frame=')))?.[1])
        if (count !== shown) throw new Error(`the clip has ${count} pictures, and not ${shown}`)
      }
      await rm(join(folder, 'pass-0.log'), { force: true, maxRetries: 10, retryDelay: 100 })
      done.push('idle')
    }
    const name = createHash('sha256')
    const bytes: Partial<Record<LightName, number>> = {}
    for (const file of done) {
      const content = readFileSync(part(file))
      if (content.length === 0) throw new Error(`the ${file} is empty`)
      name.update(content)
      bytes[file] = content.length
    }
    if (making.stopped) throw new Error('stopped')
    for (const file of done) renameSync(part(file), join(folder, FILES[file].file))
    const about: About = { format: FORMAT, clip: clip ?? 0, name: name.digest('hex').slice(0, 16), bytes }
    writeFileSync(part('about'), JSON.stringify(about))
    renameSync(part('about'), join(folder, ABOUT))
  }

  /** Run ffmpeg behind everything else, and give what it says of its progress. */
  private async run(making: Making, args: readonly string[]): Promise<string> {
    if (making.stopped) throw new Error('stopped')
    const { subprocess, ffmpeg, hostCwd } = this.options
    const handle = subprocess.spawn({
      argv: [ffmpeg, '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args],
      cwd: hostCwd,
      stdio: { stdin: 'ignore', stdout: { maxBytes: OUTPUT_TAIL }, stderr: { maxBytes: OUTPUT_TAIL } },
      graceMs: GRACE_MS,
    })
    making.handle = handle
    try {
      setPriority(handle.pid, constants.priority.PRIORITY_LOW)
    } catch {
      // It is gone already, or this system has no such thing.
    }
    const cap = setTimeout(() => { handle.terminate() }, LONGEST_MS)
    cap.unref()
    try {
      const { exitCode } = await handle.done
      if (making.stopped) throw new Error('stopped')
      if (exitCode !== 0) throw new Error(`ffmpeg ended with ${String(exitCode)}: ${(handle.collected.stderr?.readFrom(0).text ?? '').trim().slice(-300)}`)
      return handle.collected.stdout?.readFrom(0).text ?? ''
    } finally {
      clearTimeout(cap)
      making.handle = undefined
    }
  }
}

/** Read a `light.json`; undefined when it is none of this version. */
function read(path: string): About | undefined {
  try {
    const { format, clip, name, bytes } = JSON.parse(readFileSync(path, 'utf8')) as Partial<Record<keyof About, unknown>>
    if (format !== FORMAT || typeof clip !== 'number' || typeof name !== 'string' || !/^[0-9a-f]{16}$/.test(name)) return undefined
    const sizes = Object.entries((typeof bytes === 'object' ? bytes : null) ?? {}).filter((one): one is [LightName, number] => isLight(one[0]) && typeof one[1] === 'number')
    return sizes.length === 0 ? undefined : { format, clip, name, bytes: Object.fromEntries(sizes) }
  } catch {
    // It was removed a moment ago, or is no JSON.
    return undefined
  }
}
