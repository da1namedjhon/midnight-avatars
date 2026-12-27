/**
 * The talking face on the voice screen: the box it is drawn in, and the button
 * that brings it back once it is hidden.
 *
 * On the phone the face stands at the top of the voice column for as long as a session runs, once
 * the user has a face, and is as wide as the column. Over it are the state of the talk,
 * the button that hides it, and the sentence being spoken. Hiding takes the box out of
 * the page altogether, and with it the drawing, the pictures and the graphics memory,
 * while `voice-face.ts` ends the service; what stays is one line with the state, and the
 * conversation moves up to it.
 *
 * On the PC the face has the left of the chat, which is as wide as the page (`VoiceDesk.tsx`), and how large it is there comes with
 * {@link VoiceFacePlaceProps.desk}: a square picture of whoever talks, its name above, the sentence below, and beside it the
 * others. Without a picture there the line has the names as well, because the chat has nothing else that would say them.
 *
 * In full screen (`voice-face-full.ts`) the same box covers the page or the desktop,
 * with the voice's controls around the face (`VoiceFaceFull.tsx`), also while the face
 * is hidden, loads or has failed. The face stays the element it is, canvas and all, so
 * that a sentence goes on in the middle of a word; its place in the page stays as well.
 *
 * On the desktop a face that is there in HD is drawn from its HD files and with HD
 * speech, for as long as the view lasts ({@link drawFace}). Those files are large, so
 * nothing fetches them anywhere else.
 *
 * A face whose clip the server has looked at more closely moves its head and its eyes on top
 * of what the clip does ({@link FaceInfo.life}). Any other one stays as its clip has it. Where less movement is asked for
 * nothing of that is there, and what the face feels is seen all the same.
 *
 * In Light mode, which only the phone has, the face is a simpler one for a slow line (`voice-face-light.ts`): its small clip
 * or picture, and over that the mouth. It wears no moods, and does not blink where it is made from one picture. Its head, its eyes
 * and its brows move as elsewhere, as soon as what is needed for that has come, after everything else ({@link loadLightLife}). One
 * without small files is not shown: nothing here ever fetches the large ones then. Several are drawn there as everywhere else. Each
 * fetches its files after those in the places ahead of it ({@link lightOrder}), and until its picture is there, or where
 * there is none, it has the first letter of its name.
 *
 * The name of the face is a line above the box, which the column has (`VoiceDock.tsx`), and
 * in full screen above the picture in the line of the state.
 *
 * While two or three avatars talk the column of the phone has their faces next to each other, the first at the left: each is a seat
 * with a canvas, a loop and an effect of its own ({@link FaceSeat}), which stay the ones they are when two change places. The one who
 * talks has a line and a glow in the colour of its name ({@link FaceMark}), and the others are a little darker. One that loads or has
 * failed is spoken of by its name, and the others go on. Whose words the caption is stands before them. Of three each is a strip,
 * cut out of its picture where its face is.
 *
 * In full screen one of them is as large as a single face, and the others are small, with their names on them: of two the other one
 * is in the lower right corner, and of three there is one at each side. Who is large goes with the talk (`voice-face-view.ts`), and a
 * press on a small one brings it to the large place ({@link SmallFace}). When it turns, the small one grows over the large one, and
 * that comes back in the corner. All seats have the size of the large one all the time and are only moved and scaled for this, so
 * nothing is made or loaded anew. The name above is that of the large one. There is no HD while more than one is drawn. Over a face
 * that has its mouth in the lower right corner the small one from there is in the upper one.
 *
 * Three cost as little as they can: the third is loaded after the others ({@link fullOrder}), and the canvas of a small one has
 * the size that it is seen in, and that of its seat only while it is the large one.
 *
 * The chat of the PC has the same large one. Beside it are the others, each in a place that it keeps until it is large itself: of
 * two the other one is a strip as high as the large one, cut out of its picture where its face is (`voice-desk-room.ts`), and of
 * three the others are two small squares. There as well only the `transform` of a seat changes, and what is cut off, and they
 * change places in the same way.
 *
 * Where the server draws one face, it is that of the first, in full screen as well ({@link seatedIn}).
 *
 * Behind another view, and while the page is not on show, the PC draws no face, and its clips stand still ({@link drawFace}).
 *
 * Each face is watched ({@link FaceCanvas}, `voice-face-watch.ts`): one that does not move any more, as after the PC has slept, is
 * drawn anew by itself. What was seen of it stays until the new drawing has a picture.
 *
 * What drifts over the face is a canvas of its own above this one (`VoiceFaceEffects.tsx`).
 *
 * How long the browser takes for a picture of the screen is measured here ({@link drawFace}), and where that is too long, the page
 * leaves out what is missed least, so that the mouth still moves with the voice (`voice-face-ease.ts`).
 */

import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CSSProperties, ReactElement, ReactNode, RefObject } from 'react'
import { appFetch } from './app-requests.ts'
import { Busy } from './Busy.tsx'
import { isRemotePage } from './remote-page.ts'
import { openSetup, useSetupView } from './setup/setup-view.ts'
import { usePanel } from './shell.tsx'
import { stripFrom } from './voice-desk-room.ts'
import type { DeskRoom } from './voice-desk-room.ts'
import { CALM, faceEase, PLAIN, useFaceEase } from './voice-face-ease.ts'
import { closeFaceFull, FULL_WAYS, getFaceFull, openFaceFull, subscribeFaceFull } from './voice-face-full.ts'
import { FACE_FPS } from './voice-face-frames.ts'
import { faceFile, faceLife, facePicture, HD_SIDE, lightFile, NoSuchFile } from './voice-face-host.ts'
import type { FaceInfo, FaceMood, FacePlace } from './voice-face-host.ts'
import { parseLife } from './voice-face-life.ts'
import type { FaceLife } from './voice-face-life.ts'
import type { Side } from './voice-face-eyes.ts'
import { createFileOrder, createLightClip, loadInPieces } from './voice-face-light.ts'
import type { FileOrder } from './voice-face-light.ts'
import { createLiveFace, OWN_EYES } from './voice-face-live.ts'
import type { LiveFace, LiveMoment } from './voice-face-live.ts'
import { createMoodClips } from './voice-face-moods.ts'
import type { MoodClip, MoodClips } from './voice-face-moods.ts'
import { getFaceMoving, subscribeFaceMoving } from './voice-face-moving.ts'
import { createFacePainter } from './voice-face-paint.ts'
import type { FaceMoment } from './voice-face-paint.ts'
import { startFaceStage } from './voice-face-stage.ts'
import type { Going } from './voice-face-watch.ts'
import { faceHost, faceWatch, pageFace } from './voice-face.ts'
import type { FaceView } from './voice-face.ts'
import { namesInWords, speakerOf } from './voice-face-name.ts'
import type { Speaker } from './voice-face-name.ts'
import { speakerWith } from './voice-face-pair.ts'
import { useAvatars, useSpeakers } from './voice-face-two.ts'
import {
  besideOf, getMiddles, getMouthsAtRight, largeFace, middleOf, noteMiddle, noteMouth, subscribeMiddles, subscribeMouthsAtRight, SWAP_MS,
} from './voice-face-view.ts'
import type { LargeView } from './voice-face-view.ts'
import { getLiveVoice, subscribeLiveVoice } from './voice-live.ts'
import { isLightMode, subscribeVoiceSettings } from './voice-settings.ts'
import { FaceEffects } from './VoiceFaceEffects.tsx'
import { FaceFullAside, FaceFullFoot, FaceFullSettings, FaceFullTop, useFaceDesktop, useFaceFullKeys } from './VoiceFaceFull.tsx'
import { FaceName, lookOf, SaidBy } from './VoiceFaceName.tsx'
import css from './VoiceFace.module.css'

const REDUCED = '(prefers-reduced-motion: reduce)'
/**
 * A canvas in the phone's page is no larger than this. On the PC and in full screen it is as large as {@link HD_SIDE}, also for the
 * small pictures, because the painter enlarges them better than the browser does.
 */
const MAX_CANVAS_PX = 768

/**
 * Follow the page's face.
 * @returns how it stands.
 */
export function useFace(): FaceView {
  return useSyncExternalStore(pageFace.subscribe, pageFace.view)
}

/**
 * Follow Light mode, in which the phone has a face for a slow line.
 * @returns whether it is on; never on the PC.
 */
export function useLightMode(): boolean {
  return useSyncExternalStore(subscribeVoiceSettings, isLightMode)
}

/** Who has files to fetch in Light mode, where one after the other gets them, and who has any other ones. */
const lightOrder = createFileOrder({
  faces: () => seatedIn(pageFace.view()).filter(({ face }) => face.light !== undefined).map(({ face }) => face.id),
  atOnce: 1,
  subscribe: listener => pageFace.subscribe(listener),
})
/** Outside Light mode two may fetch at the same time, and a third one comes after them. */
const fullOrder = createFileOrder({
  faces: () => seatedIn(pageFace.view()).map(({ face }) => face.id),
  atOnce: 2,
  subscribe: listener => pageFace.subscribe(listener),
})

/**
 * Follow which still picture there is to show of a face.
 * @param face - the face; null for none.
 * @param light - whether Light mode is on, in which it may have to wait for its turn.
 * @returns its address; undefined for as long as there is none to show.
 */
function useStill(face: FaceInfo | null, light: boolean): string | undefined {
  const may = useSyncExternalStore(lightOrder.subscribe, () => face !== null && (!light || lightOrder.mayShow(face)))
  return face === null || !may ? undefined : facePicture(face, light)
}

/** Takes how a drawing gets on, to be asked for whenever somebody looks. */
type Tell = (going: () => Going) => void

const RESTING: Going = { is: 'resting' }
const nobody: Tell = () => undefined

/** Fetch a file, and tell how much of it has come: when the rest never does, nobody says so. */
async function askFor(address: string, signal: AbortSignal, tell: Tell): Promise<Response> {
  let came = 0
  tell(() => ({ is: 'asking', at: came }))
  const response = await appFetch(address, { signal })
  came += 1
  const body = response.body?.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, to): void {
      came += 1
      to.enqueue(chunk)
    },
    flush: () => { tell(() => RESTING) },
  }))
  return new Response(body, response)
}

/** Fetch one of the face's pictures. */
async function loadPicture(address: string, signal: AbortSignal, tell = nobody): Promise<ImageBitmap> {
  const response = await askFor(address, signal, tell)
  if (!response.ok) throw new Error('the picture is not there')
  return createImageBitmap(await response.blob(), { premultiplyAlpha: 'premultiply' })
}

/** The clips of a face that have come, by their moods, for when it is drawn anew: nothing is fetched twice for that. */
type Kept = Map<FaceMood, Blob>

/**
 * Open one of the face's clips, which goes round and round once it plays. It is fetched
 * whole first: only then can it go on from any of its pictures, and it keeps no
 * connection to the server.
 */
async function openClip(face: FaceInfo, mood: FaceMood, signal: AbortSignal, { hd = false, kept, tell = nobody }: {
  readonly hd?: boolean
  readonly kept?: Kept
  readonly tell?: Tell
} = {}): Promise<HTMLVideoElement> {
  let bytes = kept?.get(mood)
  if (bytes === undefined) {
    const response = await askFor(faceFile(face.id, 'idle', mood, hd), signal, tell)
    if (!response.ok) throw new Error('the clip is not there')
    bytes = await response.blob()
    kept?.set(mood, bytes)
  }
  return playable(bytes, signal, tell)
}

/** Fetch what there has to be of a face for it to be seen, or find that there is none. After that comes the next in the order. */
async function served<T>(order: FileOrder, face: FaceInfo, signal: AbortSignal, file: Promise<T>): Promise<T> {
  try {
    return await file
  } finally {
    if (!signal.aborted) signal.addEventListener('abort', order.served(face.id))
  }
}

/** Fetch the small picture of a face that is made from one. */
async function loadLightPicture(face: FaceInfo, signal: AbortSignal, tell: Tell): Promise<ImageBitmap> {
  await lightOrder.turn(face.id, signal)
  return served(lightOrder, face, signal, loadPicture(lightFile(face, 'picture'), signal, tell))
}

/** Open the small clip of a face. Its pieces make way for the voice, and one that does not arrive is asked for again. */
async function openLightClip(face: FaceInfo, signal: AbortSignal, kept: Kept, tell: Tell): Promise<HTMLVideoElement> {
  const has = kept.get('neutral')
  const bytes = has ?? new Blob(await loadLightClip(face, signal), { type: 'video/webm' })
  if (has !== undefined) await served(lightOrder, face, signal, Promise.resolve())
  kept.set('neutral', bytes)
  return playable(bytes, signal, tell)
}

/** Fetch the small clip of a face. */
async function loadLightClip(face: FaceInfo, signal: AbortSignal): Promise<ArrayBuffer[]> {
  return served(lightOrder, face, signal, loadInPieces({
    fetch: (from, bytes) => faceHost.piece(face, from, bytes),
    free: async () => {
      do {
        await lightOrder.turn(face.id, signal)
        await pageFace.lineFree()
        // They may have changed places while a sentence was on its way.
      } while (!signal.aborted && !lightOrder.mayLoad(face.id))
    },
    gone: () => signal.aborted,
    pause: ms => new Promise((resolve) => { setTimeout(resolve, ms) }),
    now: () => performance.now(),
  }))
}

/** Have a clip that has arrived ready to play. */
async function playable(bytes: Blob, signal: AbortSignal, tell: Tell): Promise<HTMLVideoElement> {
  signal.throwIfAborted()
  const address = URL.createObjectURL(bytes)
  const clip = document.createElement('video')
  clip.muted = true
  clip.loop = true
  clip.playsInline = true
  signal.addEventListener('abort', () => {
    clip.pause()
    clip.removeAttribute('src')
    clip.load()
    URL.revokeObjectURL(address)
  })
  clip.preload = 'auto'
  tell(() => ({ is: 'opening', play: () => clip.play() }))
  await new Promise((resolve, reject) => {
    clip.onloadeddata = resolve
    clip.onerror = () => { reject(new Error('the clip cannot be played')) }
    signal.addEventListener('abort', () => { reject(new Error('the face is gone')) })
    clip.src = address
  })
  return clip
}

/** How long to wait before a clip that does not play is told to do so again. */
const PLAY_AGAIN_MS = 1_000

/** What a clip has to do to be one of several that are shown in step. */
function moodClip(clip: HTMLVideoElement): MoodClip<TexImageSource> {
  /** When it was told to play, as long as it does not: the browser may refuse that, or not answer, and each drawing asks for it again. */
  let toldAt = -Infinity
  return {
    at: () => clip.currentTime * FACE_FPS,
    seeking: () => clip.seeking,
    seek: (to) => { clip.currentTime = to / FACE_FPS },
    play(rate: number): void {
      if (clip.playbackRate !== rate) clip.playbackRate = rate
      if (!clip.paused) toldAt = -Infinity
      else if (performance.now() - toldAt >= PLAY_AGAIN_MS) {
        toldAt = performance.now()
        clip.play().catch(() => undefined)
      }
    },
    pause(): void {
      toldAt = -Infinity
      clip.pause()
    },
    grab() {
      if (clip.seeking || clip.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return null
      try {
        // The one way to get a picture and its number at once: `currentTime` runs ahead of what is shown.
        const image = new VideoFrame(clip)
        return { n: Math.round(image.timestamp * FACE_FPS / 1_000_000), image, close: () => { image.close() } }
      } catch {
        // It has let go of its pictures while it stood still, and has none until it plays.
        return null
      }
    },
  }
}

/** A single picture, as a clip that has no other. */
function stillClip(image: ImageBitmap): MoodClip<TexImageSource> {
  return {
    at: () => 0,
    seeking: () => false,
    seek: () => undefined,
    play: () => undefined,
    pause: () => undefined,
    grab: () => ({ n: 0, image, close: () => undefined }),
  }
}

/** Whether two clips have the same pictures under the same numbers, as far as their length tells. */
const alike = (one: HTMLVideoElement, other: HTMLVideoElement): boolean => Math.abs(one.duration - other.duration) * FACE_FPS < 0.5

/** Whether this browser can tell which picture of a clip it shows. */
const canNumber = (): boolean => 'VideoFrame' in window

/** A clip whose pictures are numbered by its clock in a browser that cannot say it better, which is one off at times. */
function roughClip(clip: HTMLVideoElement): MoodClip<TexImageSource> {
  return {
    ...moodClip(clip),
    grab: () => clip.seeking || clip.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
      ? null
      : { n: Math.floor(clip.currentTime * FACE_FPS), image: clip, close: () => undefined },
  }
}

/**
 * Open one of the face's clips in HD, or its one picture, to take the place of the small one.
 * @param face - the face.
 * @param mood - which clip.
 * @param small - the small clip; null for a face made from one picture.
 * @param gone - aborted when the face goes, and everything of it with it.
 * @param left - aborted when HD is not wanted any more. Only what is still on its way ends with it: what has
 *   arrived may be on the screen, and is given back by {@link MoodClip.release}.
 */
async function openSharp(
  face: FaceInfo, mood: FaceMood, small: HTMLVideoElement | null, gone: AbortSignal, left: AbortSignal,
): Promise<MoodClip<TexImageSource>> {
  const own = new AbortController()
  const release = (): void => {
    gone.removeEventListener('abort', release)
    left.removeEventListener('abort', release)
    own.abort()
  }
  gone.addEventListener('abort', release)
  left.addEventListener('abort', release)
  try {
    if (small === null) {
      const picture = await loadPicture(faceFile(face.id, 'picture', 'neutral', true), own.signal)
      own.signal.addEventListener('abort', () => { picture.close() })
      left.throwIfAborted()
      return { ...stillClip(picture), release }
    }
    const clip = await openClip(face, mood, own.signal, { hd: true })
    left.throwIfAborted()
    if (!alike(clip, small)) throw new Error('it is another clip')
    return { ...moodClip(clip), release }
  } catch (error) {
    release()
    throw error
  } finally {
    left.removeEventListener('abort', release)
  }
}

/**
 * Fetch the clips of a face's moods, one after the other. One that does not load is a mood the face does not have.
 * @param face - the face.
 * @param neutral - its neutral clip.
 * @param signal - aborted when the face goes.
 * @param kept - has those that have come before, and takes the others.
 * @param onClip - called with each one that can be shown in step with the neutral one.
 */
async function loadMoods(
  face: FaceInfo, neutral: HTMLVideoElement, signal: AbortSignal, kept: Kept, onClip: (mood: FaceMood, clip: HTMLVideoElement) => void,
): Promise<void> {
  if (!canNumber()) return
  for (const mood of face.moods) {
    const clip = await openClip(face, mood, signal, { kept }).catch(() => null)
    if (signal.aborted) return
    // Of another length it is another clip, and its head is somewhere else.
    if (clip !== null && alike(clip, neutral)) onClip(mood, clip)
  }
}

/**
 * Fetch what the server knows of a face, to move it live.
 * @param face - the face.
 * @param frames - how many pictures its clip has, counted once.
 * @param signal - aborted when the face goes.
 * @returns that and its depth picture, or null when it is not there or not for this clip.
 */
async function loadLife(face: FaceInfo, frames: number, signal: AbortSignal): Promise<{ life: FaceLife; depth: ImageBitmap } | null> {
  const [known, depth] = await Promise.all((['life', 'depth'] as const).map(async name => appFetch(faceLife(face.id, name), { signal })))
  return known?.ok !== true || depth?.ok !== true ? null : readLife(await known.json(), await depth.blob(), frames)
}

/** Read what was fetched of that. */
async function readLife(known: unknown, depth: Blob, frames: number): Promise<{ life: FaceLife; depth: ImageBitmap } | null> {
  const life = parseLife(known, frames)
  // Its colours are numbers, which the browser must not adjust to the screen.
  return life === null ? null : { life, depth: await createImageBitmap(depth, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }) }
}

/** What was fetched for Light mode, by the face and its small files: once for as long as the page is there. */
const lightLives = new Map<string, readonly [known: unknown, depth: Blob]>()

/**
 * The same in Light mode, where it comes after the small files of all faces, one file after the other, and never while a
 * sentence is on its way.
 */
async function loadLightLife(face: FaceInfo, frames: number, signal: AbortSignal): Promise<{ life: FaceLife; depth: ImageBitmap } | null> {
  const key = `${face.id} ${face.light ?? ''}`
  const take = async (name: 'life' | 'depth'): Promise<Response | null> => {
    await lightOrder.rest(signal)
    await pageFace.lineFree()
    signal.throwIfAborted()
    const response = await appFetch(faceLife(face.id, name), { signal })
    return response.ok ? response : null
  }
  let files = lightLives.get(key)
  if (files === undefined) {
    const known: unknown = await (await take('life'))?.json()
    const depth = known === undefined ? undefined : await (await take('depth'))?.blob()
    if (depth === undefined) return null
    files = [known, depth]
    lightLives.set(key, files)
  }
  return readLife(...files, frames)
}

/** Stands for the number of a frame that has not been asked for yet, which the browser's never are. */
const HELD = -1

/**
 * Whether a small one is in the lower left corner of full screen, and not at the right.
 * @param slot - its place beside the large one, from 0 on.
 * @param count - how many small ones there are.
 * @returns true for the first of two, which are the ones of three faces.
 */
const isAtLeft = (slot: number, count: number): boolean => count > 1 && slot === 0

/**
 * Where the other one is on the screen, as a face looks at it: of three whoever talks, and otherwise the first that is another one.
 * On the phone's page they are in the order of their places. Elsewhere the small ones are at the right of the large one, but for the
 * first of two in full screen.
 */
function sideOfOther(id: string): Side {
  const ids = seatedIn(pageFace.view()).map(({ face }) => face.id)
  const { talking } = getLiveVoice().view
  const others = ids.filter(one => one !== id)
  const other = others.find(one => one === talking) ?? others[0]
  const isFull = getFaceFull() !== null
  const { large = ids[0], beside } = largeFace.view()
  /** How far to the right one is, in places. */
  const at = (one: string): number => {
    if (isRemotePage() && !isFull) return ids.indexOf(one)
    return one === large ? 0 : isFull && isAtLeft(beside.indexOf(one), beside.length) ? -1 : 1
  }
  return other === undefined || at(other) > at(id) ? 'right' : 'left'
}

/** What a drawing keeps, and whom it tells of itself. */
interface Drawing {
  readonly kept: Kept
  /** Takes how it gets on. */
  readonly tell: Tell
  /** It has its first picture, and its canvas is seen. */
  readonly onSeen: () => void
  /** The browser took the graphics context away. */
  readonly onLost: () => void
}

/**
 * Draw a face on a canvas of its own until told to stop.
 *
 * For as long as it has the desktop, a face that is there in HD gets a canvas of the size it
 * is seen in, its HD files, and HD pictures of its speech, unless another one is drawn beside it. The small files stay, and are what
 * is drawn until each HD one can take over in the same place of the clip, where one does not
 * load, and again afterwards.
 *
 * In Light mode it is the small clip or picture alone, with the mouth laid over it, and moved live like any other.
 * @param holder - the element the canvas goes into, which is seen once there is a picture on it.
 * @param face - the face, which in Light mode is one that has nothing else ({@link simple}).
 * @param light - whether it is for Light mode.
 * @param signal - aborted to stop; everything is given back then.
 * @param about - what its clips are kept in, and who is told of the drawing.
 */
async function drawFace(
  holder: HTMLElement, face: FaceInfo, light: boolean, signal: AbortSignal, { kept, tell, onSeen, onLost }: Drawing,
): Promise<void> {
  if (!light) await fullOrder.turn(face.id, signal)
  const files = Promise.all([
    face.kind === 'image' ? light ? loadLightPicture(face, signal, tell) : loadPicture(faceFile(face.id, 'picture'), signal, tell)
      : light ? openLightClip(face, signal, kept, tell) : openClip(face, 'neutral', signal, { kept, tell }),
    // Without its eyelids the face still moves; it only does not blink.
    face.lids === undefined ? null : loadPicture(faceFile(face.id, 'lids'), signal).catch(() => null),
  ])
  const [rest, lids] = await (light ? files : served(fullOrder, face, signal, files))
  const clip = rest instanceof HTMLVideoElement ? rest : null
  const canvas = document.createElement('canvas')
  canvas.className = css.canvas ?? ''
  canvas.setAttribute('aria-hidden', 'true')
  const painter = signal.aborted ? null : createFacePainter(canvas, { face, rest: rest instanceof ImageBitmap ? rest : null, lids }, light)
  const closePictures = (): void => {
    if (rest instanceof ImageBitmap) rest.close()
    lids?.close()
  }
  // They are on the graphics card now, or not needed at all. After HD they are needed once more.
  if (painter === null || !face.hd) closePictures()
  // Without WebGL the plain picture under the canvas is what there is.
  if (painter === null) {
    tell(() => ({ is: 'failed' }))
    return
  }

  const acts = pageFace.of(face.id)
  const reduced = window.matchMedia(REDUCED)
  /** The small clips by their moods, which HD ones take the place of and give it back to. */
  const small = new Map<FaceMood, { readonly video: HTMLVideoElement | null; readonly clip: MoodClip<TexImageSource> }>()
  const neutral = rest instanceof HTMLVideoElement ? moodClip(rest) : stillClip(rest)
  small.set('neutral', { video: clip, clip: neutral })
  // Nothing waits for it. The browser may refuse it until the page is used, or not answer: the face stands still then, and is
  // drawn and speaks all the same.
  neutral.play(1)
  /** The clips to change between; null until there is a second one, and while there is none the clip is drawn as it plays. */
  let moods: MoodClips<TexImageSource> | null = null
  /** The pictures of the clip, forwards and backwards. */
  const length = clip === null ? 1 : Math.round(clip.duration * FACE_FPS)
  const numbered = (): MoodClips<TexImageSource> => moods ??= createMoodClips<TexImageSource>({
    neutral,
    length,
    put: (place, image) => { painter.rest(place, image) },
    empty: (place) => { painter.empty(place) },
    now: () => performance.now(),
  })
  /** The picture of the small clip that is shown in Light mode. */
  let lightAt: number | null = null
  /** Has the clip keep to the mouth that lies over it in Light mode, and says how much is seen of that. */
  const keepTo = light
    ? createLightClip<TexImageSource>({
      clip: clip === null || canNumber() ? neutral : roughClip(clip), length,
      put: (image, n) => {
        painter.rest(0, image)
        lightAt = n
      },
      now: () => performance.now(),
    })
    : null
  const addClip = (mood: FaceMood, other: MoodClip<TexImageSource>): void => { numbered().add(mood, other) }
  /** The movement of the head and the eyes; null until the server has said what is needed for it. */
  let live: LiveFace | null = null
  /** How the face is moved over the pictures that are in their places. */
  const liven = ({ speaking, under }: FaceMoment): LiveMoment | null => {
    // In Light mode everything but the mouth is the clip, also under speech.
    const n = light ? lightAt : under !== null && speaking > 0.5 ? under : moods?.shown() ?? null
    if (live === null || n === null || reduced.matches || !getFaceMoving() || faceEase.step() >= CALM) return null
    const own = OWN_EYES.find(mood => moods?.sees(mood) === true) ?? null
    return live.at(performance.now(), {
      n, own, doing: acts.doing(), loud: acts.loud(), told: acts.told(), listens: acts.listens(), side: sideOfOther(face.id),
    })
  }
  /**
   * Whether the box is laid out. Where it is not, nothing is drawn on the PC, and {@link held} is what would draw next. The phone's
   * page has only ever gone on, and does so still.
   */
  let isLaidOut = true
  let held: { readonly draw: () => void; id: number | null } | null = null
  /** Have it drawn with the next frame of the screen, unless the box is gone by then: that would have the clip play again. */
  const frameFor = (draw: () => void): number => requestAnimationFrame((at) => {
    faceEase.frame(at)
    if (isLaidOut) draw()
    else held = { draw, id: null }
  })
  /** What was drawn last. */
  let drawn: { readonly moment: FaceMoment; readonly live: LiveMoment | null } | null = null
  /** How often a face without a clip was drawn, and where the clip was that is drawn as it plays; undefined before that. */
  let times: number | undefined
  /** Another one with each picture there is to see; undefined before the first. */
  const picture = (): number | null | undefined => clip === null ? times : light ? lightAt : moods?.shown() ?? times
  /** Before there is a picture on it the canvas is black, and would hide the plain one, or the drawing before it. */
  canvas.style.visibility = 'hidden'
  /** After each drawing: have it seen once it was drawn with one. */
  const shown = (): void => {
    if (clip === null) times = (times ?? 0) + 1
    if (canvas.style.visibility === '' || picture() == null) return
    canvas.style.visibility = ''
    onSeen()
  }
  const stage = startFaceStage({
    due: () => acts.due(),
    // Until the last mood has worn off as well, which nobody would draw otherwise where less movement was asked for.
    busy: () => acts.busy() || moods?.changing() === true || (moods?.wears() ?? 'neutral') !== 'neutral',
    changing: () => moods?.changing() === true,
    spares: () => faceEase.step() >= PLAIN,
    late: () => moods?.late(acts.mood()) === true,
    speech: ({ picture, mouth }) => { painter.speech(picture, mouth?.patch) },
    draw: (moment) => {
      if (keepTo !== null) {
        const seen = { ...moment, speaking: moment.speaking * keepTo(moment.base) }
        drawn = { moment: seen, live: liven(seen) }
        painter.draw(seen, 0, drawn.live)
        shown()
        return
      }
      if (moods !== null) {
        moods.step({
          mood: acts.mood(), next: acts.next(),
          speech: moment.base, covered: moment.speaking === 1,
        })
      } else if (clip !== null) {
        neutral.play(1)
        if (clip.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
          painter.rest(0, clip)
          times = clip.currentTime
        }
      }
      drawn = { moment, live: liven(moment) }
      painter.draw(moment, moods?.share() ?? 0, drawn.live)
      shown()
    },
    // With moods the clip has been kept in step all along, and so it has in Light mode.
    onRest: (base) => { if (moods === null && keepTo === null && clip !== null) clip.currentTime = (base + 1) / FACE_FPS },
    still: () => reduced.matches,
    now: () => performance.now(),
    random: () => Math.random(),
    requestFrame: (handler) => {
      if (isLaidOut) return frameFor(handler)
      held = { draw: handler, id: null }
      return HELD
    },
    cancelFrame: (id) => {
      for (const own of [id, held?.id ?? HELD]) if (own !== HELD) cancelAnimationFrame(own)
      held = null
    },
  })
  const detach = acts.attach({
    wake: stage.wake,
    clipAt: (inMs) => {
      if (clip === null) return undefined
      const at = Math.round((moods?.at() ?? clip.currentTime * FACE_FPS) + inMs / 1000 * FACE_FPS)
      // It goes round, and the moment can have been before the beginning.
      return (at % length + length) % length
    },
    moods: () => moods?.moods() ?? [],
    wears: () => moods?.wears() ?? 'neutral',
    ready: mood => moods?.ready(mood) === true,
    nod: () => { live?.nod() },
    wink: (stands) => { live?.wink(stands) },
  })

  /** Aborted when the face leaves the desktop; null while it is drawn small. */
  let large: AbortController | null = null
  let sized = 0
  /** Stop drawing, with the clips, or go on where that was. */
  const lay = (out: boolean): void => {
    isLaidOut = out
    if (!out) {
      for (const one of small.values()) one.clip.pause()
      return
    }
    // With moods the next drawing has the right ones play again.
    if (moods === null) neutral.play(1)
    if (held?.id === null) held.id = frameFor(held.draw)
  }
  /** Runs while two change places; undefined once every one is where it stays. */
  let swap: ReturnType<typeof setTimeout> | undefined
  const resize = (): void => {
    // In the picture's own proportions, because it is drawn from edge to edge; the box cuts off what is too much.
    let side = Math.max(holder.clientWidth, holder.clientHeight) * window.devicePixelRatio
    const phone = isRemotePage()
    if (!phone && side > 0 !== isLaidOut) lay(side > 0)
    if (!isLaidOut) return
    const { beside } = largeFace.view()
    // Every seat is laid out as large as the large one. Of three the small ones are drawn no larger than they are seen, and which
    // part of it that is says the sheet. It is not measured: a change of places can be late, and what moves has no size yet.
    if (beside.length > 1 && beside.includes(face.id)) {
      // One that has just been the large one goes on as that until it is in its corner, and one that stays has its size.
      if (swap !== undefined && sized > 0) return
      side *= Number(getComputedStyle(holder).getPropertyValue('--drawn')) || 1
    }
    const most = light || (phone && getFaceFull() === null) ? MAX_CANVAS_PX : HD_SIDE
    const width = Math.min(most, Math.max(1, Math.round(side)))
    // Setting its size empties the canvas, also when it is the same.
    if (sized === width) return
    sized = width
    canvas.width = width
    canvas.height = Math.max(1, Math.round(width * face.height / face.width))
    // The browser may show it before the next animation frame.
    if (drawn !== null) painter.draw(drawn.moment, moods?.share() ?? 0, drawn.live)
    stage.wake()
  }
  const size = new ResizeObserver(resize)
  /** Another one may be large now: that one is drawn as large as it will be from the first moment on. */
  const turnedLarge = (): void => {
    clearTimeout(swap)
    swap = setTimeout(() => {
      swap = undefined
      resize()
    }, SWAP_MS)
    resize()
  }
  /** It is in full screen, or not any more. The sheet has that a moment later, and the box may have the size that it had. */
  const refilled = (): void => {
    resize()
    setTimeout(() => { if (!signal.aborted) resize() })
  }
  const loaded = clip === null
    ? Promise.resolve()
    : loadMoods(face, clip, signal, kept, (mood, video) => {
      const one = moodClip(video)
      small.set(mood, { video, clip: one })
      addClip(mood, one)
    })

  /** Have the HD files take the place of the small ones, one after the other. */
  const loadSharp = async (left: AbortSignal): Promise<void> => {
    const take = async (mood: FaceMood): Promise<void> => {
      const from = small.get(mood)
      if (from === undefined || left.aborted) return
      const sharp = await openSharp(face, mood, from.video, signal, left).catch(() => null)
      if (sharp === null) return
      // The desktop may have been left at the very moment that it was there.
      if (large?.signal !== left) {
        sharp.release?.()
        return
      }
      addClip(mood, sharp)
      stage.wake()
    }
    if (clip === null || canNumber()) await take('neutral')
    if (lids !== null && face.hdLids !== undefined) {
      const eyes = await loadPicture(faceFile(face.id, 'lids', 'neutral', true), left).catch(() => null)
      if (!left.aborted && eyes !== null) painter.lids(eyes, face.hdLids, HD_SIDE)
      eyes?.close()
    }
    // A mood that is not there small has nothing to go back to.
    await loaded
    for (const mood of face.moods) await take(mood)
  }
  /** Go over to HD or back, as the view has it. */
  const turn = (): void => {
    const [first, ...others] = seatedIn(pageFace.view())
    // One that is about to go must not take HD away again from the one that stays.
    const on = !signal.aborted && faceEase.hd() && getFaceFull()?.way === 'desktop' && others.length === 0
      && first?.face.id === face.id
    if (on === (large !== null)) return
    large?.abort()
    large = on ? new AbortController() : null
    pageFace.sharpen(on)
    faceEase.inHd(on)
    if (large !== null) void loadSharp(large.signal)
    else {
      for (const [mood, one] of small) moods?.add(mood, one.clip)
      if (lids !== null && face.lids !== undefined) painter.lids(lids, face.lids, face.width)
    }
    resize()
    stage.wake()
  }
  // Its size is another one in full screen, whether it has HD or not.
  const unfollow = [
    ...face.hd ? [subscribeFaceFull(turn), pageFace.subscribe(turn), faceEase.subscribe(turn)] : [],
    subscribeFaceFull(refilled), largeFace.subscribe(turnedLarge),
  ]

  let asked = false
  /** Have the face moved live as soon as the server knows enough of it, which can be long after it is seen. */
  const enliven = (): void => {
    const now = seatedIn(pageFace.view()).find(one => one.face.id === face.id)
    if (asked || now?.face.life !== true || clip === null || !canNumber()) return
    // On a slow line nothing is fetched that would not be seen.
    if (light && (reduced.matches || !getFaceMoving())) return
    asked = true
    const load = light ? loadLightLife : loadLife
    load(face, length / 2, signal).then((known) => {
      if (known === null) return
      noteMouth(face.id, known.life.eyes?.hidden ?? null)
      noteMiddle(face.id, known.life.eyes, length / 2)
      // The painter is gone when the face is.
      if (!signal.aborted && painter.live(known.life, known.depth)) {
        if (!light) numbered()
        live = createLiveFace(known.life, () => Math.random(), light)
      }
      known.depth.close()
    }).catch(() => {
      // Without it the face stays as its clip has it.
    })
  }
  const unlisten = [pageFace.subscribe(enliven), subscribeFaceMoving(enliven)]
  enliven()

  /** A phone would go on decoding the clips of several while nobody sees the page. With the next drawing this one plays again. */
  const turned = (): void => { if (light && document.hidden && seatedIn(pageFace.view()).length > 1) clip?.pause() }
  document.addEventListener('visibilitychange', turned)
  turned()

  const lost = (): void => { onLost() }
  holder.append(canvas)
  size.observe(holder)
  /** Less movement is asked for, or not any more. */
  const stilled = (): void => {
    enliven()
    stage.wake()
  }
  reduced.addEventListener('change', stilled)
  canvas.addEventListener('webglcontextlost', lost)
  signal.addEventListener('abort', () => {
    // First: giving the graphics memory back below is reported as a loss, too.
    canvas.removeEventListener('webglcontextlost', lost)
    reduced.removeEventListener('change', stilled)
    document.removeEventListener('visibilitychange', turned)
    size.disconnect()
    clearTimeout(swap)
    for (const stop of [...unlisten, ...unfollow]) stop()
    turn()
    detach()
    stage.stop()
    painter.close()
    closePictures()
    canvas.remove()
  })
  // It may have the desktop already.
  if (face.hd) turn()
  tell(() => {
    // Nothing moves then, or nobody can see that.
    if (reduced.matches || holder.clientWidth === 0) return RESTING
    // Not everywhere is that told.
    if (canvas.getContext('webgl2')?.isContextLost() === true) return { is: 'lost' }
    return {
      is: 'moving',
      // Speech covers the clip, which can be long on its way to another place meanwhile, above all in HD.
      at: light ? lightAt : drawn?.moment.base ?? picture(),
      play: async () => {
        stage.wake()
        // The drawing has an HD clip play by itself, and the small one under it stands still on purpose.
        if (large === null) await small.get(moods?.wears() ?? 'neutral')?.video?.play()
      },
    }
  })
  await loaded
}

/** A face with nothing but what there is of it in Light mode: no moods, no closed eyes and no HD. */
const simple = (face: FaceInfo): FaceInfo => ({ ...face, moods: [], lids: undefined, hd: false, hdLids: undefined })

/** Everything about a face that the drawing of it depends on, to be compared; its small files only where they are what is drawn. */
const drawnBy = (face: FaceInfo, light: boolean): string => {
  // Apart from the others, because a face that has either of them only later has it in another place.
  const { life: _life, light: small, ...rest } = light ? simple(face) : face
  return JSON.stringify([{ ...rest, voice: '', effect: '', persona: '', named: null }, light ? small : ''])
}

/** How often a face whose HD has come is asked whether it says something. */
const SHARPER_MS = 500

/** What is there of one of several in Light mode before its picture, or without one: the first letter of its name, as in the settings. */
function FaceInitial({ face }: { face: FaceInfo }): ReactElement | null {
  const speaker = speakerOf(face)
  return speaker === undefined ? null : <span className={css.initial} aria-hidden="true" style={lookOf(speaker)}>{/^./u.exec(speaker.name)?.[0]}</span>
}

/**
 * The face itself.
 * @param props.face - which one.
 * @param props.light - whether it is the one for Light mode, which stays as it is for as long as this is there.
 * @param props.label - what a screen reader calls it.
 * @param props.isOneOfSeveral - whether another one is beside it.
 * @returns the picture, and over it the canvas once that can be drawn on. In Light mode a face without small files has neither.
 */
function FaceCanvas({ face: given, light, label, isOneOfSeveral }: {
  face: FaceInfo
  light: boolean
  label: string
  isOneOfSeveral: boolean
}): ReactElement {
  const holder = useRef<HTMLDivElement | null>(null)
  /** Another voice, effect, name or persona is no reason to load the face again, perhaps in the middle of a word; nor is what moves it. */
  const [face, setFace] = useState(given)
  const isOther = face !== given && drawnBy(face, light) !== drawnBy(given, light)
  /** Its HD has come, and nothing else is another. That can be in the middle of a talk, so it waits until the face says nothing. */
  const isSharper = isOther && given.hd && drawnBy({ ...given, hd: face.hd, hdLids: face.hdLids }, light) === drawnBy(face, light)
  if (isOther && !isSharper) setFace(given)
  useEffect(() => {
    if (!isSharper) return
    const acts = pageFace.of(given.id)
    const timer = setInterval(() => { if (!acts.busy() && acts.doing() !== 'speaking') setFace(given) }, SHARPER_MS)
    return () => { clearInterval(timer) }
  }, [isSharper, given])
  useEffect(() => {
    const own = holder.current
    if (own === null || (light && face.light === undefined)) return
    const kept: Kept = new Map()
    let going: () => Going = () => RESTING
    /** The drawing that is seen, which stays until the newest one has a picture to show, and that one. */
    let seen: AbortController | null = null
    let newest: AbortController | null = null
    const draw = (): void => {
      if (newest !== seen) newest?.abort()
      // On the desktop it gives HD back as it ends, which must not be after the new one has asked for that.
      if (getFaceFull()?.way === 'desktop') seen?.abort()
      const mine = new AbortController()
      newest = mine
      const tell: Tell = (how) => { if (newest === mine) going = how }
      tell(() => RESTING)
      drawFace(own, light ? simple(face) : face, light, mine.signal, {
        kept, tell,
        onSeen: () => {
          seen?.abort()
          seen = mine
        },
        onLost: () => {
          mine.abort()
          if (seen === mine) seen = null
          if (newest !== mine) return
          tell(() => ({ is: 'lost' }))
          // It is drawn anew at once, or as soon as somebody sees the page.
          faceWatch.look()
        },
      }).catch((error: unknown) => {
        // A picture that does not load leaves the plain one, or an empty box; the sound does not depend on it.
        if (mine.signal.aborted) return
        kept.clear()
        // What is not there does not come by asking again.
        if (!(error instanceof NoSuchFile)) tell(() => ({ is: 'failed' }))
      })
    }
    draw()
    const unwatch = faceWatch.add({ name: face.id, look: () => going(), anew: draw })
    return () => {
      unwatch()
      seen?.abort()
      newest?.abort()
    }
  }, [face, light])
  const still = useStill(face, light)
  return (
    <div ref={holder} className={css.holder} role="img" aria-label={label}>
      {light && isOneOfSeveral && <FaceInitial face={face} />}
      {still !== undefined && <img className={css.picture} src={still} alt="" draggable={false} />}
    </div>
  )
}

/** One of the faces that are drawn. */
export interface Seated {
  readonly face: FaceInfo
  readonly place: FacePlace
  readonly state: FaceView['state']
  readonly message: string
}

/**
 * The faces there are.
 * @param view - how the page's faces stand.
 * @returns them in the order of their places: one at least where there is a face, and three at most.
 */
export function seatedIn({ face, state, message, second, third }: FaceView): readonly Seated[] {
  if (face === null) return []
  const seated: Seated[] = [{ face, place: 1, state, message }]
  if (second !== null) seated.push({ face: second.face, place: 2, state: second.state, message: second.message })
  if (third !== null) seated.push({ face: third.face, place: 3, state: third.state, message: third.message })
  return seated
}

/** Where one of several is, and what it does in the talk. */
interface SeatState {
  readonly place: FacePlace
  /** Whether it is the large one or a small one; undefined in the box of the phone's page, where all are of one size. */
  readonly size: 'large' | 'small' | undefined
  /**
   * Which place beside the large one it has, from 1 on, or as the large one has just come from; undefined where that says nothing
   * because there is one for all, as in full screen for two.
   */
  readonly slot: number | undefined
  /** Whether that place is at the left in full screen, where any other one is at the right. */
  readonly left: boolean
  /** Whether it stays where it is while two others change places. */
  readonly still: boolean
  /** Whether it is the one who talks. */
  readonly talks: boolean
  /** Whether it is known to answer next, while that is being thought about. */
  readonly next: boolean
  /** Whether it is up in full screen while it is the small one, off the mouth of the other one. */
  readonly raised: boolean
}

/** The same for the sheet. */
const seatData = ({ place, size, slot, left, still, talks, next, raised }: SeatState): Record<string, unknown> => ({
  'data-seat': place, 'data-place': size, 'data-slot': slot, 'data-left': left || undefined, 'data-still': still || undefined,
  'data-talks': talks || undefined, 'data-next': next || undefined, 'data-raised': raised || undefined,
})

/**
 * One face with what drifts over it. With a single one the layout knows nothing of the seat.
 * @param props.face - the face.
 * @param props.light - as for {@link FaceCanvas}.
 * @param props.label - as for {@link FaceCanvas}.
 * @param props.state - where it is, while others are drawn as well; undefined for a single one.
 * @param props.seen - whether the box can be seen.
 * @param props.cut - what the sheet has to know of the strip that is seen of it; undefined where there is none.
 * @returns the seat.
 */
function FaceSeat({ face, light, label, state, seen, cut }: {
  face: FaceInfo
  light: boolean
  label: string
  state: SeatState | undefined
  seen: boolean
  cut: CSSProperties | undefined
}): ReactElement {
  return (
    <div className={css.seat} {...state === undefined ? {} : seatData(state)} style={cut}>
      <FaceCanvas key={light ? `${face.id} light` : face.id} face={face} light={light} label={label} isOneOfSeveral={state !== undefined} />
      {/* Without a key: from one face to the next, one effect goes over into the other. */}
      <FaceEffects face={face} seen={seen} />
    </div>
  )
}

/**
 * The line and the glow around the one who talks: one of several, and in the chat of the PC a single one as well. It lies over the
 * seat and not in it, so that it stays sharp whatever size the face is shown in.
 * @param props.face - whose.
 * @param props.state - where it is, and whether it talks.
 * @param props.seen - as for {@link FaceSeat}.
 * @returns the mark, which is not seen on one who neither talks nor is next.
 */
function FaceMark({ face, state, seen }: { face: FaceInfo; state: SeatState; seen: boolean }): ReactElement {
  const mark = useRef<HTMLDivElement | null>(null)
  const { talks } = state
  const speaker = speakerOf(face)
  // It lies over the whole box, and each change has all of that put together anew.
  const spares = useFaceEase() >= PLAIN
  useEffect(() => {
    const own = mark.current
    if (!talks || !seen || spares || own === null) return
    const acts = pageFace.of(face.id)
    // With every picture of the screen, and so past the component. The face itself may not be drawn at all.
    let frame = 0
    const step = (): void => {
      own.style.setProperty('--loud', (acts.loud() ?? 0).toFixed(2))
      frame = requestAnimationFrame(step)
    }
    step()
    return () => {
      cancelAnimationFrame(frame)
      own.style.removeProperty('--loud')
    }
  }, [face.id, talks, seen, spares])
  return <div ref={mark} className={css.mark} aria-hidden="true" {...seatData(state)} style={speaker === undefined ? undefined : lookOf(speaker)} />
}

/** What is wrong with a face, in the words there is room for on the small one. The rest is in the note. */
const TROUBLE: Partial<Record<FaceView['state'], { readonly words: string; readonly tone?: string }>> = {
  loading: { words: 'Loading…' },
  failed: { words: 'Does not move', tone: 'wrong' },
}

/**
 * A small one, as far as it is a button: its name, over the seat and with the same edges. It is one element for whoever has that
 * place, so that the keyboard stays on it when two change places.
 * @param props.one - whose.
 * @param props.at - where it is.
 * @returns the button that brings it to the large place.
 */
function SmallFace({ one: { face, state }, at }: { one: Seated; at: SeatState }): ReactElement {
  const speaker = speakerOf(face)
  const trouble = TROUBLE[state]
  const title = `Show ${speaker?.name ?? 'the other face'} large`
  return (
    <button
      type="button"
      className={css.small}
      data-seat={at.place}
      data-place="small"
      data-slot={at.slot}
      data-left={at.left || undefined}
      data-still={at.still || undefined}
      data-raised={at.raised || undefined}
      title={title}
      aria-label={title}
      style={speaker === undefined ? undefined : lookOf(speaker)}
      onClick={() => { largeFace.press(face.id) }}
    >
      <span className={css.called}>
        {speaker?.name}
        {trouble !== undefined && <small data-tone={trouble.tone}>{trouble.words}</small>}
      </span>
    </button>
  )
}

/** Who is large and who is where beside it, and whether two are changing places right now. */
interface Sizes extends LargeView {
  readonly swaps: boolean
}

/**
 * Follow which of several is the large one, and have two change places when that turns.
 * @param ids - those in the places, in their order.
 * @param seen - whether there is a large one to be seen: in full screen, and in the chat of the PC.
 * @returns how they are. None change places when one of them is new or gone.
 */
function useLarge(ids: readonly string[], seen: boolean): Sizes {
  const view = useSyncExternalStore(largeFace.subscribe, largeFace.view)
  const { changes } = view
  const all = ids.join(' ')
  useEffect(() => { largeFace.seats(ids.length < 2 ? null : ids) }, [all])
  // It hears of another one in a place only after this.
  const isThere = ids.length > 1 && view.large !== undefined && ids.includes(view.large)
  const large = isThere ? view.large : ids[0]
  const isSeen = seen && isThere
  /** The last change that is over, or that nobody has seen. */
  const [past, setPast] = useState(changes)
  useEffect(() => {
    if (past === changes) return
    if (!isSeen) {
      setPast(changes)
      return
    }
    // It begins anew when they turn back in the middle of it.
    const over = setTimeout(() => { setPast(changes) }, SWAP_MS)
    return () => { clearTimeout(over) }
  }, [past, changes, isSeen])
  return { ...view, large, beside: large === undefined ? [] : besideOf(view.beside, ids, large), swaps: isSeen && past !== changes }
}

/** What the elements of the seats are called. */
const SEAT_KEYS = ['one', 'other', 'third']

/**
 * Follow the avatars from place to place, so that each keeps its canvas and all that has been loaded for it when they change
 * places in the settings. One that is new takes over the element of the one who had its place.
 * @param ids - those in the places, in their order.
 * @returns the names of their elements, in the same order.
 */
function useSeatKeys(ids: readonly string[]): readonly (string | undefined)[] {
  const [was, setWas] = useState<{ readonly ids: readonly string[]; readonly keys: readonly (string | undefined)[] }>({ ids: [], keys: [] })
  if (was.ids.join() === ids.join()) return was.keys
  const taken = ids.map(id => was.keys[was.ids.indexOf(id)])
  const free = [...was.keys, ...SEAT_KEYS].filter(key => !taken.includes(key))
  const keys = taken.map((key, at) => {
    if (key !== undefined) return key
    const own = was.keys[at]
    const next = own !== undefined && free.includes(own) ? own : free[0]
    // One name is there once.
    free.splice(0, free.length, ...free.filter(one => one !== next))
    return next
  })
  setWas({ ids, keys })
  return keys
}

/** Whether there is nothing to show of a face, because Light mode is on and it has no small files. */
const lacksLight = (face: FaceInfo | null, light: boolean): boolean => light && face !== null && face.light === undefined

/**
 * What stands in place of a face that Light mode has no small files of.
 * @param props.seated - the faces.
 * @param props.light - whether Light mode is on.
 * @returns the note, or null when nothing is missing.
 */
function NoLightNote({ seated, light }: { seated: readonly Seated[]; light: boolean }): ReactElement | null {
  const those = seated.filter(({ face }) => lacksLight(face, light))
  if (those.length === 0) return null
  const isSome = those.length < seated.length
  const who = isSome ? namesOf(those) ?? (those.length > 1 ? 'Some faces' : 'One face') : those.length > 1 ? 'These faces' : 'This face'
  return (
    <div className={css.note} role="status" data-one={isSome ? '' : undefined}>
      {`${who} ${those.length > 1 ? 'have' : 'has'} no small version for Light mode yet.`}
    </div>
  )
}

/** Some faces by their names, in a sentence; undefined where not all have one. */
function namesOf(seated: readonly Seated[]): string | undefined {
  const names = seated.map(({ face }) => speakerOf(face)?.name).filter(name => name !== undefined)
  return names.length < seated.length ? undefined : namesInWords(names)
}

/**
 * What there is to say when not all of several faces are as the others are.
 * @param props.seated - the faces.
 * @param props.small - the ids of the small ones, which say by themselves that they load.
 * @param props.light - whether Light mode is on.
 * @returns the note, or null when there is nothing to say. A failure goes before a load, which is soon over.
 */
function OneFaceNote({ seated, small, light }: {
  seated: readonly Seated[]
  small: readonly string[]
  light: boolean
}): ReactElement | null {
  const loads = seated.filter(({ state }) => state === 'loading')
  const failed = seated.filter(({ state }) => state === 'failed')
  const those = failed.length > 0 ? failed : loads.filter(({ face }) => !small.includes(face.id))
  if (those.length === 0) return loads.length > 0 ? null : <NoLightNote seated={seated} light={light} />
  const names = namesOf(those)
  const isMany = those.length > 1
  const which = isMany ? names === undefined ? 'Some faces' : `The faces of ${names}` : names === undefined ? 'One face' : `${names}’s face`
  return failed.length === 0
    ? <div className={css.note} role="status" data-one=""><span><Busy />{which} {isMany ? 'are' : 'is'} loading…</span></div>
    : (
      <div className={css.note} role="status" data-one="" title={[...new Set(failed.map(({ message }) => message))].join(' ')}>
        {which} did not load.
        <button type="button" className="cc-action" onClick={() => { void pageFace.retry() }}>Try again</button>
      </div>
    )
}

/** What the setup has to bring, in words; '' for nothing. What is hidden is not missed, and what was said before the connection was lost may be over. */
const lackIn = ({ setup, shown, state }: FaceView): string => shown === false || state === 'unreachable' || state === 'elsewhere' ? '' : setup

/** The way to the setup, or to the avatars in it, where the server has one. */
function SetupButton({ className, isForAvatars = false }: { className: string | undefined; isForAvatars?: boolean }): ReactElement | null {
  const { isOffered } = useSetupView()
  if (!isOffered) return null
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        closeFaceFull()
        openSetup(isForAvatars)
      }}
    >
      {isForAvatars ? 'Choose an avatar' : 'Open the setup'}
    </button>
  )
}

/**
 * What the box has to say, if anything.
 * @param props.view - how the face stands. A hidden one has a box in full screen only.
 * @param props.small - as for {@link OneFaceNote}.
 * @param props.onSetUp - opens the settings.
 * @returns the note, or null while all is well.
 */
function FaceNote({ view, small, onSetUp }: { view: FaceView; small: readonly string[]; onSetUp: () => void }): ReactElement | null {
  const light = useLightMode()
  const isSeveral = useSpeakers() !== null
  const lack = lackIn(view)
  if (lack !== '') return <div className={css.note} role="status">{lack}<SetupButton className="cc-action" /></div>
  if (view.face === null) {
    return (
      <div className={css.note} role="status">
        There is no face yet. Add a computer-generated or drawn picture.
        <SetupButton className="cc-action" isForAvatars />
        <button type="button" className="cc-action" onClick={onSetUp}>Add a face</button>
      </div>
    )
  }
  if (view.shown === false) {
    return (
      <div className={css.note} role="status">
        {isSeveral ? 'The faces are hidden.' : 'The face is hidden.'}
        <button type="button" className="cc-action" onClick={() => { void pageFace.show(true) }}>{isSeveral ? 'Show faces' : 'Show face'}</button>
      </div>
    )
  }
  const seated = seatedIn(view)
  const isAlone = seated.length < 2
  if (seated.some(({ state }) => state !== view.state) && view.state !== 'unreachable' && view.state !== 'elsewhere') {
    return <OneFaceNote seated={seated} small={small} light={light} />
  }
  switch (view.state) {
    case 'loading':
    case 'asleep':
      // One that sleeps is only spoken of when it is wanted.
      if (view.holding) {
        return (
          <div className={css.note} role="status">
            <span><Busy />{isAlone ? 'The face is loading. The answer comes with it.' : 'The faces are loading. The answer comes with them.'}</span>
          </div>
        )
      }
      return view.state === 'asleep' ? null : <div className={css.note} role="status"><span><Busy />{isAlone ? 'The face is loading…' : 'The faces are loading…'}</span></div>
    case 'failed':
    case 'unreachable':
    case 'elsewhere':
      return (
        <div className={css.note} role="status">
          {view.message}
          <button type="button" className="cc-action" onClick={() => { void pageFace.retry() }}>
            {view.state === 'elsewhere' ? 'Show it here' : 'Try again'}
          </button>
        </div>
      )
    default:
      // The server says why nothing is drawn although all is well.
      if (view.live && view.message !== '') return <div className={css.note} role="status">{view.message}</div>
      return view.live ? <NoLightNote seated={seated} light={light} /> : null
  }
}

/**
 * The buttons over the small box. The way to full screen is the page's: from there another button goes on to the desktop.
 * @param props.desk - whether they are in the chat of the PC.
 * @param props.face - whether there is a face to see in full.
 * @param props.fullRef - receives the one that opens it, to give the keyboard back to.
 * @param props.hideRef - receives the one that hides it.
 * @param props.onHide - hides it.
 * @returns the buttons.
 */
function FaceButtons({ desk, face, fullRef, hideRef, onHide }: {
  desk: boolean
  face: boolean
  fullRef: RefObject<HTMLButtonElement | null>
  hideRef: RefObject<HTMLButtonElement | null>
  onHide: () => void
}): ReactElement {
  const isSeveral = useSpeakers() !== null
  const hide = <button type="button" ref={hideRef as RefObject<HTMLButtonElement>} onClick={onHide}>{isSeveral ? 'Hide faces' : 'Hide face'}</button>
  return (
    <span className={css.corner}>
      {!desk && hide}
      {face && (
        <button
          type="button"
          className={css.way}
          ref={fullRef as RefObject<HTMLButtonElement>}
          title={FULL_WAYS.page.title}
          onClick={() => { openFaceFull('face') }}
        >
          {desk ? 'Full screen' : FULL_WAYS.page.label}
        </button>
      )}
      {desk && hide}
    </span>
  )
}

/** Under this width of a small picture in the chat of the PC there is no room for the buttons over it. */
const TIGHT_PX = 128

/** A sentence longer than this many characters is set smaller, so that it leaves the mouth in view. */
const LONG_CAPTION = 90

/** What the place of the face is told by the column or the chat it stands in. */
interface VoiceFacePlaceProps {
  /** Opens the voice settings, for a face to be added. */
  onSetUp: () => void
  /** The settings' button, which has the keyboard again after a full screen that was opened there. */
  gear?: RefObject<HTMLButtonElement | null> | undefined
  /** The state of the talk, which stands over the face, and in the line that is left without one. */
  status?: ReactNode
  /** The sentence being spoken, to stand under the mouth; '' while there is none. */
  caption?: string
  /** The id of the avatar that says it, while several talk. */
  talking?: string | undefined
  /** The id of whichever of several answers next, while the voice thinks and that is known. */
  next?: string | undefined
  /** Whether it is out of view although the page is on show, as behind another view. */
  off?: boolean
  /** How large the faces are in the chat of the PC; absent in the column of the phone. */
  desk?: DeskRoom
}

/**
 * One of the blurred pictures behind several faces in full screen.
 * @param props.face - whose.
 * @param props.light - whether Light mode is on.
 * @param props.isOn - whether it is that of the large one, which is the one to be seen.
 * @returns the picture.
 */
function Backdrop({ face, light, isOn }: { face: FaceInfo; light: boolean; isOn: boolean }): ReactElement {
  return <img className={css.backdrop} data-on={isOn || undefined} src={useStill(face, light)} alt="" draggable={false} />
}

/** The names of those who talk, for as long as there is no picture to have them above it. */
function SpeakerNames({ first, talking }: { first: Speaker | undefined; talking: string | undefined }): ReactElement | null {
  const speakers = useSpeakers() ?? (first === undefined ? [] : [first])
  if (speakers.length === 0) return null
  const isQuiet = ({ id }: Speaker): boolean => speakers.length > 1 && id !== talking
  return (
    <span className={css.names} data-face-name="">
      {speakers.map(one => <span key={one.id} data-quiet={isQuiet(one) || undefined} style={lookOf(one)}>{one.name}</span>)}
    </span>
  )
}

/**
 * Whether the page's face is on show in the column, so that what is said is read there.
 * @param view - the face.
 * @returns whether it is.
 */
export function faceIsShown(view: FaceView): boolean {
  return view.live && view.shown === true
}

/**
 * How many faces there are to be seen in the chat of the PC. Without any that has the conversation alone, and a line over it.
 * @param view - the face.
 * @returns the count.
 */
export const countFaces = (view: FaceView): number => faceIsShown(view) ? seatedIn(view).length : 0

/** Have a place of the talk stand on the page, for as long as somebody has it there. */
function useStanding(place: FacePlace, isThere: boolean): void {
  useEffect(() => isThere ? pageFace.stand(place) : undefined, [place, isThere])
}

/**
 * The place of the face: the box with it, or the line that stands for it.
 * @param props - what the column of the phone gives it, or the chat of the PC.
 * @returns the box or the line.
 */
export function VoiceFacePlace({ onSetUp, gear, status, caption = '', talking, next, off = false, desk }: VoiceFacePlaceProps): ReactElement {
  const view = useFace()
  const avatars = useAvatars()
  const speakers = useSpeakers()
  /** Who talked last, and whether that is another one than before: whose name is in full screen while the faces are hidden. */
  const [turn, setTurn] = useState({ id: talking, fresh: false })
  if (talking !== undefined && talking !== turn.id) setTurn({ id: talking, fresh: (turn.id ?? speakers?.[0].id) !== talking })
  const light = useLightMode()
  /** Whether the user speaks, which the face shows that it listens to. */
  const hears = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.state === 'hearing')
  /** Whether an avatar speaks. With a single one the session does not say which. */
  const speaks = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.state === 'speaking')
  const { face } = view
  const place = view.live && (view.shown === true || face !== null)
  const wanted = useSyncExternalStore(subscribeFaceFull, getFaceFull)
  const full = place && wanted !== null
  const box = useRef<HTMLDivElement | null>(null)
  /** The one on the box that opens the view. */
  const fullButton = useRef<HTMLButtonElement | null>(null)
  /** Hide face, and Show face, which is there in its stead without the box. */
  const hideButton = useRef<HTMLButtonElement | null>(null)
  const showButton = useRef<HTMLButtonElement | null>(null)
  /** The settings' button in full screen. */
  const fullGear = useRef<HTMLButtonElement | null>(null)
  /** One of these two was pressed, and goes with the press: the other one has the keyboard after it. */
  const swapped = useRef(false)
  /** What the view was opened with, for as long as it is open. */
  const opened = useRef<typeof wanted>(null)
  /** The box stays in the page while that is not on show. */
  const seen = usePanel() === 'voice' && place && !off
  const picture = view.shown === true ? face : null
  const seated = picture === null ? [] : seatedIn(view)
  const ids = seated.map(one => one.face.id)
  const keys = useSeatKeys(ids)
  const isSeveral = seated.length > 1
  const isThree = seated.length > 2
  const isDesk = desk !== undefined && !full
  /** Whether one of them is large. */
  const sized = full || desk !== undefined
  const { large, beside, from, swaps } = useLarge(ids, full || (desk !== undefined && seen))
  const mouthsAtRight = useSyncExternalStore(subscribeMouthsAtRight, getMouthsAtRight)
  const middles = useSyncExternalStore(subscribeMiddles, getMiddles)
  const still = useStill(picture, light)

  const has = (place: FacePlace): boolean => seated.some(one => one.place === place)
  useStanding(1, seen)
  useStanding(2, seen && has(2))
  useStanding(3, seen && has(3))
  useEffect(() => {
    pageFace.hear(hears)
    return () => { pageFace.hear(false) }
  }, [hears])
  // With the session, or the last face, there is nothing left to show in it.
  useEffect(() => { if (!place) closeFaceFull() }, [place])
  useEffect(() => closeFaceFull, [])
  useFaceDesktop(box, full && wanted.way === 'desktop')
  useFaceFullKeys(box, full)
  // After the keys: until they have let go of the page, no button in it takes the focus.
  useEffect(() => {
    if (full) {
      opened.current = wanted
      return
    }
    const before = opened.current
    opened.current = null
    if (before === null) return
    const onBox = fullButton.current ?? showButton.current
    if (before.from === 'face') onBox?.focus()
    // Opened there, or the button on the box is not on show now.
    if (before.from !== 'face' || onBox === null || document.activeElement !== onBox) gear?.current?.focus()
  }, [full, wanted, gear])

  const boxed = full || (view.shown === true && (desk === undefined || face !== null))
  useEffect(() => {
    if (!swapped.current) return
    swapped.current = false
    const button = boxed ? hideButton.current : showButton.current
    button?.focus()
  }, [boxed])
  const show = (on: boolean): void => {
    swapped.current = true
    void pageFace.show(on)
  }

  if (!place || !boxed) {
    const lack = lackIn(view)
    return (
      <div className={css.line} data-face="line" data-desk={desk === undefined ? undefined : ''}>
        {desk !== undefined && place && <SpeakerNames first={speakerOf(face)} talking={talking} />}
        {status}
        {place && (face === null && desk !== undefined
          ? (
            <>
              <span className={css.none} role={lack === '' ? undefined : 'status'}>{lack === '' ? 'There is no face yet.' : lack}</span>
              {lack === '' ? <button type="button" className={css.show} onClick={onSetUp}>Add a face</button> : <SetupButton className={css.show} />}
            </>
          )
          : <button type="button" ref={showButton} className={css.show} onClick={() => { show(true) }}>{speakers === null ? 'Show face' : 'Show faces'}</button>)}
      </div>
    )
  }
  /** Whether the places beside the large one are more than one, or not where they are elsewhere. */
  const isSlotted = isSeveral && sized && (isDesk || isThree)
  const stateOf = ({ face: { id }, place: at }: Seated): SeatState => {
    const isLarge = id === large
    const slot = isLarge ? from : beside.indexOf(id)
    const left = full && isAtLeft(slot, beside.length)
    return {
      place: at, size: !sized ? undefined : isLarge ? 'large' : 'small',
      slot: isSlotted ? slot + 1 : undefined, left, still: isSlotted && swaps && !isLarge && slot !== from,
      talks: isSeveral ? id === talking : speaks, next: talking === undefined && id === next,
      // Off the mouth of whoever is large while this one is small.
      raised: full && slot >= 0 && !left && mouthsAtRight.has((isLarge ? beside[from] : large) ?? ''),
    }
  }
  /** The small ones, in the order of their places beside the large one. */
  const small = !sized ? [] : beside.flatMap(id => seated.filter(one => one.face.id === id))
  const largeOne = seated.find(one => one.face.id === large)
  /** Of two on the PC the small one is a strip. */
  const isStrip = isDesk && seated.length === 2
  const cutOf = ({ id }: FaceInfo): CSSProperties | undefined => {
    const middle = middleOf(id, middles, mouthsAtRight)
    if (isStrip) return { '--from': `${stripFrom(middle, desk)}px` } as CSSProperties
    // On the phone's page every one of three is a strip, of a width that only the sheet knows.
    return isThree && !sized ? { '--middle': middle } as CSSProperties : undefined
  }
  const labelOf = (one: FaceInfo): string => {
    const name = !isSeveral ? undefined : speakerOf(one)?.name
    return name === undefined ? 'The assistant’s face' : `${name}, ${one.id === talking ? 'talking' : 'listening'}`
  }
  const speaker = speakerOf(face)
  const note = (
    <FaceNote
      view={view}
      small={small.map(one => one.face.id)}
      onSetUp={() => {
        closeFaceFull()
        onSetUp()
      }}
    />
  )
  return (
    <div
      className={css.place}
      data-face="box"
      data-desk={desk?.size}
      data-tight={(desk !== undefined && (!isSeveral || desk.small < TIGHT_PX)) || undefined}
      style={desk === undefined
        ? undefined
        : {
          '--large': `${desk.large}px`, '--small': `${desk.small}px`, '--gap': `${desk.gap}px`, '--width': `${desk.width}px`,
          '--shrunk': desk.small / desk.large,
        } as CSSProperties}
    >
      <div
        ref={box}
        className={css.box}
        data-state={view.state}
        data-full={full ? wanted.way : undefined}
        data-desk={isDesk || undefined}
        {...full ? { 'role': 'dialog', 'aria-modal': true, 'aria-label': 'Talking face, full screen', 'tabIndex': -1 } : {}}
      >
        {full ? <FaceFullTop named={speaker !== undefined} /> : <div className={css.status}>{status}</div>}
        {/* The canvas is in it, so it is in the same place in the tree in full screen and out of it. */}
        <div
          className={css.sight}
          data-several={isSeveral || undefined}
          data-three={isThree || undefined}
          data-strip={isStrip || undefined}
          data-swap={swaps || undefined}
          style={picture === null ? undefined : { '--ratio': picture.width / picture.height } as CSSProperties}
        >
          {seated.map((one, at) => (
            // The key goes with the avatar from place to place, and stays when another one takes its place.
            <Fragment key={keys[at]}>
              <FaceSeat
                face={one.face}
                light={light}
                label={labelOf(one.face)}
                state={isSeveral ? stateOf(one) : undefined}
                seen={seen}
                cut={cutOf(one.face)}
              />
              {(isSeveral || isDesk) && <FaceMark face={one.face} state={stateOf(one)} seen={seen} />}
            </Fragment>
          ))}
          {small.map((one, at) => <SmallFace key={at} one={one} at={stateOf(one)} />)}
          {sized && (isSeveral
            ? <FaceName speaker={speakerOf(largeOne?.face ?? null)} className={css.title} turns={{ fresh: swaps }} />
            : speakers === null || picture !== null
              ? <FaceName speaker={speaker} className={css.title} />
              : <FaceName speaker={speakers.find(one => one.id === turn.id) ?? speakers[0]} className={css.title} turns={turn} />)}
          {sized && note}
          {full && <FaceFullAside />}
          {full && <FaceFullSettings gear={fullGear} />}
        </div>
        {full
          ? (
            <>
              {isSeveral
                ? (
                  <div className={css.backdrops}>
                    {seated.map(one => <Backdrop key={one.face.id} face={one.face} light={light} isOn={one.face.id === large} />)}
                  </div>
                )
                : still !== undefined && <img className={css.backdrop} src={still} alt="" draggable={false} />}
              <FaceFullFoot gear={fullGear} />
            </>
          )
          : (
            <>
              <FaceButtons
                desk={isDesk}
                face={picture !== null}
                fullRef={fullButton}
                hideRef={hideButton}
                onHide={() => { show(false) }}
              />
              <div className={css.under}>
                {!sized && note}
                {caption !== '' && (
                  <p className={css.caption} data-long={caption.length > LONG_CAPTION || undefined}>
                    {talking !== undefined && <SaidBy speaker={speakerWith(talking, avatars)} onPicture={!isDesk} />}
                    {caption}
                  </p>
                )}
              </div>
            </>
          )}
      </div>
    </div>
  )
}
