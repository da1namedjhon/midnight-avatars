/**
 * The setup: how the app stands on this PC, and what is done about it. The page asks it through `routes.ts`, the command line through `commands.ts`.
 *
 * {@link Setup.install} is the only way to a download, and what stands against one is said before a single byte comes: what this PC cannot do, no
 * room, something of the user's where it would go. Fetching itself is the business of `voice/model-fetch.ts`; what was fetched, and so may be
 * removed again, is kept by `record.ts`.
 * @module setup/setup
 */

import { dirname, parse } from 'node:path'
import { freeBytes, sizeText } from '../voice/model-fetch.ts'
import type { ModelFetcher } from '../voice/model-fetch.ts'
import { isFileThere, placeOf } from '../voice/models.ts'
import type { Model, ModelFile } from '../voice/models.ts'
import type { EngineGate } from '../avatar/engine-gate.ts'
import type { SampleBringer } from '../avatar/samples.ts'
import type { ClaudeSetup } from './claude.ts'
import type { FaceSetup } from './face.ts'
import { BusyError } from './lock.ts'
import type { SetupLock } from './lock.ts'
import { changeNote, readNote } from './note.ts'
import { partOf, PARTS } from './parts.ts'
import type { PartsView } from './parts.ts'
import { checksOf, profileFor } from './pc.ts'
import type { Pc } from './pc.ts'
import { TakenError } from './record.ts'
import type { FetchedRecord } from './record.ts'
import { Refusal } from './refusal.ts'
import type { SampleSetup } from './samples.ts'
import { PART_IDS } from './state.ts'
import type { Avatar, Part, PartId, SetupState } from './state.ts'
import { installedWhisper } from './whisper-there.ts'
import type { WhisperPair, WhisperSearch } from './whisper-there.ts'

/** What the setup works with. */
export interface SetupOptions {
  app: SetupState['app']
  /** The file that keeps what is known of the user's own way through it. */
  path: string
  /** All that the parts are made of, which {@link fetcher} knows as well. */
  models: readonly Model[]
  fetcher: ModelFetcher
  /** Installs the face, which has a Linux of its own. */
  face: FaceSetup
  /** Brings the avatars that come with the app. */
  samples: SampleSetup
  lock: SetupLock
  /** What was fetched, the same that {@link fetcher} writes. */
  record: FetchedRecord
  look: () => Promise<Pc>
  /** Where Whisper is looked for. */
  whisper: Omit<WhisperSearch, 'model'>
  /** Why Whisper is not the setup's business, as a sentence, when the settings name another one. */
  otherWhisper?: string | undefined
  /** Ends Whisper when it runs with this program, because that or its model is to be removed. */
  letGo?: ((program: string) => Promise<void>) | undefined
  /** Told which parts have been asked for, once they are on their way. */
  onAsked?: ((ids: readonly PartId[]) => void) | undefined
  /** Called when something of Whisper has been removed. */
  onRemoved?: () => void
  claude: Pick<ClaudeSetup, 'state'>
}

/** How long a look at the PC holds, since the page may ask every second. */
const LOOK_KEEP_MS = 10_000
/** What a part or an avatar is that is on its way. */
const UNDER_WAY: ReadonlySet<Part['state'] | Avatar['state']> = new Set(['waiting', 'fetching', 'unpacking', 'installing'])
/** What is left free on the drive when avatars are brought. */
const SPARE_BYTES = 1_000_000_000

/** What is kept of the user's own way through the setup. */
interface Note {
  /** They have gone through it once. */
  isDone: boolean
  /** They have had the avatar that comes with the face by itself. Whoever has deleted it does not get it again unasked. */
  hadAvatar?: true
  /** The avatars that they have asked for and that are not there yet, so that they come also when the app was closed meanwhile. */
  avatars?: readonly string[] | undefined
  /** The avatars whose HD could not be had, for want of room or because its file is damaged. It is not tried again unasked. */
  withoutHd?: readonly string[] | undefined
}

/** The names in a list of the note; nothing when there is none. */
const namesIn = (list: unknown): readonly string[] | undefined => {
  const names = Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
  return names.length === 0 ? undefined : names
}

/** Whether something can be brought of an avatar: all of it, or its HD. */
const isLacking = ({ state, hd }: Avatar): boolean => {
  const now = state === 'there' ? hd?.state ?? 'there' : state
  return now !== 'there' && !UNDER_WAY.has(now)
}

/** All of the setup but what is done about Claude Code, for which there is {@link ClaudeSetup}. */
export class Setup {
  private readonly options: SetupOptions
  private note: Note
  private seen: { pc: Promise<Pc>; until: number } | undefined

  constructor(options: SetupOptions) {
    this.options = options
    const { isDone, hadAvatar, avatars, withoutHd } = readNote(options.path)
    this.note = { isDone: isDone === true, ...hadAvatar === true ? { hadAvatar } : {}, avatars: namesIn(avatars), withoutHd: namesIn(withoutHd) }
  }

  /** What brings the avatars that come with the app. */
  get samples(): SampleSetup {
    return this.options.samples
  }

  /** The same for whoever has the avatars. */
  get bringer(): SampleBringer {
    const { samples } = this
    return {
      join: home => samples.join(home),
      hdOf: (sample, face) => samples.hdOf(sample, face),
      bring: sample => this.install([], [sample]).then(() => '', (error: unknown) => {
        if (error instanceof Refusal) return error.message
        throw error
      }),
    }
  }

  /** Whether anything may be started in the Linux of the face, and who is told before the setup works on it. */
  get gate(): EngineGate {
    return this.options.face.gate
  }

  /** What the app does when it starts. */
  begin(): void {
    try {
      this.options.record.begin()
    } catch {
      // The app can do without: as long as there is no record, nothing is taken for its own.
    }
  }

  /**
   * Show the face the folder of the app when that is another one than before, and go on with the avatars that were asked for before the app was
   * closed, once it can be told whether there is a face. Without one they wait for it, and the page has them ticked. Those that are there without
   * HD get it, also when they are from a version of the app that had none.
   * @returns when it has begun, or it is clear that there is nothing to do.
   * @throws {Refusal} as {@link install} does. They are kept then.
   */
  async resume(): Promise<void> {
    const { face, samples } = this.options
    const isMoved = face.hasMoved
    if (isMoved) await this.install(['face'])
    // While the face is being seen to, they wait for that.
    if (samples.why() !== '' && !isMoved) return
    const list = await samples.states()
    const missing = new Set(list.filter(({ state }) => state !== 'there').map(({ id }) => id))
    this.ask(this.asked.filter(id => missing.has(id)))
    try {
      if (this.asked.length > 0) await this.install([], this.asked)
    } finally {
      samples.start(this.lackingHd(list))
    }
  }

  /** @returns how everything stands now. */
  async state(): Promise<SetupState> {
    const { app, models, claude, fetcher, face, samples } = this.options
    const [view, claudeState, list] = await Promise.all([this.view(), claude.state(), samples.states()])
    const parts = PART_IDS.map(id => partOf(id, view))
    const { root } = parse(app.dataFolder)
    const faceRoom = await face.room()
    const withFace = this.withFace(list)
    /** What some parts still need on the drive of the app's folder. */
    const roomOf = (ids: readonly PartId[]): number => (
      fetcher.roomFor(filesOf(models, ids).filter(({ path }) => parse(path).root.toLowerCase() === root.toLowerCase()))
      + (ids.includes('face') ? faceRoom + samples.roomFor(withFace === undefined ? [] : [withFace]) : 0)
    )
    const wanted = parts.filter(({ state }) => state !== 'there' && state !== 'impossible' && state !== 'later').map(({ id }) => id)
    return {
      isDone: this.note.isDone,
      app,
      checks: checksOf(view.pc, { drive: root.replace(/[\\/]+$/, ''), free: view.free, forTalk: roomOf(wanted.filter(id => id === 'talk')), forAll: roomOf(wanted) }),
      ...view.face.state === 'impossible' || view.face.state === 'later' ? {} : { profile: profileFor(view.pc) },
      ...view.face.state === 'impossible' && !face.isElsewhere ? { whyNoAvatars: view.face.why ?? '' } : {},
      parts,
      avatars: {
        why: samples.why(),
        ...withFace === undefined ? {} : { withFace },
        list: list.map(one => (one.state === 'missing' || one.state === 'failed') && this.asked.includes(one.id) ? { ...one, isChosen: true } : one),
      },
      claude: claudeState,
      freeBytes: view.free ?? 0,
    }
  }

  /**
   * Begin to fetch parts and avatars, or go on with them. What is there already or under way is left alone.
   *
   * The first time that the face is installed, an avatar comes with it by itself. Whenever it is, the avatars that lack their HD get that as well.
   * @param ids - which parts.
   * @param avatars - which of the avatars that come with the app. One that is there gets its HD when it lacks that.
   * @returns when it has begun.
   * @throws {Refusal} when one of them is not possible here, when there is no room, or when something of the user's is in the way; then nothing is begun.
   */
  async install(ids: readonly PartId[], avatars: readonly string[] = []): Promise<void> {
    const { app, face, fetcher, lock, models: all, record, samples } = this.options
    const [view, list] = await Promise.all([this.view(), samples.states()])
    const wanted = PART_IDS.filter(id => ids.includes(id)).map(id => partOf(id, view)).filter(({ state }) => state !== 'there' && !UNDER_WAY.has(state))
    const refused = wanted.find(({ why }) => why !== undefined)
    if (refused !== undefined) throw new Refusal(409, `${refused.title}: ${refused.why ?? ''}`)
    const isFaceWanted = wanted.some(({ id }) => id === 'face')
    const isFaceComing = isFaceWanted || face.isBusy
    const withFace = isFaceWanted ? this.withFace(list) : undefined
    const chosen = list.filter(one => (avatars.includes(one.id) || one.id === withFace) && isLacking(one))
    const later = chosen.find(({ state }) => state === 'later')
    if (later !== undefined) throw new Refusal(409, `${later.name}: ${later.why ?? ''}`)
    if (chosen.length > 0 && !isFaceComing && samples.why() !== '') throw new Refusal(409, `An avatar needs the face. ${samples.why()}`)
    if (wanted.length === 0 && chosen.length === 0) return
    if (lock.isElsewhere()) throw new Refusal(409, new BusyError().message)
    const models = wanted.flatMap(({ id }) => PARTS[id].models)
    for (const file of all.filter(({ id }) => models.includes(id)).flatMap(({ files }) => files)) {
      const place = placeOf(file)
      if (!isFileThere(file) && (await record.lookAt(place)).theirs.length > 0) throw new Refusal(409, new TakenError(place).message)
    }
    const shortage = await fetcher.shortage(models)
    if (shortage !== undefined) throw new Refusal(409, shortage)
    if (isFaceComing || chosen.length > 0) {
      // All together, on the drive that they usually lie on.
      const coming = list.filter(one => chosen.includes(one) || UNDER_WAY.has(one.state) || UNDER_WAY.has(one.hd?.state ?? 'there')).map(({ id }) => id)
      const room = (isFaceComing ? await face.room() : SPARE_BYTES) + samples.roomFor(coming) + fetcher.roomFor(filesOf(all, wanted.map(({ id }) => id)))
      if (view.free !== undefined && view.free < room) {
        throw new Refusal(409, `The drive ${parse(app.dataFolder).root.replace(/[\\/]+$/, '')} has ${sizeText(view.free)} free, and ${sizeText(room)} are needed.`)
      }
    }
    if (models.length > 0) fetcher.start(models)
    if (isFaceWanted) face.start(view.pc.card)
    this.ask([...this.asked, ...chosen.filter(({ state }) => state !== 'there').map(({ id }) => id)])
    this.doWithoutHd(this.withoutHd.filter(id => !chosen.some(one => one.id === id)))
    samples.start([...chosen.map(({ id }) => id), ...isFaceComing ? this.lackingHd(list) : []])
    this.options.onAsked?.(wanted.map(({ id }) => id))
  }

  /**
   * Stop fetching. What has come stays.
   * @param isEnd - whether the app ends. Otherwise it is the user who wants no more of it, and then no avatar comes by itself at the next start.
   * @returns when nothing is written any more.
   */
  async stop(isEnd = false): Promise<void> {
    const { face, fetcher, samples } = this.options
    if (!isEnd) this.ask([])
    await Promise.all([face.stop(), fetcher.stop(), samples.stop()])
  }

  /** Keep that one that was asked for has failed, or its HD, so that it is not tried again at every start. */
  failed(id: string, isHd: boolean): void {
    if (isHd) this.doWithoutHd([...this.withoutHd, id])
    else this.ask(this.asked.filter(one => one !== id))
  }

  /** Keep that an avatar of a sample is there, also when that is the one that comes with the face. */
  taken(id: string): void {
    this.ask(this.asked.filter(one => one !== id))
    if (id !== this.samples.first || this.note.hadAvatar === true) return
    this.note = { ...this.note, hadAvatar: true }
    try {
      this.keep()
    } catch {
      // It comes once more with the next installation of the face then.
    }
  }

  /**
   * Have Windows set up WSL for the face, for which it asks for an administrator.
   * @returns when that has begun; {@link windowsPrepared} waits for its end.
   * @throws {Refusal} when there is nothing to set up, or that is not what is lacking.
   */
  async prepareWindows(): Promise<void> {
    const { face } = this.options
    const view = await this.view()
    if (view.face.state === 'impossible' || view.face.state === 'later') throw new Refusal(409, `${PARTS.face.title}: ${view.face.why ?? ''}`)
    await face.prepareWindows()
  }

  /** Wait until the window of {@link prepareWindows} is closed. */
  async windowsPrepared(): Promise<void> {
    await this.options.face.rest()
    this.seen = undefined
  }

  /**
   * Remove what this app has fetched of a part, also when that is not finished. With the face goes its Linux, but no avatar.
   * @param id - which.
   * @returns when all of the part is gone.
   * @throws {Refusal} when it cannot be removed, or not now, and also when something of it stays because it is the user's.
   */
  async remove(id: PartId): Promise<void> {
    const { face, fetcher, lock, otherWhisper, onRemoved, samples } = this.options
    if (id === 'talk') throw new Refusal(400, 'The voice cannot be removed, because the talk cannot do without it.')
    if (id === 'face') {
      this.seen = undefined
      if (!face.isBusy) {
        this.ask([])
        await samples.stop()
      }
      await face.remove()
      await samples.discard()
      this.seen = undefined
      return
    }
    if (otherWhisper !== undefined) throw new Refusal(409, otherWhisper)
    if (fetcher.states(PARTS[id].models).some(({ state }) => UNDER_WAY.has(state))) throw new Refusal(409, 'This part is being fetched. Stop that first.')
    let stays: string | undefined
    try {
      await lock.take()
      try {
        await fetcher.discard(PARTS[id].models)
        stays = await this.takeAway(id)
      } finally {
        lock.release()
      }
    } catch (error) {
      if (error instanceof BusyError) throw new Refusal(409, error.message)
      if ((error as NodeJS.ErrnoException).code === undefined) throw error
      throw new Refusal(409, 'Not all of it could be removed. Another program may have a file of it open.')
    } finally {
      onRemoved?.()
    }
    if (stays !== undefined) throw new Refusal(409, stays)
  }

  /**
   * Keep whether the user has gone through the setup.
   * @param isDone - whether they have.
   * @throws {Refusal} when that cannot be written.
   */
  setDone(isDone: boolean): void {
    const before = this.note
    this.note = { ...before, isDone }
    try {
      this.keep()
    } catch {
      this.note = before
      throw new Refusal(409, `This could not be kept, because ${this.options.path} cannot be written.`)
    }
  }

  private get asked(): readonly string[] {
    return this.note.avatars ?? []
  }

  private get withoutHd(): readonly string[] {
    return this.note.withoutHd ?? []
  }

  /** The avatars that are there and are to get their HD unasked. */
  private lackingHd(list: readonly Avatar[]): string[] {
    return list.filter(one => one.state === 'there' && isLacking(one) && !this.withoutHd.includes(one.id)).map(({ id }) => id)
  }

  /** Keep which avatars are still to come. */
  private ask(ids: readonly string[]): void {
    this.keepList('avatars', ids)
  }

  /** Keep whose HD could not be had. */
  private doWithoutHd(ids: readonly string[]): void {
    this.keepList('withoutHd', ids)
  }

  private keepList(name: 'avatars' | 'withoutHd', ids: readonly string[]): void {
    const [before, next] = [this.note[name] ?? [], [...new Set(ids)]]
    if (next.length === before.length && next.every(id => before.includes(id))) return
    this.note = { ...this.note, [name]: next.length === 0 ? undefined : next }
    try {
      this.keep()
    } catch {
      // It holds until the app ends, only not after the next start.
    }
  }

  private keep(): void {
    changeNote(this.options.path, { ...this.note })
  }

  /** The avatar that comes with the face by itself; undefined when the user has had it, and when it cannot come yet. */
  private withFace(list: readonly Avatar[]): string | undefined {
    const first = this.note.hadAvatar === true ? undefined : list.find(({ id }) => id === this.samples.first)
    return first === undefined || first.state === 'there' || first.state === 'later' ? undefined : first.id
  }

  /**
   * Delete what was fetched of a part of Whisper.
   * @returns what stays, as sentences; undefined when nothing does.
   */
  private async takeAway(id: 'listening' | 'listening-large'): Promise<string | undefined> {
    const { models, record, letGo } = this.options
    const files = filesOf(models, [id])
    // The folder of the program, and its model.
    const places = files.map(placeOf)
    // It can listen with a model of the user's as well, which has another name.
    const model = this.whisperThere()[id]?.model
    const theirs: string[] = []
    let isAnyOurs = false
    for (const place of new Set([...places, ...model === undefined ? [] : [model]])) {
      const found = await record.lookAt(place)
      if (found.theirs.length > 0) theirs.push(place)
      isAnyOurs ||= found.ours.length > 0
    }
    const folders = [...new Set(theirs.map(place => place === places[0] ? place : dirname(place)))].join(' and ')
    if (theirs.length > 0 && !isAnyOurs) {
      return `There is no record that this app has fetched this Whisper, so it counts as yours and stays. It lies in ${folders}.`
    }
    for (const { unpacked } of files) if (unpacked !== undefined) await letGo?.(unpacked.program)
    await record.remove(places)
    return theirs.length === 0 ? undefined : `What this app had fetched is removed. The rest is not from it, so it counts as yours and stays in ${folders}.`
  }

  /** The Whisper that is there, for each part that can be one. */
  private whisperThere(): Record<'listening' | 'listening-large', WhisperPair | undefined> {
    const { small, large } = installedWhisper({ ...this.options.whisper, model: '' })
    return { 'listening': small, 'listening-large': large }
  }

  /** What the parts are judged by, as it is now. */
  private async view(): Promise<PartsView> {
    const { app, models, face, fetcher, otherWhisper } = this.options
    const [pc, free] = await Promise.all([this.pc(), freeBytes(app.dataFolder).catch(() => undefined)])
    const there = this.whisperThere()
    const brought = new Set((['listening', 'listening-large'] as const).filter(id => there[id] !== undefined))
    return { pc, free, models, face: await face.part(pc, free), states: fetcher.states(), brought, otherWhisper }
  }

  private pc(): Promise<Pc> {
    if (this.seen === undefined || Date.now() > this.seen.until) this.seen = { pc: this.options.look(), until: Date.now() + LOOK_KEEP_MS }
    return this.seen.pc
  }
}

/** The files of parts, in the order in which they are fetched. */
function filesOf(models: readonly Model[], ids: readonly PartId[]): ModelFile[] {
  return models.filter(model => ids.some(id => PARTS[id].models.includes(model.id))).flatMap(model => model.files)
}
