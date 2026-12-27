/**
 * The record of what this app has fetched, file by file. Removing takes away only that, and installing never replaces anything else.
 *
 * A user can put a Whisper or a model of their own where the app looks for one. So a name proves nothing, nor does a size, which another model can
 * have as well: a file is the app's when it is in the record and still has the SHA-256 it had then, and everything else is the user's. Nothing is
 * followed through a link either, because that leads to a place that somebody else has chosen. Without a record nothing is the app's.
 *
 * Every file is noted just before it gets its name. Broken off between the two, there is a note without a file, which says nothing; the other way
 * round there would be a file of the app's that it no longer knows as its own.
 *
 * `setup/start-app.ps1 -Remove` reads the same file, `{ "files": [{ "path": "models/whisper/a.bin", "bytes": 1, "sha256": "…" }] }`,
 * with paths from the folder of the app's data on.
 * @module setup/record
 */

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { renamePatiently } from './unpack.ts'

/** One file in the record. */
interface Note {
  path: string
  bytes: number
  sha256: string
}

/** What lies at a place, as whole paths of files. */
export interface Found {
  ours: string[]
  /** Links and all else that is no plain file are in here too. */
  theirs: string[]
}

/** Something of the user's lies where something was to go, with a sentence that names it. */
export class TakenError extends Error {
  constructor(place: string) {
    super(`${place} holds something that is not from this app, so nothing is put there. Move it somewhere else first.`)
  }
}

/**
 * Take the checksum of a file as it lies on the drive.
 * @param path - the file.
 * @param signal - breaks it off.
 * @returns its SHA-256 in small letters.
 */
export async function checksumOf(path: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/** Whether a file is still the one that was noted. The size is looked at first, because that takes no time. */
const isAsNoted = async (path: string, { bytes, sha256 }: Note): Promise<boolean> => statSync(path).size === bytes && await checksumOf(path) === sha256

/** What a record says when nothing is in it. */
const textOf = (files: readonly Note[]): string => `${JSON.stringify({ files }, null, 2)}\n`

/** All in a folder that is no folder itself. Links are not entered. */
function filesIn(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(one => !one.isDirectory()).map(one => join(one.parentPath, one.name))
}

/** Whether there is a folder, and not only a link to one. */
const isFolder = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true

/** Remove a folder when nothing but empty folders is in it. */
function removeEmpty(dir: string): void {
  if (!isFolder(dir)) return
  for (const name of readdirSync(dir)) removeEmpty(join(dir, name))
  if (readdirSync(dir).length === 0) rmdirSync(dir)
}

/** The record. */
export class FetchedRecord {
  private readonly root: string
  private readonly path: string
  /** What was begun last. One thing comes after the other, so that no note is lost, and no folder removed that something is just being put into. */
  private last: Promise<unknown> = Promise.resolve()

  /** @param dataDir - the folder of the app's data. The record lies in it, and only what lies in it is ever the app's. */
  constructor(dataDir: string) {
    this.root = dataDir
    this.path = join(dataDir, 'fetched.json')
  }

  /** Begin an empty record when there is none yet. So whoever removes can tell an app that has fetched nothing from a record that is lost. */
  begin(): void {
    mkdirSync(this.root, { recursive: true })
    try {
      writeFileSync(this.path, textOf([]), { flag: 'wx', flush: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }

  /**
   * Look what lies at a place, and whose it is.
   * @param place - a file or a folder; it need not be there.
   * @returns the files.
   */
  async lookAt(place: string): Promise<Found> {
    const found: Found = { ours: [], theirs: [] }
    if (lstatSync(place, { throwIfNoEntry: false }) === undefined) return found
    const notes = this.read()
    for (const path of isFolder(place) ? filesIn(place) : [place]) {
      const note = notes.get(this.keyOf(path))
      const isOurs = note !== undefined && this.isInside(path) && !this.isBehindLink(path) && await isAsNoted(path, note)
      found[isOurs ? 'ours' : 'theirs'].push(path)
    }
    return found
  }

  /**
   * Look which files are in the record. Whether one is still the same takes longer, see {@link lookAt}.
   * @returns what tells it of a file.
   */
  noted(): (place: string) => boolean {
    const notes = this.read()
    return place => notes.has(this.keyOf(place))
  }

  /**
   * Give something finished its name.
   * @param from - a file, or a folder with all that is in it, on the same drive.
   * @param to - where it is to lie. Outside of the folder of the app's data, where only the user's settings can lead, it is theirs from then on.
   * @param sha256 - the checksum of the file, when it was taken from the drive only now. Otherwise it is taken here.
   * @throws {TakenError} when something of the user's is there. That is left as it is.
   */
  put(from: string, to: string, sha256?: string): Promise<void> {
    return this.inTurn(() => this.putNow(from, to, sha256))
  }

  /**
   * Delete what of the app's lies at some places, and the folders that are empty then.
   * @param places - files and folders, in the order in which they go.
   */
  remove(places: readonly string[]): Promise<void> {
    return this.inTurn(() => this.removeNow(places))
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    const next = this.last.then(work)
    this.last = next.catch(() => undefined)
    return next
  }

  private async putNow(from: string, to: string, sha256: string | undefined): Promise<void> {
    if ((await this.lookAt(to)).theirs.length > 0) throw new TakenError(to)
    // A part that was removed only by half, for example.
    await this.removeNow([to])
    if (this.isInside(to)) {
      const notes: Note[] = []
      for (const path of isFolder(from) ? filesIn(from) : [from]) {
        notes.push({ path: this.nameOf(join(to, relative(from, path))), bytes: statSync(path).size, sha256: sha256 ?? await checksumOf(path) })
      }
      await this.change((all) => { for (const note of notes) all.set(note.path.toLowerCase(), note) })
    }
    try {
      await mkdir(dirname(to), { recursive: true })
      // An empty folder is nobody's, but nothing can get its name.
      removeEmpty(to)
      if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) throw new TakenError(to)
      await renamePatiently(from, to)
    } catch (error) {
      await this.forget([to])
      throw error
    }
  }

  private async removeNow(places: readonly string[]): Promise<void> {
    for (const place of places) {
      for (const path of (await this.lookAt(place)).ours) await rm(path, { force: true, maxRetries: 5 })
    }
    await this.forget(places)
    for (const place of places) {
      if (!this.isInside(place) || this.isBehindLink(place)) continue
      removeEmpty(place)
      for (let above = dirname(place); this.isInside(above); above = dirname(above)) {
        if (!existsSync(above)) continue
        if (readdirSync(above).length > 0) break
        rmdirSync(above)
      }
    }
  }

  /** Take everything at some places out of the record, when nothing of the app's is there any more. */
  private async forget(places: readonly string[]): Promise<void> {
    const gone = places.map(place => this.keyOf(place))
    const isGone = (key: string): boolean => gone.some(place => key === place || key.startsWith(`${place}/`))
    if ([...this.read().keys()].some(isGone)) {
      await this.change((all) => { for (const key of [...all.keys()]) if (isGone(key)) all.delete(key) })
    }
  }

  /** The name of a file in the record. */
  private nameOf(path: string): string {
    return relative(this.root, path).replaceAll(sep, '/')
  }

  /** The same as Windows compares it. */
  private keyOf(path: string): string {
    return this.nameOf(path).toLowerCase()
  }

  private isInside(path: string): boolean {
    const name = relative(this.root, path)
    return name !== '' && !isAbsolute(name) && name.split(sep)[0] !== '..'
  }

  /** Whether a link lies on the way from the folder of the app to a file, or it is one itself. */
  private isBehindLink(path: string): boolean {
    let whole = this.root
    return relative(this.root, path).split(sep).some((name) => {
      whole = join(whole, name)
      return lstatSync(whole, { throwIfNoEntry: false })?.isSymbolicLink() === true
    })
  }

  private async change(how: (all: Map<string, Note>) => void): Promise<void> {
    const all = this.read()
    how(all)
    await mkdir(this.root, { recursive: true })
    // Under another name first, so that a PC that goes off meanwhile leaves no half record.
    writeFileSync(`${this.path}.new`, textOf([...all.values()]), { flush: true })
    await renamePatiently(`${this.path}.new`, this.path)
  }

  /** @returns the notes; none when there is no record, or nothing in it that can be read. */
  private read(): Map<string, Note> {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      // One that is there and only held by another program must not be taken for an empty one.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map()
      throw error
    }
    let files: unknown
    try {
      files = (JSON.parse(text) as { files?: unknown } | null)?.files
    } catch {
      return new Map()
    }
    const notes = (Array.isArray(files) ? files : []).filter((one: Partial<Note> | null): one is Note => (
      typeof one?.path === 'string' && typeof one.bytes === 'number' && typeof one.sha256 === 'string'
    ))
    return new Map(notes.map(({ path, bytes, sha256 }) => [path.toLowerCase(), { path, bytes, sha256 }]))
  }
}
