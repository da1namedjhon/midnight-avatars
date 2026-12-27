/**
 * Fetches what `models.ts` lists, only when it is told to, and says how far it is.
 *
 * A file is written into the folder for downloads as `<name>.<checksum>.part`. It gets its place once its size and its SHA-256 are right, both
 * taken from the drive when all of it has been written there, and is noted as the app's own just before that (`setup/record.ts`), so what this has
 * put somewhere is whole. An archive never gets a place: it is
 * unpacked as soon as it is right (`setup/unpack.ts`) and then removed. When the connection breaks it goes on from where it was, after a pause, and
 * gives up after a few times without anything worth the name; when the user stops it or the app ends or is killed, the part stays, and goes on from
 * there when the user asks for it again. It never begins or goes on by itself. A file with a second address is taken from there when the first one
 * does not give it, from where it was as well.
 * @module voice/model-fetch
 */

import { existsSync, statSync } from 'node:fs'
import { mkdir, open, rm, statfs } from 'node:fs/promises'
import { basename, dirname, join, parse } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { BusyError } from '../setup/lock.ts'
import type { SetupLock } from '../setup/lock.ts'
import { checksumOf, TakenError } from '../setup/record.ts'
import type { FetchedRecord } from '../setup/record.ts'
import { ArchiveError, unpack } from '../setup/unpack.ts'
import type { FetchLine } from './fetch-line.ts'
import { isFileThere, isModelThere, placeOf } from './models.ts'
import type { Model, ModelFile, ModelId } from './models.ts'

/** A file that may have a second address, for when the first one is gone, or gives something else. */
export interface FetchFile extends ModelFile {
  second?: string | undefined
}

/** What is fetched together. */
export interface Fetched<Id extends string = ModelId> extends Omit<Model, 'id' | 'files'> {
  id: Id
  files: readonly FetchFile[]
}

/** How a model stands. */
export interface ModelState<Id extends string = ModelId> {
  id: Id
  /** `waiting` is one whose turn comes. */
  state: 'there' | 'missing' | 'waiting' | 'fetching' | 'unpacking' | 'failed'
  bytes: number
  /** How much of it is on this PC, also from an earlier time. */
  got: number
  /** Why it failed, as a sentence. */
  error?: string
}

/** What to fetch, and how patiently. */
export interface ModelFetcherOptions<Id extends string = ModelId> {
  models: readonly Fetched<Id>[]
  /** The folder for what is not finished. */
  downloadsDir: string
  /** Puts what is finished in its place, and keeps that it came from here. */
  record: FetchedRecord
  /** Hears when one has come, or has not. */
  info: (message: string) => void
  /** Called when one has come. */
  onThere?: (id: Id) => void
  /** Keeps another program from fetching the same at the same time. */
  lock?: Pick<SetupLock, 'take' | 'release'>
  /** Shared with others that fetch, so that one waits for the other. It is kept until all that was asked for has come. */
  line?: FetchLine
  /** Give the line back after every file, because there are many, and what others fetch is quick. */
  isPatient?: boolean
  /** Pauses before each new attempt, in ms; after the last one it gives up. */
  pauses?: readonly number[]
  /** How much has to come for an attempt to count as one that got on, in bytes. */
  leastBytes?: number
  /** After how long without a single byte an attempt counts as broken, in ms. */
  stallMs?: number
}

const PAUSES = [1000, 2000, 5000, 10_000, 20_000]
/** Otherwise a server that sends one byte each time would keep it going for ever. */
const LEAST_BYTES = 1_000_000
const STALL_MS = 30_000
/** Addresses that only name another one, and how many of them may follow each other. */
const [REDIRECTS, MOST_REDIRECTS] = [new Set([301, 302, 303, 307, 308]), 10]
/** An address on this PC, as only the checks have one. */
const HERE = /^(?:127\.0\.0\.1|localhost|\[::1\])$/
/** What is left free on the drive beyond what is fetched. */
const SPARE_BYTES = 100_000_000

/** A fault whose message is a sentence for the user. */
class PlainError extends Error {}
/** One that another attempt would not mend. */
class FinalError extends PlainError {}
/** What came is not what was expected. */
class WrongFileError extends PlainError {}

/** Where the archive of a part is unpacked. */
const folderFor = (part: string): string => `${part}.unpacked`

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0

/**
 * Look for the nearest folder that is there.
 * @param path - any path.
 * @returns the folder it lies in, or one above that.
 */
export function folderThere(path: string): string {
  const { dir, root } = parse(path)
  return dir === root || existsSync(dir) ? dir : folderThere(dir)
}

/** What tells one drive from another, also where a folder leads to another one; undefined when it is not there. */
const driveOf = (path: string): number | undefined => statSync(folderThere(path), { throwIfNoEntry: false })?.dev

/**
 * Look how much room there is.
 * @param path - any path on the drive; it need not be there.
 * @returns the free bytes.
 */
export async function freeBytes(path: string): Promise<number> {
  const { bavail, bsize } = await statfs(folderThere(path))
  return bavail * bsize
}

/**
 * Say a size for a person.
 * @param bytes - the size.
 * @returns it in MB or GB.
 */
export function sizeText(bytes: number): string {
  return bytes < 999_500_000 ? `${Math.ceil(bytes / 1_000_000)} MB` : `${(bytes / 1_000_000_000).toFixed(1)} GB`
}

/** What a fault says, with its reason, for the log: `fetch` itself only says that it failed. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error)
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message
}

/** What the codes of common faults mean to the user, with the server or the file in the place of `$`. */
const MEANINGS: readonly (readonly [RegExp, string])[] = [
  [/^(ENOTFOUND|EAI_AGAIN)$/, '$ was not found. This PC may have no connection to the internet.'],
  [/CERT|SIGNATURE|^ERR_TLS/, 'The secure connection to $ could not be checked. The network of a company, or a program that looks for viruses, can be in the way.'],
  [/^(ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$/, '$ could not be reached.'],
  [/^(ENOSPC|EDQUOT)$/, 'The drive is full.'],
  [/^(EPERM|EACCES|EBUSY|EROFS|EEXIST|ENOTDIR)$/, 'A file in the folder of the app could not be written. Another program may have it open.'],
]

/** Faults of this PC, which another address would not mend. */
const OF_THIS_PC = /^(?:ENOSPC|EDQUOT|EPERM|EACCES|EBUSY|EROFS|EEXIST|ENOTDIR|EIO)$/

/** What a fault means to the user, as a sentence. */
function sentenceOf(error: unknown, host: string): string {
  if (error instanceof PlainError || error instanceof ArchiveError || error instanceof BusyError || error instanceof TakenError) return error.message
  const { code, cause } = error as NodeJS.ErrnoException
  const known = code ?? (cause as NodeJS.ErrnoException | undefined)?.code ?? ''
  const meaning = MEANINGS.find(([codes]) => codes.test(known))?.[1] ?? 'The connection to $ broke off.'
  return meaning.replace('$', () => host)
}

/** Fetches the models, one file after the other. */
export class ModelFetcher<Id extends string = ModelId> {
  private readonly options: ModelFetcherOptions<Id> & Required<Pick<ModelFetcherOptions, 'pauses' | 'leastBytes' | 'stallMs'>>
  /** The models that are fetched now, the first of them at this moment. */
  private queue: Fetched<Id>[] = []
  private run: Promise<void> | undefined
  private abort = new AbortController()
  /** The first of them is being unpacked, or waits for the line. */
  private isUnpacking = false
  private isWaiting = false
  /** Gives the line back; undefined while it is not had. */
  private leave: (() => void) | undefined
  private readonly errors = new Map<Id, string>()
  /** The server that was asked last. */
  private host = ''

  constructor(options: ModelFetcherOptions<Id>) {
    this.options = { pauses: PAUSES, leastBytes: LEAST_BYTES, stallMs: STALL_MS, ...options }
  }

  /**
   * Say how models stand now.
   * @param ids - which; all when left out.
   * @returns the state of each.
   */
  states(ids?: readonly Id[]): ModelState<Id>[] {
    return this.listed(ids).map((model) => {
      const { id, files } = model
      const error = this.errors.get(id)
      const at = this.queue.indexOf(model)
      const isThere = isModelThere(model)
      return {
        id,
        state: isThere ? 'there' : at === 0 ? this.isUnpacking ? 'unpacking' : this.isWaiting ? 'waiting' : 'fetching' : at > 0 ? 'waiting' : error === undefined ? 'missing' : 'failed',
        bytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
        got: files.reduce((sum, file) => sum + (isFileThere(file) ? file.bytes : this.haveOf(file)), 0),
        ...isThere || at !== -1 || error === undefined ? {} : { error },
      }
    })
  }

  /**
   * Look whether there is room for models, besides those that are being fetched already.
   * @param ids - which.
   * @returns what is lacking, as a sentence; undefined when there is room.
   */
  shortage(ids: readonly Id[]): Promise<string | undefined> {
    return this.shortageFor([...new Set([...this.queue, ...this.listed(ids)])].flatMap(model => model.files))
  }

  /**
   * Reckon how much room has to be free for files. They come one after the other, and an archive is gone once it is unpacked.
   * @param files - in the order in which they are fetched.
   * @returns the most that is needed at any moment, with something to spare; 0 when all of them are there already.
   */
  roomFor(files: readonly ModelFile[]): number {
    let [kept, most] = [0, 0]
    for (const file of files) {
      if (isFileThere(file)) continue
      const have = this.haveOf(file)
      const unpacked = file.unpacked?.bytes ?? 0
      most = Math.max(most, kept + file.bytes - have + unpacked)
      kept += unpacked === 0 ? file.bytes - have : unpacked - have
    }
    return most === 0 ? 0 : most + SPARE_BYTES
  }

  /**
   * Say where a file lies until all of it has come: in the folder for that, or near its place when that is on another drive, because only from the
   * same one it gets there at once. The checksum in its name tells it from a file of the same name in an earlier or later version of the app.
   * @param file - the file.
   * @returns the path.
   */
  partPath(file: ModelFile): string {
    const { downloadsDir } = this.options
    const place = placeOf(file)
    return join(driveOf(place) === driveOf(downloadsDir) ? downloadsDir : dirname(place), `${basename(file.path)}.${file.sha256.slice(0, 8)}.part`)
  }

  /**
   * Begin to fetch what is missing. What is being fetched already goes on, and what is asked for besides comes after it.
   * @param ids - the models; all when left out.
   */
  start(ids?: readonly Id[]): void {
    const wanted = this.listed(ids).filter(model => !this.queue.includes(model) && !isModelThere(model))
    for (const { id } of wanted) this.errors.delete(id)
    this.queue.push(...wanted)
    if (this.run === undefined) this.work()
  }

  /**
   * Stop fetching. What has come stays for the next time.
   * @returns when nothing is written any more.
   */
  async stop(): Promise<void> {
    this.queue = []
    this.abort.abort()
    await this.run
  }

  /** Wait until nothing is fetched any more, for whatever reason. */
  async rest(): Promise<void> {
    // The end of one run can be the beginning of the next.
    while (this.run !== undefined) await this.run
  }

  /**
   * Throw away what has come of models that are not finished. They must not be on their way.
   * @param ids - which.
   */
  async discard(ids: readonly Id[]): Promise<void> {
    for (const file of this.listed(ids).flatMap(model => model.files)) {
      const part = this.partPath(file)
      for (const path of [part, folderFor(part)]) await rm(path, { recursive: true, force: true, maxRetries: 5 })
    }
  }

  /** What has come of a file, in bytes. */
  private haveOf(file: ModelFile): number {
    return Math.min(sizeOf(this.partPath(file)), file.bytes)
  }

  /** What the drives lack for files, as a sentence; undefined when there is room. */
  private async shortageFor(files: readonly ModelFile[]): Promise<string | undefined> {
    // They can lie on different drives.
    for (const [root, onDrive] of Map.groupBy(files, ({ path }) => parse(path).root)) {
      const room = this.roomFor(onDrive)
      if (room === 0) continue
      const free = await freeBytes((onDrive[0] as ModelFile).path)
      if (free < room) return `The drive ${root.replace(/[\\/]+$/, '')} has ${sizeText(free)} free, and ${sizeText(room)} are needed.`
    }
    return undefined
  }

  private listed(ids: readonly Id[] | undefined): readonly Fetched<Id>[] {
    return ids === undefined ? this.options.models : this.options.models.filter(({ id }) => ids.includes(id))
  }

  private work(): void {
    if (this.queue.length === 0) return
    this.abort = new AbortController()
    this.run = this.fetchQueue().finally(() => {
      this.run = undefined
      // Started again while the stopped run was still coming to its end.
      this.work()
    })
  }

  private async fetchQueue(): Promise<void> {
    const { signal } = this.abort
    try {
      await this.options.lock?.take()
    } catch (error) {
      for (const model of this.queue) this.fail(model, error)
      this.queue = []
      return
    }
    try {
      for (let model = this.queue[0]; model !== undefined; model = this.queue[0]) {
        try {
          const lacking = await this.shortageFor(model.files)
          if (lacking !== undefined) throw new FinalError(lacking)
          for (const file of model.files) {
            if (isFileThere(file)) continue
            await this.enterLine(signal)
            await this.bring(file, signal)
            if (this.options.isPatient === true) this.leaveLine()
          }
          this.options.info(`${model.title}: fetched and checked`)
        } catch (error) {
          if (signal.aborted) return
          this.fail(model, error)
        }
        // Whoever stopped it has emptied it, and a new start may have filled it again.
        if (this.queue[0] === model) this.queue.shift()
        if (isModelThere(model)) this.options.onThere?.(model.id)
      }
    } finally {
      this.leaveLine()
      this.options.lock?.release()
    }
  }

  private async enterLine(signal: AbortSignal): Promise<void> {
    if (this.leave !== undefined) return
    this.isWaiting = true
    try {
      this.leave = await this.options.line?.take(signal)
    } finally {
      this.isWaiting = false
    }
  }

  private leaveLine(): void {
    this.leave?.()
    this.leave = undefined
  }

  private fail({ id, title }: Fetched<Id>, error: unknown): void {
    this.errors.set(id, sentenceOf(error, this.host))
    this.options.info(`${title}: not fetched: ${reasonOf(error)}`)
  }

  /** Fetch a file and put it in its place, unpacked when it is an archive. */
  private async bring(file: FetchFile, signal: AbortSignal): Promise<void> {
    const { record } = this.options
    const part = this.partPath(file)
    await mkdir(dirname(part), { recursive: true })
    await this.fetchPatiently(file, part, signal)
    if (file.unpacked === undefined) {
      await record.put(part, file.path, file.sha256)
      return
    }
    const into = folderFor(part)
    this.isUnpacking = true
    try {
      await record.put(await unpack(part, into, basename(file.unpacked.program), signal), placeOf(file))
    } finally {
      this.isUnpacking = false
      // What cannot be removed now is removed the next time.
      await rm(into, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined)
    }
    await rm(part, { force: true, maxRetries: 5 })
  }

  /** Have the part of a file whole and right, from its second address when the first does not give it. */
  private async fetchPatiently({ second, ...file }: FetchFile, part: string, signal: AbortSignal): Promise<void> {
    try {
      await this.fetchFrom(file, part, signal)
    } catch (error) {
      signal.throwIfAborted()
      if (second === undefined || OF_THIS_PC.test((error as NodeJS.ErrnoException).code ?? '')) throw error
      this.options.info(`${basename(file.path)}: not from ${this.host}: ${reasonOf(error)}`)
      await this.fetchFrom({ ...file, url: second }, part, signal)
    }
  }

  /** The same from one address. */
  private async fetchFrom(file: ModelFile, part: string, signal: AbortSignal): Promise<void> {
    this.host = new URL(file.url).host
    let [attempt, wrong] = [0, 0]
    for (;;) {
      const had = sizeOf(part)
      try {
        await this.fetchOnce(file, part, signal)
        return
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof WrongFileError) {
          await rm(part, { force: true })
          // The first time, the part of an earlier day may have been to blame.
          wrong += 1
          if (wrong > 1) throw error
        }
        const pause = this.options.pauses[attempt]
        if (error instanceof FinalError || pause === undefined || (error as NodeJS.ErrnoException).code === 'ENOSPC') throw error
        // A large file may see many breaks, and each of them may be the first for a long time.
        attempt = sizeOf(part) - had >= this.options.leastBytes ? 0 : attempt + 1
        await sleep(pause, undefined, { signal })
      }
    }
  }

  /** Fetch a part, or the rest of it, and check it as it lies on the drive then. */
  private async fetchOnce(file: ModelFile, part: string, signal: AbortSignal): Promise<void> {
    if (sizeOf(part) > file.bytes) await rm(part)
    if (sizeOf(part) < file.bytes) await this.receive(file, part, signal)
    if (await checksumOf(part, signal) !== file.sha256) throw new WrongFileError('What came is not the file that was expected, so it was thrown away.')
  }

  /** Write what is missing of a part. */
  private async receive(file: ModelFile, part: string, signal: AbortSignal): Promise<void> {
    const { host } = new URL(file.url)
    let have = sizeOf(part)
    const stall = new AbortController()
    const timer = setTimeout(() => { stall.abort(new PlainError(`${host} has sent nothing for ${this.options.stallMs / 1000} s.`)) }, this.options.stallMs)
    const handle = await open(part, have === 0 ? 'w' : 'r+')
    try {
      const response = await ask(file.url, {
        // As it is: a packed answer could not be gone on with.
        headers: { 'Accept-Encoding': 'identity', ...have === 0 ? {} : { Range: `bytes=${have}-` } },
        signal: AbortSignal.any([signal, stall.signal]),
      })
      if (response.status === 200 && have > 0) {
        // It does not give parts, so from the beginning.
        await handle.truncate(0)
        have = 0
      } else if (response.status !== (have === 0 ? 200 : 206)) {
        const message = `${host} did not give the file, and answered ${response.status}.`
        const mayPass = response.status >= 500 || response.status === 408 || response.status === 429
        throw mayPass ? new PlainError(message) : new FinalError(message)
      } else if (have > 0 && !(response.headers.get('content-range') ?? '').startsWith(`bytes ${have}-`)) {
        throw new WrongFileError(`${host} sent another part of the file than the one asked for.`)
      }
      for await (const chunk of response.body ?? []) {
        timer.refresh()
        if (have + chunk.length > file.bytes) throw new WrongFileError(`${host} sent more than was expected, so it was thrown away.`)
        await handle.write(chunk, 0, chunk.length, have)
        have += chunk.length
      }
      if (have < file.bytes) throw new PlainError(`${host} hung up before all had come.`)
      await handle.sync()
    } finally {
      clearTimeout(timer)
      await handle.close()
    }
  }
}

/**
 * Ask for a file, and go where the server sends on to, but only to safe addresses. With another one somebody on the way could read and change what
 * comes, and it could lead to a program on this PC.
 */
async function ask(url: string, options: RequestInit): Promise<Response> {
  let at = new URL(url)
  const { host, hostname } = at
  for (let redirects = 0; redirects <= MOST_REDIRECTS; redirects += 1) {
    const response = await fetch(at, { ...options, redirect: 'manual' })
    const to = response.headers.get('location')
    if (!REDIRECTS.has(response.status) || to === null) return response
    await response.body?.cancel()
    const next = URL.parse(to, at)
    if (next === null || (next.protocol !== 'https:' && !HERE.test(hostname))) throw new FinalError(`${host} sent on to an address that is not safe, so nothing was fetched from there.`)
    at = next
  }
  throw new FinalError(`${host} sent on from one address to the next without an end.`)
}
