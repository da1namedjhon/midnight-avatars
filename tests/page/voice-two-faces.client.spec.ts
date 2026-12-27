// @vitest-environment jsdom
// Two faces on one stream against a server the test plays: that each has a state, pictures, a look and a place in its clip of its
// own; that what one says is drawn with its face only and begins in its clip where it will be heard, however the two take turns; that
// neither the talk nor the other face waits for one that loads, sleeps or has failed; what becomes of a piece when somebody else
// takes the place of whoever says it, and that two who change places take all of theirs along; that with one avatar, and with an
// older server, there is one face, which is asked for as ever; and that both have a mouth in Light mode, where no sound waits.
// And how they feel and listen, also one alone: that a mood comes in the silence before the words without holding them back, stays
// for a moment after them, also while the other one talks, and is never worn or asked for in part; that whoever listens takes on no
// mood of the other one; and who listens to whom and nods, and how seldom.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFaceHost } from '../../page/voice-face-host.ts'
import type { FaceInfo, FaceMood } from '../../page/voice-face-host.ts'
import { createFace, LINGER_MS, LOAD_CAP_MS, START_CAP_MS, THINK_MS } from '../../page/voice-face.ts'
import type { Face, FacePiece, PieceMood } from '../../page/voice-face.ts'
import { AGREE_APART_MS, NOD_APART_MS } from '../../page/voice-face-listener.ts'
import { encodeWav } from '../../page/voice-local.ts'

const faceOf = (id: string): FaceInfo => ({
  id, kind: 'video', width: 768, height: 768, frames: 250, head: undefined, lids: undefined, moods: ['smile', 'thinking'], version: 0,
  hd: false, hdLids: undefined, voice: '', effect: '', persona: '', named: null, light: '0123456789abcdef',
})
const [EVE, UNA, LIN] = [faceOf('eve'), faceOf('una'), faceOf('lin')]
/** The silence between two voices, as the queue has it. */
const SILENCE_MS = 300
const LEAD_MS = 100
/** What is reckoned with for the pictures of a sentence whose sound still waits for them. */
const DRAWN_MS = START_CAP_MS / 2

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
  worn: FaceMood = 'neutral'
  nods = 0
  winks = 0
  /** Whether the clip of the next mood is there. */
  isReady = true
  constructor(begins: number) { this.begins = begins }
  at = (inMs = 0): number => this.begins + Math.round((Date.now() + inMs) * 25 / 1_000)
  clipAt = (inMs: number): number => this.at(inMs)
  wake = (): void => undefined
  moods = (): readonly FaceMood[] => ['smile', 'thinking']
  wears = (): FaceMood => this.worn
  ready = (): boolean => this.isReady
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
/** What a status answers. */
let status: Record<string, unknown>
let light: boolean
/** What chance says each time. */
let chance: number
let clock: Clock
let ends: (() => void)[]

const spoken = (): string[] => asked.filter(line => line.startsWith('speak')).map(line => line.replace('speak ', ''))
const hello = async (header: object = { double: true }): Promise<void> => {
  stream?.enqueue(record({ type: 'hello', stream: 's', ...header }))
  await flush()
}
/** Say how both stand; no second leaves out what an older server does not say. */
const say = async (first: Stands, second?: Stands | null): Promise<void> => {
  const both = second === undefined ? {} : { second: second === null ? null : { message: '', ...second } }
  stream?.enqueue(record({ type: 'state', shown: true, message: '', ...first, ...both }))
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
let order: { readonly by: string; readonly mood: FaceMood }[]
let last: { readonly by: string; readonly until?: number } | null

interface Said {
  readonly piece: FacePiece
  readonly heard: () => boolean
  start(): void
  end(): void
}

/** Have somebody say something behind all that was said before. */
function speak(by: string, seconds: number, mood: FaceMood = 'neutral'): Said {
  const own = { by, mood }
  order.push(own)
  const before = (): { by: string; mood: FaceMood } | undefined => order[order.indexOf(own) - 1]
  const meant: PieceMood = {
    mood,
    before: () => before()?.mood,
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

let boxes: Record<'eve' | 'una', Drawing>

/** A session with both faces up and in sight. */
async function open(): Promise<void> {
  ends.push(face.open())
  await flush()
  await hello()
  await say(up(EVE), up(UNA))
  ends.push(face.stand(), face.stand(2), face.of('eve').attach(boxes.eve), face.of('una').attach(boxes.una))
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
  boxes = { eve: new Drawing(1_000), una: new Drawing(5_000) }
  status = { shown: true, state: 'ready', message: '', selected: 'eve', faces: [EVE, UNA, LIN], preparing: null, problem: '', double: { on: true, second: 'una' } }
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

describe('two faces on one stream', () => {
  it('each have a state, which the stream tells with every change of either', async () => {
    ends.push(face.open())
    await flush()
    expect(asked).toEqual(['status', 'stream'])
    await hello()
    await say(up(EVE), loading(UNA))
    expect(face.view()).toMatchObject({ state: 'ready', face: { id: 'eve' }, second: { state: 'loading', message: '', face: { id: 'una' } } })
    const { face: first } = face.view()
    await say(up(EVE), { face: UNA, state: 'failed', message: 'No room.' })
    expect(face.view()).toMatchObject({ state: 'ready', message: '', second: { state: 'failed', message: 'No room.' } })
    // What says the same is the same object, so that nothing is drawn anew for it.
    expect(face.view().face).toBe(first)
    // What the server says of either beyond what is known here is kept with it.
    await say({ ...up(EVE), pose: 1 }, { ...up(UNA), pose: 2 })
    expect(face.view()).toMatchObject({ facts: { pose: 1 }, second: { facts: { pose: 2 } } })
    const told = face.view()
    await say({ ...up(EVE), pose: 1 }, { ...up(UNA), pose: 2 })
    expect(face.view()).toBe(told)
    // Something else has the card, which is always about both.
    await say({ face: EVE, state: 'off' }, { face: UNA, state: 'off' })
    expect(face.view()).toMatchObject({ state: 'off', facts: undefined, second: { state: 'off' } })
    expect([face.of('eve').busy(), face.of('una').busy()]).toEqual([false, false])
    await say(up(EVE), null)
    expect(face.view().second).toBeNull()
  })

  it('are one with a server that does not say it draws two, whatever else it says', async () => {
    ends.push(face.open())
    await flush()
    await hello({})
    await say(up(EVE), up(UNA))
    expect(face.view()).toMatchObject({ state: 'ready', second: null })
    ends.push(face.stand())
    speak('eve', 0.5)
    await flush()
    expect(spoken()).toEqual(['1 mood=neutral from=neutral'])
  })

  it('are one while one avatar talks, and nothing names it then', async () => {
    status = { ...status, double: { on: false, second: '' } }
    ends.push(face.open())
    await flush()
    await hello()
    await say(up(EVE), null)
    ends.push(face.stand())
    const only = face.follow(wav(0.5))
    await flush()
    expect(spoken()).toEqual(['1 mood=neutral from=neutral'])
    only.drop()
  })

  it('are two in Light mode as well, from a stream of its own, and stay two as that is turned on and off', async () => {
    light = true
    ends.push(face.open())
    await flush()
    expect(asked).toEqual(['status', 'stream light=1'])
    await hello({ double: true, light: true })
    await say(up(EVE), up(UNA))
    expect(face.view()).toMatchObject({ state: 'ready', face: { id: 'eve' }, second: { state: 'ready', face: { id: 'una' } } })
    for (const on of [false, true]) {
      light = on
      asked.length = 0
      face.refresh()
      // Whoever they are is known; how they stand is not, until that stream has said it.
      expect(face.view(), String(on)).toMatchObject({ face: { id: 'eve' }, second: { face: { id: 'una' } } })
      expect([face.of('eve').busy(), face.of('una').busy(), face.view().second?.state === 'ready']).toEqual([false, false, false])
      await flush()
      expect(asked).toEqual([on ? 'stream light=1' : 'stream'])
      await hello({ double: true, light: on })
      await say(up(EVE), up(UNA))
      expect(face.view(), String(on)).toMatchObject({ state: 'ready', second: { state: 'ready' } })
    }
  })

  it('are one in Light mode with a server that draws one there', async () => {
    light = true
    ends.push(face.open())
    await flush()
    await hello({ light: true })
    await say(up(EVE), up(UNA))
    expect(face.view()).toMatchObject({ state: 'ready', second: null })
  })

  it('are none in Light mode with a server that has none, which is said once and not of either', async () => {
    ends.push(face.open())
    await flush()
    await hello()
    await say(up(EVE), up(UNA))
    light = true
    face.refresh()
    await flush()
    await hello({ double: true })
    expect(face.view()).toMatchObject({ state: 'failed', second: null })
    expect(face.view().message).toContain('Light mode')
  })
})

describe('what one of them says', () => {
  it('is drawn with its own face, while the other one rests', async () => {
    await open()
    const line = speak('una', 1, 'smile')
    await flush()
    expect(spoken()).toEqual([`1 base=${boxes.una.at(DRAWN_MS)} mood=smile from=smile avatar=una`])
    expect(line.heard()).toBe(false)
    await pictures(1)
    expect(line.heard()).toBe(true)
    line.start()
    await go(LEAD_MS + 50)
    const [eve, una] = [face.of('eve'), face.of('una')]
    expect([una.due()?.job, una.doing(), una.mood(), una.busy()]).toEqual([1, 'speaking', 'smile', true])
    expect(una.loud()).toBeGreaterThan(0)
    // What the server says of a picture beyond what is known here comes along with it.
    expect(una.due()).toMatchObject({ n: 1, facts: { brow: 0.1 } })
    expect([eve.due(), eve.doing(), eve.mood(), eve.loud(), eve.busy()]).toEqual([null, 'rest', 'neutral', null, false])
    // Without a name everything is about the first.
    expect([face.due(), face.doing(), face.loud()]).toEqual([null, 'rest', null])
    line.end()
    expect([una.due(), una.mood(), eve.mood()]).toEqual([null, 'smile', 'neutral'])
  })

  it('begins in its own clip where it will be heard, when they take turns', async () => {
    await open()
    const lines = [speak('eve', 0.6), speak('una', 0.8), speak('eve', 1), speak('eve', 0.4)]
    await flush()
    const second = DRAWN_MS + 600 + SILENCE_MS + LEAD_MS
    const third = second + 800 + SILENCE_MS + LEAD_MS
    expect(spoken()).toEqual([
      `1 base=${boxes.eve.at(DRAWN_MS)} mood=neutral from=neutral avatar=eve`,
      `2 base=${boxes.una.at(second)} mood=neutral from=neutral avatar=una`,
      `3 base=${boxes.eve.at(third)} mood=neutral from=neutral avatar=eve`,
      // The service goes on by itself from the piece before it.
      '4 mood=neutral from=neutral avatar=eve',
    ])
    await go(DRAWN_MS - LEAD_MS)
    for (const job of [1, 2, 3, 4]) await pictures(job)
    // Heard as foreseen, none of them is drawn again as its turn comes.
    lines[0]?.start()
    lines[1]?.piece.soon?.()
    await go(LEAD_MS + 600)
    lines[0]?.end()
    await go(SILENCE_MS)
    lines[1]?.piece.soon?.()
    lines[1]?.start()
    lines[2]?.piece.soon?.()
    await flush()
    expect(spoken().slice(4)).toEqual([])
    expect(face.of('una').busy()).toBe(true)
  })

  it('is drawn anew where it is heard much later than was foreseen', async () => {
    await open()
    const [one, two] = [speak('eve', 0.6), speak('una', 0.8)]
    await flush()
    await pictures(1)
    await pictures(2)
    one.start()
    await go(700)
    one.end()
    // Something held up the talk.
    await go(2_000)
    two.piece.soon?.()
    await flush()
    expect(spoken().at(-1)).toBe(`3 base=${boxes.una.at(LEAD_MS)} mood=neutral from=neutral avatar=una`)
  })

  it('goes over from the look its own face has, which behind the other voice is that of the sentence already', async () => {
    await open()
    boxes.eve.isReady = false
    speak('eve', 0.6, 'smile')
    speak('una', 0.6, 'thinking')
    speak('una', 0.6, 'smile')
    speak('eve', 0.6, 'thinking')
    speak('eve', 0.6, 'neutral')
    await flush()
    expect(spoken().map(line => /from=\w+/.exec(line)?.[0]))
      .toEqual(['from=neutral', 'from=thinking', 'from=thinking', 'from=thinking', 'from=thinking'])
  })

  it('is dropped with all that the other one says when speech is silenced', async () => {
    await open()
    const [one] = [speak('eve', 0.6), speak('una', 0.8)]
    await flush()
    await pictures(1)
    one.start()
    face.cancel()
    await flush()
    await pictures(2)
    expect(asked.filter(line => line === 'cancel')).toHaveLength(1)
    expect([face.of('eve').due(), face.of('eve').busy(), face.of('una').due(), face.of('una').busy()]).toEqual([null, false, null, false])
    // The next one begins as if nothing had been.
    speak('una', 0.5)
    await flush()
    expect(spoken().at(-1)).toMatch(/^3 .*from=neutral avatar=una$/)
  })

  it('has a recorded sound with a look of its own, which is no other one’s', async () => {
    await open()
    const cue = face.sound(wav(0.8), 'smile', () => 0, 'una').cue({ onStart: () => undefined, onEnd: () => undefined })
    cue.onStart(clock, 0)
    expect([face.of('una').mood(), face.of('eve').mood()]).toEqual(['smile', 'neutral'])
    cue.onEnd()
  })
})

describe('a face that is not up', () => {
  /** A session in which they stand as told. */
  const stand = async (first: Stands, second: Stands): Promise<void> => {
    await open()
    await say(first, second)
  }

  it('holds up nothing while the other one is, and has its mouth moved from when it is up', async () => {
    for (const [slow, quick] of [['una', 'eve'], ['eve', 'una']] as const) {
      await stand(slow === 'eve' ? loading(EVE) : up(EVE), slow === 'una' ? loading(UNA) : up(UNA))
      const [one, two] = [speak(slow, 0.6), speak(quick, 0.6)]
      await flush()
      expect([slow, one.heard(), spoken().map(line => /avatar=\w+/.exec(line)?.[0])]).toEqual([slow, true, [`avatar=${quick}`]])
      one.start()
      await say(up(EVE), up(UNA))
      const late = speak(slow, 0.6)
      await flush()
      expect(spoken().at(-1)).toMatch(new RegExp(`avatar=${slow}$`))
      for (const line of [one, two, late]) line.piece.drop()
      face.cancel()
      for (const end of ends.splice(0).reverse()) end()
      await flush()
      order.length = 0
    }
  })

  it('is waited for while neither is, the second no longer than the first', async () => {
    await stand(loading(EVE), loading(UNA))
    const [first] = [speak('una', 0.6)]
    await flush()
    expect([first.heard(), face.view().holding]).toEqual([false, true])
    await pass(LOAD_CAP_MS / 2)
    expect(first.heard()).toBe(false)
    await say(up(EVE), loading(UNA))
    expect([first.heard(), face.view().holding]).toEqual([true, false])
    // Up while it is heard, it is of no use any more; nor is anything of it left behind.
    first.start()
    await say(up(EVE), up(UNA))
    expect(spoken()).toEqual([])
  })

  it('comes with the first picture when both load and it is up in time', async () => {
    await stand(loading(EVE), loading(UNA))
    const line = speak('una', 0.6)
    await pass(1_000)
    await say(loading(EVE), up(UNA))
    expect([spoken().length, line.heard()]).toEqual([1, false])
    await pictures(1)
    expect(line.heard()).toBe(true)
  })

  it('is never waited for once it has failed, nor is it sent anything, and the other one goes on', async () => {
    await stand(up(EVE), { face: UNA, state: 'failed', message: 'No room.' })
    const [one, two] = [speak('una', 0.6), speak('eve', 0.6)]
    await flush()
    expect(one.heard()).toBe(true)
    expect(spoken().map(line => /avatar=\w+/.exec(line)?.[0])).toEqual(['avatar=eve'])
    await pictures(1)
    one.start()
    // Its loudness is there for the mark, and its mouth stays closed.
    await go(100)
    expect([face.of('una').due(), face.of('una').loud() ?? 0]).toEqual([null, expect.any(Number)])
    expect(face.of('una').loud()).toBeGreaterThan(0)
    one.end()
    two.start()
    await go(150)
    expect(face.of('eve').due()).not.toBeNull()

    // With the first one failed and the second on its way, that is no reason to wait either.
    await say({ face: EVE, state: 'failed', message: 'No room.' }, loading(UNA))
    two.end()
    const last = speak('una', 0.6)
    await flush()
    expect(last.heard()).toBe(true)
  })

  it('is woken along with the other one', async () => {
    await stand({ face: EVE, state: 'asleep' }, { face: UNA, state: 'asleep' })
    const line = speak('una', 0.6)
    speak('eve', 0.6)
    await flush()
    expect([asked.filter(one => one === 'wake').length, line.heard()]).toEqual([1, false])
    await pass(LOAD_CAP_MS)
    expect(line.heard()).toBe(true)
  })

  it('is tried again on the stream there is, so that the other one stays up', async () => {
    await stand(up(EVE), { face: UNA, state: 'failed', message: 'No room.' })
    await face.retry()
    expect(asked).toEqual(['show {"shown":true}'])
    // With both of them gone there is nothing to spare.
    await say({ face: EVE, state: 'failed' }, { face: UNA, state: 'failed' })
    asked.length = 0
    await face.retry()
    await flush()
    expect(asked).toContain('stream')
  })

  it('goes with the stream, and comes back with the next one', async () => {
    await open()
    stream?.close()
    await flush()
    expect(face.view()).toMatchObject({ state: 'unreachable', message: 'The faces lost their connection.', second: { state: 'off', face: { id: 'una' } } })
    const line = speak('una', 0.6)
    await pass(START_CAP_MS)
    expect(line.heard()).toBe(true)
    await pass(1_000)
    await hello()
    await say(up(EVE), up(UNA))
    expect(face.view()).toMatchObject({ state: 'ready', second: { state: 'ready' } })
    expect(spoken().at(-1)).toMatch(/avatar=una$/)
  })
})

describe('another avatar', () => {
  it('in the second place in the middle of a line leaves the first as it is, and moves no mouth for the one who left', async () => {
    await open()
    const [one, two, three] = [speak('eve', 2), speak('una', 1), speak('una', 1)]
    await flush()
    await pictures(1)
    await pictures(2)
    one.start()
    await go(LEAD_MS + 80)
    await say(up(EVE), loading(LIN))
    expect(face.of('eve').due()?.job).toBe(1)
    expect([face.of('una').busy(), face.of('una').mood(), face.of('una').loud()]).toEqual([false, 'neutral', null])
    one.end()
    two.start()
    await go(200)
    // Heard to its end, by nobody that is seen.
    expect([face.of('lin').due(), face.of('lin').doing(), face.of('lin').loud(), face.of('eve').doing()]).toEqual([null, 'rest', null, 'rest'])
    asked.length = 0
    await say(up(EVE), up(LIN))
    three.piece.soon?.()
    await flush()
    expect(spoken()).toEqual([])
    const line = speak('lin', 0.5)
    await flush()
    expect(spoken()).toHaveLength(1)
    expect(spoken()[0]).toMatch(/avatar=lin$/)
    line.piece.drop()
  })

  it('in the other place keeps all that is there of it, in the middle of a word', async () => {
    await open()
    const [one, two] = [speak('eve', 2), speak('una', 1)]
    await flush()
    await pictures(1, 20)
    await pictures(2)
    one.start()
    await go(LEAD_MS + 80)
    status = { ...status, selected: 'una', double: { on: true, second: 'eve' } }
    await face.look()
    expect(face.view()).toMatchObject({ state: 'ready', face: { id: 'una' }, second: { state: 'ready', face: { id: 'eve' } } })
    await say(up(UNA), up(EVE))
    await go(200)
    expect([face.of('eve').due()?.job, face.of('eve').doing(), face.of('una').busy()]).toEqual([1, 'speaking', true])
    one.end()
    two.start()
    await go(LEAD_MS + 40)
    // Without a name it is about the first, who is another one now.
    expect([face.of('una').due()?.job, face.due()?.job]).toEqual([2, 2])
    expect(spoken()).toHaveLength(2)
    // The drawing has gone along as well.
    face.wink('eve')
    expect([boxes.eve.winks, boxes.una.winks]).toEqual([1, 0])
  })

  it('is alone when the second is not wanted any more, with or without a stream', async () => {
    await open()
    const line = speak('eve', 1)
    await flush()
    await say(up(EVE), null)
    await pictures(1)
    line.start()
    await go(LEAD_MS + 40)
    expect([face.view().second, face.due()?.job]).toEqual([null, 1])

    await say(up(EVE), up(UNA))
    stream?.close()
    await flush()
    status = { ...status, double: { on: false, second: 'una' } }
    await face.look()
    expect(face.view().second).toBeNull()
  })
})

describe('between what is said', () => {
  it('the one who is to answer looks as if it thought, or both while nobody knows who does', async () => {
    await open()
    const looks = (): unknown[] => ['eve', 'una'].map(id => [face.of(id).mood(), face.of(id).doing()])
    face.think(true)
    await pass(THINK_MS)
    expect(looks()).toEqual([['thinking', 'thinking'], ['thinking', 'thinking']])
    face.think(true, 'una')
    expect(looks()).toEqual([['neutral', 'rest'], ['thinking', 'thinking']])
    face.think(false)
    expect(looks()).toEqual([['neutral', 'rest'], ['neutral', 'rest']])
  })

  it('they nod in turn, and only the one who speaks winks', async () => {
    await open()
    for (let time = 0; time < 3; time += 1) {
      face.nod()
      // Another one right after it is too much.
      face.nod()
      await pass(NOD_APART_MS)
    }
    expect([boxes.eve.nods, boxes.una.nods]).toEqual([2, 1])
    speak('una', 1).start()
    face.wink('una')
    face.wink('lin')
    expect([boxes.eve.winks, boxes.una.winks]).toEqual([0, 1])
  })
})

describe('how a face feels', () => {
  /** Let time pass with what draws the faces doing at once what it is told to. */
  const live = async (ms: number, each: () => void = () => undefined): Promise<void> => {
    for (let left = ms; left > 0; left -= 20) {
      await go(20)
      for (const id of ['eve', 'una'] as const) {
        face.of(id).due()
        boxes[id].worn = face.of(id).mood()
      }
      each()
    }
  }
  const moods = (): FaceMood[] => ['eve', 'una'].map(id => face.of(id).mood())
  /** Have a sentence said and heard to its end. */
  const say = async (by: 'eve' | 'una', seconds: number, mood: FaceMood): Promise<void> => {
    const line = speak(by, seconds, mood)
    await flush()
    await pictures(jobs(), Math.round(seconds * 25))
    line.start()
    await live(seconds * 1_000)
    line.end()
  }
  const jobs = (): number => Number(spoken().at(-1)?.split(' ')[0])
  const wordsOf = (job: number): string => (spoken().find(line => line.startsWith(`${job} `)) ?? '').replace(/^\d+ (base=\d+ )?/, '')

  it('is as strong at the end of a sentence as at its beginning, stays for a moment, and is gone then', async () => {
    await open()
    await say('eve', 5, 'smile')
    expect(moods()).toEqual(['smile', 'neutral'])
    await live(LINGER_MS - 40)
    expect(moods()).toEqual(['smile', 'neutral'])
    await live(60)
    expect(moods()).toEqual(['neutral', 'neutral'])
    // The service is told of a mood and of another one, and never of how much.
    expect(wordsOf(jobs())).toBe('mood=smile from=smile avatar=eve')
  })

  it('stays for that moment while the other one talks, too, who feels as it does itself', async () => {
    await open()
    await say('eve', 1, 'smile')
    await live(SILENCE_MS)
    const line = speak('una', 4, 'thinking')
    await flush()
    line.start()
    await live(500)
    expect(moods()).toEqual(['smile', 'thinking'])
    await live(1_000)
    expect(moods()).toEqual(['neutral', 'thinking'])
    await live(2_000)
    line.end()
    expect(moods()).toEqual(['neutral', 'thinking'])
  })

  it('turns to a mood in the silence before the words, which come no later for it', async () => {
    /** When the sound may go, when the face begins to turn, and what the sentence begins on. */
    interface Begins {
      readonly heard: number
      readonly turned: number | undefined
      readonly words: string
    }
    const begins = async (isReady: boolean): Promise<Begins> => {
      await open()
      await say('eve', 0.4, 'neutral')
      await live(5_000)
      boxes.eve.isReady = isReady
      const from = Date.now()
      const line = speak('eve', 1, 'thinking')
      let turned: number | undefined
      await flush()
      const job = jobs()
      await live(400, () => { if (moods()[0] === 'thinking') turned ??= Date.now() - from })
      await pictures(job, 25)
      const heard = line.heard() ? Date.now() - from : NaN
      line.start()
      expect(moods()[0]).toBe('thinking')
      line.end()
      for (const end of ends.splice(0).reverse()) end()
      return { heard, turned, words: wordsOf(job) }
    }
    const [now, late] = [await begins(true), await begins(false)]
    expect(now.turned).toBeLessThanOrEqual(40)
    // What it has turned to is what the first picture shows.
    expect(now.words).toBe('mood=thinking from=thinking avatar=eve')
    // Its clip is not there yet: with the first sound.
    expect(late.turned).toBeUndefined()
    expect(late.words).toBe('mood=thinking from=neutral avatar=eve')
    expect(now.heard).toBe(late.heard)
  })

  it('knows that silence behind the other voice as well, and has its clip made ready for it', async () => {
    await open()
    const line = speak('eve', 2, 'neutral')
    await flush()
    line.start()
    speak('una', 1, 'smile')
    speak('una', 1, 'thinking')
    await flush()
    const job = jobs()
    expect([wordsOf(job - 1), wordsOf(job)]).toEqual(['mood=smile from=smile avatar=una', 'mood=thinking from=smile avatar=una'])
    // Before the other one has finished, and not long before.
    expect(face.of('una').next()).toBeUndefined()
    await live(1_200)
    expect([face.of('una').next(), face.of('eve').next()]).toEqual(['smile', undefined])
    await live(800)
    line.end()
    expect(moods()).toEqual(['neutral', 'smile'])
  })

  it('has nothing of the mood of the other one', async () => {
    await open()
    for (const by of ['eve', 'una'] as const) {
      const line = speak(by, 4, 'smile')
      await flush()
      await pictures(jobs(), 100)
      line.start()
      const other = by === 'eve' ? 'una' : 'eve'
      await live(1_500)
      await live(2_500, () => { expect(face.of(other).mood()).toBe('neutral') })
      expect([face.of(other).doing(), face.of(other).told(), face.of(other).loud()]).toEqual(['rest', null, null])
      line.end()
      await live(SILENCE_MS)
    }
  })
})

describe('who listens', () => {
  const whom = (): unknown[] => ['eve', 'una'].map(id => face.of(id).listens())

  it('to the user is one of two, the other one the next time, and nobody while something is said', async () => {
    await open()
    expect(whom()).toEqual([null, null])
    face.hear(true)
    face.hear(true)
    expect(whom()).toEqual(['user', null])
    face.hear(false)
    expect(whom()).toEqual([null, null])
    face.hear(true)
    expect(whom()).toEqual([null, 'user'])
    // They talk into what an avatar says: that one goes on for a moment.
    const line = speak('eve', 1)
    line.start()
    expect(whom()).toEqual([null, 'other'])
    line.end()
    expect(whom()).toEqual([null, 'user'])
  })

  it('to the other avatar is whoever does not talk, also in the short pauses of what that one says', async () => {
    await open()
    const line = speak('una', 1)
    line.start()
    expect(whom()).toEqual(['other', null])
    line.end()
    expect(whom()).toEqual(['other', null])
    await pass(1_000)
    expect(whom()).toEqual([null, null])
  })

  it('is the one avatar there is, to the user, and to nobody else', async () => {
    status = { ...status, double: { on: false, second: '' } }
    ends.push(face.open())
    await flush()
    await hello()
    await say(up(EVE), null)
    ends.push(face.stand())
    for (let time = 0; time < 2; time += 1) {
      face.hear(true)
      expect(face.listens()).toBe('user')
      face.hear(false)
    }
    const only = face.follow(wav(1))
    const cue = only.cue({ onStart: () => undefined, onEnd: () => undefined })
    cue.onStart(clock, 0)
    expect(face.listens()).toBeNull()
    cue.onEnd()
    expect(face.listens()).toBeNull()
  })

  it('nods to the end of a sentence of the other one now and then, seldom, and not when it is to speak itself', async () => {
    await open()
    const nods = (): number[] => [boxes.eve.nods, boxes.una.nods]
    const ended = async (): Promise<void> => {
      const line = speak('eve', 1)
      line.start()
      await go(1_000)
      line.end()
    }
    await ended()
    expect(nods()).toEqual([0, 0])
    chance = 0
    await ended()
    expect(nods()).toEqual([0, 1])
    // Not again so soon, and not to the user either.
    await ended()
    face.nod()
    expect(nods()).toEqual([0, 1])
    await pass(AGREE_APART_MS)
    const line = speak('eve', 1)
    speak('una', 1)
    line.start()
    await go(1_000)
    line.end()
    expect(nods()).toEqual([0, 1])
  })
})

describe('in Light mode', () => {
  /** What is seen of a mouth: every second picture, and where it belongs. */
  const mouths = async (job: number, count = 4): Promise<void> => {
    for (let n = 0; n < count; n += 2) {
      stream?.enqueue(record({ type: 'frame', job, n, base: n, side: 640, at: [160, 320, 320, 160] }, Uint8Array.of(0x52, 0x49, 0x46, 0x46)))
    }
    await flush()
  }
  const begin = async (): Promise<void> => {
    light = true
    ends.push(face.open())
    await flush()
    await hello({ double: true, light: true })
    await say(up(EVE), up(UNA))
    ends.push(face.stand(), face.stand(2))
    asked.length = 0
  }

  /** The sentences that were sent, each once: its number, where it begins in its clip, and whose it is. */
  const sent = (): string[] => [...new Set(spoken().map(line => line.replace(/ part=\d+ of=\d+/, '')))]
  const attach = (): void => { ends.push(face.of('eve').attach(boxes.eve), face.of('una').attach(boxes.una)) }

  it('what one says is sent small, and begins in its own clip where it will be heard, when they take turns', async () => {
    await begin()
    attach()
    const lines = [speak('eve', 0.6), speak('una', 0.8), speak('eve', 1), speak('eve', 0.4)]
    await flush()
    // Nothing waits for a picture, and no mouth begins before its sound: what is between them is the silence alone.
    expect(lines.map(line => line.heard())).toEqual([true, true, true, true])
    const second = LEAD_MS + 600 + SILENCE_MS
    const third = second + 800 + SILENCE_MS
    expect(sent()).toEqual([
      `1 base=${boxes.eve.at(LEAD_MS)} avatar=eve`,
      `2 base=${boxes.una.at(second)} avatar=una`,
      `3 base=${boxes.eve.at(third)} avatar=eve`,
      '4 avatar=eve',
    ])
    expect(spoken().find(line => line.startsWith('2 '))).toContain('part=0 of=2')
    expect(asked.every(line => line.startsWith('speak'))).toBe(true)
  })

  it('only the mouth of the one who talks moves, and the server hears of that one', async () => {
    await begin()
    attach()
    const lines = [speak('eve', 0.4), speak('una', 0.4)]
    await flush()
    await mouths(1)
    await mouths(2)
    const [eve, una] = [face.of('eve'), face.of('una')]
    lines[0]?.start()
    // The picture is decoded as its time comes.
    eve.due()
    await go(40)
    expect([eve.due()?.job, eve.doing(), una.due(), una.doing()]).toEqual([1, 'speaking', null, 'rest'])
    expect(eve.due()?.mouth?.patch).toEqual({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 })
    await go(400)
    lines[0]?.end()
    await go(SILENCE_MS)
    lines[1]?.start()
    una.due()
    await go(40)
    expect([eve.due(), eve.doing(), una.due()?.job, una.doing()]).toEqual([null, 'rest', 2, 'speaking'])
    await pass(3_000)
    // What sounds is the second one's by then, though the first had the word before.
    expect(receipts.at(-1)).toMatchObject({ at: { job: 2 }, jobs: [2], last: 2 })
    expect(receipts.map(({ at }) => at?.job)).toContain(1)
  })

  it('is no more on the line between what is said than with one', async () => {
    await begin()
    attach()
    await pass(60_000)
    expect([asked, receipts]).toEqual([[], []])
  })

  it('nothing is drawn for the one without small files, and the other one goes on', async () => {
    await begin()
    const { light: _light, ...large } = UNA
    await say(up(EVE), up(large))
    attach()
    const lines = [speak('una', 0.4), speak('eve', 0.4)]
    await flush()
    expect([sent(), lines.map(line => line.heard())]).toEqual([[`1 base=${boxes.eve.at(LEAD_MS + 400 + SILENCE_MS)} avatar=eve`], [true, true]])
    // They are made in the middle of the talk: what it says from then on is drawn.
    await say(up(EVE), up(UNA))
    await flush()
    expect(sent().some(line => line.endsWith('avatar=una'))).toBe(true)
  })

  it('the second is drawn from when its clip is there, however long after the first that is', async () => {
    await begin()
    ends.push(face.of('eve').attach(boxes.eve))
    const lines = [speak('eve', 0.6), speak('una', 0.8)]
    await flush()
    expect([sent().length, lines.map(line => line.heard())]).toEqual([1, [true, true]])
    ends.push(face.of('una').attach(boxes.una))
    await flush()
    expect(sent()).toEqual([`1 base=${boxes.eve.at(LEAD_MS)} avatar=eve`, `2 base=${boxes.una.at(LEAD_MS + 600 + SILENCE_MS)} avatar=una`])
  })

  it('another one in the second place in the middle of a line leaves the first at its word', async () => {
    await begin()
    attach()
    const lines = [speak('eve', 1), speak('una', 0.8)]
    await flush()
    await mouths(1, 20)
    lines[0]?.start()
    face.of('eve').due()
    await go(80)
    await say(up(EVE), up(LIN))
    expect([face.of('eve').due()?.job, face.view().second?.face.id, face.of('una').busy()]).toEqual([1, 'lin', false])
    asked.length = 0
    ends.push(face.of('lin').attach(new Drawing(9_000)))
    speak('lin', 0.5)
    await flush()
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toMatch(/^3 base=9\d+ avatar=lin$/)
  })
})
