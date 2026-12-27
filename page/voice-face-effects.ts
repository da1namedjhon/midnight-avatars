/**
 * What drifts over the talking face: embers, rain, snow or gold dust.
 *
 * Each is three layers, far to near, that differ in size, speed, sharpness and strength.
 * A slow wind goes through all of them, and whatever leaves the picture comes back
 * somewhere else and looking different, so nothing is seen to repeat. The place of the
 * face stays clear: nothing near is drawn there, and of what is far only a few, faintly.
 *
 * Places are parts of the box the face is seen in, and lengths are units that grow
 * slower than the box: a larger one has larger flakes and more of them. The
 * model ({@link createDrift}) is arithmetic and knows no DOM. The drawing is a plain 2D
 * canvas of its own ({@link startFaceDrift}), beside the painter of the face and slower than it,
 * whose lips must not wait. Its clock and its frames arrive as arguments.
 */

import type { FaceEffect, FaceInfo } from './voice-face-host.ts'
import { LONGEST_STEP_MS } from './voice-face-stage.ts'

type Range = readonly [least: number, most: number]

/** A picture drawn once, of which every particle of a layer is a copy. */
interface Sprite {
  readonly wide: number
  readonly high: number
  readonly paint: (context: CanvasRenderingContext2D) => void
}

/** One depth of an effect. Speeds are in units a second. */
interface DriftLayer {
  readonly sprite: Sprite
  /** How many there are on 100 by 100 units, and at the most. */
  readonly per: number
  readonly most: number
  /** The height of the sprite, in units, with all of its glow. */
  readonly size: Range
  /** Downwards; below 0 it rises. */
  readonly speed: Range
  readonly alpha: Range
  /** How fast it goes from side to side by itself, and how fast with the strongest wind. */
  readonly sway: number
  readonly wind: number
  /** How much is left of the few that are not kept from the face. */
  readonly over: number
}

interface DriftLook {
  /** How far it goes sideways for each unit down, in still air, and what the wind adds. Its sprites lie the same way. */
  readonly slant: number
  readonly lean: number
  /** How brightly one shines at a moment, 0 to 1. */
  readonly shine: (mote: DriftMote, seconds: number) => number
  /** Far to near. */
  readonly layers: readonly [DriftLayer, DriftLayer, DriftLayer]
}

/** One particle. */
export interface DriftMote {
  /** Where its middle is, in parts of the box. */
  x: number
  y: number
  size: number
  speed: number
  alpha: number
  /** Its own time: where in it it began, and how fast it goes, in radians a second. */
  phase: number
  pace: number
  /** The height an ember has gone out at. */
  end: number
  /** Whether it may be seen over the face, faintly. */
  readonly through: boolean
}

/** The ellipse that is kept clear, in parts of the box. */
export interface DriftClear {
  x: number
  y: number
  rx: number
  ry: number
}

/** A soft round spot; the stops go from its middle to its edge. */
function spot(side: number, stops: readonly (readonly [at: number, color: string])[]): Sprite {
  return {
    wide: side,
    high: side,
    paint(context): void {
      const half = side / 2
      const fill = context.createRadialGradient(half, half, 0, half, half, half)
      for (const [at, color] of stops) fill.addColorStop(at, color)
      context.fillStyle = fill
      context.fillRect(0, 0, side, side)
    },
  }
}

/** A falling drop, drawn out by its speed: brightest near its lower end, and soft at its sides. */
function streak(wide: number, high: number, color: string): Sprite {
  return {
    wide,
    high,
    paint(context): void {
      const along = context.createLinearGradient(0, 0, 0, high)
      along.addColorStop(0, `rgb(${color} / 0)`)
      along.addColorStop(0.75, `rgb(${color} / 1)`)
      along.addColorStop(1, `rgb(${color} / 0)`)
      context.fillStyle = along
      context.fillRect(0, 0, wide, high)
      const across = context.createLinearGradient(0, 0, wide, 0)
      across.addColorStop(0, 'rgb(0 0 0 / 0)')
      across.addColorStop(0.5, 'rgb(0 0 0 / 1)')
      across.addColorStop(1, 'rgb(0 0 0 / 0)')
      context.globalCompositeOperation = 'destination-in'
      context.fillStyle = across
      context.fillRect(0, 0, wide, high)
    },
  }
}

/** A grain that catches the light: a spot with four thin rays. */
function glint(side: number): Sprite {
  const middle = spot(side, [
    [0, 'rgb(255 250 226 / 1)'], [0.1, 'rgb(255 214 112 / 0.95)'], [0.26, 'rgb(255 184 62 / 0.34)'], [0.65, 'rgb(244 160 40 / 0)'],
  ])
  return {
    ...middle,
    paint(context): void {
      middle.paint(context)
      const half = side / 2
      for (const [x, y] of [[1, 0.05], [0.05, 1]] as const) {
        context.setTransform(x, 0, 0, y, half, half)
        const ray = context.createRadialGradient(0, 0, 0, 0, 0, half)
        ray.addColorStop(0, 'rgb(255 238 184 / 0.95)')
        ray.addColorStop(1, 'rgb(255 200 90 / 0)')
        context.fillStyle = ray
        context.fillRect(-half, -half, side, side)
      }
    },
  }
}

/** Over which part of its way an ember goes out. */
const EMBER_FADE = 0.28
const steady = (): number => 1

const LOOKS: Readonly<Record<FaceEffect, DriftLook>> = {
  embers: {
    slant: 0,
    lean: 0,
    shine: ({ y, end, phase, pace }, seconds) => {
      const flicker = 0.74 + 0.16 * Math.sin(seconds * pace * 7 + phase * 3) + 0.1 * Math.sin(seconds * pace * 17 + phase)
      return flicker * Math.min(1, Math.max(0, (y - end) / EMBER_FADE))
    },
    layers: [
      {
        sprite: spot(24, [[0, 'rgb(255 214 140 / 1)'], [0.2, 'rgb(255 138 44 / 0.95)'], [0.45, 'rgb(236 72 14 / 0.3)'], [1, 'rgb(200 40 0 / 0)']]),
        per: 4.2, most: 150, size: [5, 9.5], speed: [-34, -16], alpha: [0.6, 1], sway: 7, wind: 12, over: 0.2,
      },
      {
        sprite: spot(40, [[0, 'rgb(255 246 214 / 1)'], [0.14, 'rgb(255 198 96 / 1)'], [0.27, 'rgb(255 118 30 / 0.6)'], [0.5, 'rgb(232 64 10 / 0.2)'], [1, 'rgb(200 40 0 / 0)']]),
        per: 1.9, most: 70, size: [13, 25], speed: [-62, -32], alpha: [0.8, 1], sway: 13, wind: 22, over: 0,
      },
      {
        sprite: spot(64, [[0, 'rgb(255 176 84 / 0.85)'], [0.35, 'rgb(255 122 36 / 0.6)'], [0.6, 'rgb(236 76 16 / 0.22)'], [1, 'rgb(210 50 0 / 0)']]),
        per: 0.42, most: 16, size: [30, 54], speed: [-104, -66], alpha: [0.4, 0.7], sway: 20, wind: 36, over: 0,
      },
    ],
  },
  rain: {
    slant: -0.14,
    lean: 0.05,
    shine: steady,
    layers: [
      {
        sprite: streak(4, 64, '204 220 238'),
        per: 6.5, most: 190, size: [18, 32], speed: [330, 430], alpha: [0.34, 0.58], sway: 0, wind: 0, over: 0.22,
      },
      {
        sprite: streak(5, 96, '220 232 244'),
        per: 2.8, most: 84, size: [42, 68], speed: [560, 700], alpha: [0.5, 0.78], sway: 0, wind: 0, over: 0,
      },
      {
        sprite: streak(7, 128, '222 234 246'),
        per: 0.55, most: 17, size: [90, 140], speed: [900, 1_080], alpha: [0.3, 0.48], sway: 0, wind: 0, over: 0,
      },
    ],
  },
  snow: {
    slant: 0,
    lean: 0,
    shine: steady,
    layers: [
      {
        sprite: spot(16, [[0, 'rgb(255 255 255 / 1)'], [0.45, 'rgb(246 250 255 / 0.85)'], [1, 'rgb(230 240 255 / 0)']]),
        per: 4.4, most: 160, size: [2.6, 4.4], speed: [12, 22], alpha: [0.45, 0.8], sway: 4, wind: 9, over: 0.25,
      },
      {
        sprite: spot(32, [[0, 'rgb(255 255 255 / 1)'], [0.35, 'rgb(250 252 255 / 0.9)'], [1, 'rgb(232 242 255 / 0)']]),
        per: 1.7, most: 64, size: [6.5, 11.5], speed: [26, 42], alpha: [0.6, 0.9], sway: 9, wind: 18, over: 0,
      },
      {
        sprite: spot(64, [[0, 'rgb(255 255 255 / 0.8)'], [0.45, 'rgb(248 251 255 / 0.6)'], [1, 'rgb(236 244 255 / 0)']]),
        per: 0.45, most: 18, size: [20, 36], speed: [54, 78], alpha: [0.4, 0.66], sway: 16, wind: 32, over: 0,
      },
    ],
  },
  gold: {
    slant: 0,
    lean: 0,
    // Dim for most of the time, and bright for a moment.
    shine: ({ phase, pace }, seconds) => 0.34 + 0.66 * Math.max(0, Math.sin(seconds * pace * 1.6 + phase)) ** 5,
    layers: [
      {
        sprite: spot(16, [[0, 'rgb(255 232 166 / 1)'], [0.35, 'rgb(255 190 74 / 0.95)'], [1, 'rgb(236 160 40 / 0)']]),
        per: 7, most: 250, size: [2.4, 4.4], speed: [-5, 3], alpha: [0.6, 1], sway: 4, wind: 5, over: 0.25,
      },
      {
        sprite: glint(48),
        per: 2, most: 74, size: [11, 22], speed: [-8, 4], alpha: [0.7, 1], sway: 6, wind: 9, over: 0,
      },
      {
        sprite: spot(64, [[0, 'rgb(255 178 64 / 0.5)'], [0.55, 'rgb(255 170 54 / 0.4)'], [0.78, 'rgb(250 166 46 / 0.14)'], [1, 'rgb(240 150 30 / 0)']]),
        per: 0.36, most: 14, size: [18, 38], speed: [-12, 6], alpha: [0.4, 0.75], sway: 9, wind: 15, over: 0,
      },
    ],
  },
}

/** The side of a box in which a unit is a pixel, and how much slower than the box the unit grows. */
const UNIT_SIDE = 420
const UNIT_GROWS = 0.75
/** How much there is of an effect that stands still, where less movement was asked for. */
const STILL_SHARE = 0.45
/** Of how many particles one may be seen over the face. */
const THROUGH = 4

/**
 * The length of one unit.
 * @param width - of the box.
 * @param height - of the box, in the same measure.
 * @returns it, in that measure.
 */
export function driftUnit(width: number, height: number): number {
  return (Math.sqrt(width * height) / UNIT_SIDE) ** UNIT_GROWS
}

/** Where the face is on a picture nobody measured: a clip, which is cut to head and shoulders. In parts of it. */
const PORTRAIT: Readonly<DriftClear> = { x: 0.5, y: 0.53, rx: 0.27, ry: 0.36 }

/**
 * Where the face is in the box, with some room around it.
 * @param face - the face, whose picture covers the box as VoiceFace.module.css has it.
 * @param width - of the box.
 * @param height - of the box.
 * @returns the ellipse.
 */
export function clearOf(face: Pick<FaceInfo, 'width' | 'height' | 'head'>, width: number, height: number): DriftClear {
  const { head } = face
  // From ear to ear and brow to chin; the forehead is above that.
  const at = head === undefined
    ? { x: PORTRAIT.x * face.width, y: PORTRAIT.y * face.height, rx: PORTRAIT.rx * face.width, ry: PORTRAIT.ry * face.height }
    : { x: head.x + head.width / 2, y: head.y + head.height * 0.44, rx: head.width * 0.64, ry: head.height * 0.8 }
  const scale = Math.max(width / face.width, height / face.height)
  // `object-position` of the picture. In full screen nothing is cut off, and it makes no difference.
  const [left, top] = [(width - face.width * scale) * 0.5, (height - face.height * scale) * 0.9]
  return { x: (left + at.x * scale) / width, y: (top + at.y * scale) / height, rx: at.rx * scale / width, ry: at.ry * scale / height }
}

/** How far around the ellipse everything is back in full, in parts of its size. */
const CLEAR_EDGE = 0.45

/**
 * How much shows at one place.
 * @param clear - the ellipse that is kept clear.
 * @param x - the place, in parts of the box.
 * @param y - the same, downwards.
 * @returns 0 within the ellipse, 1 well outside, and between them softly more.
 */
export function shareAt(clear: Readonly<DriftClear>, x: number, y: number): number {
  const away = Math.hypot((x - clear.x) / clear.rx, (y - clear.y) / clear.ry)
  const part = Math.min(1, Math.max(0, (away - 1) / CLEAR_EDGE))
  return part * part * (3 - 2 * part)
}

/** The wind at a moment, -1 to 1: three slow waves that do not come together again in any time worth waiting for. */
function windAt(seconds: number): number {
  return 0.5 * Math.sin(seconds * 0.57) + 0.3 * Math.sin(seconds * 0.353 + 2) + 0.2 * Math.sin(seconds * 0.871 + 4)
}

/** Draws one particle of a layer: where its middle is and how high it is, in pixels of the box, and how much shows of it. */
export type DriftPut = (layer: number, x: number, y: number, high: number, alpha: number) => void

/** The particles of one effect. */
export interface Drift {
  readonly effect: FaceEffect
  /** The layers far to near, each with as many as there can be; the first `count` of them are there. */
  readonly layers: readonly { readonly motes: readonly DriftMote[]; count: number }[]
  /**
   * Take the size of the box, which decides how many there are.
   * @param width - in pixels.
   * @param height - in pixels.
   */
  size(width: number, height: number): void
  /**
   * Go on.
   * @param seconds - by how much; no more than {@link LONGEST_STEP_MS} counts.
   */
  step(seconds: number): void
  /** How far everything leans at the moment: sideways, for each pixel down. */
  slant(): number
  /**
   * Go through everything there is to see, far to near.
   * @param clear - the place of the face.
   * @param level - how much shows of the whole, 0 to 1.
   * @param still - whether it stands still, and is sparse then.
   * @param put - draws one.
   */
  each(clear: Readonly<DriftClear>, level: number, still: boolean, put: DriftPut): void
}

/**
 * Set up an effect. All particles there can be are made here, and none later.
 * @param effect - which one.
 * @param random - numbers from 0 to 1.
 * @returns the particles, everywhere on the box already.
 */
export function createDrift(effect: FaceEffect, random: () => number): Drift {
  const look = LOOKS[effect]
  const between = ([least, most]: Range): number => least + (most - least) * random()
  let width = 1
  let height = 1
  let unit = 1
  // Two pages, or two faces, do not begin with the same wind.
  let time = random() * 1_000

  /** Give one that comes into the box another look and another place along the edge. */
  const renew = (mote: DriftMote, of: DriftLayer): void => {
    mote.x = random()
    mote.size = between(of.size)
    mote.speed = between(of.speed)
    mote.alpha = between(of.alpha)
    mote.phase = random() * 2 * Math.PI
    mote.pace = 0.5 + 0.9 * random()
    mote.end = random() * 0.7 - 0.2
  }
  const slantNow = (): number => look.slant + look.lean * windAt(time)
  const layers = look.layers.map((of) => {
    const motes = Array.from({ length: of.most }, (_, n): DriftMote => {
      const mote = { x: 0, y: 0, size: 0, speed: 0, alpha: 0, phase: 0, pace: 0, end: 0, through: n % THROUGH === 0 }
      renew(mote, of)
      // An ember is on its way already, and has not gone out yet: all of those would begin anew together.
      const top = effect === 'embers' ? Math.max(0, mote.end) : 0
      mote.y = top + (1 - top) * random()
      return mote
    })
    return { of, motes, count: 0 }
  })

  return {
    effect,
    layers,
    size(wide: number, high: number): void {
      width = wide
      height = high
      unit = driftUnit(wide, high)
      const area = wide * high / (unit * unit) / 10_000
      for (const layer of layers) layer.count = Math.min(layer.of.most, Math.round(layer.of.per * area))
    },
    step(seconds: number): void {
      const by = Math.min(Math.max(0, seconds), LONGEST_STEP_MS / 1_000)
      time += by
      const wind = windAt(time)
      const slant = slantNow()
      const across = by * unit / width
      const down = by * unit / height
      for (const { of, motes, count } of layers) {
        for (let n = 0; n < count; n += 1) {
          const mote = motes[n] as DriftMote
          mote.x += (slant * mote.speed + of.wind * wind + of.sway * Math.sin(time * mote.pace + mote.phase)) * across
          mote.y += mote.speed * down
          // It is out of sight before it goes over to another place.
          const beside = mote.size * unit / width
          const above = mote.size * unit / height
          if (mote.x < -beside) mote.x = 1 + beside
          else if (mote.x > 1 + beside) mote.x = -beside
          const top = effect === 'embers' ? Math.max(mote.end, -above) : -above
          if (mote.speed > 0 ? mote.y <= 1 + above : mote.y >= top) continue
          renew(mote, of)
          mote.y = mote.speed > 0 ? -mote.size * unit / height : 1 + mote.size * unit / height
        }
      }
    },
    slant: slantNow,
    each(clear: Readonly<DriftClear>, level: number, still: boolean, put: DriftPut): void {
      const slant = slantNow()
      for (let depth = 0; depth < layers.length; depth += 1) {
        const { of, motes, count } = layers[depth] as typeof layers[number]
        const shown = still ? Math.ceil(count * STILL_SHARE) : count
        for (let n = 0; n < shown; n += 1) {
          const mote = motes[n] as DriftMote
          const { x, y } = mote
          const high = mote.size * unit
          let free = shareAt(clear, x, y)
          if (slant !== 0) {
            // It is long enough to reach over the face with one end.
            const aside = slant * high / 2 / width
            const half = high / 2 / height
            free = Math.min(free, shareAt(clear, x - aside, y - half), shareAt(clear, x + aside, y + half))
          }
          const alpha = level * mote.alpha * look.shine(mote, time) * (mote.through ? of.over + (1 - of.over) * free : free)
          // Less than this is not seen.
          if (alpha > 0.008) put(depth, x * width, y * height, high, alpha)
        }
      }
    },
  }
}

/** The time between two pictures: thirty a second at the most. A little less than that, as the screen's own clock is not exact. */
export const DRIFT_DRAW_MS = 33
/** How long an effect takes to come and to go, and the clear place to move to another face. */
export const DRIFT_FADE_MS = 700
/** The largest canvas and the finest it is drawn. Everything on it is soft, so more would not be seen. */
const MAX_CANVAS_PX = 1_024
const MAX_RATIO = 1.5

export interface FaceDriftDeps {
  /** Not used for anything else. */
  readonly canvas: HTMLCanvasElement
  /** Whether the user asked for less movement. */
  still(): boolean
  /** The last of an effect that is not wanted any more has gone. */
  onGone(): void
  now(): number
  random(): number
  requestFrame(handler: () => void): number
  cancelFrame(id: number): void
}

export interface FaceDrift {
  /**
   * Show an effect over a face. Another one goes first.
   * @param effect - which one; '' for none.
   * @param face - the face, whose place stays clear.
   */
  show(effect: FaceEffect | '', face: Pick<FaceInfo, 'width' | 'height' | 'head'>): void
  /**
   * Take the size the canvas is seen in.
   * @param width - in CSS pixels; 0 while it is not seen.
   * @param height - in CSS pixels.
   * @param ratio - the screen's pixels for each of them.
   */
  size(width: number, height: number, ratio: number): void
  /** Go on, or stand still for as long as nobody can see it. */
  run(on: boolean): void
  /** Draw anew: whether it moves has changed, or the browser had thrown the canvas away. */
  readonly renew: () => void
  /** Stop for good. */
  stop(): void
}

/** The sprites of an effect, far to near; null for one the browser gives no canvas for. */
function paintSprites(effect: FaceEffect): readonly (HTMLCanvasElement | null)[] {
  return LOOKS[effect].layers.map(({ sprite }) => {
    const canvas = document.createElement('canvas')
    canvas.width = sprite.wide
    canvas.height = sprite.high
    const context = canvas.getContext('2d')
    if (context === null) return null
    sprite.paint(context)
    return canvas
  })
}

/**
 * Have effects drawn on a canvas. Nothing runs until {@link FaceDrift.run}, and nothing while there is no effect.
 * @param deps - the canvas and the clocks.
 * @returns what steers it, or null when the browser has no 2D canvas to give.
 */
export function startFaceDrift(deps: FaceDriftDeps): FaceDrift | null {
  const { canvas } = deps
  const context = canvas.getContext('2d')
  if (context === null) return null
  let drift: Drift | null = null
  let sprites: readonly (HTMLCanvasElement | null)[] = []
  let wanted: FaceEffect | '' = ''
  let face: Pick<FaceInfo, 'width' | 'height' | 'head'> | null = null
  /** The place that is kept clear, and the one it is on the way to. */
  const clear: DriftClear = { ...PORTRAIT }
  let aim: Readonly<DriftClear> = PORTRAIT
  /** How much shows of the effect. */
  let level = 0
  /** The size it is seen in, and the pixels of the canvas for each one of that. */
  let width = 0
  let height = 0
  let scale = 1
  let slant = 0
  let running = false
  let frame: number | undefined
  let last = 0

  const put: DriftPut = (layer, x, y, high, alpha) => {
    const sprite = sprites[layer]
    if (sprite === null || sprite === undefined) return
    const wide = high * sprite.width / sprite.height
    context.globalAlpha = alpha
    // The canvas leans as the rain does, so what is on it has to begin that much beside its place.
    context.drawImage(sprite, x - slant * y - wide / 2, y - high / 2, wide, high)
  }
  const draw = (): void => {
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, canvas.width, canvas.height)
    if (drift === null || level === 0) return
    slant = drift.slant()
    context.setTransform(scale, 0, slant * scale, scale, 0, 0)
    drift.each(clear, level, deps.still(), put)
  }
  /** Have the effect that is wanted in the place of the one there was. */
  const change = (): void => {
    drift = wanted === '' ? null : createDrift(wanted, () => deps.random())
    sprites = wanted === '' ? [] : paintSprites(wanted)
    drift?.size(width, height)
  }
  /** Come, go, and move the clear place, for as long as that takes. */
  const fade = (ms: number): void => {
    const part = 1 - Math.exp(-4 * ms / DRIFT_FADE_MS)
    clear.x += (aim.x - clear.x) * part
    clear.y += (aim.y - clear.y) * part
    clear.rx += (aim.rx - clear.rx) * part
    clear.ry += (aim.ry - clear.ry) * part
    if (drift?.effect === wanted) level = Math.min(1, level + ms / DRIFT_FADE_MS)
    else {
      level = Math.max(0, level - ms / DRIFT_FADE_MS)
      if (level === 0) change()
    }
  }
  const tick = (): void => {
    frame = undefined
    const now = deps.now()
    const gone = now - last
    if (deps.still()) {
      // One picture, and none after it.
      if (drift?.effect !== wanted) change()
      Object.assign(clear, aim)
      level = 1
      draw()
    } else if (gone >= DRIFT_DRAW_MS) {
      last = now
      const step = Math.min(gone, LONGEST_STEP_MS)
      fade(step)
      drift?.step(step / 1_000)
      draw()
    }
    if (drift === null && wanted === '') deps.onGone()
    else if (!deps.still()) request()
  }
  const request = (): void => {
    if (running && width > 0 && height > 0 && (drift !== null || wanted !== '')) frame ??= deps.requestFrame(tick)
  }
  const halt = (): void => {
    if (frame !== undefined) deps.cancelFrame(frame)
    frame = undefined
  }
  /** Begin again after nothing was drawn, as if no time had gone by. */
  const wake = (): void => {
    if (frame === undefined) last = deps.now() - DRIFT_DRAW_MS
    request()
  }

  return {
    show(effect: FaceEffect | '', over): void {
      const first = face === null
      wanted = effect
      face = over
      if (width > 0 && height > 0) aim = clearOf(face, width, height)
      if (first) Object.assign(clear, aim)
      wake()
    },
    size(wide: number, high: number, ratio: number): void {
      width = wide
      height = high
      if (wide === 0 || high === 0) {
        halt()
        return
      }
      scale = Math.min(MAX_RATIO, ratio, MAX_CANVAS_PX / Math.max(wide, high))
      canvas.width = Math.max(1, Math.round(wide * scale))
      canvas.height = Math.max(1, Math.round(high * scale))
      drift?.size(wide, high)
      if (face !== null) aim = clearOf(face, wide, high)
      Object.assign(clear, aim)
      // A canvas that was given a size is empty, and the browser may show it before the next frame.
      draw()
      wake()
    },
    run(on: boolean): void {
      running = on
      if (on) wake()
      else halt()
    },
    renew(): void {
      if (drift !== null) sprites = paintSprites(drift.effect)
      wake()
    },
    stop(): void {
      running = false
      halt()
      drift = null
      sprites = []
      // The browser gives its memory back only with the canvas otherwise.
      canvas.width = 0
      canvas.height = 0
    },
  }
}
