/**
 * Brings the avatars that come with the app: fetches the films of each, one after the other, and has an avatar made of them
 * (`../avatar/samples.ts`). What was fetched goes then.
 *
 * All come in their normal size first, so that they can talk soon, and after that their HD is put in, which has a file of its own. One that is there
 * without HD gets that alone. An avatar whose clips the user has replaced is theirs, and has nothing to do with this HD.
 *
 * It needs the engine in the Linux of the app, though not the graphics card. So while the face is being installed it waits, and when there is no face it
 * says so. Whoever has the avatars takes part with {@link SampleSetup.join}: in the running app that is the talking face, and on the command line
 * `cli.ts`.
 *
 * Broken off, the films stay and are gone on with the next time, but nothing of an avatar does. Which ones the user has asked for is kept by `setup.ts`,
 * and so is whose HD could not be had. One that the user has deleted can be had again.
 * @module setup/samples
 */

import { setTimeout as sleep } from 'node:timers/promises'
import type { SampleFace } from '../avatar/faces.ts'
import type { AvatarHd, Sample, SampleFile, SampleHome } from '../avatar/samples.ts'
import { sizeText } from '../voice/model-fetch.ts'
import type { Downloads, ListedFile } from './downloads.ts'
import type { FaceSetup } from './face.ts'
import { FetchError, inFull, inWords } from './faults.ts'
import type { SetupLock } from './lock.ts'
import { Refusal } from './refusal.ts'
import type { Avatar } from './state.ts'

/** How often it is looked whether the face is installed. */
const LOOK_MS = 250
/** How much of what one takes in the end lies there besides while it is unpacked: the pictures of one of its clips. */
const MEANWHILE = 0.2
/** What is left free on the drive when HD is put into an avatar. `setup.ts` leaves more, so that what had room there has it here as well. */
const SPARE_BYTES = 500_000_000
/** What it says of films that nobody can have yet. */
const LATER = 'It comes with the first release of this app.'

/** What it works with. */
export interface SampleOptions {
  /** In their order; the first comes with the face by itself. */
  samples: readonly Sample[]
  /** The address of a file of the release; undefined while there is none. */
  releaseUrl: (name: string) => string | undefined
  downloads: Downloads
  lock: SetupLock
  face: Pick<FaceSetup, 'isBusy'>
  /** How much is free on the drive of the avatars, in bytes; undefined when that is not known. */
  free: () => Promise<number | undefined>
  /** Hears what is done, and all of a fault. */
  info: (message: string) => void
  /** Called when an avatar has been made of one. */
  onTaken: (id: string) => void
  /** Called when one, or only its HD, could not be brought, for another reason than that the face is lacking. It is not tried again unasked. */
  onFailed: (id: string, isHd: boolean) => void
}

/** Brings them, and says how far that is. */
export class SampleSetup {
  private readonly options: SampleOptions
  private home: SampleHome | undefined
  /** Those that were asked for, or lack their HD, the first of them being brought now. */
  private queue: Sample[] = []
  private run: Promise<void> | undefined
  private abort = new AbortController()
  /** Of the first: which file it is at, how much of that is unpacked, in hundredths, once that has begun, and what it has to wait for. */
  private now: { readonly file?: SampleFile; percent?: number; why?: string } = {}
  /** What went wrong, by the name of the file. */
  private readonly errors = new Map<string, string>()

  constructor(options: SampleOptions) {
    this.options = options
  }

  /** The one that comes with the face; undefined when there is none. */
  get first(): string | undefined {
    return this.options.samples[0]?.id
  }

  /** Whether any is being brought, or waits for that. */
  get isBusy(): boolean {
    return this.run !== undefined
  }

  /**
   * Have the avatars from now on.
   * @param home - whoever has them.
   * @returns how to stop that.
   */
  join(home: SampleHome): () => void {
    this.home = home
    return () => { if (this.home === home) this.home = undefined }
  }

  /** @returns why none can be added now, as sentences; '' when one can. */
  why(): string {
    return this.home === undefined ? 'The avatars cannot be reached just now.' : this.home.why()
  }

  /** @returns the picture of one for choosing, as a Windows path; undefined when there is no such sample. */
  picture(id: string): string | undefined {
    return this.options.samples.find(sample => sample.id === id)?.picture
  }

  /** @returns how each of them stands. */
  async states(): Promise<Avatar[]> {
    const { downloads, samples } = this.options
    const there = this.home?.there()
    return await Promise.all(samples.map(async (sample): Promise<Avatar> => {
      const { id, name, line, film } = sample
      const files = this.filesOf(sample)
      const sum = (size: (one: SampleFile) => number): number => files.reduce((all, one) => all + size(one), 0)
      const about = { id, name, line, bytes: sum(one => one.bytes), got: sum(one => downloads.sizeOf(this.listed(one))), diskBytes: sum(one => one.unpacked) }
      const face = there?.get(id)
      if (this.queue.includes(sample) && (face === undefined || this.now.file === film)) return { ...about, ...this.progress(film) }
      if (face !== undefined) {
        const hd = this.hdOf(id, face)
        return { ...about, got: about.bytes, state: 'there', ...hd === undefined ? {} : { hd } }
      }
      if (!await downloads.canBeHad(this.listed(film))) return { ...about, state: 'later', why: LATER }
      const [error, here] = [this.errors.get(film.file), files.every(one => downloads.isBeside(this.listed(one))) ? { isHere: true } as const : {}]
      return error === undefined ? { ...about, ...here, state: 'missing' } : { ...about, ...here, state: 'failed', error }
    }))
  }

  /**
   * Say how the HD stands that comes ready-made with an avatar.
   * @param id - which.
   * @param face - the avatar that was made of it.
   * @returns it; undefined when none comes with it, and for an avatar that is the user's own by now.
   */
  hdOf(id: string, face: SampleFace): AvatarHd | undefined {
    const sample = this.options.samples.find(one => one.id === id)
    if (sample?.hd === undefined || !face.isOriginal || (sample.film.frames ?? face.frames) !== face.frames) return undefined
    if (face.hd) return { state: 'there' }
    if (this.queue.includes(sample)) {
      const { state, percent, why } = this.progress(sample.hd)
      return { state, ...percent === undefined ? {} : { percent }, ...why === undefined ? {} : { why } }
    }
    const error = this.errors.get(sample.hd.file)
    return error === undefined ? { state: 'missing' } : { state: 'failed', error }
  }

  /**
   * Reckon how much more has to be free on the drive for some of them: the films lie there twice until an avatar is made of them,
   * and while that is done some of its pictures as well.
   * @param ids - which. Those that are under way are reckoned as well, and of one that is there only the HD, unless it has that.
   * @returns the most that is taken at any moment, in bytes, with nothing to spare.
   */
  roomFor(ids: readonly string[]): number {
    const { downloads, samples } = this.options
    const there = this.home?.there()
    const goes = downloads.goes()
    let [now, most] = [0, 0]
    for (const one of samples.filter(({ id }) => ids.includes(id)).flatMap(sample => this.filesOf(sample, there?.get(sample.id)))) {
      const { bytes, unpacked } = one
      const file = this.listed(one)
      now += bytes - downloads.sizeOf(file)
      most = Math.max(most, now + bytes + Math.ceil(unpacked * (1 + MEANWHILE)))
      now += unpacked - (goes(file) ? bytes : 0)
    }
    return most
  }

  /**
   * Begin to bring some, or go on with them. What is there already or under way is left alone, but for an avatar that lacks its HD.
   * @param ids - which.
   */
  start(ids: readonly string[]): void {
    const there = this.home?.there()
    const wanted = this.options.samples.filter(sample => ids.includes(sample.id) && !this.queue.includes(sample) && this.filesOf(sample, there?.get(sample.id)).length > 0)
    for (const { file } of wanted.flatMap(sample => this.filesOf(sample))) this.errors.delete(file)
    this.queue.push(...wanted)
    if (this.run === undefined) this.work()
  }

  /**
   * Stop. What has come of films stays.
   * @returns when nothing is written any more.
   */
  async stop(): Promise<void> {
    this.queue = []
    this.abort.abort()
    await this.run
  }

  /** Delete the films that this app has fetched and nobody has used. */
  async discard(): Promise<void> {
    for (const file of this.options.samples.flatMap(sample => this.filesOf(sample))) await this.options.downloads.remove(this.listed(file))
  }

  /** How far one of the files is, of those that are in the queue. */
  private progress(file: SampleFile): Pick<AvatarHd, 'percent' | 'why'> & Partial<Pick<Avatar, 'bytes' | 'got'>> & { state: 'waiting' | 'fetching' | 'installing' } {
    const { downloads } = this.options
    if (file !== this.now.file) return { state: 'waiting' }
    const { percent, why } = this.now
    if (percent !== undefined) return { state: 'installing', percent }
    if (downloads.far?.isWaiting === false) return { state: 'fetching', bytes: file.bytes, got: downloads.sizeOf(this.listed(file)) }
    return { state: 'waiting', ...why === undefined ? {} : { why } }
  }

  /** The files of one that are to be unpacked, in their order; with an avatar that was made of it, what that lacks. */
  private filesOf({ id, film, hd }: Sample, face?: SampleFace): SampleFile[] {
    if (hd === undefined) return face === undefined ? [film] : []
    if (face === undefined) return [film, hd]
    const { state = 'there' } = this.hdOf(id, face) ?? {}
    return state === 'there' ? [] : [hd]
  }

  private listed({ file, bytes, sha256 }: SampleFile): ListedFile {
    const url = this.options.releaseUrl(file)
    return { name: file, bytes, sha256, ...url === undefined ? {} : { url } }
  }

  private work(): void {
    if (this.queue.length === 0) return
    this.abort = new AbortController()
    this.run = this.bringAll(this.abort.signal).finally(() => {
      this.run = undefined
      // Asked for again while the stopped run was still coming to its end.
      this.work()
    })
  }

  private async bringAll(signal: AbortSignal): Promise<void> {
    const { face, info, lock } = this.options
    try {
      await lock.take()
    } catch (error) {
      const there = this.home?.there()
      for (const sample of this.queue) this.errors.set(this.filesOf(sample, there?.get(sample.id))[0]?.file ?? '', inWords(error))
      this.queue = []
      return
    }
    try {
      for (let sample = this.queue[0]; sample !== undefined; sample = this.queue[0]) {
        try {
          await this.bring(sample, signal)
        } catch (error) {
          if (signal.aborted) return
          const { file = sample.film } = this.now
          const isHd = file === sample.hd
          // The face is being installed anew, and what was at work had to end for that. It waits for it, and begins again.
          if (isHd && face.isBusy) continue
          // Whose avatar was deleted meanwhile lacks nothing any more.
          if (!isHd || this.home?.there().has(sample.id) !== false) {
            this.errors.set(file.file, inWords(error))
            if (this.why() === '') this.options.onFailed(sample.id, isHd)
            info(`the avatar ${sample.name}: ${isHd ? 'without HD' : 'not added'}: ${inFull(error)}`)
          }
        } finally {
          this.now = {}
        }
        // Whoever stopped it has emptied it, and a new start may have filled it again.
        if (this.queue[0] === sample) this.queue.shift()
      }
    } finally {
      lock.release()
    }
  }

  /** What one of them lacks: an avatar of its films, and then the HD for that. */
  private async bring(sample: Sample, signal: AbortSignal): Promise<void> {
    const { info, onTaken } = this.options
    const lacking = (): SampleFile | undefined => this.filesOf(sample, this.home?.there().get(sample.id))[0]
    const isNew = lacking() === sample.film
    if (isNew) {
      this.now = { file: sample.film }
      await this.unpack(sample, sample.film, signal)
      onTaken(sample.id)
      info(`the avatar ${sample.name}: added`)
    }
    if (sample.hd === undefined || lacking() !== sample.hd) return
    // An avatar that can talk soon comes before what only makes another one sharper, and the HD of those then in the order they were asked for.
    const [there, others] = [this.home?.there(), this.queue.slice(1)]
    if ((isNew && others.length > 0) || others.some(({ id }) => there?.has(id) !== true)) {
      this.queue.push(sample)
      return
    }
    this.now = { file: sample.hd }
    await this.unpack(sample, sample.hd, signal)
    info(`the avatar ${sample.name}: in HD`)
  }

  /** Bring one file, and have it unpacked into an avatar. */
  private async unpack(sample: Sample, file: SampleFile, signal: AbortSignal): Promise<void> {
    const { downloads, face, free } = this.options
    const [isHd, listed] = [file === sample.hd, this.listed(file)]
    while (face.isBusy) await sleep(LOOK_MS, undefined, { signal })
    if (this.why() !== '') throw new Refusal(409, this.why())
    if (!await downloads.canBeHad(listed)) throw isHd ? new FetchError(`${file.file}, which comes with the app, is missing. Download the app again.`) : new Refusal(409, LATER)
    if (isHd) {
      // Nobody has looked at that for an avatar that was there before, and for any other it is some time ago.
      const [there, room] = [await free(), this.roomFor([sample.id]) + SPARE_BYTES]
      if (there !== undefined && there < room) throw new Refusal(409, `The drive has ${sizeText(there)} free, and HD needs ${sizeText(room)} for ${sample.name}. Until then the normal picture is shown.`)
    }
    await downloads.clearPlace(listed, signal)
    await downloads.fetch(`the ${isHd ? 'HD ' : ''}films of ${sample.name}`, [listed], signal)
    // The face may have been removed while they came.
    if (this.home === undefined || this.why() !== '') throw new Refusal(409, this.why())
    const { now } = this
    const how = { signal, onPercent: (percent: number) => { now.percent = percent } }
    if (isHd) await this.home.sharpen(sample, downloads.placeOf(listed), { ...how, onWait: (why) => { now.why = why } })
    else await this.home.take(sample, downloads.placeOf(listed), how)
    await downloads.remove(listed)
  }
}
