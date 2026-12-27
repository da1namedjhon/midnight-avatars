/**
 * The installation of the face: a small Linux of the app's own, and in it the engine that draws the avatars.
 *
 * Everything is fetched on the side of Windows (`downloads.ts`), and the Linux gets it as files; it needs no
 * network. One thing comes after the other: its Linux, a look whether it sees the graphics card, the large download, Python, the packages, the models, the
 * engines for this card, and a short test. Each can be broken off at any moment, and the next time it goes on there.
 *
 * What was done is kept in a note, `face.json` in the folder of the app's data, which is written before the Linux is brought in. It has the name, the
 * folder and the id of the Linux, what is in it, and what the last steps were made from. Something is done when the note says so and it is still there:
 * Windows knows the Linux by that name, folder and id, and `install.sh` finds the file. A Linux with the same name, or something in the folder, that the
 * note does not know is somebody else's, and nothing is ever done to that.
 *
 * A file is deleted from the downloads once it is in the Linux, when the record has it (`record.ts`). The disk of the Linux grows with
 * everything that is written into it and never gets smaller, so nothing passes through it.
 *
 * Of the drives the Linux sees only what it needs: the folder of the avatars, in which it writes, the folder `avatar-engine` of the app, and while it is
 * installed the downloads. So whatever runs in there cannot change what Windows starts, and cannot read the settings or this note.
 *
 * While the Linux is worked on, and for as long as it is not all there, nothing else may run in it: {@link FaceSetup.gate} says so to whoever draws.
 * @module setup/face
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, rm, rmdir } from 'node:fs/promises'
import { uptime } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { EngineGate } from '../avatar/engine-gate.ts'
import { linuxPath } from '../avatar/process.ts'
import { LINUX_NAME } from '../host/places.ts'
import type { Downloads } from './downloads.ts'
import { sumOf } from './face-files.ts'
import type { FaceFile, FaceFiles, FaceGroup } from './face-files.ts'
import { inFull, inWords } from './faults.ts'
import { canBeSeen, hasOurName, isSameFolder, LinuxError, readyMark, whyNoLinux, wslProblem } from './linux.ts'
import type { OwnLinux, Registered, Shown, Wsl } from './linux.ts'
import type { SetupLock } from './lock.ts'
import { whyNoFace } from './pc.ts'
import type { Card, Pc } from './pc.ts'
import { TakenError } from './record.ts'
import { Refusal } from './refusal.ts'
import type { Part, PartStep } from './state.ts'

/** The steps, each with its share of the whole time on a PC with a usual connection. */
const STEPS = [
  { id: 'linux', title: 'Linux', share: 3 },
  { id: 'card', title: 'Graphics card', share: 1 },
  { id: 'download', title: 'Download', share: 55 },
  { id: 'python', title: 'Python', share: 1 },
  { id: 'packages', title: 'Packages', share: 20 },
  { id: 'models', title: 'Models', share: 5 },
  { id: 'engines', title: 'Engines for the card', share: 12 },
  { id: 'trial', title: 'Test', share: 3 },
] as const
type StepId = typeof STEPS[number]['id']
/** The steps that put in what was fetched, each with its files, in the order in which that is done. */
const FILL = [['python', ['python']], ['packages', ['packages']], ['models', ['sources', 'models', 'own']]] as const satisfies readonly (readonly [StepId, readonly FaceGroup[]])[]

/** How long one call into the Linux may take, in ms. They are long: a slow PC is no fault. */
const [FILE_MS, PACKAGE_MS, ENGINES_MS, TRIAL_MS] = [900_000, 1_800_000, 5_400_000, 900_000]
/** What `engines.py` prints: one line for the networks, and one for each of the three engines. */
const ENGINE_LINES = 4
/** How often, and with what pause, it is looked whether the disk of a Linux is gone. */
const [LOOKS, LOOK_PAUSE_MS] = [20, 250]
/** What is left free on the drive: Windows and all other programs go on using it for the hour that this can take. */
const SPARE_BYTES = 3_000_000_000

/** What is kept of it. */
interface Note {
  /** When Windows was asked to set up WSL, as a number of ms. */
  preparedAt?: number
  /** The app's own Linux. The id is missing when it was broken off before Windows had one. */
  linux?: { name: string; folder: string; id?: string }
  /** What it was made ready with, and so which folders it sees; see `readyMark`. */
  ready?: string
  /** What each finished step was made from, as one checksum. */
  steps: Partial<Record<StepId, string>>
  /** The checksums of the files that are in it. */
  files: string[]
  /** What the engines were made for. */
  card?: Pick<Card, 'name' | 'driver'>
}

/** What the installation works with. */
export interface FaceOptions {
  /** Undefined when the engine is not among the files of the app. */
  list: FaceFiles | undefined
  /** The folder of the app, and the one of its data. */
  app: string
  data: string
  /** The folder of the avatars. */
  facesDir: string
  downloadsDir: string
  /** What fetches its files into that. */
  downloads: Downloads
  notePath: string
  /** The folder of the Linux in the start menu, which WSL leaves there. */
  menuDir: string
  linux: OwnLinux
  lock: SetupLock
  /** Hears what is done, and all of a fault. */
  info: (message: string) => void
  /** Why the face is not the setup's business, as a sentence, when the settings name an engine of the user's own. */
  otherFace?: string | undefined
  /** When Windows was started, as a number of ms. */
  bootedAt?: () => number
}

/** What the setup says of the face besides its title. */
export type FacePart = Pick<Part, 'state' | 'why' | 'error' | 'bytes' | 'got' | 'diskBytes' | 'steps' | 'isPreparing'>

/** Whether a folder is another one or lies in it. */
function isWithin(folder: string, outer: string): boolean {
  const way = relative(outer, folder)
  return !way.startsWith('..') && !isAbsolute(way)
}

const sum = (files: readonly FaceFile[], size: (file: FaceFile) => number): number => files.reduce((all, file) => all + size(file), 0)

/** Installs the face, says how far that is, and removes it. */
export class FaceSetup {
  /** Whether anything may be started in the Linux. */
  readonly gate = new EngineGate(() => this.whyClosed())
  private readonly options: FaceOptions
  private readonly files: readonly FaceFile[]
  private run: Promise<void> | undefined
  private abort = new AbortController()
  /** Where it is, while it is at work. `share` is how much of the step is done, from 0 to 1. */
  private now: { step: StepId; share: number } | undefined
  /** How much of the step it is to fetch what is being fetched. */
  private weight = 1
  private error: string | undefined
  private preparing: Promise<void> | undefined
  private isRemoving = false
  /** What was found when all was looked at last. Undefined before the first time, and when that has changed since. */
  private found: { state: Part['state']; isOtherCard: boolean; isGone: boolean } | undefined
  /** What the note had of the Linux when WSL was looked at last. */
  private lookedFor: string | undefined

  constructor(options: FaceOptions) {
    this.options = options
    this.files = options.list?.files ?? []
  }

  /** Whether the settings say that it is in a Linux of the user's, so that this has nothing to do with it. */
  get isElsewhere(): boolean {
    return this.options.otherFace !== undefined
  }

  /** Whether it is being installed. */
  get isBusy(): boolean {
    return this.run !== undefined
  }

  /**
   * Whether all of it is there, and only the app or the avatars lie in another folder than its Linux was shown, as after a newer download was
   * unpacked beside the old one. {@link start} mends that, and fetches nothing for it.
   */
  get hasMoved(): boolean {
    try {
      const note = this.read()
      return note.linux?.id !== undefined && note.steps.trial !== undefined && note.steps.trial === this.engineSum(note.card?.name)
        && existsSync(this.options.linux.disk) && note.ready !== readyMark(this.shown)
    } catch {
      return false
    }
  }

  /**
   * Say how it stands. No Linux is started for that.
   * @param seen - what this PC has. WSL is looked at anew, because this changes what there is of it.
   * @param free - bytes on the drive of the app's data; undefined when that is not known.
   * @returns the part.
   */
  async part(seen: Pc, free: number | undefined): Promise<FacePart> {
    const note = this.read()
    const pc = { ...seen, wsl: await this.lookFor(note) }
    const part = await this.judge(note, pc, free)
    if (!this.isBusy) {
      this.found = { state: part.state, isOtherCard: !!pc.card && pc.card.name !== note.card?.name, isGone: pc.wsl !== undefined && this.ourOwn(pc.wsl, note) === undefined }
      this.gate.tell()
    }
    return part
  }

  private async judge(note: Note, pc: Pc, free: number | undefined): Promise<FacePart> {
    const { list, otherFace } = this.options
    if (list === undefined) return { state: 'impossible', why: 'The folder avatar-engine of this app is missing.', bytes: 0, got: 0, diskBytes: 0 }
    const inside = this.haveIn(note, pc.wsl)
    const isThere = this.isDone(note, pc)
    const sizes = {
      bytes: sum(this.files, file => file.bytes),
      got: sum(this.files, file => isThere || inside.has(file.sha256) ? file.bytes : this.options.downloads.sizeOf(file)),
      diskBytes: sum(this.files, file => file.unpacked) + list.made,
    }
    if (this.isBusy) return { ...this.progress(), ...sizes }
    if (isThere) return { state: 'there', ...sizes }
    const never = otherFace ?? this.unfit() ?? whyNoFace(pc, free, await this.room()) ?? this.taken(pc.wsl, note)
    if (never !== undefined) return { state: 'impossible', why: never, ...sizes }
    const later = await this.notReleased(inside)
    if (later !== undefined) return { state: 'later', why: later, ...sizes }
    if (this.preparing !== undefined) return { state: 'needs-admin', isPreparing: true, why: 'Windows is setting up WSL in a window of its own. It asks for an administrator first.', ...sizes }
    const problem = pc.wsl && wslProblem(pc.wsl, this.isPrepared(note))
    if (problem !== undefined) return { state: problem.state, why: [this.error, problem.why].filter(Boolean).join(' '), ...sizes }
    return this.error === undefined ? { state: 'missing', ...sizes } : { state: 'failed', error: this.error, ...sizes }
  }

  /** The folders that the Linux sees when avatars are drawn. */
  private get shown(): Shown[] {
    const { app, facesDir } = this.options
    return [{ folder: resolve(facesDir), isWritable: true }, { folder: join(app, 'avatar-engine'), isWritable: false }]
  }

  /** And while it is installed. The downloads are sure to be there only then, because the lock lies in them. */
  private get shownNow(): Shown[] {
    return [...this.shown, { folder: this.options.downloadsDir, isWritable: false }]
  }

  /** Say why the folders cannot be shown to a Linux, as a sentence; undefined when they can. */
  private unfit(): string | undefined {
    const { app, data, facesDir } = this.options
    if (![app, data].every(canBeSeen)) return 'The folder of the app has to be on a drive of this PC that has a letter.'
    if (!canBeSeen(resolve(facesDir))) return 'The folder of the avatars, "facesDir" in the settings, has to be on a drive of this PC that has a letter.'
    return [app, data].some(folder => isWithin(folder, facesDir))
      ? 'The settings name a folder for the avatars that has the app itself in it, and the face may write everywhere in there. Give "facesDir" a folder with nothing but avatars.'
      : undefined
  }

  /**
   * Reckon how much has to be free on the drive for what is still to be done. It goes through that in its order: the Linux by itself, then all that is
   * to be fetched, then one file after the other, which is there twice until it is deleted, and what is made at last.
   * @returns the most that is taken at any moment, with something to spare, in bytes; 0 when nothing is to be done.
   */
  async room(): Promise<number> {
    const { downloads, list } = this.options
    const note = this.read()
    const inside = this.haveIn(note, await this.lookFor(note))
    const goes = downloads.goes()
    let [now, most] = [0, 0]
    const take = (bytes: number): void => {
      now += bytes
      most = Math.max(most, now)
    }
    for (const files of [this.inGroup('linux'), FILL.flatMap(([, groups]) => this.inGroup(...groups))]) {
      const missing = files.filter(({ sha256 }) => !inside.has(sha256))
      take(sum(missing, file => file.bytes - downloads.sizeOf(file)))
      for (const file of missing) {
        take(file.unpacked)
        // One that the user has put there stays.
        if (goes(file)) take(-file.bytes)
      }
    }
    if (list !== undefined && note.steps.engines !== this.engineSum(note.card?.name)) take(list.made)
    return most === 0 ? 0 : most + SPARE_BYTES
  }

  /** Begin, or go on. It must have been looked before whether this PC can have it. */
  start(card: Pc['card']): void {
    if (this.isBusy) return
    this.error = undefined
    this.abort = new AbortController()
    const { signal } = this.abort
    this.run = this.work(signal, card).catch((error: unknown) => {
      if (signal.aborted) return
      const step = STEPS.find(({ id }) => id === this.now?.step)
      this.error = inWords(error)
      this.options.info(`the face: ${step?.title ?? 'before the first step'}: ${inFull(error)}`)
    }).finally(() => {
      this.run = undefined
      this.now = undefined
      this.found = undefined
      this.gate.tell()
    })
    this.gate.tell()
  }

  /**
   * Stop. What is done stays.
   * @returns when nothing is written any more, and nothing runs in the Linux.
   */
  async stop(): Promise<void> {
    this.abort.abort()
    await this.run
  }

  /** Wait until it is over, however it ends. */
  async rest(): Promise<void> {
    await this.run
    await this.preparing
  }

  /**
   * Remove the Linux with all that is in it, what has been fetched for it, and the note. Avatars and all else in the folder of the app's data stay.
   * @throws {Refusal} when that does not go now, or when a Linux there is not the app's.
   */
  async remove(): Promise<void> {
    if (this.isBusy) throw new Refusal(409, 'The face is being installed. Stop that first.')
    const { downloads, linux, lock, notePath } = this.options
    await lock.take().catch((error: unknown) => { throw new Refusal(409, inWords(error)) })
    this.isRemoving = true
    try {
      await this.gate.clear()
      const note = this.read()
      if (note.linux !== undefined) {
        const wsl = await linux.look(true)
        if (wsl === undefined) throw new LinuxError('What Windows knows of its Linuxes could not be read just now. Try it again.')
        const problem = this.taken(wsl, note)
        if (problem !== undefined) throw new Refusal(409, problem)
        await this.takeOut(wsl)
      }
      for (const file of this.files) await downloads.remove(file)
      this.error = undefined
      // Whether Windows waits for a restart has nothing to do with the face.
      if (this.isPrepared(note)) this.write({ preparedAt: note.preparedAt as number, steps: {}, files: [] })
      else rmSync(notePath, { force: true })
    } catch (error) {
      this.options.info(`the face was not removed: ${inFull(error)}`)
      throw error instanceof Refusal ? error : new Refusal(409, inWords(error))
    } finally {
      this.isRemoving = false
      this.found = undefined
      lock.release()
      this.gate.tell()
    }
  }

  /**
   * Have Windows set WSL up. It asks the user for an administrator, and shows what it does in a window of its own.
   * @returns when it has begun; {@link rest} waits for its end.
   * @throws {Refusal} when there is nothing to set up, or something else has to come first.
   */
  async prepareWindows(): Promise<void> {
    const { linux } = this.options
    const wsl = await linux.look(true)
    if (this.preparing !== undefined) return
    if (wsl === undefined) throw new Refusal(409, 'What this PC has of WSL could not be found out just now. Try it again.')
    const problem = wslProblem(wsl, this.isPrepared(this.read()))
    if (problem === undefined) throw new Refusal(409, 'WSL is set up already.')
    if (problem.state !== 'needs-admin') throw new Refusal(409, problem.why)
    this.error = undefined
    const keep = (preparedAt: number | undefined): void => {
      const { preparedAt: _, ...note } = this.read()
      this.write(preparedAt === undefined ? note : { ...note, preparedAt })
    }
    // From the beginning on, because it goes on when the app ends.
    keep(Date.now())
    this.preparing = linux.prepareWindows().then((isDone) => {
      keep(isDone ? Date.now() : undefined)
      this.found = undefined
      if (!isDone) this.error = 'Windows was not allowed to set up WSL.'
    }).catch((error: unknown) => {
      keep(undefined)
      this.error = inWords(error)
      this.options.info(`WSL was not set up: ${inFull(error)}`)
    }).finally(() => {
      this.preparing = undefined
      this.gate.tell()
    })
  }

  /**
   * Say why nothing may be started in the Linux now, as far as that is known without asking Windows.
   * @returns sentences for the user; '' when it may.
   */
  private whyClosed(): string {
    if (this.isRemoving) return 'The face is being removed.'
    if (this.isBusy) return 'The face is being installed. The setup shows how far it is.'
    let note: Note
    try {
      note = this.read()
    } catch {
      return 'What is there of the face could not be read just now.'
    }
    const { found } = this
    if (note.linux?.id !== undefined && note.steps.trial !== undefined && existsSync(this.options.linux.disk) && found?.isGone !== true) {
      if (found?.isOtherCard === true) return 'The face was made for another graphics card. The setup makes it anew for this one.'
      if (note.steps.trial !== this.engineSum(note.card?.name)) return 'This version of the app needs a newer face. The setup brings what is missing.'
      return note.ready === readyMark(this.shown) ? '' : 'The app or the avatars are in another folder than before. The setup shows that one to the face.'
    }
    const { state } = found ?? { state: this.isPrepared(note) ? 'needs-restart' : 'missing' }
    if (state === 'needs-restart') return 'The face is not installed yet, and Windows has to be restarted before that.'
    if (state === 'impossible' || state === 'later') return 'The face is not installed, and cannot be now. The setup says why.'
    return 'The face is not installed yet. The setup does that.'
  }

  /** Look at WSL, and not from memory when the note tells of something new since. Another program can have written it. */
  private async lookFor({ linux, preparedAt }: Note): Promise<Wsl | undefined> {
    const known = JSON.stringify([linux, preparedAt])
    const isAnew = known !== this.lookedFor
    this.lookedFor = known
    return await this.options.linux.look(isAnew)
  }

  /** Whether it is all there: the note says so, Windows still has the Linux, that sees the right folders, and the card is the one it was made for. */
  private isDone(note: Note, { card, wsl }: Pc): boolean {
    if (note.linux?.id === undefined || note.ready !== readyMark(this.shown) || note.steps.trial !== this.engineSum(note.card?.name) || !existsSync(this.options.linux.disk)) return false
    // What could not be found out does not count.
    return (wsl === undefined || this.ourOwn(wsl, note) !== undefined) && (!card || card.name === note.card?.name)
  }

  /** What the engines were made from, and the test was made with. */
  private engineSum(card: string | undefined): string {
    return sumOf(this.files, card ?? '')
  }

  private isPrepared({ preparedAt }: Note): boolean {
    return preparedAt !== undefined && preparedAt > (this.options.bootedAt?.() ?? Date.now() - uptime() * 1000)
  }

  /** The Linux of the note among those that Windows knows. */
  private ourOwn(wsl: Wsl, { linux }: Note): Registered | undefined {
    if (linux === undefined) return undefined
    return wsl.linuxes.find(one => hasOurName(one) && isSameFolder(one.folder, linux.folder) && isSameFolder(one.folder, this.options.linux.folder)
      // Broken off while Windows was at it, it has no id in the note yet. Before that, neither the name nor the folder was there.
      && (linux.id === undefined || one.id.toLowerCase() === linux.id.toLowerCase()))
  }

  /** Say that its name or its folder belongs to somebody else, as a sentence; undefined when they do not. */
  private taken(wsl: Wsl | undefined, note: Note): string | undefined {
    const { folder } = this.options.linux
    const others = wsl?.linuxes.filter(one => one !== this.ourOwn(wsl, note)) ?? []
    const other = others.find(hasOurName)
    if (other !== undefined) return `This PC has a Linux called ${other.name} that is not from this app, so nothing was done to it. The face needs that name.`
    const isInFolder = note.linux === undefined && existsSync(folder) && !(statSync(folder).isDirectory() && readdirSync(folder).length === 0)
    return isInFolder || others.some(one => isSameFolder(one.folder, folder)) ? new TakenError(folder).message : undefined
  }

  /** Say which files come only with a release, as a sentence; undefined when none is lacking. */
  private async notReleased(inside: ReadonlySet<string>): Promise<string | undefined> {
    const lacking: string[] = []
    for (const file of this.files) {
      if (!inside.has(file.sha256) && !await this.options.downloads.canBeHad(file)) lacking.push(file.name)
    }
    return lacking.length === 0 ? undefined : `The face can be installed from the first release of this app on. Until then ${lacking.join(' and ')} is missing.`
  }

  /** What the note says is in the Linux; nothing when that is not there, or not finished. */
  private haveIn(note: Note, wsl: Wsl | undefined): ReadonlySet<string> {
    const archive = this.inGroup('linux')
    const isThere = note.steps.linux === sumOf(archive) && existsSync(this.options.linux.disk) && (wsl === undefined || this.ourOwn(wsl, note) !== undefined)
    return new Set(isThere ? [...this.withPython(note.files), ...archive.map(({ sha256 }) => sha256)] : [])
  }

  /** The same checksums, without those of the packages when Python is not among them: they lie in its folder, and go with it. */
  private withPython(files: readonly string[]): string[] {
    const packages = this.inGroup('python').every(({ sha256 }) => files.includes(sha256)) ? [] : this.inGroup('packages')
    return files.filter(one => !packages.some(({ sha256 }) => sha256 === one))
  }

  private inGroup(...groups: readonly FaceGroup[]): FaceFile[] {
    return this.files.filter(({ group }) => groups.includes(group))
  }

  /** @returns what was kept; nothing done when there is no note, or none that can be read. */
  private read(): Note {
    let text: string
    try {
      text = readFileSync(this.options.notePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { steps: {}, files: [] }
      throw error
    }
    try {
      const { steps = {}, files = [], ...rest } = JSON.parse(text) as Partial<Note>
      return { ...rest, steps, files }
    } catch {
      return { steps: {}, files: [] }
    }
  }

  private write(note: Note): void {
    const { notePath } = this.options
    mkdirSync(dirname(notePath), { recursive: true })
    // Under another name first, so that a PC that goes off meanwhile leaves no half note.
    writeFileSync(`${notePath}.new`, `${JSON.stringify(note, null, 2)}\n`, { flush: true })
    renameSync(`${notePath}.new`, notePath)
  }

  private change(how: (note: Note) => void): Note {
    const note = this.read()
    how(note)
    this.write(note)
    return note
  }

  /** How far it is. */
  private progress(): Pick<FacePart, 'state' | 'steps'> {
    if (this.now === undefined) return { state: 'waiting' }
    const { step } = this.now
    const { far } = this.options.downloads
    const share = far === undefined ? this.now.share : this.weight * far.got / far.bytes
    const at = STEPS.findIndex(({ id }) => id === step)
    const steps = STEPS.map(({ id, title, share: whole }, index): PartStep => ({ id, title, share: whole, done: index < at ? 1 : index === at ? share : 0 }))
    return { state: far === undefined ? 'installing' : far.isWaiting ? 'waiting' : 'fetching', steps }
  }

  private enter(step: StepId): void {
    this.now = { step, share: 0 }
    this.options.info(`the face: ${STEPS.find(({ id }) => id === step)?.title ?? step}`)
  }

  /** All of it. */
  private async work(signal: AbortSignal, card: Pc['card']): Promise<void> {
    const { linux, lock } = this.options
    await lock.take()
    try {
      await this.gate.clear()
      this.enter('linux')
      const wsl = await linux.look(true)
      signal.throwIfAborted()
      if (wsl === undefined) throw new LinuxError('What this PC has of WSL could not be found out just now. Try it again.')
      const note = this.read()
      const problem = this.taken(wsl, note) ?? wslProblem(wsl, this.isPrepared(note))?.why ?? whyNoLinux(wsl)[0]
      if (problem !== undefined) throw new LinuxError(problem)
      const inside = this.haveIn(note, wsl)
      // Before the first byte: something else can lie where one of them goes.
      for (const file of this.files.filter(({ sha256 }) => !inside.has(sha256))) await this.options.downloads.clearPlace(file, signal)
      try {
        await mkdir(this.options.facesDir, { recursive: true })
        await this.bringLinux(wsl, signal)
        await this.lookInside(signal)
        await this.fill(signal)
        await this.finish(card, signal)
      } finally {
        // Also what a step has left running that was broken off, and it gives the memory back.
        await linux.end()
      }
    } finally {
      lock.release()
    }
  }

  /** Fetch files that do not lie in the downloads yet. `part` is how much of the step that is. */
  private async fetch(files: readonly FaceFile[], signal: AbortSignal, part = 1): Promise<void> {
    this.weight = part
    await this.options.downloads.fetch('The face', files, signal)
    if (this.now !== undefined) this.now.share = part
  }

  /** Its Linux: there and as it has to be, or brought in anew. */
  private async bringLinux(wsl: Wsl, signal: AbortSignal): Promise<void> {
    const { downloads, linux } = this.options
    const archive = this.inGroup('linux')
    const made = sumOf(archive)
    const note = this.read()
    const own = this.ourOwn(wsl, note)
    if (own !== undefined && note.linux?.id !== undefined && note.steps.linux === made && existsSync(linux.disk)) {
      if (note.ready !== readyMark(this.shownNow)) await this.makeReady(this.shownNow, signal)
      // It can still run, and with folders that were not there when it began.
      else await linux.end()
      return
    }
    await this.fetch(archive, signal, 0.6)
    const [file] = archive
    if (file === undefined) throw new LinuxError('The list of the files has no Linux in it.')
    // One that was not finished, or was made from another archive.
    if (note.linux !== undefined) await this.takeOut(wsl)
    await mkdir(dirname(linux.folder), { recursive: true })
    this.change((all) => { Object.assign(all, { linux: { name: LINUX_NAME, folder: linux.folder }, steps: {}, files: [] }) })
    await linux.bringIn(downloads.placeOf(file), signal)
    const [there, begun] = [await linux.look(true), this.read()]
    const id = there && this.ourOwn(there, begun)?.id
    if (id === undefined) throw new LinuxError('WSL says that it has brought in the Linux of the app, but Windows does not know it. Try it again.')
    this.change((all) => { if (all.linux !== undefined) all.linux.id = id })
    await this.makeReady(this.shownNow, signal)
    this.change((all) => { all.steps.linux = made })
    await downloads.remove(file)
  }

  /** Have the Linux see these folders, and no others. */
  private async makeReady(shown: readonly Shown[], signal: AbortSignal): Promise<void> {
    // Broken off in the middle it is neither the one nor the other.
    this.change((all) => { delete all.ready })
    await this.options.linux.makeReady(shown, signal)
    this.change((all) => { all.ready = readyMark(shown) })
  }

  /** Remove the Linux of the note, or what a break has left of it, and look whether it is gone. */
  private async takeOut(wsl: Wsl): Promise<void> {
    const { linux, menuDir } = this.options
    const own = this.ourOwn(wsl, this.read())
    if (own !== undefined) {
      if (wsl.version === undefined) throw new LinuxError(`WSL is not set up any more, so its Linux ${own.name} cannot be removed. Set up WSL again first.`)
      await linux.takeOut()
      const now = await linux.look(true)
      if (now === undefined || now.linuxes.some(({ id }) => id === own.id)) throw new LinuxError('The Linux of the app could not be removed. Restart Windows, and try it again.')
    }
    // WSL only notes in its log when it cannot delete the disk.
    for (let look = 1; existsSync(linux.disk); look += 1) {
      await rm(linux.disk, { force: true }).catch(() => undefined)
      if (look >= LOOKS && existsSync(linux.disk)) throw new LinuxError(`The disk of the Linux could not be deleted: ${linux.disk}. Restart Windows, and try it again.`)
      if (existsSync(linux.disk)) await sleep(LOOK_PAUSE_MS)
    }
    // Only when they are empty.
    for (const folder of [linux.folder, menuDir]) await rmdir(folder).catch(() => undefined)
  }

  /** Whether the engine can run there, before the large download. */
  private async lookInside(signal: AbortSignal): Promise<void> {
    const { linux } = this.options
    this.enter('card')
    const { card, memoryBytes, swapBytes } = await linux.lookInside(this.shownNow, signal)
    if (card === undefined) {
      throw new LinuxError('Linux does not see the graphics card. A newer driver from NVIDIA\'s website, and "wsl --update" in a terminal, may help. On some laptops it does not work at all.')
    }
    const wsl = await linux.look()
    const [tooLittle] = wsl === undefined ? [] : whyNoLinux({ ...wsl, limits: { ...wsl.limits, memoryBytes, swapBytes } })
    if (tooLittle !== undefined) throw new LinuxError(tooLittle)
  }

  /** Fetch everything and put it in. */
  private async fill(signal: AbortSignal): Promise<void> {
    const { app, linux } = this.options
    this.enter('download')
    const said = new Set((await linux.step(app, ['has'], { what: 'The look at what is in the Linux', ms: FILE_MS, signal })).split(/\s+/))
    const { files } = this.change((all) => { all.files = this.withPython(all.files.filter(sha256 => said.has(sha256))) })
    const missing = this.files.filter(({ group, sha256 }) => group !== 'linux' && !files.includes(sha256))
    await this.fetch(missing, signal)
    for (const [step, groups] of FILL) {
      this.enter(step)
      const wanted = this.inGroup(...groups).filter(file => missing.includes(file))
      const all = sum(wanted, ({ unpacked }) => unpacked)
      let done = 0
      for (const file of wanted) {
        await this.putIn(file, signal)
        done += file.unpacked
        this.now = { step, share: done / all }
      }
      this.change((note) => { note.steps[step] = sumOf(this.inGroup(...groups)) })
    }
  }

  /** Put one file in, and delete it from the downloads then. */
  private async putIn(file: FaceFile, signal: AbortSignal): Promise<void> {
    const { app, downloads, linux } = this.options
    const { name, group, sha256, to = '', leaveOut = [] } = file
    const [path, how] = [linuxPath(downloads.placeOf(file)), { what: `Putting ${name} into the Linux`, signal }]
    if (group === 'python') await linux.step(app, ['python', path, sha256], { ...how, ms: FILE_MS })
    else if (group === 'packages') await linux.step(app, ['package', path, sha256, ...leaveOut], { ...how, ms: PACKAGE_MS })
    else await linux.step(app, ['file', path, sha256, to], { ...how, ms: FILE_MS })
    this.change((note) => { if (!note.files.includes(sha256)) note.files.push(sha256) })
    await downloads.remove(file)
  }

  /** The engines for this card, and the test. */
  private async finish(card: Pc['card'], signal: AbortSignal): Promise<void> {
    const { app, linux } = this.options
    const made = this.engineSum(card?.name)
    const build = async (...more: readonly string[]): Promise<void> => {
      let lines = 0
      await linux.step(app, ['engines', ...more], {
        what: 'Making the engines for the card', ms: ENGINES_MS, signal,
        onLine: (line) => {
          this.options.info(`the face: ${line}`)
          lines += 1
          if (this.now?.step === 'engines') this.now.share = Math.min(0.95, lines / ENGINE_LINES)
        },
      })
    }
    const test = async (): Promise<void> => {
      const said = await linux.step(app, ['trial'], { what: 'The test', ms: TRIAL_MS, signal })
      this.options.info(`the face: ${said.trim()}`)
    }
    this.enter('engines')
    const { engines } = this.read().steps
    // Those that are there are made anew when they come from something else. Whether they still load is looked at in there.
    await build(...engines === undefined || engines === made ? [] : ['--again'])
    this.change((note) => {
      note.steps.engines = made
      if (card) note.card = { name: card.name, driver: card.driver }
      else delete note.card
    })
    this.enter('trial')
    try {
      await test()
    } catch (error) {
      signal.throwIfAborted()
      this.options.info(`the face: the engines are made once more, because of this: ${inFull(error)}`)
      await build('--again')
      await test()
    }
    await this.makeReady(this.shown, signal)
    this.change((note) => { note.steps.trial = made })
    this.options.info('the face: installed')
  }
}
