/**
 * The page's side of the talking face: the `/voice-face/*` requests and the stream its pictures arrive on. What the host says is read field by field;
 * a record or a status that is not what it should be counts as nothing there.
 *
 * The stream is the one connection that is held, and only between {@link FaceHost.stream}
 * and its end. A browser has six to a host for all its tabs together, so everything
 * else here is a request that is answered at once and read to its end.
 *
 * In Light mode the stream brings only the mouth, small, and what goes up and comes down is cut into
 * pieces, because the voice has the same line. How that works is said in `voice-face-light.ts`, and
 * at the top of `server/avatar/voice-face.ts`.
 *
 * Up to three avatars can take part in the talk. Every request that is answered with the status asks for that part of it as well
 * ({@link FaceStatus.double}, {@link FaceStatus.triple}), because each answer takes the place of the one before. The stream is
 * asked for all of them as well. A server that draws two or three says so as it opens, and only then is anything believed that
 * it says of a second or a third one ({@link FaceHostState.second}). A server that knows of two only takes no notice of the rest.
 *
 * `fetch` arrives as an argument, so the module loads without a page.
 */

import { ADPCM_MEDIA_TYPE } from './voice-adpcm.ts'
import type { Fetch } from './voice-local.ts'
import { createRecordReader } from './voice-face-wire.ts'
import type { FaceRecord } from './voice-face-wire.ts'

/**
 * Where the face service stands. `off` is not there and not coming: hidden, no face chosen, no voice
 * session, or something else has its place.
 */
export type FaceServiceState = 'off' | 'loading' | 'ready' | 'asleep' | 'failed'

/** The moods a face can have besides neutral. */
export const FACE_MOODS = ['thinking', 'smile', 'concerned', 'surprised', 'amused'] as const
/** What the face wears. */
export type FaceMood = 'neutral' | typeof FACE_MOODS[number]
/** Neutral is one of them: it is the clip that all others are made from. */
export const ALL_MOODS: readonly FaceMood[] = ['neutral', ...FACE_MOODS]

/** What can drift over a face; the page draws it. */
export const FACE_EFFECTS = ['embers', 'rain', 'snow', 'gold'] as const
export type FaceEffect = typeof FACE_EFFECTS[number]

/** A place on the prepared picture, in its pixels. */
export interface FaceBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Where a picture of the mouth alone belongs on the picture of the face, in parts of that one's width. */
export type FacePatch = FaceBox

/** What a page in Light mode says of the pictures it was sent, so that the server never sends more than the line carries. */
export interface FaceReceipt {
  /** How many bytes of them have arrived since the stream began. */
  readonly got: number
  /** Which sentence is heard at this moment, and which of its pictures belongs to it; below 0 just before it. */
  readonly at: { readonly job: number; readonly n: number } | null
  /** The sentences whose pictures are still wanted, in the order they are heard. */
  readonly jobs: readonly number[]
  /** The last sentence the page has announced so far: a later one is not in `jobs`, and is wanted all the same. */
  readonly last: number
}

/** Where the closed eyes of a single picture belong, and how many steps there are to them. */
export interface FaceLids extends FaceBox {
  readonly count: number
}

/** Width and height of every HD picture, in pixels. */
export const HD_SIDE = 1920

/** One prepared face. Its places and sizes are in the pixels of its small pictures. */
export interface FaceInfo {
  readonly id: string
  readonly kind: 'image' | 'video'
  readonly width: number
  readonly height: number
  /** Pictures in the clip, counted once; 1 for a single picture. */
  readonly frames: number
  /** Where the face is on a single picture; undefined for a clip. */
  readonly head: FaceBox | undefined
  /** Where its closed eyes belong and how many steps there are; undefined when it cannot blink. */
  readonly lids: FaceLids | undefined
  /**
   * The moods it has a clip for. Each is its idle clip with only the expression changed:
   * under every picture number the head, the hair and the eyelids are the same in all of them.
   */
  readonly moods: readonly FaceMood[]
  /** Changes when a clip is put in the place of another, which is to be fetched then. */
  readonly version: number
  /** Whether all it has is there in HD as well: the same cut, {@link HD_SIDE} wide, for desktop full screen. */
  readonly hd: boolean
  /** What it would take to make the HD version of its clips; left out where all is there, and for a picture, which has one from the beginning or never. */
  readonly hdCost?: HdCost
  /** How its HD version stands, where that comes ready-made with the app; left out for every other one. */
  readonly hdReady?: ReadyHd
  /** {@link lids} in the pixels of the HD picture; undefined for a clip, and where there is none. */
  readonly hdLids: FaceLids | undefined
  /** The local voice it speaks with; '' for the default one. */
  readonly voice: string
  /** What drifts over it; '' for nothing. */
  readonly effect: FaceEffect | ''
  /** Who it is in the voice chat, in lines; '' for nobody in particular, and null where the server knows of no such thing. */
  readonly persona: string | null
  /** What it is called, and the colour of its name as `#rrggbb`; null where the server knows of no names. */
  readonly named: { readonly name: string; readonly colour: string } | null
  /** Whether the server knows enough of its clip for the page to move its head and eyes; left out where it does not. */
  readonly life?: true
  /**
   * What names the small files of it for Light mode ({@link lightFile}), another after every change of them; left out
   * where there are none, which are never made up for with the large ones.
   */
  readonly light?: string
}

/** What is still to be made of the HD version of a face. */
export interface HdCost {
  /** What it takes on the drive. */
  readonly bytes: number
  /** About how long the graphics card works on it. */
  readonly seconds: number
  /** Something of it is there already. */
  readonly isBegun: boolean
}

/** The states of {@link ReadyHd}. `missing` is one that is not under way, and was not tried since the app was started. */
const READY_STATES = ['there', 'missing', 'waiting', 'fetching', 'installing', 'failed'] as const

/** An HD version that comes with the app. It is unpacked by itself, one after the other, and one can talk with the face meanwhile. */
export interface ReadyHd {
  readonly state: typeof READY_STATES[number]
  /** What it waits for, or why it failed, as a sentence; '' for neither. */
  readonly says: string
  /** How much of it is unpacked, in hundredths, for `installing`. */
  readonly percent: number
}

/** The HD version that is being made, or the last one that was not finished. */
export interface HdWork {
  /** The face. */
  readonly id: string
  /** How far it is; null once it is over. */
  readonly percent: number | null
  /** Why it failed; '' otherwise. */
  readonly problem: string
}

/** The most characters a persona can have. */
export const PERSONA_CAP = 600
/** The most characters a name can have. */
export const NAME_CAP = 20

/** What the user chooses for a face; what is left out stays as it is. */
export type FaceLook = Partial<Pick<FaceInfo, 'voice' | 'effect'>> & { readonly name?: string; readonly persona?: string }

/**
 * The texts that an avatar can look something up in: who it is, what it wrote down about the talks, and what
 * all of them may know about the user. With each the most characters it can have.
 */
export const MEMORY_CAPS = { story: 8192, diary: 65_536, user: 8192 } as const
export type MemoryName = keyof typeof MEMORY_CAPS

/** One of those texts as the server has it. */
export interface MemoryText {
  readonly text: string
  /** Tells the server which state of the file the user was shown. */
  readonly version: string
}

/** The server does not have that file, so there is no use in asking again. */
export class NoSuchFile extends Error {}

/** A text was not saved, because its file is not the one that the user was shown. */
export class MemoryChanged extends Error {}

/** What the server says of a face or of one picture beyond what is read here, by the names it has for it. */
export type FaceFacts = Readonly<Record<string, unknown>>

/** An avatar that is drawn beside the first. */
export interface OtherFace {
  readonly face: FaceInfo
  readonly state: FaceServiceState
  /** Why it failed; '' otherwise. */
  readonly message: string
  /** Left out when there is nothing. */
  readonly facts?: FaceFacts | undefined
}

/** What the stream says after every change. All but {@link second} and {@link third} is about the first avatar. */
export interface FaceHostState {
  /** Whether it is shown. */
  readonly shown: boolean
  readonly state: FaceServiceState
  /** Why it failed; '' otherwise. */
  readonly message: string
  /** The face in use, or null while none is chosen. */
  readonly face: FaceInfo | null
  /** The second avatar; null while one talks or the second place is empty. Left out by a server that draws one only. */
  readonly second?: OtherFace | null
  /** The third in the same way; null also while two talk. */
  readonly third?: OtherFace | null
  /** What the setup has to bring before any face can be drawn, in words; left out when nothing is missing. */
  readonly setup?: string
  /** Left out when there is nothing. */
  readonly facts?: FaceFacts | undefined
}

/** The places in the talk: the first is the face in use, and the others talk along. */
export const FACE_PLACES = [1, 2, 3] as const
export type FacePlace = typeof FACE_PLACES[number]

/** What is chosen for two avatars. It holds for the first two of three as well. */
export interface FacePair {
  /** Whether two are to talk. With one place empty the other talks alone all the same. */
  readonly on: boolean
  /** The id of the second, also while it is only remembered; '' for none. */
  readonly second: string
  /** What the second speaks with in this talk: another voice than its own when the first has the same. '' for the default one. */
  readonly voice: string
  /** Whether there are enough avatars for it. */
  readonly possible: boolean
}

/** What is chosen for three avatars, in the same words. */
export interface FaceTrio extends Omit<FacePair, 'second'> {
  readonly third: string
}

/** Everything the settings show. */
export interface FaceStatus {
  /** Whether it is shown, which is the same for all pages. */
  readonly shown: boolean
  /** Whether the server knows of stories and diaries; an older one does not. */
  readonly remembers: boolean
  readonly state: FaceServiceState
  readonly message: string
  readonly selected: string
  readonly faces: readonly FaceInfo[]
  /** How far the preparation of a new face is, in percent, or null while there is none. */
  readonly preparing: number | null
  /** Why the last preparation failed; '' otherwise. */
  readonly problem: string
  /** Left out where none is being made and none has failed. */
  readonly hdWork?: HdWork
  /** As {@link FaceHostState.setup}. */
  readonly setup?: string
  /** Absent where the server knows of one avatar only. */
  readonly double?: FacePair
  /** Absent where the server knows of two at the most. */
  readonly triple?: FaceTrio
}

/** What the page is told on the stream. */
export interface FaceStreamEvents {
  /**
   * The stream is there, so that something can be asked of it.
   * @param light - whether its pictures are the small ones of the mouth. A server that has none sends whole ones all the same.
   */
  onOpen(light?: boolean): void
  onState(state: FaceHostState): void
  /**
   * One picture.
   * @param job - its sentence.
   * @param n - its number in the sentence, from 0.
   * @param base - the picture of the clip it was drawn on.
   * @param jpeg - the picture. Small and HD ones can come in one sentence, whatever {@link onHd} said last.
   * @param patch - where it belongs when it is only the mouth, as on a light stream; it is a WebP then.
   * @param facts - left out when there is nothing.
   */
  onFrame(job: number, n: number, base: number, jpeg: Uint8Array<ArrayBuffer>, patch?: FacePatch, facts?: FaceFacts): void
  /** All pictures of a sentence have been sent, or there will be none. */
  onDone(job: number): void
  /**
   * How the HD pictures stand that were asked for.
   * @param message - why there are none although they were asked for, in words; '' otherwise.
   */
  onHd(message: string): void
  /** Something has come, whatever it is: the server says every 15 s that it is there, which nothing else here tells. */
  onAlive?(): void
  /**
   * The stream is over, and not because the page closed it.
   * @param taken - whether another page has the face now.
   */
  onEnd(taken: boolean): void
}

/** How the face looks in the pictures of one sentence: it goes over from the one mood to the other as it begins. */
export interface FaceExpression {
  readonly mood: FaceMood
  readonly from: FaceMood
  /** How strong the one it goes over from is on the first picture, 0 to 1; all of it when left out. */
  readonly fromLevel?: number
  /** What the mood of the sentence eases to while that goes on, 0 to 1; left out for one that stays as it is, as with an older server. */
  readonly ease?: number
}

export interface FaceHost {
  status(): Promise<FaceStatus>
  /** Hide or show it, for all pages. `true` also has a service tried again that failed. */
  show(shown: boolean): Promise<FaceStatus>
  /**
   * Choose an avatar. One that is in another place changes places with the one that is in this.
   * @param id - the face.
   * @param place - where to; the first when left out.
   */
  select(id: string, place?: FacePlace): Promise<FaceStatus>
  /**
   * Choose what a face speaks with, what drifts over it, what it is called and who it is. The server
   * keeps all of it with the face, for every page.
   * @param id - the face, which need not be the one in use.
   * @param look - what is to be different; '' for the default voice, for no effect, for the name it was given, or for no persona.
   */
  look(id: string, look: FaceLook): Promise<FaceStatus>
  /**
   * Fetch a text that an avatar can look something up in.
   * @param name - which one.
   * @param id - the face; '' for `user`, which is the same for all.
   * @returns the text, which is empty when there is none.
   */
  memory(name: MemoryName, id: string): Promise<MemoryText>
  /**
   * Save such a text. What the avatar has written at its end since stays there.
   * @param name - which one.
   * @param id - as above.
   * @param change - the whole text, and the version it was made from.
   * @throws {@link MemoryChanged} when the file was changed otherwise since.
   */
  keepMemory(name: MemoryName, id: string, change: MemoryText): Promise<void>
  /** Empty such a text for good. With a diary go the older lines that the server keeps beside it. */
  clearMemory(name: MemoryName, id: string): Promise<void>
  remove(id: string): Promise<FaceStatus>
  /**
   * Have a picture or clip made into a face. The caller has the user's word that it is computer-generated or drawn.
   * @param file - the picture or clip.
   */
  upload(file: Blob): Promise<FaceStatus>
  /** Delete a mood the face has. */
  removeMood(id: string, mood: FaceMood): Promise<FaceStatus>
  /**
   * Listen for as long as the page wants the face.
   * @param events - the page's sinks.
   * @param light - whether for Light mode, in which only the mouth is sent, small. {@link FaceStreamEvents.onOpen} says whether it is.
   * @returns closes the stream; nothing arrives after that.
   */
  stream(events: FaceStreamEvents, light?: boolean): () => void
  /**
   * Have a sentence drawn.
   * @param job - its number.
   * @param wav - its sound.
   * @param base - the picture of the clip to begin on; left out behind another sentence, and for a single picture.
   * @param expression - left out for a face without moods.
   * @param avatar - whose face says it while more than one is drawn; the first when left out.
   * @param pictures - whether all pictures are drawn, or every second one at most; as many as the computer keeps up with when left out.
   * @returns false when the host does not take it.
   */
  speak(
    job: number, wav: ArrayBuffer, base: number | undefined, expression?: FaceExpression, avatar?: string, pictures?: 'all' | 'fewer',
  ): Promise<boolean>
  /**
   * Say how far a sentence is heard that was sent and is not done, so that nothing of it is drawn that would come too late.
   * @param job - its number.
   * @param at - how many seconds of it have been heard, below 0 just before it begins; null when it is over, or will never be heard.
   */
  sounds(job: number, at: number | null): Promise<void>
  /**
   * The same on a light stream, a few pieces at a time, so that whatever else is to go up need not wait for all of it.
   * @param job - its number.
   * @param sound - its sound, made small.
   * @param base - as above.
   * @param wanted - asked before each piece; the rest stays here when it is not wanted any more.
   * @param avatar - as above.
   * @returns false when the host does not take it, or it was not wanted to its end.
   */
  speakSmall(
    job: number, sound: Uint8Array<ArrayBuffer>, base: number | undefined, wanted: () => boolean, avatar?: string,
  ): Promise<boolean>
  /** Say on a light stream what has arrived; without that nothing more comes. */
  heard(receipt: FaceReceipt): Promise<void>
  /**
   * Fetch a piece of the small clip of a face.
   * @param face - the face, which has one.
   * @param from - the first byte.
   * @param bytes - how many; fewer come where the clip ends.
   * @throws {@link NoSuchFile} when the face does not have it any more.
   */
  piece(face: Pick<FaceInfo, 'id' | 'light'>, from: number, bytes: number): Promise<ArrayBuffer>
  /** Drop every sentence sent so far. */
  cancel(): Promise<void>
  /** Load the service again after it was put away for being idle. */
  wake(): Promise<void>
  /** Ask for the pictures of the open stream in HD, or small again. A new stream begins with small ones. */
  hd(on: boolean): Promise<void>
}

/** The same with what only the settings and the controls of the talk ask for. */
export interface FaceChoices extends FaceHost {
  /** Have so many avatars talk. An empty place is filled by chance. Three are nothing to a server whose status does not know of them. */
  talkers(count: FacePlace): Promise<FaceStatus>
  /** Have the server choose others by chance, for all places in use. */
  random(): Promise<FaceStatus>
  /** Have the HD version of a face made, or go on with it. No face is drawn meanwhile. */
  makeHd(id: string): Promise<FaceStatus>
  /** Stop that. What is finished stays. */
  stopHd(): Promise<FaceStatus>
  /** Delete the HD version of a face, or what there is of it. */
  removeHd(id: string): Promise<FaceStatus>
}

/** How large the pieces of a sound are, and how many go up at once, so that none waits for the answer to the one before. */
const SOUND_PIECE = 5_000
const PIECES_AT_ONCE = 2
/** How long a request may take in Light mode, which is ten times what one of its pieces needs on that line. */
const LIGHT_CAP_MS = 6_000
/** What {@link FaceInfo.light} looks like. */
const LIGHT = /^[0-9a-f]{8,64}$/
/** What is read of a picture. */
const FRAME_FIELDS: ReadonlySet<string> = new Set(['type', 'job', 'n', 'base', 'side', 'at'])
/** What is read of a state, or of another avatar in it. */
const STATE_FIELDS: ReadonlySet<string> = new Set(['type', 'shown', 'state', 'message', 'face', 'second', 'third', 'setup'])
/** What the status and the stream are asked for with. The server reads those of the two that it knows. */
const FOR_ALL = 'double=1&triple=1'

/** The rest of what the server said; undefined when there is none. */
const factsOf = (said: Readonly<Record<string, unknown>>, read: ReadonlySet<string>): FaceFacts | undefined => {
  const facts = Object.entries(said).filter(([name]) => !read.has(name))
  return facts.length === 0 ? undefined : Object.fromEntries(facts)
}

/** What the setup has to bring, when it is anything. */
const lackingIn = (said: Readonly<Record<string, unknown>>): { setup?: string } => {
  const setup = asText(said['setup'])
  return setup === '' ? {} : { setup }
}

const STATES: ReadonlySet<unknown> = new Set<FaceServiceState>(['off', 'loading', 'ready', 'asleep', 'failed'])
export const NO_ANSWER = 'The app’s server did not answer'
const NOT_LOADED = 'The talking face is not loaded. Restart the app.'
/** Longer than this, a request may be over the 64 KB that a browser still sends for a page that is gone; it refuses more. */
const MAX_KEPT_CHARS = 16_000

/** The request that posts a JSON body. A choice arrives also when the page is loaded again right after it was made. */
function posting(body: unknown): RequestInit {
  const text = JSON.stringify(body)
  return { method: 'POST', keepalive: text.length <= MAX_KEPT_CHARS, headers: { 'content-type': 'application/json' }, body: text }
}

function asObject(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asState(value: unknown): FaceServiceState {
  return STATES.has(value) ? value as FaceServiceState : 'off'
}

function asBox(value: unknown): FaceBox | undefined {
  const box = asObject(value)
  const [x, y, width, height] = [asNumber(box['x']), asNumber(box['y']), asNumber(box['width']), asNumber(box['height'])]
  return x === undefined || y === undefined || width === undefined || height === undefined ? undefined : { x, y, width, height }
}

/** `[left, top, width, height]` in the pixels of a picture that is `side` wide. */
function asPatch(value: unknown, side: unknown): FacePatch | undefined {
  if (!Array.isArray(value)) return undefined
  const [wide, places] = [asNumber(side), value.map(asNumber)]
  if (wide === undefined || wide <= 0 || places.length !== 4) return undefined
  const [x, y, width, height] = places.map(place => place === undefined ? undefined : place / wide)
  return asBox({ x, y, width, height })
}

function asLids(value: unknown): FaceLids | undefined {
  const [box, count] = [asBox(value), asNumber(asObject(value)['count'])]
  return box === undefined || count === undefined ? undefined : { ...box, count }
}

function asNamed(name: unknown, colour: unknown): FaceInfo['named'] {
  return typeof name === 'string' && name !== '' && typeof colour === 'string' && /^#[0-9a-f]{6}$/i.test(colour) ? { name, colour } : null
}

function asHdCost(value: unknown): HdCost | undefined {
  const cost = asObject(value)
  const [bytes, seconds] = [asNumber(cost['bytes']), asNumber(cost['seconds'])]
  return bytes === undefined || seconds === undefined ? undefined : { bytes, seconds, isBegun: cost['isBegun'] === true }
}

function asReadyHd(value: unknown): ReadyHd | undefined {
  const hd = asObject(value)
  const state = READY_STATES.find(one => one === hd['state'])
  return state === undefined ? undefined : { state, says: asText(hd['why']) || asText(hd['error']), percent: asNumber(hd['percent']) ?? 0 }
}

function asHdWork(value: unknown): HdWork | undefined {
  const work = asObject(value)
  const id = asText(work['id'])
  return id === '' ? undefined : { id, percent: asNumber(work['percent']) ?? null, problem: asText(work['problem']) }
}

/**
 * Read one face.
 * @param value - what the host sent.
 * @returns the face, or null when it is not one.
 */
export function parseFace(value: unknown): FaceInfo | null {
  const face = asObject(value)
  const [width, height, frames] = [asNumber(face['width']), asNumber(face['height']), asNumber(face['frames'])]
  const id = asText(face['id'])
  if (id === '' || width === undefined || height === undefined || frames === undefined) return null
  const [hdCost, hdReady] = [asHdCost(face['sharpen']), asReadyHd(face['ready'])]
  const moods: readonly unknown[] = Array.isArray(face['moods']) ? face['moods'] : []
  return {
    id, width, height, frames,
    kind: face['kind'] === 'video' ? 'video' : 'image',
    head: asBox(face['head']),
    lids: asLids(face['lids']),
    moods: FACE_MOODS.filter(mood => moods.includes(mood)),
    version: asNumber(face['version']) ?? 0,
    hd: face['hd'] === true,
    ...hdCost === undefined ? {} : { hdCost },
    ...hdReady === undefined ? {} : { hdReady },
    hdLids: asLids(face['hdLids']),
    // An older server knows of none of these.
    voice: asText(face['voice']),
    effect: FACE_EFFECTS.find(effect => effect === face['effect']) ?? '',
    persona: typeof face['persona'] === 'string' ? face['persona'] : null,
    named: asNamed(face['name'], face['colour']),
    ...face['life'] === true ? { life: true } : {},
    ...typeof face['light'] === 'string' && LIGHT.test(face['light']) ? { light: face['light'] } : {},
  }
}

/** What is chosen for two avatars, or for three, but for who it is; undefined where the server says nothing of it. */
function parseChoice(value: unknown): Omit<FacePair, 'second'> | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const choice = asObject(value)
  return { on: choice['on'] === true, voice: asText(choice['voice']), possible: choice['possible'] === true }
}

/** Another avatar of a state than the first; null while there is none. */
function parseOther(value: unknown): OtherFace | null {
  const other = asObject(value)
  const face = parseFace(other['face'])
  if (face === null) return null
  const facts = factsOf(other, STATE_FIELDS)
  return { face, state: asState(other['state']), message: asText(other['message']), ...facts === undefined ? {} : { facts } }
}

/**
 * Read a status.
 * @param value - what the host sent.
 * @returns the status, with whatever is missing at its empty value.
 */
export function parseFaceStatus(value: unknown): FaceStatus {
  const status = asObject(value)
  const faces = Array.isArray(status['faces']) ? status['faces'] : []
  const [double, triple] = [parseChoice(status['double']), parseChoice(status['triple'])]
  const hdWork = asHdWork(status['sharp'])
  return {
    shown: status['shown'] === true,
    remembers: status['remembers'] === true,
    state: asState(status['state']),
    message: asText(status['message']),
    selected: asText(status['selected']),
    faces: faces.map(parseFace).filter(face => face !== null),
    preparing: asNumber(status['preparing']) ?? null,
    problem: asText(status['problem']),
    ...hdWork === undefined ? {} : { hdWork },
    ...lackingIn(status),
    ...double === undefined ? {} : { double: { ...double, second: asText(asObject(status['double'])['second']) } },
    ...triple === undefined ? {} : { triple: { ...triple, third: asText(asObject(status['triple'])['third']) } },
  }
}

/**
 * Where a file of a face is.
 * @param id - the face.
 * @param name - which file.
 * @param mood - which idle clip; the neutral one when left out.
 * @param hd - whether the HD one is meant, which is there only while {@link FaceInfo.hd} says so.
 * @returns its address on the server.
 */
export function faceFile(id: string, name: 'picture' | 'lids' | 'idle', mood: FaceMood = 'neutral', hd = false): string {
  return `/voice-face/file?id=${encodeURIComponent(id)}&name=${name}${mood === 'neutral' ? '' : `&mood=${mood}`}${hd ? '&hd=1' : ''}`
}

/**
 * Where one of the small files of a face is, for Light mode. The phone keeps them: another file has another address.
 * @param face - the face, which has them.
 * @param name - `picture` for the still one, or `idle` for the calm clip.
 * @returns its address on the server.
 */
export function lightFile(face: Pick<FaceInfo, 'id' | 'light'>, name: 'picture' | 'idle'): string {
  return `/voice-face/file?id=${encodeURIComponent(face.id)}&name=${name}&light=${face.light ?? ''}`
}

/**
 * The still picture to show of a face.
 * @param face - the face.
 * @param light - whether Light mode is on, in which only the small one is fetched.
 * @returns its address on the server; undefined in Light mode while there is no small one.
 */
export function facePicture(face: Pick<FaceInfo, 'id' | 'light'>, light: boolean): string | undefined {
  if (!light) return faceFile(face.id, 'picture')
  return face.light === undefined ? undefined : lightFile(face, 'picture')
}

/**
 * Where something is that the page moves a face by ({@link FaceInfo.life}).
 * @param id - the face.
 * @param name - `life` for what is known of the head and the eyes, `depth` for the picture of how near everything is.
 * @returns its address on the server.
 */
export function faceLife(id: string, name: 'life' | 'depth'): string {
  return `/voice-face/file?id=${encodeURIComponent(id)}&name=${name}`
}

/**
 * Where a recorded sound of a face is.
 * @param id - the face.
 * @param file - the name of the recording, as the server gave it.
 * @returns its address on the server.
 */
export function faceSound(id: string, file: string): string {
  return `/voice-face/file?id=${encodeURIComponent(id)}&name=${encodeURIComponent(file)}`
}

/**
 * Build the client.
 * @param fetchFn - the page's fetch.
 * @param onStatus - told of every status that comes, whoever asked for it.
 * @returns the client; it holds one stream at a time.
 */
export function createFaceHost(fetchFn: Fetch, onStatus: (status: FaceStatus) => void = () => undefined): FaceChoices {
  /** The host's id for the open stream; '' while there is none. */
  let stream = ''
  /** How many avatars the server draws on it at most. */
  let draws: FacePlace = 1
  /** Whether it knows of three, as far as its last status says. */
  let knowsThree = false
  /** Ends the open stream as lost. */
  let lose: () => void = () => undefined
  /**
   * Whether what is asked in Light mode goes without credentials, and so on another connection, as `voice-line.ts` has it:
   * the one that all requests share stays dead for a long time after the phone has changed cells.
   */
  let isApart = false
  /** Ask something in Light mode. What is not there in time never comes, and the next request goes the other way. */
  const across = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const [way, over] = [isApart, new AbortController()]
    const timer = setTimeout(() => { over.abort() }, LIGHT_CAP_MS)
    try {
      const response = await fetchFn(url, { ...init, signal: over.signal, ...way ? { credentials: 'omit' } : {} })
      const body = await response.arrayBuffer()
      return new Response(body.byteLength === 0 ? null : body, response)
    } catch (error) {
      if (isApart === way) isApart = !way
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  /** The same for what belongs to the open stream, which has been lost as well then. */
  const onStream = async (url: string, init: RequestInit): Promise<boolean> => {
    const mine = stream
    try {
      return (await across(url, init)).ok
    } catch {
      if (mine === stream) lose()
      return false
    }
  }

  const ask = async (path: string, init?: RequestInit): Promise<unknown> => {
    let response: Response
    try {
      response = await fetchFn(`/voice-face/${path}`, init)
    } catch {
      throw new Error(NO_ANSWER)
    }
    const body: unknown = await response.json().catch(() => null)
    if (response.status === 409) throw new MemoryChanged(asText(asObject(body)['error']))
    if (!response.ok) throw new Error(asText(asObject(body)['error']) || `${NO_ANSWER} (${response.status})`)
    // A web server can answer a path that nothing serves with the page itself.
    if (body === null) throw new Error(NOT_LOADED)
    return body
  }
  const post = (path: string, body: unknown): Promise<unknown> => ask(path, posting(body))
  /** Make a request that is answered with the status, and read that. */
  const statusOf = async (path: string, init?: RequestInit): Promise<FaceStatus> => {
    const status = parseFaceStatus(await ask(`${path}${path.includes('?') ? '&' : '?'}${FOR_ALL}`, init))
    knowsThree = status.triple !== undefined
    onStatus(status)
    return status
  }
  const change = (path: string, body: unknown): Promise<FaceStatus> => statusOf(path, posting(body))
  /** The face that a text belongs to, as a request names it. */
  const whose = (id: string): { id?: string } => id === '' ? {} : { id }

  /** Where a sentence is sent. */
  const speech = (job: number, base: number | undefined, more: Readonly<Record<string, string>> = {}): string =>
    `/voice-face/speak?${new URLSearchParams({ stream, job: String(job), ...base === undefined ? {} : { base: String(base) }, ...more }).toString()}`

  /** How a sentence is to look, as a request says it. */
  const looks = ({ mood, from, fromLevel, ease }: FaceExpression): Record<string, string> => ({
    mood, from, ...fromLevel === undefined ? {} : { fromLevel: String(fromLevel) }, ...ease === undefined ? {} : { ease: String(ease) },
  })

  /** Whose face says a sentence, as a request names it. */
  const said = (avatar: string | undefined): { avatar?: string } => avatar === undefined ? {} : { avatar }

  const deliver = ({ header, body }: FaceRecord, events: FaceStreamEvents): void => {
    const [job, n] = [asNumber(header['job']), asNumber(header['n'])]
    switch (header['type']) {
      case 'hello':
        stream = asText(header['stream'])
        draws = header['triple'] === true ? 3 : header['double'] === true ? 2 : 1
        events.onOpen(header['light'] === true)
        break
      case 'state': {
        const facts = factsOf(header, STATE_FIELDS)
        events.onState({
          shown: header['shown'] === true, state: asState(header['state']), message: asText(header['message']), face: parseFace(header['face']),
          ...draws > 1 ? { second: parseOther(header['second']) } : {},
          ...draws > 2 ? { third: parseOther(header['third']) } : {},
          ...lackingIn(header),
          ...facts === undefined ? {} : { facts },
        })
        break
      }
      case 'frame': {
        if (job === undefined || n === undefined) break
        const facts = factsOf(header, FRAME_FIELDS)
        events.onFrame(job, n, asNumber(header['base']) ?? 0, body, asPatch(header['at'], header['side']), ...facts === undefined ? [] : [facts])
        break
      }
      case 'done':
      case 'error':
        if (job !== undefined) events.onDone(job)
        break
      case 'hd':
        events.onHd(header['state'] === 'off' ? asText(header['message']) : '')
        break
      default:
    }
  }

  return {
    status: () => statusOf('status'),
    show: shown => change('show', { shown }),
    select: (id, place = 1) => change('select', { id, ...place === 1 ? {} : { place } }),
    talkers: count => change('select', knowsThree ? { avatars: count } : { double: count > 1 }),
    random: () => change('select', { random: true }),
    look: (id, look) => change('look', { id, ...look }),
    async memory(name: MemoryName, id: string): Promise<MemoryText> {
      const { text, version } = asObject(await ask(`file?${new URLSearchParams({ ...whose(id), name }).toString()}`))
      return { text: asText(text), version: asText(version) }
    },
    keepMemory: async (name, id, { text, version }) => { await post('look', { ...whose(id), [name]: text, version }) },
    clearMemory: async (name, id) => { await post('look', { ...whose(id), clear: name }) },
    remove: id => change('delete', { id }),
    upload: file => statusOf('faces?generated=yes', { method: 'POST', body: file }),
    removeMood: (id, mood) => change('moods/delete', { id, mood }),
    makeHd: id => change('sharp', { id }),
    stopHd: () => change('sharp', { stop: true }),
    removeHd: id => change('sharp/delete', { id }),
    stream(events: FaceStreamEvents, light = false): () => void {
      draws = 1
      const abort = new AbortController()
      const lost = Promise.withResolvers<boolean>()
      const read = async (): Promise<boolean> => {
        const response = await fetchFn(`/voice-face/stream?${light ? 'light=1&' : ''}${FOR_ALL}`, { signal: abort.signal, ...light && isApart ? { credentials: 'omit' } : {} })
        const source = response.ok ? response.body?.getReader() : undefined
        if (source === undefined) return false
        const records = createRecordReader()
        for (;;) {
          const { done, value } = await source.read()
          if (done) return false
          events.onAlive?.()
          for (const record of records.push(value)) {
            // A record can make the page close the stream.
            if (abort.signal.aborted) return false
            if (record.header['type'] === 'taken') return true
            deliver(record, events)
          }
        }
      }
      lose = () => { lost.resolve(false) }
      void Promise.race([read(), lost.promise]).catch(() => false).then((taken) => {
        if (abort.signal.aborted) return
        stream = ''
        // It may be the stream's content that was not readable: let go of it.
        abort.abort()
        events.onEnd(taken)
      })
      return () => {
        if (abort.signal.aborted) return
        stream = ''
        abort.abort()
      }
    },
    async speak(
      job: number, wav: ArrayBuffer, base: number | undefined, expression?: FaceExpression, avatar?: string, pictures?: 'all' | 'fewer',
    ): Promise<boolean> {
      const address = speech(job, base, {
        ...expression === undefined ? {} : looks(expression), ...said(avatar), ...pictures === undefined ? {} : { pictures },
      })
      const response = await fetchFn(address, { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav })
      // Read to its end: an answer left lying keeps one of the browser's six connections to the server.
      await response.arrayBuffer()
      return response.ok
    },
    async speakSmall(
      job: number, sound: Uint8Array<ArrayBuffer>, base: number | undefined, wanted: () => boolean, avatar?: string,
    ): Promise<boolean> {
      const of = Math.max(1, Math.ceil(sound.length / SOUND_PIECE))
      let next = 0
      const send = async (): Promise<boolean> => {
        while (next < of) {
          const part = next
          next += 1
          const init = { method: 'POST', headers: { 'content-type': ADPCM_MEDIA_TYPE }, body: sound.slice(part * SOUND_PIECE, (part + 1) * SOUND_PIECE) }
          const address = speech(job, base, { ...of === 1 ? {} : { part: String(part), of: String(of) }, ...said(avatar) })
          if (!wanted() || !await onStream(address, init)) return false
        }
        return true
      }
      return (await Promise.all(Array.from({ length: PIECES_AT_ONCE }, send))).every(taken => taken)
    },
    heard: async (receipt) => {
      await onStream('/voice-face/wake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stream, ...receipt }) })
    },
    piece: async (face, from, bytes) => {
      const response = await across(`${lightFile(face, 'idle')}&from=${from}&bytes=${bytes}`)
      if (!response.ok) throw new NoSuchFile()
      return await response.arrayBuffer()
    },
    sounds: async (job, at) => { await post('heard', { stream, job, at }) },
    cancel: async () => { await post('cancel', { stream }) },
    wake: async () => { await post('wake', { stream }) },
    hd: async (on) => { await post('hd', { stream, hd: on }) },
  }
}
