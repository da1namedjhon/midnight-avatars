/**
 * Files of a list, in the folder for downloads: those that the face is installed from (`face.ts`), and the films of the avatars that come with the app
 * (`samples.ts`). Each has a fixed size and SHA-256.
 *
 * One that lies there under its name, whole and with the right checksum, counts as fetched, whoever has put it there. What this app has fetched is in
 * the record (`record.ts`) and is deleted once it is used; everything else is the user's and stays.
 *
 * Files of the app's own can come along with it, in its folder `files`: whole, or in parts called `<name>.1`, `<name>.2` and so on, because GitHub
 * takes no file of more than 100 MB. Such a file is copied from there and never fetched.
 * @module setup/downloads
 */

import { createReadStream, createWriteStream, existsSync, statSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ModelFetcher } from '../voice/model-fetch.ts'
import type { FetchFile, ModelFetcherOptions } from '../voice/model-fetch.ts'
import { FetchError } from './faults.ts'
import { checksumOf, TakenError } from './record.ts'

/** A file of a list. */
export interface ListedFile {
  /** Its path in the folder for downloads, with `/`. */
  name: string
  /** Missing when it comes with a release and there is none yet. */
  url?: string
  second?: string
  bytes: number
  sha256: string
}

/** What is fetched with: the folder, and what this shares with others that fetch. The last three are how patiently, for the checks. */
export type DownloadsOptions = Pick<ModelFetcherOptions, 'downloadsDir' | 'record' | 'lock' | 'line' | 'info' | 'pauses' | 'leastBytes' | 'stallMs'> & {
  /** Where files lie that have come along with the app. */
  filesDir?: string
}

/** The files that a stream is made of, one after the other. */
async function* inOne(paths: readonly string[]): AsyncGenerator<Buffer> {
  for (const path of paths) for await (const piece of createReadStream(path)) yield piece as Buffer
}

/** How far the fetching is. */
export interface Far {
  got: number
  bytes: number
  /** Something else is being fetched. */
  isWaiting: boolean
}

/** The files of one list. */
export class Downloads {
  private readonly options: DownloadsOptions
  /** What is being fetched, and what had come of the same files before. */
  private now: { fetcher: ModelFetcher<'files'>; before: number } | undefined
  /** Files whose checksum was taken, by path, with what tells whether they are still the same. */
  private readonly checked = new Map<string, { mark: string; sha256: string }>()

  constructor(options: DownloadsOptions) {
    this.options = options
  }

  /** How far it is; undefined while nothing is fetched. */
  get far(): Far | undefined {
    const state = this.now?.fetcher.states()[0]
    if (this.now === undefined || state === undefined) return undefined
    const { before } = this.now
    return { got: before + state.got, bytes: before + state.bytes, isWaiting: state.state === 'waiting' }
  }

  placeOf({ name }: Pick<ListedFile, 'name'>): string {
    return join(this.options.downloadsDir, name)
  }

  /** How much of a file has come, in bytes. */
  sizeOf(file: ListedFile): number {
    const at = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0
    return Math.min(at(this.placeOf(file)) || at(this.partOf(file)), file.bytes)
  }

  /** Whether a file can be had: there is an address, it has come along with the app, or somebody has put it there. */
  async canBeHad(file: ListedFile): Promise<boolean> {
    return file.url !== undefined || this.besides(file) !== undefined || await this.isWhole(file)
  }

  /** Whether a file lies there as it has to be. Its checksum is taken once for as long as nobody changes it. */
  async isWhole(file: ListedFile, signal?: AbortSignal): Promise<boolean> {
    const path = this.placeOf(file)
    const found = statSync(path, { throwIfNoEntry: false })
    if (found?.isFile() !== true || found.size !== file.bytes) return false
    const mark = `${found.size} ${found.mtimeMs} ${found.ino}`
    const known = this.checked.get(path)
    if (known?.mark === mark) return known.sha256 === file.sha256
    const sha256 = await checksumOf(path, signal)
    this.checked.set(path, { mark, sha256 })
    return sha256 === file.sha256
  }

  /**
   * See to it that nothing else lies where a file goes. One that is right already may stay.
   * @throws {TakenError} when something of the user's is there. That is left as it is.
   */
  async clearPlace(file: ListedFile, signal: AbortSignal): Promise<void> {
    const path = this.placeOf(file)
    if (!existsSync(path) || await this.isWhole(file, signal)) return
    // It can be of an earlier version of the app.
    await this.options.record.remove([path])
    if (existsSync(path)) throw new TakenError(path)
  }

  /**
   * Fetch those of some files that are not there yet, or go on with them.
   * @param title - what they are, for the log.
   * @param files - which, in this order.
   * @param signal - stops it. What has come stays.
   * @throws {FetchError} when one has not come.
   */
  async fetch(title: string, files: readonly ListedFile[], signal: AbortSignal): Promise<void> {
    const missing: ListedFile[] = []
    for (const file of files) if (!await this.isWhole(file, signal)) missing.push(file)
    signal.throwIfAborted()
    for (const file of [...missing]) if (await this.takeBeside(file, signal)) missing.splice(missing.indexOf(file), 1)
    if (missing.length === 0) return
    const fetcher = new ModelFetcher({ ...this.options, models: [{ id: 'files', title, files: missing.map(file => this.fetchable(file)) }], isPatient: true })
    const stop = (): void => { void fetcher.stop() }
    this.now = { fetcher, before: files.filter(file => !missing.includes(file)).reduce((sum, { bytes }) => sum + bytes, 0) }
    signal.addEventListener('abort', stop, { once: true })
    fetcher.start()
    try {
      await fetcher.rest()
    } finally {
      signal.removeEventListener('abort', stop)
      this.now = undefined
    }
    signal.throwIfAborted()
    const error = fetcher.states()[0]?.error
    if (error !== undefined) throw new FetchError(error)
  }

  /** Delete a file that this app has fetched, also when that is not finished. */
  async remove(file: ListedFile): Promise<void> {
    await this.options.record.remove([this.placeOf(file)])
    await rm(this.partOf(file), { force: true, maxRetries: 5 })
  }

  /** @returns what tells whether a file goes once it is used, or also one that may still come: this app has fetched it, or nobody has yet. */
  goes(): (file: ListedFile) => boolean {
    const isOurs = this.options.record.noted()
    return (file) => {
      const place = this.placeOf(file)
      return !existsSync(place) || isOurs(place)
    }
  }

  /**
   * Tell whether a file has come along with the app, so that nothing has to be fetched for it.
   * @param file - which.
   * @returns whether all of it lies there. Its checksum is looked at when it is used.
   */
  isBeside(file: ListedFile): boolean {
    return this.besides(file) !== undefined
  }

  /** Where a file lies that has come along with the app, in its parts; undefined when it has not, or not all of it. */
  private besides({ name, bytes }: ListedFile): readonly string[] | undefined {
    const { filesDir } = this.options
    if (filesDir === undefined) return undefined
    const sizeOf = (path: string): number | undefined => statSync(path, { throwIfNoEntry: false })?.size
    const whole = join(filesDir, name)
    if (sizeOf(whole) === bytes) return [whole]
    const parts: string[] = []
    let sum = 0
    for (let size = sizeOf(`${whole}.1`); size !== undefined; size = sizeOf(`${whole}.${parts.length + 1}`)) {
      parts.push(`${whole}.${parts.length + 1}`)
      sum += size
    }
    return sum === bytes ? parts : undefined
  }

  /**
   * Copy a file that has come along with the app. From then on it is like one that was fetched.
   * @returns false when there is none.
   * @throws {FetchError} when it is damaged and there is no address to have it from.
   */
  private async takeBeside(file: ListedFile, signal: AbortSignal): Promise<boolean> {
    const from = this.besides(file)
    if (from === undefined) return false
    const part = this.partOf(file)
    await mkdir(dirname(part), { recursive: true })
    await pipeline(inOne(from), createWriteStream(part), { signal })
    if (await checksumOf(part, signal) !== file.sha256) {
      await rm(part, { force: true, maxRetries: 5 })
      if (file.url !== undefined) return false
      throw new FetchError(`${file.name}, which came with the app, is damaged. Download the app again.`)
    }
    await this.options.record.put(part, this.placeOf(file), file.sha256)
    return true
  }

  private partOf(file: ListedFile): string {
    return new ModelFetcher({ ...this.options, models: [] }).partPath(this.fetchable(file))
  }

  private fetchable(file: ListedFile): FetchFile {
    const { url = '', second, bytes, sha256 } = file
    return { url, second, path: this.placeOf(file), bytes, sha256 }
  }
}
