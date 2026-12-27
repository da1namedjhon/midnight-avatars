/**
 * The avatars that come with the app. `samples/<name>/` has who each of them is and a picture for choosing; its films are a file of the release, which
 * the setup fetches (`../setup/samples.ts`). Here a face of the user's own is made of both, and from then on it is a face like any other: whatever the
 * user changes in it is theirs, and nothing of the sample is written into it again.
 *
 * Its films are copied into the folder of the new face first, since the Linux of the app sees no other place that they could be in. `bring.py` unpacks
 * them there, without the graphics card, and writes `face.json` last. So the folder is a face only once all of it is there; before that it is known by
 * the films in it, and is removed at the next start of the app when nobody has finished it.
 *
 * Its HD comes ready-made as well, in a file of its own, and is put into the face once that is there ({@link sharpenIn}). One can talk with it
 * meanwhile.
 * @module avatar/samples
 */

import { copyFile } from 'node:fs/promises'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { effectOf, FACE_CLIPS, personaOf, voiceOf } from './faces.ts'
import type { FaceStore, Look, SampleFace } from './faces.ts'
import { MakeError, runMaker } from './maker.ts'
import type { MakerOptions } from './maker.ts'
import { MEMORY_CAPS } from './memory.ts'
import type { FaceMemory } from './memory.ts'
import { colourOf, nameOf } from './names.ts'
import { linuxPath } from './process.ts'

/** A file of the release that is unpacked into the folder of a face. */
export interface SampleFile {
  readonly file: string
  readonly bytes: number
  readonly sha256: string
  /** What it takes in there in the end, in bytes. */
  readonly unpacked: number
}

/** One of them. */
export interface Sample extends Pick<Look, 'voice' | 'effect'> {
  /** The name of its folder. */
  readonly id: string
  readonly name: string
  /** What its name is written in, as `#rrggbb`. */
  readonly colour: string
  /** One line for choosing. */
  readonly line: string
  readonly persona: string
  readonly story: string
  /** Windows path of the picture for choosing. */
  readonly picture: string
  /** Its films, and how many pictures each of them has, where that is known. */
  readonly film: SampleFile & { readonly frames?: number }
  /** The same films in HD; missing for one that has none. */
  readonly hd?: SampleFile
}

/** What the folder of a sample is called, and its film file. */
const [ID, FILE] = [/^[a-z][a-z0-9-]{0,30}$/, /^avatar-[a-z0-9-]+\.zip$/]

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** One of its files as `about.json` has it; undefined when anything of that is missing or not as it has to be. */
function fileIn(value: unknown): SampleFile | undefined {
  const { file, bytes, sha256, unpacked } = (value ?? {}) as Record<string, unknown>
  const isWhole = typeof file === 'string' && FILE.test(file) && typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) && isCount(bytes) && isCount(unpacked)
  return isWhole ? { file, bytes, sha256, unpacked } : undefined
}

/** One sample and its place in the list; undefined when anything of it is missing or not as it has to be. */
function readSample(folder: string, id: string): { sample: Sample; place: number } | undefined {
  const text = (file: string): string => readFileSync(join(folder, id, file), 'utf8')
  const about = JSON.parse(text('about.json')) as Record<string, unknown>
  const { place, line, hd: large } = about
  const [film, hd, frames] = [fileIn(about['film']), fileIn(large), (about['film'] as Record<string, unknown> | undefined)?.['frames']]
  const [name, voice, effect, colour] = [nameOf(about['name']), voiceOf(about['voice']), effectOf(about['effect']), colourOf(about['colour'])]
  const [persona, story, picture] = [personaOf(text('persona.txt')), text('story.md'), join(folder, id, 'picture.jpg')]
  if (!name || voice === undefined || effect === undefined || colour === undefined || persona === undefined || story.length > MEMORY_CAPS.story) return undefined
  if (typeof place !== 'number' || typeof line !== 'string' || line === '' || !existsSync(picture)) return undefined
  if (film === undefined || (large !== undefined && hd === undefined)) return undefined
  return {
    place,
    sample: { id, name, voice, effect, colour, line, persona, story, picture, film: { ...film, ...isCount(frames) ? { frames } : {} }, ...hd === undefined ? {} : { hd } },
  }
}

/**
 * Read which avatars come with the app.
 * @param appDir - the folder of the app.
 * @param warn - told of a folder that is none, which is then left out.
 * @returns them in their order; the first is the one that comes with the face by itself.
 */
export function readSamples(appDir: string, warn: (message: string) => void): Sample[] {
  const folder = join(appDir, 'samples')
  let ids: string[]
  try {
    ids = readdirSync(folder, { withFileTypes: true }).filter(one => one.isDirectory() && ID.test(one.name)).map(one => one.name)
  } catch {
    return []
  }
  const found = ids.flatMap((id) => {
    let one: ReturnType<typeof readSample>
    let reason = 'something is missing or wrong in it'
    try {
      one = readSample(folder, id)
    } catch (error) {
      reason = String(error)
    }
    if (one === undefined) warn(`samples/${id} is left out: ${reason}`)
    return one ?? []
  })
  return found.sort((a, b) => a.place - b.place).map(({ sample }) => sample)
}

/** What taking one in is told, and tells. */
export interface TakingIn {
  /** Ends it, and nothing of it stays. */
  readonly signal: AbortSignal
  /** Hears how far it is, from 0 to 100, from the moment that it begins. */
  readonly onPercent: (percent: number) => void
}

/** The HD that comes ready-made with an avatar and is put into it after it is there. */
export interface AvatarHd {
  /** `missing` is one that is not under way and has not failed since the app was started. */
  readonly state: 'there' | 'missing' | 'waiting' | 'fetching' | 'installing' | 'failed'
  /** For `waiting`: what it waits for, as a sentence, when that is not its turn. */
  readonly why?: string
  /** For `failed`. */
  readonly error?: string
  /** How much is unpacked, in hundredths, for `installing`. */
  readonly percent?: number
}

/** What putting HD into one is told, and tells. */
export interface Sharpening extends TakingIn {
  /** Hears that it has to wait, and for what, as a sentence. */
  readonly onWait: (why: string) => void
}

/** Whoever has the avatars, as the setup knows it. */
export interface SampleHome {
  /** Why none can be taken in now, as sentences; '' when one can. */
  why(): string
  /** The avatars that were made from samples, by the folders of those. */
  there(): ReadonlyMap<string, SampleFace>
  /**
   * Make an avatar of a sample, once nothing else is being prepared.
   * @param sample - which.
   * @param film - its films, whole. They stay where they are.
   * @param how - how to end it, and who hears how far it is.
   */
  take(sample: Sample, film: string, how: TakingIn): Promise<void>
  /**
   * Put the HD of a sample into the avatar that is there of it, once nothing else is being prepared.
   * @param sample - which.
   * @param film - its films in HD, whole. They stay where they are.
   * @param how - how to end it, and who hears how far it is.
   */
  sharpen(sample: Sample, film: string, how: Sharpening): Promise<void>
}

/** What brings the avatars that come with the app, as whoever has them knows it. */
export interface SampleBringer {
  /** Have the avatars from now on. @returns how to stop that. */
  join(home: SampleHome): () => void
  /** How the HD stands that comes ready-made with the avatar that was made of a sample; undefined for one that has none to come. */
  hdOf(sample: string, face: SampleFace): AvatarHd | undefined
  /** Bring what is lacking of one, also when that has failed before. @returns why that does not go, as a sentence; '' when it has begun. */
  bring(sample: string): Promise<string>
}

/** What {@link takeIn} works with. */
export interface TakerOptions extends Pick<MakerOptions, 'subprocess' | 'target' | 'hostCwd' | 'graceMs' | 'longestMs'> {
  readonly store: FaceStore
  readonly memory: FaceMemory
}

/**
 * Make an avatar of a sample. The first avatar there is is the one that talks from then on, and is shown.
 * @param options - where the avatars are, and how a program is run.
 * @param sample - which.
 * @param film - its films, whole. They stay where they are.
 * @param how - how to end it, and who hears how far it is.
 * @throws {MakeError} when it could not be made, and what the signal was aborted with. Nothing of it stays then.
 */
export async function takeIn({ store, memory, ...options }: TakerOptions, sample: Sample, film: string, { signal, onPercent }: TakingIn): Promise<void> {
  signal.throwIfAborted()
  onPercent(0)
  const id = store.create()
  try {
    // Before all else: by this it is known that the rest is not finished.
    await copyFile(film, store.film(id))
    const { name, colour, voice, effect, persona, story } = sample
    store.give(id, { name, colour, sample: sample.id })
    store.dress(id, { voice, effect })
    store.describe(id, persona)
    await memory.save('story', id, story, memory.text('story', id).version)
    await runMaker({
      ...options, script: 'bring.py', args: ['--source', linuxPath(store.film(id)), '--out', linuxPath(store.path(id))], signal, onPercent, what: `Adding ${name}`,
    })
    if (store.find(id) === undefined) throw new MakeError(`${name} was unpacked, but not all of it is there. Try it again.`)
  } catch (error) {
    // What is held by another program just now goes at the next start.
    await store.remove(id).catch(() => undefined)
    throw error
  }
  await store.dropFilm(id).catch(() => undefined)
  if (store.selected === undefined) {
    store.select(id)
    store.show(true)
  }
}

/**
 * Put the HD of a sample into the avatar that was made of it. The avatar can talk meanwhile, and stays as it is when this fails.
 * @param options - where the avatars are, and how a program is run.
 * @param sample - which.
 * @param film - its films in HD, whole. They stay where they are.
 * @param how - how to end it, and who hears how far it is.
 * @throws {MakeError} when it has no HD afterwards, and what the signal was aborted with.
 */
export async function sharpenIn({ store, ...options }: Omit<TakerOptions, 'memory'>, { id: sample, name }: Sample, film: string, { signal, onPercent }: TakingIn): Promise<void> {
  signal.throwIfAborted()
  onPercent(0)
  const id = store.samples().get(sample)?.id
  if (id === undefined) throw new MakeError(`${name} is not there any more.`)
  try {
    await copyFile(film, store.film(id, true))
    await runMaker({
      // Each clip may take as long as a whole avatar, since a laptop does this beside a talk.
      ...options, longestMs: options.longestMs * FACE_CLIPS.length, script: 'bring.py',
      args: ['--hd', '--source', linuxPath(store.film(id, true)), '--out', linuxPath(store.path(id))], signal, onPercent,
      what: `Unpacking the HD of ${name}`,
    })
    if (store.find(id)?.hd !== true) throw new MakeError(`The HD of ${name} was unpacked, but not all of it is there. Try it again.`)
  } finally {
    await store.dropFilm(id, true).catch(() => undefined)
  }
}
