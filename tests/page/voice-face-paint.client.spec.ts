// The painter with a WebGL that the test plays: that everything it says to its own shader
// arrives there, also after a face has been drawn live by the other one, and that in Light mode
// both know where the mouth is, that small pictures stay clear when they are drawn large, and which graphics chip is asked for.
// What comes out as a picture takes a browser.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIP_EYES } from '../../page/voice-face-eyes.ts'
import { LEVEL } from '../../page/voice-face-head.ts'
import type { FaceInfo } from '../../page/voice-face-host.ts'
import type { FaceLife } from '../../page/voice-face-life.ts'
import { REST_POSE } from '../../page/voice-face-motion.ts'
import { createFacePainter } from '../../page/voice-face-paint.ts'

const FACE: FaceInfo = { id: 'aaaaaaaaaaaa', kind: 'video', width: 640, height: 640, frames: 1, head: undefined, lids: undefined, moods: [], version: 0, hd: true, hdLids: undefined, voice: '', effect: '', persona: '', named: null }
const LIFE: FaceLife = {
  reach: 0.2, neck: { x: 0.5, y: 0.9 }, head: () => ({ a: 1, b: 0, x: 0, y: 0 }), eyes: null, baked: 0,
  shut: () => ({ since: Infinity, in: Infinity }),
}
const MOMENT = { pose: REST_POSE, closed: 0.5, speaking: 0, base: null, under: null }
const PICTURE = {} as TexImageSource

/** What was said to one shader, by name. */
type Program = Record<string, readonly unknown[]>

/** A WebGL that the test plays: what was refused, what was drawn, the shaders, and what was cut out for a drawing. */
interface Played {
  readonly gl: unknown
  readonly refused: string[]
  readonly drawn: Program[]
  readonly sources: string[]
  readonly cut: number[][]
}

/** A WebGL that refuses what is said to a shader which is not in use, as a browser does. */
function webgl(): Played {
  const sources: string[] = []
  const cut: number[][] = []
  const refused: string[] = []
  const drawn: Program[] = []
  let used: Program | null = null
  const known: Record<string, unknown> = {
    drawingBufferWidth: 640,
    createProgram: (): Program => ({}),
    createShader: () => ({}),
    scissor: (...box: number[]) => { cut.push(box) },
    shaderSource: (_shader: object, source: string) => { sources.push(source) },
    createTexture: () => ({}),
    getProgramParameter: () => true,
    getExtension: () => null,
    LINK_STATUS: 1,
    useProgram: (program: Program) => { used = program },
    getUniformLocation: (program: Program, name: string) => ({ program, name }),
    drawArrays: () => { if (used !== null) drawn.push({ ...used }) },
  }
  const say = (place: { readonly program: Program; readonly name: string }, ...values: readonly unknown[]): void => {
    if (place.program === used) place.program[place.name] = values
    else refused.push(place.name)
  }
  const gl = new Proxy(known, { get: (all, name: string) => name in all ? all[name] : name.startsWith('uniform') ? say : () => undefined })
  return { gl, refused, drawn, sources, cut }
}

it('takes other pictures and other eyelids also while the face is drawn live', () => {
  const { gl, refused, drawn } = webgl()
  const canvas = { width: 640, height: 640, getContext: () => gl } as unknown as HTMLCanvasElement
  const painter = createFacePainter(canvas, { face: FACE, rest: null, lids: null })
  expect(painter?.live(LIFE, PICTURE)).toBe(true)
  const live = { n: 0, head: LEVEL, eyes: CLIP_EYES, brow: 0 }
  painter?.draw(MOMENT, 0, live)
  expect(drawn.at(-1)).toHaveProperty('stand')
  painter?.empty(0)
  expect(refused).toEqual([])
  painter?.draw(MOMENT, 0, live)
  painter?.lids(PICTURE, { x: 160, y: 320, width: 320, height: 64, count: 4 }, 640)
  expect(refused).toEqual([])

  // Drawn live again as if nothing had been, and its own shader has it when the face is not any more.
  painter?.draw(MOMENT, 0, live)
  expect(drawn.at(-1)).toHaveProperty('stand')
  painter?.draw(MOMENT, 0)
  expect(drawn.at(-1)).toMatchObject({ rest: [0], other: [3], eyes: [0.25, 0.5, 0.5, 0.1], steps: [4], level: [2] })
  expect(refused).toEqual([])
})

it('has the mouth of Light mode in its place for both shaders, and looks at the eyes again only for something they do', () => {
  const { gl, refused, drawn, cut } = webgl()
  const canvas = { width: 640, height: 640, getContext: () => gl } as unknown as HTMLCanvasElement
  const painter = createFacePainter(canvas, { face: FACE, rest: null, lids: null }, true)
  const patch = { x: 0.25, y: 0.5, width: 0.5, height: 0.25 }
  painter?.speech(PICTURE, patch)
  const eye = {
    x: 0.5, y: 0.4, tilt: 0, wide: 0.1, corners: [-0.5, 0, 0.5, 0],
    upper: [0.2, 0.2, 0.2], lower: [0.1, 0.1, 0.1], iris: [0, 0, 0.2], lid: 0.5,
  }
  const seeing = {
    ...LIFE, eyes: { at: () => [eye, eye], gaze: { left: 0.1, right: 0.1, y: 0.1 }, blink: true, wink: 'left', hidden: null },
  } as unknown as FaceLife
  expect(painter?.live(seeing, PICTURE)).toBe(true)
  const live = { n: 0, head: LEVEL, eyes: CLIP_EYES, brow: 0 }
  painter?.draw({ ...MOMENT, speaking: 1 }, 0, live)
  expect(drawn).toHaveLength(1)
  expect(drawn.at(-1)).toMatchObject({ mouth: [0.5, 0.625, 0.25, 0.125], speaking: [1], seeing: [0] })
  // It is somewhere else in the next sentence.
  painter?.speech(PICTURE, { ...patch, x: 0.35 })
  painter?.draw({ ...MOMENT, speaking: 1 }, 0, { ...live, brow: 0.5 })
  expect(drawn).toHaveLength(3)
  expect(drawn.at(-1)).toMatchObject({ mouth: [0.6, 0.625, 0.25, 0.125], seeing: [1], brows: [0.075], lidsDown: [0] })
  // The forehead above a lifted brow gives way, so this reaches further up: from the lower left corner, across and up.
  expect(cut.at(-1)).toEqual([224, 288, 192, 256])
  painter?.draw(MOMENT, 0, { ...live, eyes: { ...CLIP_EYES, y: 0.5, lids: 0.07 } })
  expect(drawn).toHaveLength(5)
  expect(drawn.at(-1)).toMatchObject({ look: [0, 0.05, 0, 0], brows: [0], lidsDown: [0.07] })
  expect(cut.at(-1)).toEqual([224, 288, 192, 192])
  painter?.draw(MOMENT, 0)
  expect(drawn.at(-1)).toMatchObject({ mouth: [0.6, 0.625, 0.25, 0.125] })
  expect(refused).toEqual([])
})

it.each([false, true])('calls no value in a shader like a function of it, which could not be called there any more (only the mouth: %s)', (isMouth) => {
  const { gl, sources } = webgl()
  const canvas = { width: 640, height: 640, getContext: () => gl } as unknown as HTMLCanvasElement
  createFacePainter(canvas, { face: FACE, rest: null, lids: null }, isMouth)?.live(LIFE, PICTURE)
  // The one for the corners, its own, that one again for the live drawing, and the live one.
  const fragments = sources.filter(source => source.includes('out vec4 color'))
  expect(fragments).toHaveLength(2)
  for (const source of fragments) {
    const code = source.replaceAll(/\/\*[\s\S]*?\*\//g, '')
    const functions = new Set(Array.from(code.matchAll(/^(?:float|vec[234]) (\w+)\(/gm), ([, name]) => name))
    const values = Array.from(code.matchAll(/\b(?:float|int|bool|vec[234]) (\w+)(?:\[\d\])?(?=[ ,;)])/g), ([, name]) => name)
    expect(functions.size + values.length).toBeGreaterThan(5)
    expect(values.filter(name => functions.has(name))).toEqual([])
  }
})

it('makes pictures with fewer pixels than are drawn larger along a curve in both shaders, but not in Light mode, which has to stay cheap', () => {
  const drawnWith = (isMouth: boolean): Played => {
    const played = webgl()
    const canvas = { width: 640, height: 640, getContext: () => played.gl } as unknown as HTMLCanvasElement
    const painter = createFacePainter(canvas, { face: FACE, rest: null, lids: null }, isMouth)
    painter?.live(LIFE, PICTURE)
    painter?.draw(MOMENT, 0)
    painter?.draw(MOMENT, 0, { n: 0, head: LEVEL, eyes: CLIP_EYES, brow: 0 })
    return played
  }
  const whole = drawnWith(false)
  const fragments = (played: Played): string[] => played.sources.filter(source => source.includes('out vec4 color'))
  expect(fragments(whole).map(source => source.includes('vec3 shown = shows('))).toEqual([true, true])
  // Whether a picture is made larger is known from this: the width of a drawn pixel.
  expect(whole.drawn.map(program => program['dot1'])).toEqual([[1 / 640], [1 / 640]])
  expect(whole.refused).toEqual([])
  expect(fragments(drawnWith(true)).map(source => source.includes('crisp('))).toEqual([false, false])
})

describe('the graphics chip', () => {
  /** What was asked for on a canvas that gives what `answer` says. */
  const asks = (answer: (wish: unknown) => unknown): { wishes: unknown[]; painted: boolean } => {
    const wishes: unknown[] = []
    const getContext = (_kind: string, { powerPreference }: WebGLContextAttributes): unknown => {
      wishes.push(powerPreference)
      return answer(powerPreference)
    }
    const canvas = { width: 640, height: 640, getContext } as unknown as HTMLCanvasElement
    return { wishes, painted: createFacePainter(canvas, { face: FACE, rest: null, lids: null }) !== null }
  }
  afterEach(() => { vi.unstubAllGlobals() })

  it('is the fast one of the PC, and any other where the browser has none like that to give', () => {
    expect(asks(() => webgl().gl)).toEqual({ wishes: ['high-performance'], painted: true })
    expect(asks(wish => wish === undefined ? webgl().gl : null)).toEqual({ wishes: ['high-performance', undefined], painted: true })
    expect(asks(() => null)).toEqual({ wishes: ['high-performance', undefined], painted: false })
  })

  it('is the one that spares the battery on the phone', () => {
    vi.stubGlobal('location', { hostname: 'pc.example' })
    expect(asks(() => webgl().gl)).toEqual({ wishes: ['low-power'], painted: true })
  })
})
