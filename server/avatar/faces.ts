/**
 * The prepared faces on this computer, which one is in use, and whether the face
 * is shown on it.
 *
 * Everything is in one folder of the user's profile, apart from the program.
 * A face is a folder of its own named by a random id; the name an upload had is
 * never used and never kept, and neither is the upload itself once the face is
 * ready. Deleting a face deletes its folder, which is all there is of it.
 *
 * A mood of a face is a folder in that folder, `moods/<mood>`, and counts only when
 * all of its files are there. Moods are shown and can be deleted here, but nothing in this
 * app makes them: a face comes with them, or somebody puts the folder there.
 *
 * The sharp version of a clip or a picture, for desktop full screen, is the folder `hd` beside
 * it: in that of the face, and in that of each mood. `hd.json` in it is written last and names
 * the size of the clip it was made from, so a clip that is replaced has none any more. A face
 * is `hd` when all that it consists of has one.
 *
 * An avatar that comes with the app (`samples.ts`) is a face like the others from the moment it is there.
 * `given.json` keeps which one it was made from, so that it can be offered again once it is deleted. While it is
 * made its films lie in the folder, `film.zip`, and go last. So one that was left half made is known by them. Its sharp version
 * comes ready-made as well, for as long as the face consists of the clips that it came with: that lies there as `hd.zip` while it is unpacked,
 * and says nothing about the face.
 *
 * A face that was made from one picture can have a moving clip as well, in `<id>/clip`: prepared,
 * with moods and a sharp version of its own, and a whole face by itself. With the empty file
 * `used` in it, it is what the face consists of, and what was made from the picture stays beside
 * it, unused. That one file is all of the difference, so at any moment the face is wholly the
 * one or wholly the other. Neither is made here.
 *
 * `look.json` is how the user wants a face: the voice it speaks with, what drifts over it, and what
 * it is called. It is always in the folder of the face itself, whatever the face consists of, and says
 * nothing about the clips. A field it does not have, or that is not to be read, is the default voice,
 * no effect, or the name in `given.json`. `former` in it are names that the face had before; the texts
 * that name it are not changed with it, see {@link FaceStore.renamed}.
 *
 * `given.json` beside it, `{ name, colour }`, is what the face is called as long as the user has not
 * named it, and the colour that its name is written in. This program chooses both the first time the
 * face is asked for (`names.ts`), so that they stay the same from then on whatever other faces come and
 * go. It is read anew each time, because it may be written from outside as well.
 *
 * `persona.txt` beside it is who the face is in the voice chat, as UTF-8 text: a few short lines, of
 * which at most {@link PERSONA_CAP} characters count. Without the file, or with an empty one, the face
 * has no persona. It is read anew each time, because it may be written by hand as well. What the face
 * remembers is beside it, and is the business of `memory.ts`.
 *
 * `state.json`, beside the faces, has what holds for all of them. `shown` in it is the switch of this
 * PC: Hide, Show and the setting on it are the same field. It is here and not in the browser, so a
 * reload, another page or another browser finds the same answer. `selected` is the face in use.
 * `double` is there, as `true`, only while two faces or more talk with the user; then `selected` is the first and `second` the
 * other one. `triple` is there likewise while three do, and `third` is the last of them. Without `double` the `second` is the one that is remembered
 * for the next time, and so is the `third` without `triple`. No two of them are the same, and there is no `third` without a `second`.
 *
 * @module avatar/faces
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { colourOf, giveColour, giveName, nameOf } from './names.ts'
import type { Given } from './names.ts'

/** How many faces talk with the user, and the place of one of them. */
export type FaceCount = 1 | 2 | 3

/** A place on the prepared picture, in its pixels. */
export interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** The moods a face can have beside its neutral one. */
export const FACE_MOODS = ['smile', 'thinking', 'concerned', 'surprised', 'amused'] as const
export type FaceMood = typeof FACE_MOODS[number]
/** The clips a face can have: its calm one, which is the neutral mood, and the others. */
export const FACE_CLIPS = ['neutral', ...FACE_MOODS] as const
export type FaceClip = typeof FACE_CLIPS[number]

/** What can drift over a face; the page draws it. */
export const FACE_EFFECTS = ['embers', 'rain', 'snow', 'gold'] as const
export type FaceEffect = typeof FACE_EFFECTS[number]

/** How the user wants a face. */
export interface Look {
  /** The local voice it speaks with; '' for the default one, also when that changes. Whether there is such a voice is not known here. */
  readonly voice: string
  /** What drifts over it; '' for nothing. */
  readonly effect: FaceEffect | ''
  /** What the user calls it; '' for the name it was given. */
  readonly name: string
}

/** The most characters of a persona. It is part of what the talking model reads with every reply. */
export const PERSONA_CAP = 600

/** What a sharp version of a face would take that has none, or not all of it: what is still to be made of it. */
export interface SharpCost {
  /** On the drive. */
  readonly bytes: number
  /** On the graphics card that this was measured with. */
  readonly seconds: number
  /** Something of it is there already. */
  readonly isBegun: boolean
}

/** Where closed eyes belong, and how many steps to closed there are, one below the other. */
export type Lids = Box & { readonly count: number }

/** A face that was made from a sample. */
export interface SampleFace extends Pick<Face, 'id' | 'frames' | 'hd'> {
  /** Whether it consists of the clips that it came with. Otherwise it is the user's own, but for where it came from. */
  readonly isOriginal: boolean
}

/** What the page needs to know to draw a face and to speak with its voice. */
export interface Face extends Look {
  readonly id: string
  /** What it is called: by the user, or else what it was given. Never ''. */
  readonly name: string
  /** What its name is written in, as `#rrggbb`. */
  readonly colour: string
  readonly kind: 'image' | 'video'
  readonly width: number
  readonly height: number
  /** Pictures in the clip, counted once; 1 for a single picture. */
  readonly frames: number
  /** Where the face is on a single picture. */
  readonly head?: Box
  readonly lids?: Lids
  /** The moods it has beside the neutral one. */
  readonly moods: readonly FaceMood[]
  /** Changes with every clip that is put in the place of another. */
  readonly version: number
  /** Whether it can be shown sharp: in large pictures, whatever its mood. */
  readonly hd: boolean
  /** Where the closed eyes belong on a large single picture, in the pixels of that. */
  readonly hdLids?: Lids
  /** Who it is in the voice chat; '' for nobody in particular. */
  readonly persona: string
}

/** The folder of a mood in that of its face; the neutral one, or none, is the face itself. */
const moodFolder = (mood: FaceClip | undefined): string => mood === undefined || mood === 'neutral' ? '' : join('moods', mood)
/** What a mood consists of. `prepare.py` puts the last of them there last. */
const MOOD_FILES = ['idle.webm', 'clip.npz'] as const
/** The folder of a sharp version, what says that it is whole, and what it consists of, for a clip and for a single picture. */
const HD = 'hd'
const HD_ABOUT = 'hd.json'
const HD_FILES = { video: ['clip.npz', 'picture.jpg', 'idle.webm'], image: ['clip.npz', 'picture.jpg'] } as const
/** The side of its pictures. */
export const HD_SIDE = 1920
/** In the folder of a face: its moving clip, and in that the file that says it is the face now. */
const CALM = 'clip'
const USED = 'used'
/** In the folder of a face: how the user wants it. */
const LOOK = 'look.json'
const PLAIN: Look = { voice: '', effect: '', name: '' }
/** The most former names that are kept of a face. */
const FORMER_CAP = 8
/** A look as it is saved, with the names the face had before, the latest last. */
type SavedLook = Look & { readonly former: readonly string[] }
/** Beside it: what the face was given to be called, and the colour of its name. */
const GIVEN = 'given.json'
/** Beside it: who the face is. */
const PERSONA = 'persona.txt'
/** Beside it, only while it is made from a sample: the films of that. And only while those are unpacked: its large pictures. */
const FILM = 'film.zip'
const HD_FILM = 'hd.zip'
/** `face.json` is written after the clips. By how much later one of those can seem to be after all, on a drive that counts in steps of two seconds. */
const CLOCK_STEP_MS = 2_000
/** What a sharp version takes, as measured with 13 avatars: so many seconds a picture, and so many times the bytes of the small clip on the drive. */
const [SHARP_S, SHARP_TIMES] = [0.25, 1.15]

/** The files of a face that the page may read, by the name it asks with. */
export const FACE_FILES: Readonly<Record<string, { readonly file: string; readonly type: string }>> = {
  picture: { file: 'picture.jpg', type: 'image/jpeg' },
  lids: { file: 'lids.png', type: 'image/png' },
  idle: { file: 'idle.webm', type: 'video/webm' },
}

/**
 * One of a face's moods by the name it was asked for with.
 * @param face - the face, if there is one.
 * @param name - the name, as it came from anywhere.
 * @returns the mood, or undefined, which is the neutral one, when the face does not have it.
 */
export function moodOf(face: Face | undefined, name: string | null): FaceMood | undefined {
  return face?.moods.find(mood => mood === name)
}

/**
 * How strong a mood is to be.
 * @param said - the number from 0 to 1, as it came from anywhere; null when nothing was said.
 * @returns it, undefined when nothing was said, and null for anything that is no such number.
 */
export function levelOf(said: string | null): number | null | undefined {
  if (said === null) return undefined
  const level = /^\d*\.?\d+(?:e-\d+)?$/.test(said) ? Number(said) : Number.NaN
  return level <= 1 ? level : null
}

/**
 * A clip that a face can have, by the name it was asked for with.
 * @param name - the name, as it came from anywhere.
 * @returns the clip, or undefined when there is none of that name.
 */
export function clipOf(name: unknown): FaceClip | undefined {
  return FACE_CLIPS.find(clip => clip === name)
}

/** What the name of a local voice looks like, such as `af_heart`. */
const VOICE = /^[a-z0-9_]{1,40}$/

/**
 * A voice by its name.
 * @param name - the name, as it came from anywhere; '' is the default voice.
 * @returns the name, or undefined when no voice can have it.
 */
export function voiceOf(name: unknown): string | undefined {
  return typeof name === 'string' && (name === '' || VOICE.test(name)) ? name : undefined
}

/**
 * An effect by its name.
 * @param name - the name, as it came from anywhere; '' is none.
 * @returns the effect, or undefined when there is none of that name.
 */
export function effectOf(name: unknown): Look['effect'] | undefined {
  return name === '' ? '' : FACE_EFFECTS.find(effect => effect === name)
}

/** A text with its spaces and empty lines taken out that nobody would hear. */
function tidy(text: string): string {
  return text.split(/[\r\n\u2028\u2029]+/).map(line => line.replace(/\s+/g, ' ').trim()).filter(line => line !== '').join('\n')
}

/**
 * A persona as the user has written it.
 * @param text - the text, as it came from anywhere; '' is none.
 * @returns the text without superfluous white space, or undefined when it is none or has more than {@link PERSONA_CAP} characters.
 */
export function personaOf(text: unknown): string | undefined {
  const persona = typeof text === 'string' ? tidy(text) : undefined
  return persona === undefined || persona.length > PERSONA_CAP ? undefined : persona
}

/**
 * Who a face is, in the words that the talking model gets: its name, also when it has no persona.
 * @param face - the face.
 * @returns the text.
 */
export function characterOf({ name, persona }: Pick<Face, 'name' | 'persona'>): string {
  return persona === '' ? `Your name is ${name}.` : `Your name is ${name}. This name counts, also where what follows gives you another one.\n${persona}`
}

const ID = /^[0-9a-f]{12}$/

/** A whole number above zero, or undefined. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

function boxOf(value: unknown): Box | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { x, y, width, height } = value as Record<string, unknown>
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return undefined
  const [wide, high] = [count(width), count(height)]
  return wide === undefined || high === undefined ? undefined : { x, y, width: wide, height: high }
}

function lidsOf(value: unknown): Lids | undefined {
  const box = boxOf(value)
  const steps = box === undefined ? undefined : count((value as Record<string, unknown>)['count'])
  return box === undefined || steps === undefined ? undefined : { ...box, count: steps }
}

/**
 * Read what `prepare.py` wrote about a face.
 * @param id - the face.
 * @param raw - the parsed `face.json`.
 * @param rest - what its folder says beside that.
 * @returns the face, or undefined when it is not one.
 */
export function parseFace(id: string, raw: unknown, rest: Pick<Face, 'moods' | 'version' | 'hd' | 'hdLids' | 'persona' | 'colour' | keyof Look>): Face | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const about = raw as Record<string, unknown>
  const [width, height, frames] = [count(about['width']), count(about['height']), count(about['frames'])]
  if (width === undefined || height === undefined || frames === undefined) return undefined
  const head = boxOf(about['head'])
  const lids = lidsOf(about['lids'])
  return {
    id,
    kind: about['kind'] === 'video' ? 'video' : 'image',
    width,
    height,
    frames,
    ...head === undefined ? {} : { head },
    ...lids === undefined ? {} : { lids },
    ...rest,
  }
}

/** For a folder of which only `face.json` is of interest. */
const NOTHING = { moods: [], version: 0, hd: false, persona: '', colour: '', ...PLAIN } as const

/** The clip in the folder of a face or of a mood; undefined when there is none. */
function clipIn(folder: string): Stats | undefined {
  const at = (path: string): Stats | undefined => statSync(path, { throwIfNoEntry: false })
  return at(join(folder, 'baked', 'clip.npz')) ?? at(join(folder, 'clip.npz'))
}

/**
 * What `hd.py` wrote about the sharp version of the clip in a folder, that of a face or of a mood.
 * Undefined when it is not whole, or was made from another clip than the one there now.
 */
function sharpOf(folder: string, kind: Face['kind']): Readonly<Record<string, unknown>> | undefined {
  try {
    const about = JSON.parse(readFileSync(join(folder, HD, HD_ABOUT), 'utf8')) as Record<string, unknown> | null
    const whole = [...HD_FILES[kind], ...about?.['lids'] === undefined ? [] : ['lids.png']].every(file => existsSync(join(folder, HD, file)))
    return about !== null && whole && about['side'] === HD_SIDE && about['clip'] === clipIn(folder)?.size ? about : undefined
  } catch {
    // There is none.
    return undefined
  }
}

/** When a file was written, in milliseconds; 0 when it is not there. */
function writtenAt(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
}

/** Remove a file or folder. Again and again for a moment: on Windows a file that was just read may still be held. */
async function discard(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

/** The folder of faces. */
export class FaceStore {
  private readonly dir: string
  private readonly log: (message: string) => void
  private shownNow = false
  private selectedNow = ''
  /** The second and the third, without a gap between them; '' for none. */
  private secondNow = ''
  private thirdNow = ''
  private countNow: FaceCount = 1
  /** The looks that have been read, by the face. Only this store writes them, and faces are asked for all the time. */
  private readonly looks = new Map<string, SavedLook>()
  /** What was chosen for faces whose file could not be written. */
  private readonly chosen = new Map<string, Given>()

  /**
   * Open the folder; it is made on the first write.
   * @param dir - the folder.
   * @param log - told when the choice could not be read or saved.
   */
  constructor(dir: string, log: (message: string) => void) {
    this.dir = dir
    this.log = log
    try {
      const saved = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')) as Record<string, unknown> | null
      this.shownNow = saved?.['shown'] === true
      const selected = saved?.['selected']
      if (typeof selected === 'string' && ID.test(selected)) this.selectedNow = selected
      const others = [saved?.['second'], saved?.['third']].filter(id => typeof id === 'string' && ID.test(id) && id !== this.selectedNow) as string[]
      const [second = '', third = ''] = new Set(others)
      this.secondNow = second
      this.thirdNow = third
      this.countNow = saved?.['triple'] === true ? 3 : saved?.['double'] === true ? 2 : 1
    } catch (error) {
      // Off is what a first start finds, and the right reading of a damaged file.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log(`the saved choice could not be read: ${String(error)}`)
    }
  }

  /** Whether the user wants to see the face on this PC. */
  get shown(): boolean {
    return this.shownNow
  }

  /** The face in use, or undefined when there is none. */
  get selected(): Face | undefined {
    return this.find(this.selectedNow)
  }

  /** The id of the face in use, as {@link selected} has it; '' for none. It costs next to nothing to ask. */
  get inUse(): string {
    return this.selectedNow !== '' && existsSync(join(this.path(this.selectedNow), 'face.json')) ? this.selectedNow : ''
  }

  /** How many faces are to talk with the user. */
  get count(): FaceCount {
    return this.countNow
  }

  /** The second face, also while it is only remembered; undefined when there is none. */
  get second(): Face | undefined {
    return this.find(this.secondNow)
  }

  /** The third, likewise; there is none while the second is missing. */
  get third(): Face | undefined {
    return this.second === undefined ? undefined : this.find(this.thirdNow)
  }

  /** Who the face in use is, as {@link characterOf} says it; '' when there is no such face. */
  get character(): string {
    const face = this.selected
    return face === undefined ? '' : characterOf(face)
  }

  /**
   * Show or hide the face on this PC, and remember it.
   * @param shown - the user's choice.
   */
  show(shown: boolean): void {
    this.shownNow = shown
    this.save()
  }

  /**
   * Use another face, and remember it. One that is in a place behind changes places with the first.
   * @param id - the face, which must exist; '' for none.
   */
  select(id: string): void {
    this.seat([id])
  }

  /**
   * Choose the faces of the first places, and remember them. Whoever is in a place behind stays there; one that comes from there
   * leaves its place to one that had to go for it.
   * @param next - the faces by place, all different; '' for none, which only the first may be.
   */
  seat(next: readonly string[]): void {
    const before = [this.selectedNow, this.secondNow, this.thirdNow]
    const displaced = before.slice(0, next.length).filter(id => id !== '' && !next.includes(id))
    const behind = before.slice(next.length).map(id => id !== '' && next.includes(id) ? displaced.shift() ?? '' : id)
    this.settle([...next, ...behind])
  }

  /**
   * Put a face in one place, and remember it. One that has another place already changes with whoever is there. It goes no further back than to the first
   * place that is empty, and leaves its own place to nobody but another face.
   * @param id - the face, which must exist.
   * @param place - the place, from 1 on.
   * @returns false when it can only stay where it is.
   */
  put(id: string, place: FaceCount): boolean {
    const places = [this.selected, this.second, this.third].map(face => face?.id ?? '')
    const [from, empty] = [places.indexOf(id), places.indexOf('')]
    const to = empty === -1 ? place - 1 : Math.min(place - 1, empty)
    const there = places[to] ?? ''
    if (from !== -1 && from < to && there === '') return false
    if (from !== -1) places[from] = there
    places[to] = id
    this.settle(places)
    return true
  }

  /**
   * Have so many faces talk with the user, and remember it. Those that are not needed stay chosen.
   * @param count - how many.
   */
  gather(count: FaceCount): void {
    this.countNow = count
    this.save()
  }

  /**
   * See that a face is in no place any more, because it is about to be deleted. Those behind it move up, but for the first place while
   * one talks alone.
   * @param id - the face.
   */
  leave(id: string): void {
    const others = [this.secondNow, this.thirdNow].filter(one => one !== id)
    if (this.selectedNow !== id) {
      if (others.length < 2) this.settle([this.selectedNow, ...others])
    } else if (this.countNow > 1) this.settle(others)
    else this.settle(['', ...others])
  }

  /** Note who is in which place, without a gap behind the first, and remember it. */
  private settle([first = '', ...others]: readonly string[]): void {
    const [second = '', third = ''] = others.filter(id => id !== '')
    this.selectedNow = first
    this.secondNow = second
    this.thirdNow = third
    this.save()
  }

  /**
   * Change how the user wants a face, and remember it. Nothing that is made for the face, or from it, is touched.
   * @param id - an id from {@link find}.
   * @param change - what is to be different.
   * @throws when it could not be saved, and then nothing has changed.
   */
  dress(id: string, change: Partial<Look>): void {
    const now = this.look(id)
    const next = { ...now, ...change }
    const [before, after] = [now, next].map(({ name }) => name || this.given(id).name)
    const former = before === undefined || before === after ? now.former : [...now.former.filter(name => name !== before), before].slice(-FORMER_CAP)
    const look: SavedLook = { ...next, former }
    const path = join(this.path(id), LOOK)
    writeFileSync(`${path}.tmp`, `${JSON.stringify(Object.fromEntries(Object.entries(look).filter(([, value]) => value.length > 0)))}\n`)
    renameSync(`${path}.tmp`, path)
    this.looks.set(id, look)
  }

  /**
   * Say what a new face is called by default, the colour of its name, and which sample it is made from.
   * @param id - an id from {@link create}.
   * @param given - all three.
   */
  give(id: string, given: Given & { readonly sample: string }): void {
    this.saveGiven(id, given)
  }

  /**
   * The faces that were made from samples.
   * @returns them by the names of the folders of those. A sample whose face was deleted is not among them.
   */
  samples(): ReadonlyMap<string, SampleFace> {
    return new Map(this.names().flatMap((id): [string, SampleFace][] => {
      const { sample } = this.givenIn(id)
      const face = sample === undefined ? undefined : this.find(id)
      return sample === undefined || face === undefined ? [] : [[sample, { id, frames: face.frames, hd: face.hd, isOriginal: this.isUntouched(id) }]]
    }))
  }

  /**
   * What faces were called before, for texts that still call them so.
   * @returns each such name with the one its face has now; a name that some face has now is not among them.
   */
  renamed(): ReadonlyMap<string, string> {
    const faces = this.names().map((id) => {
      const [look, given] = [this.look(id), (this.chosen.get(id) ?? this.givenIn(id)).name ?? '']
      return { now: look.name || given, before: [given, ...look.former] }
    })
    const taken = new Set(['', ...faces.map(({ now }) => now)])
    return new Map(faces.flatMap(({ now, before }) => now === '' ? [] : before.filter(name => !taken.has(name)).map((name): [string, string] => [name, now])))
  }

  /**
   * Change who a face is, and remember it.
   * @param id - an id from {@link find}.
   * @param persona - a text from {@link personaOf}; '' for nobody in particular.
   * @throws when it could not be saved, and then nothing has changed.
   */
  describe(id: string, persona: string): void {
    const path = join(this.path(id), PERSONA)
    writeFileSync(`${path}.tmp`, persona === '' ? '' : `${persona}\n`)
    renameSync(`${path}.tmp`, path)
  }

  /**
   * One face.
   * @param id - its id, as it came from anywhere.
   * @returns the face, or undefined when there is none that is ready.
   */
  find(id: string): Face | undefined {
    if (!ID.test(id)) return undefined
    const moods = this.moods(id)
    const home = this.home(id)
    const clips = [join(home, 'face.json'), ...moods.map(mood => this.file(id, 'clip.npz', mood))]
    const made = this.read(id, home, { ...NOTHING, moods, version: Math.max(...clips.map(writtenAt)) })
    if (made === undefined) return undefined
    const [{ former: _former, ...look }, given] = [this.look(id), this.given(id)]
    const face = { ...made, ...look, name: look.name || given.name, colour: given.colour, persona: this.personaIn(id) }
    const sharp = [undefined, ...moods].map(mood => sharpOf(join(home, moodFolder(mood)), face.kind))
    if (sharp.includes(undefined)) return face
    const lids = lidsOf(sharp[0]?.['lids'])
    return { ...face, hd: true, ...lids === undefined ? {} : { hdLids: lids } }
  }

  /**
   * Every face that is ready, the newest first.
   * @returns the faces.
   */
  list(): Face[] {
    // When it was added, which its moving clip does not change.
    const added = (id: string): number => writtenAt(join(this.path(id), 'face.json'))
    return this.names().map(id => this.find(id)).filter(face => face !== undefined).sort((a, b) => added(b.id) - added(a.id))
  }

  /**
   * The folder that has everything of a face.
   * @param id - an id from {@link find} or {@link create}.
   * @returns its Windows path.
   */
  path(id: string): string {
    return join(this.dir, id)
  }

  /**
   * The folder a face consists of now, as `prepare.py` made it: from the user's upload, or its moving clip.
   * @param id - an id from {@link find} or {@link create}.
   * @returns its Windows path.
   */
  home(id: string): string {
    const calm = join(this.path(id), CALM)
    return [USED, 'face.json'].every(file => existsSync(join(calm, file))) ? calm : this.path(id)
  }

  /**
   * A file of a face that the page may read.
   * @param id - an id from {@link find}.
   * @param name - the file's name in {@link FACE_FILES}.
   * @param mood - whose it is; undefined for the face's own.
   * @param hd - whether that of the sharp version.
   * @returns its Windows path; whether it is there is not said.
   */
  file(id: string, name: string, mood: FaceMood | undefined, hd = false): string {
    return join(this.home(id), moodFolder(mood), hd ? HD : '', name)
  }

  /**
   * Delete a mood of a face.
   * @param id - an id from {@link find}.
   * @param mood - which one.
   */
  async removeMood(id: string, mood: FaceMood): Promise<void> {
    await discard(join(this.home(id), moodFolder(mood)))
  }

  /**
   * The clips of a face that have no sharp version yet, in the order in which they are to be made.
   * @param id - an id from {@link find}.
   * @returns the folder of each; none for a face that is a single picture.
   */
  unsharp(id: string): string[] {
    const face = this.find(id)
    if (face?.kind !== 'video' || face.hd) return []
    return [undefined, ...face.moods].map(mood => join(this.home(id), moodFolder(mood))).filter(folder => sharpOf(folder, 'video') === undefined)
  }

  /**
   * What a sharp version of a face would cost.
   * @param face - from {@link find}.
   * @returns it; undefined when it has one already, or cannot have one that way.
   */
  sharpCost({ id, frames, moods }: Face): SharpCost | undefined {
    const folders = this.unsharp(id)
    if (folders.length === 0) return undefined
    const small = folders.reduce((sum, folder) => sum + (clipIn(folder)?.size ?? 0), 0)
    return { bytes: Math.round(small * SHARP_TIMES), seconds: Math.round(folders.length * frames * SHARP_S), isBegun: folders.length <= moods.length }
  }

  /**
   * Delete the sharp version of a face. What was made of one that is not finished goes with it.
   * @param id - an id from {@link find}.
   * @param isUnused - called when the face has none any more, before its files go.
   */
  async blur(id: string, isUnused: () => void): Promise<void> {
    const folders = [undefined, ...FACE_MOODS].map(mood => join(this.home(id), moodFolder(mood), HD))
    for (const folder of folders) await discard(join(folder, HD_ABOUT))
    isUnused()
    for (const folder of folders) await discard(folder)
  }

  /**
   * Where the films of a sample lie while a face is made of them.
   * @param id - an id from {@link create}, or for the large ones from {@link find}.
   * @param isHd - whether those of its sharp version.
   * @returns the Windows path.
   */
  film(id: string, isHd = false): string {
    return join(this.path(id), isHd ? HD_FILM : FILM)
  }

  /** Delete those films. With the small ones gone the face is finished. */
  async dropFilm(id: string, isHd = false): Promise<void> {
    await discard(this.film(id, isHd))
  }

  /**
   * Make an empty folder for a face about to be prepared.
   * @returns its id.
   */
  create(): string {
    const id = randomBytes(6).toString('hex')
    mkdirSync(this.path(id), { recursive: true })
    return id
  }

  /**
   * Delete a face and everything made from it.
   * @param id - an id from {@link find} or {@link create}.
   */
  async remove(id: string): Promise<void> {
    this.leave(id)
    await discard(this.path(id))
    this.looks.delete(id)
    this.chosen.delete(id)
  }

  /**
   * Delete what an earlier run left half made. A face that remembers something was ready once, so what is wrong with it is something else;
   * but one made from a sample has its story from the beginning, and was never ready while the films of that are still there.
   */
  async sweep(): Promise<void> {
    const remembers = (id: string): boolean => ['story.md', 'diary.md'].some(file => existsSync(join(this.path(id), file)))
    for (const id of this.names()) {
      const hasFilm = existsSync(this.film(id))
      if (this.find(id) !== undefined) {
        if (hasFilm) await this.dropFilm(id)
      } else if (hasFilm || !remembers(id)) await this.remove(id)
      if (existsSync(this.film(id, true))) await this.dropFilm(id, true)
    }
  }

  /** Whether a face consists of the clips it was made with: it has no other one in use, and since then none was replaced, and no mood added or deleted. */
  private isUntouched(id: string): boolean {
    const folder = this.path(id)
    const latest = Math.max(writtenAt(join(folder, 'moods')), ...FACE_CLIPS.map(clip => clipIn(join(folder, moodFolder(clip)))?.mtimeMs ?? 0))
    return this.home(id) === folder && latest <= writtenAt(join(folder, 'face.json')) + CLOCK_STEP_MS
  }

  /** The folders of faces, finished or not. */
  private names(): string[] {
    try {
      return readdirSync(this.dir).filter(name => ID.test(name))
    } catch {
      return []
    }
  }

  /** How the user wants a face, from its file the first time. */
  private look(id: string): SavedLook {
    const known = this.looks.get(id)
    if (known !== undefined) return known
    let look: SavedLook = { ...PLAIN, former: [] }
    try {
      const saved = JSON.parse(readFileSync(join(this.path(id), LOOK), 'utf8')) as Record<string, unknown> | null
      const former: readonly unknown[] = Array.isArray(saved?.['former']) ? saved['former'] : []
      look = {
        voice: voiceOf(saved?.['voice']) ?? '', effect: effectOf(saved?.['effect']) ?? '', name: nameOf(saved?.['name']) ?? '',
        former: former.map(nameOf).filter((name): name is string => name !== undefined && name !== ''),
      }
    } catch (error) {
      // Most faces have none, and one that is damaged is worth no more than that.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.log(`the voice, the effect and the name of a face could not be read: ${String(error)}`)
    }
    this.looks.set(id, look)
    return look
  }

  /** What the file of a face says that it was given, and which sample it was made from; a field that is not to be read is missing. */
  private givenIn(id: string): Partial<Given & { readonly sample: string }> {
    let saved: Record<string, unknown> | null
    try {
      saved = JSON.parse(readFileSync(join(this.path(id), GIVEN), 'utf8')) as Record<string, unknown> | null
    } catch {
      // It has not been given anything yet, or what is there is damaged: either way it is chosen anew.
      return {}
    }
    const [name, colour, sample] = [nameOf(saved?.['name']), colourOf(saved?.['colour']), saved?.['sample']]
    return { ...name === undefined || name === '' ? {} : { name }, ...colour === undefined ? {} : { colour }, ...typeof sample === 'string' ? { sample } : {} }
  }

  private saveGiven(id: string, given: Given & { readonly sample?: string }): void {
    const path = join(this.path(id), GIVEN)
    writeFileSync(`${path}.tmp`, `${JSON.stringify(given)}\n`)
    renameSync(`${path}.tmp`, path)
  }

  /** What a face is called by default and the colour of its name, which are chosen and saved the first time. */
  private given(id: string): Given {
    const { name, colour, sample } = this.givenIn(id)
    if (name !== undefined && colour !== undefined) return { name, colour }
    const kept = this.chosen.get(id)
    if (kept !== undefined) return kept
    const others = this.names().filter(other => other !== id)
    const theirs = others.map((other): Partial<Given> => this.chosen.get(other) ?? this.givenIn(other))
    const given = {
      name: name ?? giveName(id, [...theirs.map(one => one.name ?? ''), ...others.map(other => this.look(other).name)]),
      colour: colour ?? giveColour(id, theirs.flatMap(one => one.colour ?? [])),
      ...sample === undefined ? {} : { sample },
    }
    try {
      this.saveGiven(id, given)
    } catch (error) {
      this.chosen.set(id, given)
      this.log(`the name of a face could not be saved: ${String(error)}`)
    }
    return given
  }

  /** Who a face is, as its file says right now. */
  private personaIn(id: string): string {
    let text: string
    try {
      text = tidy(readFileSync(join(this.path(id), PERSONA), 'utf8'))
    } catch {
      // Most faces have none, and one that is not to be read is as good as none: the settings show that it is empty.
      return ''
    }
    // Well formed, because the cut can go through a character of two units.
    return text.slice(0, PERSONA_CAP).toWellFormed().trimEnd()
  }

  /** Read the face in a folder; undefined when there is none, or its preparation did not finish. */
  private read(id: string, folder: string, rest: Parameters<typeof parseFace>[2]): Face | undefined {
    try {
      return parseFace(id, JSON.parse(readFileSync(join(folder, 'face.json'), 'utf8')), rest)
    } catch {
      return undefined
    }
  }

  /** The moods of a face, of which all files are there. */
  private moods(id: string): FaceMood[] {
    const folder = this.home(id)
    return FACE_MOODS.filter(mood => MOOD_FILES.every(file => existsSync(join(folder, moodFolder(mood), file))))
  }

  private save(): void {
    const path = join(this.dir, 'state.json')
    try {
      mkdirSync(this.dir, { recursive: true })
      const two = { ...this.secondNow === '' ? {} : { second: this.secondNow }, ...this.countNow > 1 ? { double: true } : {} }
      const three = { ...this.thirdNow === '' ? {} : { third: this.thirdNow }, ...this.countNow > 2 ? { triple: true } : {} }
      writeFileSync(`${path}.tmp`, `${JSON.stringify({ version: 1, shown: this.shownNow, selected: this.selectedNow, ...two, ...three })}\n`)
      renameSync(`${path}.tmp`, path)
    } catch (error) {
      // It holds until the app is started again.
      this.log(`the choice could not be saved: ${String(error)}`)
    }
  }
}
