// @vitest-environment jsdom
// Three faces on one stream against a server the test plays: that the third has a state, pictures and a place in its clip of its own
// as the second has; that none waits for another one that loads or has failed; what goes along when the places go round in the middle
// of a word, and when one is exchanged; and who nods, thinks and listens of three. What holds for two as for three is in
// voice-two-faces.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFaceHost } from '../../page/voice-face-host.ts'
import type { FaceInfo } from '../../page/voice-face-host.ts'
import { createFace, LOAD_CAP_MS, THINK_MS } from '../../page/voice-face.ts'
import type { Face, FacePiece, PieceMood } from '../../page/voice-face.ts'
import { AGREE_APART_MS, NOD_APART_MS } from '../../page/voice-face-listener.ts'
import { encodeWav } from '../../page/voice-local.ts'

const faceOf = (id: string): FaceInfo => ({
  id, kind: 'video', width: 768, height: 768, frames: 250, head: undefined, lids: undefined, moods: ['smile', 'thinking'], version: 0,
  hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null, light: '0123456789abcdef',
})
const [EVE, UNA, LIN, MAX] = [faceOf('eve'), faceOf('una'), faceOf('lin'), faceOf('max')]
/** The silence between two voices, as the queue has it. */
const SILENCE_MS = 300
const LEAD_MS = 100

class Picture {
  close = (): void => undefined
}

class Clock {
  currentTime = 0
  state = 'running'
  outputLatency = 0
}

/** A drawing whose clip plays by the clock of the test, and begins at a picture of its own. */
class Drawing {
  readonly begins: number
  nods = 0
  winks = 0
  constructor(begins: number) { this.begins = begins }
  at = (inMs = 0): number => this.begins + Math.round((Date.now() + inMs) * 25 / 1_000)
  clipAt = (inMs: number): number => this.at(inMs)
  wake = (): void => undefined
  moods = (): readonly ['smile', 'thinking'] => ['smile', 'thinking']
  wears = (): 'neutral' => 'neutral'
  ready = (): boolean => true
  nod = (): void => { this.nods += 1 }
  wink = (stands: () => boolean): void => { if (stands()) this.winks += 1 }
}

const wav = (seconds: number): Promise<ArrayBuffer> =>
  Promise.resolve(encodeWav(new Float32Array(Math.round(seconds * 16_000)).fill(0.4), 16_000))
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const flush = async (): Promise<void> => { for (let turn = 0; turn < 12; turn += 1) await pass(0) }

/** One record of the stream. */
function record(header: object, body = new Uint8Array()): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(header))
  const bytes = new Uint8Array(8 + text.length + body.length)
  const lengths = new DataView(bytes.buffer)
  lengths.setUint32(0, text.length, true)
  lengths.setUint32(4, body.length, true)
  bytes.set(text, 8)
  bytes.set(body, 8 + text.length)
  return bytes
}

/** How one of them stands, as the stream has it. */
interface Stands {
  readonly face: FaceInfo
  readonly state: string
  readonly message?: string
  readonly pose?: number
}
const up = (face: FaceInfo): Stands => ({ face, state: 'ready' })
const loading = (face: FaceInfo): Stands => ({ face, state: 'loading' })

let face: Face<Picture>
/** What the server was asked: the addresses, without what is the same in all of them. */
let asked: string[]
/** What it was told in Light mode of the pictures: where the sound is, and which sentences are still to be heard. */
let receipts: { readonly at?: { readonly job: number }; readonly jobs: readonly number[]; readonly last: number }[]
let stream: ReadableStreamDefaultController<Uint8Array> | null
const IDS = ['eve', 'una', 'lin'] as const
/** What a status answers. */
let status: Record<string, unknown>
let light: boolean
/** What chance says each time. */
let chance: number
let clock: Clock
let ends: (() => void)[]

const spoken = (): string[] => asked.filter(line => line.startsWith('speak')).map(line => line.replace('speak ', ''))
const hello = async (header: object = { double: true, triple: true }): Promise<void> => {
  stream?.enqueue(record({ type: 'hello', stream: 's', ...header }))
  await flush()
}
/** Say how all of them stand; undefined leaves out what an older server does not say. */
const say = async (first: Stands, second?: Stands | null, third?: Stands | null): Promise<void> => {
  const other = (one: Stands | null): object | null => one === null ? null : { message: '', ...one }
  stream?.enqueue(record({
    type: 'state', shown: true, message: '', ...first,
    ...second === undefined ? {} : { second: other(second) }, ...third === undefined ? {} : { third: other(third) },
  }))
  await flush()
}
/** The pictures of a sentence arrive, as many as are told, and it is done with. The level that comes with each is nothing to the page. */
const pictures = async (job: number, count = 4): Promise<void> => {
  const base = Number(/base=(\d+)/.exec(spoken().find(line => line.startsWith(`${job} `)) ?? '')?.[1] ?? 0)
  for (let n = 0; n < count; n += 1) stream?.enqueue(record({ type: 'frame', job, n, base: base + n, brow: n / 10, level: 0.5 }, Uint8Array.of(0xff)))
  stream?.enqueue(record({ type: 'done', job }))
  await flush()
}

/** The order of what is heard, as the queue has it, and who was heard last until when. */
let order: { readonly by: string }[]
let last: { readonly by: string; readonly until?: number } | null

interface Said {
  readonly piece: FacePiece
  readonly heard: () => boolean
  start(): void
  end(): void
}

/** Have somebody say something behind all that was said before. */
function speak(by: string, seconds: number): Said {
  const own = { by }
  order.push(own)
  const before = (): { by: string } | undefined => order[order.indexOf(own) - 1]
  const meant: PieceMood = {
    mood: 'neutral',
    before: () => before() === undefined ? undefined : 'neutral',
    place: () => order.indexOf(own),
    silence: () => {
      const one = before()
      if (one !== undefined) return one.by === by ? 0 : SILENCE_MS
      return last === null || last.by === by ? 0 : Math.max(0, (last.until ?? Date.now()) + SILENCE_MS - Date.now())
    },
  }
  const piece = face.follow(wav(seconds), meant, by)
  let heard = false
  void piece.wav.then(() => { heard = true })
  const cue = piece.cue({ onStart: () => undefined, onEnd: () => undefined })
  return {
    piece,
    heard: () => heard,
    start: () => {
      order.splice(order.indexOf(own), 1)
      last = { by }
      cue.onStart(clock, clock.currentTime + (cue.lead?.(clock) ?? 0))
    },
    end: () => {
      last = { by, until: Date.now() }
      cue.onEnd()
    },
  }
}
/** Let the page's clock and the sound's go on together. */
const go = async (ms: number): Promise<void> => {
  clock.currentTime += ms / 1_000
  await pass(ms)
}

let boxes: Record<'eve' | 'una' | 'lin', Drawing>

/** A session with all three faces up and in sight. */
async function open(): Promise<void> {
  ends.push(face.open())
  await flush()
  await hello()
  await say(up(EVE), up(UNA), up(LIN))
  ends.push(face.stand(), face.stand(2), face.stand(3), ...IDS.map(id => face.of(id).attach(boxes[id])))
  asked.length = 0
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  asked = []
  receipts = []
  stream = null
  light = false
  chance = 0.99
  clock = new Clock()
  ends = []
  order = []
  last = null
  boxes = { eve: new Drawing(1_000), una: new Drawing(5_000), lin: new Drawing(9_000) }
  status = { shown: true, state: 'ready', message: '', selected: 'eve', faces: [EVE, UNA, LIN, MAX], preparing: null, problem: '', double: { on: true, second: 'una' }, triple: { on: true, third: 'lin' } }
  face = createFace<Picture>({
    host: createFaceHost((input, init) => {
      const url = new URL(input as string, 'http://page')
      const words = [...url.searchParams].filter(([name]) => !['stream', 'double', 'triple'].includes(name)).map(([name, value]) => name === 'job' ? value : `${name}=${value}`)
      if (url.pathname === '/voice-face/wake' && typeof init?.body === 'string' && init.body.includes('"got"')) {
        receipts.push(JSON.parse(init.body) as typeof receipts[number])
        return Promise.resolve(new Response())
      }
      asked.push([url.pathname.replace('/voice-face/', ''), ...words, ...init?.body !== undefined && url.pathname.endsWith('show') ? [init.body as string] : []].join(' '))
      if (url.pathname !== '/voice-face/stream') return Promise.resolve(Response.json(status))
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: (to) => { stream = to } })))
    }),
    decode: () => Promise.resolve(new Picture()),
    now: () => Date.now(),
    setTimer: (handler, delayMs) => setTimeout(handler, delayMs) as unknown as number,
    clearTimer: (id) => { clearTimeout(id) },
    visible: () => true,
    hasSound: () => true,
    light: () => light,
    random: () => chance,
    log: () => undefined,
  })
})
afterEach(() => {
  for (const end of ends.reverse()) end()
  vi.useRealTimers()
})

describe('three faces on one stream', () => {
  it('each have a state, and one that says the same is the same object', async () => {
    ends.push(face.open())
    await flush()
    await hello()
    await say(up(EVE), up(UNA), loading(LIN))
    expect(face.view()).toMatchObject({ state: 'ready', second: { state: 'ready', face: { id: 'una' } }, third: { state: 'loading', message: '', face: { id: 'lin' } } })
    const { second, third } = face.view()
    await say(up(EVE), up(UNA), { face: LIN, state: 'failed', message: 'No room.' })
    expect(face.view()).toMatchObject({ state: 'ready', third: { state: 'failed', message: 'No room.' } })
    expect([face.view().second === second, face.view().third === third]).toEqual([true, false])
    await say(up(EVE), up(UNA), null)
    expect([face.view().third, face.view().second?.face.id]).toEqual([null, 'una'])
  })

  it('are two with a server that knows of two, which names no third', async () => {
    status = { ...status, triple: undefined }
    ends.push(face.open())
    await flush()
    await hello({ double: true })
    await say(up(EVE), up(UNA))
    expect(face.view()).toMatchObject({ second: { face: { id: 'una' } }, third: null })
    ends.push(face.stand(), face.stand(2))
    speak('una', 0.5)
    await flush()
    expect(spoken()[0]).toMatch(/avatar=una$/)
  })

  it('have what each says drawn with its own face, while the two others rest', async () => {
    await open()
    const line = speak('lin', 1)
    await flush()
    expect(spoken()[0]).toMatch(/^1 .*avatar=lin$/)
    await pictures(1)
    line.start()
    await go(LEAD_MS + 80)
    expect(IDS.map(id => face.of(id).doing())).toEqual(['rest', 'rest', 'speaking'])
    expect(IDS.map(id => face.of(id).due()?.job)).toEqual([undefined, undefined, 1])
    line.end()
  })

  it('begin each in its own clip as they take turns, one after the other and round again', async () => {
    await open()
    const lines = [speak('eve', 1), speak('una', 1), speak('lin', 1), speak('eve', 1)]
    await flush()
    const bases = spoken().map(line => Number(/base=(\d+)/.exec(line)?.[1]))
    const from = (id: typeof IDS[number]): number => boxes[id].begins
    // Each at where its own clip will be by then, and none at that of another one.
    expect(spoken().map(line => /avatar=(\w+)$/.exec(line)?.[1])).toEqual(['eve', 'una', 'lin', 'eve'])
    expect(bases.map((base, at) => base - from((['eve', 'una', 'lin', 'eve'] as const)[at] ?? 'eve')).every(off => off >= 0 && off < 150)).toBe(true)
    expect(bases[3]).toBeGreaterThan(bases[0] ?? 0)
    for (const { piece } of lines) piece.drop()
  })
})

describe('one of three that is not up', () => {
  it('holds up neither of the others, whichever it is', async () => {
    await open()
    await say(loading(EVE), up(UNA), up(LIN))
    const [first, third] = [speak('eve', 1), speak('lin', 1)]
    await flush()
    // The third has its pictures drawn; what the first says is heard without.
    expect([spoken().map(line => /avatar=(\w+)$/.exec(line)?.[1]), first.heard()]).toEqual([['lin'], true])
    await pictures(1)
    expect(third.heard()).toBe(true)
  })

  it('is sent nothing once it has failed, and the two others go on', async () => {
    await open()
    await say(up(EVE), up(UNA), { face: LIN, state: 'failed', message: 'No room.' })
    const lines = [speak('lin', 1), speak('una', 1)]
    await flush()
    expect(spoken().map(line => /avatar=(\w+)$/.exec(line)?.[1])).toEqual(['una'])
    expect(lines[0]?.heard()).toBe(true)
    asked.length = 0
    await face.retry()
    await flush()
    // It is tried again on the stream there is.
    expect(asked.map(line => line.split(' ')[0])).toEqual(['show'])
  })

  it('is waited for while none is up, and no longer than one would be', async () => {
    ends.push(face.open())
    await flush()
    await hello()
    await say(loading(EVE), loading(UNA), loading(LIN))
    ends.push(face.stand(), face.stand(2), face.stand(3))
    const line = speak('lin', 1)
    await flush()
    expect([line.heard(), face.view().holding]).toEqual([false, true])
    await pass(LOAD_CAP_MS)
    expect(line.heard()).toBe(true)
  })
})

describe('other places and other avatars', () => {
  it('go round in the middle of a word, and each keeps its pictures, its drawing and its mouth', async () => {
    await open()
    const [one, two, three] = [speak('eve', 2), speak('una', 1), speak('lin', 1)]
    await flush()
    await pictures(1, 20)
    await pictures(2)
    await pictures(3)
    one.start()
    await go(LEAD_MS + 80)
    status = { ...status, selected: 'una', double: { on: true, second: 'lin' }, triple: { on: true, third: 'eve' } }
    await face.look()
    expect(face.view()).toMatchObject({ face: { id: 'una' }, second: { state: 'ready', face: { id: 'lin' } }, third: { state: 'ready', face: { id: 'eve' } } })
    await say(up(UNA), up(LIN), up(EVE))
    await go(200)
    expect(IDS.map(id => face.of(id).doing())).toEqual(['speaking', 'rest', 'rest'])
    one.end()
    two.start()
    await go(LEAD_MS + 40)
    expect(face.of('una').due()?.job).toBe(2)
    two.end()
    three.start()
    await go(LEAD_MS + 40)
    expect([face.of('lin').due()?.job, spoken().length]).toEqual([3, 3])
    face.wink('lin')
    expect(IDS.map(id => boxes[id].winks)).toEqual([0, 0, 1])
  })

  it('exchange the third in the middle of a line of another one, who goes on', async () => {
    await open()
    const line = speak('eve', 2)
    const gone = speak('lin', 1)
    await flush()
    await pictures(1, 20)
    line.start()
    await go(LEAD_MS + 80)
    await say(up(EVE), up(UNA), loading(MAX))
    expect([face.of('eve').doing(), face.of('una').busy(), face.of('lin').busy(), face.view().third]).toMatchObject(['speaking', false, false, { state: 'loading', face: { id: 'max' } }])
    line.end()
    gone.start()
    await go(200)
    // It is heard to its end, by nobody that is seen.
    expect([...IDS, 'max'].map(id => face.of(id).loud())).toEqual([null, null, null, null])
  })

  it('go down to two and to one with what is chosen, and up again', async () => {
    await open()
    await say(up(EVE), up(UNA), null)
    expect(face.view()).toMatchObject({ second: { face: { id: 'una' } }, third: null })
    await say(up(UNA), null, null)
    expect(face.view()).toMatchObject({ face: { id: 'una' }, second: null, third: null })
    await say(up(UNA), up(LIN), up(EVE))
    expect(face.view()).toMatchObject({ face: { id: 'una' }, second: { face: { id: 'lin' } }, third: { face: { id: 'eve' } } })
  })
})

describe('between what is said', () => {
  const nods = (): number[] => IDS.map(id => boxes[id].nods)
  const whom = (): unknown[] => IDS.map(id => face.of(id).listens())

  it('the one who is to answer looks as if it thought, or all of them while nobody knows who does', async () => {
    await open()
    face.think(true)
    await pass(THINK_MS)
    expect(IDS.map(id => face.of(id).doing())).toEqual(['thinking', 'thinking', 'thinking'])
    face.think(true, 'lin')
    expect(IDS.map(id => face.of(id).doing())).toEqual(['rest', 'rest', 'thinking'])
  })

  it('they nod to the user in turn, and listen to them in turn', async () => {
    await open()
    for (let time = 0; time < 4; time += 1) {
      face.nod()
      await pass(NOD_APART_MS)
    }
    expect(nods()).toEqual([2, 1, 1])
    const heard: unknown[] = []
    for (let time = 0; time < 4; time += 1) {
      face.hear(true)
      heard.push(IDS[whom().indexOf('user')], whom().filter(one => one !== null).length)
      face.hear(false)
    }
    expect(heard).toEqual(['eve', 1, 'una', 1, 'lin', 1, 'eve', 1])
  })

  it('both that do not talk listen to the one who does, and one of them nods to it', async () => {
    await open()
    const line = speak('una', 1)
    line.start()
    expect(whom()).toEqual(['other', null, 'other'])
    chance = 0
    await go(1_000)
    line.end()
    expect(nods().reduce((sum, one) => sum + one, 0)).toBe(1)
    expect(nods()[1]).toBe(0)
    await pass(AGREE_APART_MS)
    expect(whom()).toEqual([null, null, null])
  })
})

describe('in Light mode', () => {
  it('three are three as well, and only the mouth of the one who talks is sent', async () => {
    light = true
    ends.push(face.open())
    await flush()
    expect(asked).toEqual(['status', 'stream light=1'])
    await hello({ double: true, triple: true, light: true })
    await say(up(EVE), up(UNA), up(LIN))
    ends.push(face.stand(), face.stand(2), face.stand(3), ...IDS.map(id => face.of(id).attach(boxes[id])))
    expect(face.view()).toMatchObject({ state: 'ready', second: { state: 'ready' }, third: { state: 'ready', face: { id: 'lin' } } })
    asked.length = 0
    speak('lin', 1)
    await flush()
    expect(new Set(spoken().map(line => /avatar=(\w+)/.exec(line)?.[1]))).toEqual(new Set(['lin']))
  })
})
