/**
 * The one face service of the app: whether it runs, and what goes through it.
 *
 * {@link FaceService.want} says which faces should be up: none, one, or two or three that
 * talk in turn. A single loop brings the process in line with that, one step at a
 * time: it ends what runs before it starts another, so however fast the user hides
 * and shows the face there is never a second one. When none is wanted the running process
 * is closed in the same call, also while it is still loading. A face that nobody sees for the
 * moment is still wanted for a while, see `voice-face.ts`: {@link FaceService.keep}.
 *
 * There is one process for all faces. It starts with one of them, and once that is
 * up it is told of the others, which it loads beside, one after the other. Changing one of them
 * leaves the others as they are, changing places tells the process nothing, and going back to
 * fewer lets go of the rest; only another face in the place of a single one is a new
 * process. A face that could not be loaded beside another one is `failed` by itself.
 *
 * It also ends when nothing was said for a while (`asleep`), which gives the
 * graphics card back; {@link FaceService.wake} loads it again.
 *
 * A process that dies by itself is started once more. If it dies again before it
 * has finished a sentence, the face is `failed` until the user asks for it anew.
 * So it is when {@link FaceServiceOptions.refusal} has a reason not to start it.
 * With several faces that is so for all; but the second try begins with another one,
 * so that a face with broken files does not take the rest down with it.
 *
 * @module avatar/service
 */
import type { FaceMood } from './faces.ts'
import type { FaceExit } from './process.ts'
import { NOT_INSTALLED } from './process.ts'
import { encodeRecord, RecordReader } from './wire.ts'
import type { Header } from './wire.ts'

/** Where the service stands. `off` is not wanted: no face, or nobody to draw for. */
export type ServiceState = 'off' | 'loading' | 'ready' | 'asleep' | 'failed'

/** How one face stands. */
export interface Standing {
  readonly state: ServiceState
  /** Why it is `failed`, in words for the user; '' otherwise. */
  readonly message: string
  /** What the process said of it when it was ready that means nothing here: it is for the page. */
  readonly more: Header
}

/** The part of a {@link FaceProcess} the service drives. */
export interface ServiceProcess {
  write(bytes: Buffer): boolean
  close(): Promise<void>
}

export interface FaceServiceOptions {
  /**
   * Start the process for one face.
   * @param face - the face's id.
   * @param onData - its output.
   * @param onExit - told once when it is gone.
   */
  readonly start: (face: string, onData: (chunk: Buffer) => void, onExit: (exit: FaceExit) => void) => ServiceProcess
  /**
   * The folder a face is loaded from.
   * @param face - the face's id.
   * @returns it, as the process has it with `start`.
   */
  readonly folder: (face: string) => string
  /**
   * Whether there is a reason not to load now.
   * @param faces - the faces' ids; the last is the one that is asked about, and those before it are loaded all the same.
   * @param instead - the loaded faces that a process which is up lets go of for them; left out when it has yet to be started.
   * @returns the reason, in words for the user; '' when there is none.
   */
  readonly refusal: (faces: readonly string[], instead?: readonly string[]) => string
  /** What to say when there is no engine and the service could not say so itself. */
  readonly installHint: string
  /** How long without a sentence before it ends. */
  readonly idleMs: number
  /** Told after every change of how a face stands. */
  readonly onState: () => void
  /** A picture, or the end, of a sentence that has not been cancelled. */
  readonly onJob: (header: Header, body: Buffer) => void
  /** What it says about large pictures, after {@link FaceService.large} and whenever that changes. */
  readonly onLarge: (header: Header) => void
  readonly log: (message: string) => void
}

/** How a sentence is drawn. */
export interface Manner {
  /** The picture of the clip to begin on; undefined goes on from the sentence before. */
  readonly base: number | undefined
  /** The mood it is spoken in; undefined is the neutral one. */
  readonly mood: FaceMood | undefined
  /** The mood its first pictures lead over from. */
  readonly from: FaceMood | undefined
  /** How strong that one is on the first picture, 0 to 1; left out for its full strength. */
  readonly fromLevel?: number | undefined
  /** What the mood falls back to once it has been there in full, 0 to 1; left out for one that stays as it is. */
  readonly ease?: number | undefined
  /** Whether only the mouth is drawn, small and of every second picture; left out for whole ones. */
  readonly light?: true | undefined
  /** Whether all pictures are drawn, or every second one at most; left out for as many as this PC keeps up with. */
  readonly pictures?: 'all' | 'fewer' | undefined
}

/** Deaths in a row, with no sentence finished between them, that make it `failed`. */
const MAX_STRIKES = 2

interface Running {
  /** The face it was started with. */
  readonly face: string
  process: ServiceProcess | undefined
  /** How each face stands that it has or was told of. */
  readonly faces: Map<string, Standing>
  /** The number of the last word about faces it was sent, and 0 for as long as it only ever had the one. */
  asked: number
}

const LOADING: Standing = { state: 'loading', message: '', more: {} }

export class FaceService {
  private readonly options: FaceServiceOptions
  private wanted: readonly string[] = []
  private running: Running | undefined
  /** Whether the loop is at work; it looks again after everything it waits for. */
  private busy = false
  private loop: Promise<void> = Promise.resolve()
  private now: ServiceState = 'off'
  private strikes = 0
  private problem = ''
  /** Faces with which the last try to load them ended badly. */
  private readonly bad = new Set<string>()
  /** Sentences whose pictures are still wanted, each with the face that says it. */
  private readonly jobs = new Map<number, string>()
  private idleTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options: FaceServiceOptions) {
    this.options = options
  }

  /** Where the first face stands. */
  get state(): ServiceState {
    return this.of(this.wanted[0]).state
  }

  /** Whether the process runs, or is on its way up. */
  get up(): boolean {
    return this.now === 'loading' || this.now === 'ready'
  }

  /** Whether a face is wanted and the process is not up but will be: it loads, or does so once the one before it has gone. */
  get coming(): boolean {
    return this.wanted.length > 0 && (this.now === 'loading' || this.now === 'off')
  }

  /**
   * How a face stands.
   * @param face - one that is wanted; undefined for the process itself.
   * @returns that; without a process that is up, it is the same for all.
   */
  of(face: string | undefined): Standing {
    if (face === undefined || this.now !== 'ready') return { state: this.now, message: this.now === 'failed' ? this.problem : '', more: {} }
    return this.running?.faces.get(face) ?? LOADING
  }

  /**
   * Say which faces should be up.
   * @param faces - their ids, that of the first one first; empty for none.
   */
  want(faces: readonly string[]): void {
    const before = this.wanted
    this.wanted = faces
    if (faces.join() !== before.join()) {
      // A new wish is a new try, whatever became of the last one. Fewer faces, or the same in other places, wake nobody.
      this.strikes = 0
      const isAwaited = faces.length === 0 || faces.some(face => !before.includes(face))
      if (this.now === 'failed' || (this.now === 'asleep' && isAwaited)) this.set('off')
    }
    this.follow()
  }

  /**
   * Go on with those of these faces that should be up already, and with no other: nobody is there for whom one would be loaded.
   * @param faces - as for {@link want}.
   */
  keep(faces: readonly string[]): void {
    this.want(faces.filter(face => this.wanted.includes(face)))
  }

  /** Try again after it failed or fell asleep, also one face that could not be loaded beside the other. */
  wake(): void {
    if (this.now === 'ready' && this.running !== undefined) this.arrange(this.running, true)
    if (this.now !== 'failed' && this.now !== 'asleep') return
    this.strikes = 0
    this.set('off')
    this.follow()
  }

  /**
   * Have one sentence spoken.
   * @param job - its number, new for each.
   * @param wav - its sound.
   * @param how - where it begins, and in which mood.
   * @param face - who says it; the first one when it is left out.
   * @returns false when that face is not ready to take it.
   */
  speak(job: number, wav: Buffer, how: Manner, face: string | undefined = this.wanted[0]): boolean {
    const { running } = this
    if (face === undefined || running?.process === undefined || this.of(face).state !== 'ready') return false
    this.jobs.set(job, face)
    // What is undefined is not in the record. Nor is the face for a process that only ever had the one.
    if (!running.process.write(encodeRecord({ type: 'speak', job, ...running.asked > 0 ? { face } : {}, ...how }, wav))) {
      this.jobs.delete(job)
      return false
    }
    this.armIdle()
    return true
  }

  /**
   * Have it draw large pictures from now on, or small ones again. A new process draws small ones.
   * @param on - whether large ones.
   * @returns false when there is no service ready to hear it.
   */
  large(on: boolean): boolean {
    return this.now === 'ready' && this.running?.process?.write(encodeRecord({ type: 'hd', on })) === true
  }

  /**
   * Say how far a sentence is heard, so that nothing of it is drawn that would come too late.
   * @param job - its number. One that is drawn already, or was dropped, is no matter.
   * @param at - how many seconds of it have been heard, below 0 just before it begins; null when it is over, or never will be heard.
   */
  sounds(job: number, at: number | null): void {
    if (this.jobs.has(job)) this.running?.process?.write(encodeRecord({ type: 'heard', job, ...at === null ? {} : { at } }))
  }

  /** Drop every sentence, whoever says it. Nothing of them is passed on from here on, whatever is still in the pipe. */
  cancel(): void {
    if (this.jobs.size === 0) return
    this.jobs.clear()
    this.running?.process?.write(encodeRecord({ type: 'cancel' }))
    // No end of them is heard any more, which it otherwise counts from.
    this.armIdle()
  }

  /**
   * End it for good.
   * @returns when it is gone.
   */
  async dispose(): Promise<void> {
    this.want([])
    await this.settled()
  }

  /**
   * Wait until the process is in line with what is wanted.
   * @returns when it is: gone, or started, though perhaps still loading.
   */
  async settled(): Promise<void> {
    while (this.busy) await this.loop
  }

  private set(state: ServiceState): void {
    if (this.now === state) return
    this.now = state
    this.options.onState()
  }

  private follow(): void {
    if (this.busy) return
    this.busy = true
    this.loop = this.step()
  }

  /** The faces that should be up at this moment. */
  private target(): readonly string[] {
    return this.now === 'failed' || this.now === 'asleep' ? [] : this.wanted
  }

  /**
   * Whether these faces can be had from the process there is. With several its networks are worth keeping also when all are
   * other ones. One alone that it could not load is tried in a process of its own.
   */
  private serves(running: Running, faces: readonly string[]): boolean {
    return faces.some(face => (running.faces.get(face)?.state ?? 'failed') !== 'failed') || (faces.length > 1 && this.now === 'ready')
  }

  private async step(): Promise<void> {
    for (;;) {
      const faces = this.target()
      const { running } = this
      if (running !== undefined && !this.serves(running, faces)) {
        this.jobs.clear()
        clearTimeout(this.idleTimer)
        if (this.now === 'loading' || this.now === 'ready') this.set('off')
        await running.process?.close()
        if (this.running === running) this.running = undefined
        continue
      }
      // One that has yet to be told of the others hears it when it is ready.
      if (running !== undefined) this.arrange(running)
      // Of several, one that could not be loaded does not come first: behind another it does no harm.
      const face = faces.find(one => !this.bad.has(one)) ?? faces[0]
      if (running !== undefined || face === undefined) {
        this.busy = false
        return
      }
      this.start(face)
    }
  }

  /**
   * Tell a process that is up which faces it is to have, if that is news to it.
   * @param running - the process.
   * @param again - whether to try those again that it could not load.
   */
  private arrange(running: Running, again = false): void {
    if (this.now !== 'ready') return
    const { wanted } = this
    const gone = [...running.faces.keys()].filter(face => !wanted.includes(face))
    const lacking = wanted.filter((face) => {
      const standing = running.faces.get(face)
      return standing === undefined || (again && standing.state === 'failed')
    })
    if (gone.length === 0 && lacking.length === 0) return
    // Only what is there makes room.
    const instead = gone.filter(face => running.faces.get(face)?.state === 'ready')
    for (const face of gone) {
      running.faces.delete(face)
      this.drop(face)
    }
    const coming: string[] = []
    for (const face of lacking) {
      const message = this.options.refusal([...coming, face], instead)
      if (message === '') coming.push(face)
      else this.options.log(`another face was not loaded: ${message}`)
      running.faces.set(face, message === '' ? LOADING : { state: 'failed', message, more: {} })
    }
    running.asked += 1
    const faces = wanted.filter(face => running.faces.get(face)?.state !== 'failed').map(face => ({ id: face, baked: this.options.folder(face) }))
    running.process?.write(encodeRecord({ type: 'faces', asked: running.asked, faces }))
    this.options.onState()
  }

  /** Forget the sentences of a face that is let go of. */
  private drop(face: string): void {
    const its = [...this.jobs].filter(([, whose]) => whose === face)
    for (const [job] of its) this.jobs.delete(job)
    if (its.length > 0) this.armIdle()
  }

  /** What the process says of a face it was told to have. An answer to anything but the last word is out of date. */
  private heard({ type: _type, asked, id, state, message, loadMs, ...more }: Header): void {
    const { running } = this
    if (typeof id !== 'string' || running === undefined || running.asked !== asked) return
    const before = running.faces.get(id)?.state
    // Those that are up are named each time.
    if (before === undefined || before === state) return
    if (state === 'ready') {
      this.options.log(`another face ready after ${String(loadMs)} ms`)
      this.bad.delete(id)
      running.faces.set(id, { state, message: '', more })
    } else {
      this.options.log(`another face was not loaded: ${String(message)}`)
      this.bad.add(id)
      running.faces.set(id, { state: 'failed', message: String(message), more: {} })
    }
    this.options.onState()
  }

  private start(face: string): void {
    const refusal = this.options.refusal([face])
    if (refusal !== '') {
      this.options.log(`not started: ${refusal}`)
      this.problem = refusal
      this.set('failed')
      return
    }
    const running: Running = { face, process: undefined, faces: new Map([[face, LOADING]]), asked: 0 }
    this.running = running
    this.problem = ''
    this.set('loading')
    const reader = new RecordReader()
    const mine = (): boolean => this.running === running
    running.process = this.options.start(face, (chunk) => {
      if (!mine()) return
      try {
        for (const { header, body } of reader.push(chunk)) this.receive(header, body)
      } catch (error) {
        this.problem = 'The face service sent something unreadable.'
        this.options.log(`${this.problem} ${String(error)}`)
        void running.process?.close()
      }
    }, (exit) => {
      if (mine()) this.ended(exit)
    })
  }

  private receive(header: Header, body: Buffer): void {
    const { type, job } = header
    if (type === 'ready' && this.now === 'loading' && this.running !== undefined) {
      const { type: _type, width: _width, height: _height, fps: _fps, frames: _frames, loadMs, vramMb: _vramMb, ...more } = header
      this.options.log(`ready after ${String(loadMs)} ms`)
      this.bad.delete(this.running.face)
      this.running.faces.set(this.running.face, { state: 'ready', message: '', more })
      this.set('ready')
      this.armIdle()
      this.arrange(this.running)
    } else if (type === 'face') {
      this.heard(header)
    } else if (type === 'error' && job === undefined) {
      this.problem = String(header['message'])
    } else if (type === 'hd') {
      this.options.onLarge(header)
    } else if (typeof job === 'number' && this.jobs.has(job)) {
      if (type === 'done' || type === 'error') this.jobs.delete(job)
      if (type === 'done') this.strikes = 0
      if (type === 'error') this.options.log(`a sentence was not drawn: ${String(header['message'])}`)
      this.options.onJob(header, body)
      if (type !== 'frame') this.armIdle()
    }
  }

  private ended(exit: FaceExit): void {
    if (this.now === 'loading' && !exit.expected && this.running !== undefined) this.bad.add(this.running.face)
    this.running = undefined
    this.jobs.clear()
    clearTimeout(this.idleTimer)
    // Ended here, by a step that is waiting for this and goes on by itself.
    if (exit.expected && this.busy) return
    const absent = exit.code === NOT_INSTALLED
    this.strikes += 1
    this.options.log(`ended by itself with ${String(exit.code)}: ${exit.detail === '' ? 'no reason given' : exit.detail}`)
    if (this.problem === '') this.problem = absent ? this.options.installHint : 'The face service stopped.'
    if (absent || this.strikes >= MAX_STRIKES) {
      this.set('failed')
      return
    }
    this.set('off')
    this.follow()
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer)
    if (this.jobs.size > 0) return
    this.idleTimer = setTimeout(() => {
      this.options.log('ended, nothing was said for a while')
      this.set('asleep')
      this.follow()
    }, this.options.idleMs)
    this.idleTimer.unref()
  }
}
