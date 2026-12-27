// @vitest-environment jsdom
// What the page and the server say to each other about two and three avatars: the events of a talk, what is reported back over a line
// that loses things, the models of the others, and which are chosen. An older server knows nothing of it, and
// is asked and read as before. Only the server and the line are played.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaceInfo } from '../../page/voice-face-host.ts'
import type { HostEvent } from '../../page/voice-live-host.ts'
import type { Fetch } from '../../page/voice-local.ts'
import { DEFAULT_VOICE_SETTINGS, saveVoiceSettings } from '../../page/voice-settings.ts'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => true, isRemoteHostname: () => true }))

/** The modules of a page that has just been loaded: they remember which way got through, and who the avatars are. */
async function load() {
  vi.resetModules()
  const [host, faces, pair, murmur] = await Promise.all([
    import('../../page/voice-live-host.ts'), import('../../page/voice-face-host.ts'), import('../../page/voice-face-pair.ts'),
    import('../../page/voice-live-murmur.ts'),
  ])
  return { ...host, ...faces, ...pair, ...murmur }
}
let page: Awaited<ReturnType<typeof load>>

const store = (lightMode: boolean): void => { saveVoiceSettings(window.localStorage, { ...DEFAULT_VOICE_SETTINGS, lightMode }) }
const json = (body: unknown, status = 200): Response => Response.json(body, { status })
const pass = async (ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms) }
const EVE = { place: 1, avatar: 'eve', voice: 'af_heart' } as const

/** A server that answers in turn, the last answer for good, and what it was asked. */
function asked(...answers: (() => Promise<Response> | Response)[]) {
  const requests: { line: string; body: unknown }[] = []
  const fetchFn = (async (url: string, init?: RequestInit) => {
    requests.push({ line: `${init?.method ?? 'GET'} ${url}`, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    const answer = answers.length > 1 ? answers.shift() : answers[0]
    return (answer ?? (() => json({ ok: true })))()
  }) as Fetch
  return { fetchFn, requests }
}
const lost = (): Promise<Response> => Promise.reject(new TypeError('Load failed'))

beforeEach(async () => {
  store(false)
  page = await load()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('the events of a talk', () => {
  const read = (type: HostEvent['type'], data: unknown): HostEvent | undefined => page.parseHostEvent(type, JSON.stringify(data)) ?? undefined

  it('say who has a sentence or a sound, and which turn it goes on from', () => {
    expect(read('sentence', { turn: 2, index: 0, text: 'Yes.', source: 'reply', mood: 'smile', ...EVE, follows: 1 }))
      .toEqual({ type: 'sentence', turn: 2, index: 0, text: 'Yes.', source: 'reply', mood: 'smile', by: EVE, follows: 1 })
    expect(read('sound', { turn: 2, index: 0, source: 'reply', avatar: 'una', file: 'laugh-1.wav', place: 2, voice: 'am_puck' }))
      .toMatchObject({ sound: { avatar: 'una', file: 'laugh-1.wav' }, by: { place: 2, avatar: 'una', voice: 'am_puck' } })
    expect(read('turn-end', { turn: 2, follows: 1 })).toEqual({ type: 'turn-end', turn: 2, follows: 1 })
  })

  it('say it of the third as well', () => {
    const ida = { place: 3, avatar: 'ida', voice: 'bf_emma' }
    expect(read('sentence', { turn: 3, index: 0, text: 'No.', source: 'reply', ...ida, follows: 2 })).toMatchObject({ by: ida, follows: 2 })
    expect(read('sound', { turn: 3, index: 1, source: 'reply', file: 'sigh-1.wav', ...ida })).toMatchObject({ sound: { avatar: 'ida', file: 'sigh-1.wav' }, by: ida })
  })

  it('say who said what so far, and who has the reply', () => {
    expect(read('conversation', {
      lines: [{ who: 'you', text: 'Hi.' }, { who: 'voice', text: 'Yes.', place: 2, avatar: 'una' }, { who: 'voice', text: 'Before.' }],
      reply: { turn: 4, begun: true, place: 1, avatar: 'eve' },
    })).toEqual({
      type: 'conversation', lines: [{ who: 'you', text: 'Hi.' }, { who: 'voice', text: 'Yes.', avatar: 'una' }, { who: 'voice', text: 'Before.' }],
      reply: { turn: 4, begun: true, avatar: 'eve' },
    })
  })

  it('say nothing of it for one avatar, or in words this page does not know', () => {
    expect(read('sentence', { turn: 2, index: 0, text: 'Yes.', source: 'reply' })).toEqual({ type: 'sentence', turn: 2, index: 0, text: 'Yes.', source: 'reply', mood: 'neutral' })
    for (const place of [0, 4]) expect(read('sentence', { turn: 2, index: 0, text: 'Yes.', source: 'reply', place, avatar: 'x' })).not.toHaveProperty('by')
    expect(read('turn-end', { turn: 2 })).toEqual({ type: 'turn-end', turn: 2 })
  })
})

describe('what the page reports', () => {
  const stream = (): never => { throw new Error('unused') }

  it('is that it can play two, that a turn sounds, and what the user spoke over', async () => {
    const { fetchFn, requests } = asked(() => json({ session: 's1', resumed: false, turn: 9, ok: true }))
    const host = page.createVoiceHost(fetchFn, stream)
    await host.start({ resume: true, double: true })
    await host.sounding('s1', 7)
    await host.interrupt('s1', 7)
    await host.say('s1', 'Wait.', 'It is', false, { cut: 7, dropped: [8, 9] })
    await host.say('s1', 'Go on.', undefined, false, { dropped: [] })
    expect(requests).toEqual([
      { line: 'POST /voice-agent/start', body: { resume: true, double: true } },
      { line: 'POST /voice-agent/sounding', body: { session: 's1', turn: 7 } },
      { line: 'POST /voice-agent/interrupt', body: { session: 's1', turn: 7 } },
      { line: 'POST /voice-agent/say', body: { session: 's1', text: 'Wait.', heard: 'It is', cut: 7, dropped: [8, 9] } },
      { line: 'POST /voice-agent/say', body: { session: 's1', text: 'Go on.' } },
    ])
  })

  describe('in Light mode, over a line that loses things', () => {
    beforeEach(() => { store(true) })

    it('that a turn sounds goes again until it has arrived', async () => {
      const { fetchFn, requests } = asked(lost, lost, () => json({ ok: true }))
      const told = page.createVoiceHost(fetchFn, stream).sounding('s1', 7)
      await pass(10_000)
      await told
      expect(requests.map(one => one.body)).toEqual(Array.from({ length: 3 }, () => ({ session: 's1', turn: 7 })))
    })

    it('goes once more with the same words and the same turns, and not once the host has it', async () => {
      const lines = [{ who: 'you', text: 'Wait.' }]
      const conversation = (said: object[]) => (): Response => new Response(
        `event: conversation\ndata: ${JSON.stringify({ lines: said, reply: { turn: 9, begun: false } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } },
      )
      const facts = { cut: 7, dropped: [8] }
      // Lost on the way there; then the host says twice that it does not have it.
      const first = asked(lost, conversation([]), conversation([]), () => json({ turn: 9 }))
      const again = page.createVoiceHost(first.fetchFn, stream).say('s1', 'Wait.', 'It is', false, facts)
      await pass(5_000)
      expect(await again).toEqual({ turn: 9 })
      const said = first.requests.filter(one => one.line.endsWith('/say'))
      expect(said.map(one => one.body)).toEqual([
        { session: 's1', text: 'Wait.', heard: 'It is', cut: 7, dropped: [8] }, { session: 's1', text: 'Wait.', heard: 'It is', cut: 7, dropped: [8] },
      ])
      // Only the answer lost: the host has it.
      const second = asked(lost, conversation(lines))
      const once = page.createVoiceHost(second.fetchFn, stream).say('s1', 'Wait.', 'It is', false, facts)
      await pass(5_000)
      expect(await once).toMatchObject({ turn: 9 })
      expect(second.requests.filter(one => one.line.endsWith('/say'))).toHaveLength(1)
    })

    it('is given up when what it would say has been said otherwise', async () => {
      const { fetchFn, requests } = asked(lost)
      const over = new AbortController()
      const told = page.createVoiceHost(fetchFn, stream).interrupt('s1', 7, over.signal)
      const ended = told.catch((error: unknown) => (error as Error).name)
      await pass(1_000)
      over.abort()
      expect(await ended).toBe('AbortError')
      const tries = requests.length
      await pass(60_000)
      expect(requests).toHaveLength(tries)
    })
  })
})

describe('the models of the second', () => {
  const choice = (value: string) => ({ value, default: '', options: ['', 'haiku', 'sonnet', 'low'] })
  const one = { frontModel: choice('haiku'), frontEffort: choice(''), workerModel: choice('') }

  it('are read whole or not at all, and two values go out in one request', async () => {
    const { fetchFn, requests } = asked(() => json({ ...one, secondModel: choice('sonnet'), secondEffort: choice('low') }))
    const models = await page.chooseVoiceModels(fetchFn, { frontModel: 'sonnet', secondModel: 'haiku' })
    expect([models.secondModel?.value, models.secondEffort?.value]).toEqual(['sonnet', 'low'])
    expect(requests).toEqual([{ line: 'POST /voice-agent/config?double=1&triple=1', body: { frontModel: 'sonnet', secondModel: 'haiku' } }])
    const older = await page.fetchVoiceModels(asked(() => json({ ...one, secondModel: choice('sonnet') })).fetchFn)
    expect(older).not.toHaveProperty('secondModel')
    const second = { secondModel: choice('sonnet'), secondEffort: choice('') }
    const three = await page.fetchVoiceModels(asked(() => json({ ...one, ...second, thirdModel: choice('opus'), thirdEffort: choice('low') })).fetchFn)
    expect([three.thirdModel?.value, three.thirdEffort?.value]).toEqual(['opus', 'low'])
    const two = await page.fetchVoiceModels(asked(() => json({ ...one, ...second, thirdModel: choice('opus') })).fetchFn)
    expect([two.secondModel?.value, 'thirdModel' in two]).toEqual(['sonnet', false])
  })
})

describe('which are chosen', () => {
  const faces = [['eve', 'Eve'], ['una', 'Una'], ['ida', 'Ida']].map(([id, name]) => ({
    id, name, colour: '#b5e0ff', kind: 'image', width: 768, height: 1024, frames: 1,
  }))
  const status = (more: object = {}): object => ({ shown: true, state: 'ready', message: '', selected: 'eve', faces, preparing: null, problem: '', ...more })
  const double = { on: true, second: 'una', voice: 'am_puck', possible: true }
  const face = (id: string): FaceInfo | null => page.getAvatars().faces.find(one => one.id === id) ?? null

  it('is asked for with every request that is answered with the status, by place, by chance and as a whole', async () => {
    const { fetchFn, requests } = asked(() => json(status({ double })))
    const host = page.createFaceHost(fetchFn)
    expect((await host.status()).double).toEqual(double)
    await host.select('eve')
    await host.select('una', 2)
    await host.talkers(1)
    await host.random()
    await host.show(false)
    expect(requests).toEqual([
      { line: 'GET /voice-face/status?double=1&triple=1', body: undefined },
      { line: 'POST /voice-face/select?double=1&triple=1', body: { id: 'eve' } },
      { line: 'POST /voice-face/select?double=1&triple=1', body: { id: 'una', place: 2 } },
      { line: 'POST /voice-face/select?double=1&triple=1', body: { double: false } },
      { line: 'POST /voice-face/select?double=1&triple=1', body: { random: true } },
      { line: 'POST /voice-face/show?double=1&triple=1', body: { shown: false } },
    ])
  })

  it('is asked for as a number once the server has said that it knows of three', async () => {
    const triple = { on: true, third: 'ida', voice: 'bf_emma', possible: true }
    const { fetchFn, requests } = asked(() => json(status({ double, triple })))
    const host = page.createFaceHost(fetchFn)
    // It was asked with both words, so the first answer says it.
    expect((await host.status()).triple).toEqual(triple)
    for (const count of [3, 2, 1] as const) await host.talkers(count)
    await host.select('ida', 3)
    expect(requests.slice(1).map(({ body }) => body)).toEqual([{ avatars: 3 }, { avatars: 2 }, { avatars: 1 }, { id: 'ida', place: 3 }])
  })

  it('is known to the whole page as three, and as the two that are left where the third is not known', async () => {
    const triple = { on: true, third: 'ida', voice: 'bf_emma', possible: true }
    const names = async (more: object): Promise<string[] | undefined> => {
      await page.createFaceHost(asked(() => json(status({ double, triple: { ...triple, ...more } }))).fetchFn, page.noteAvatars).status()
      return page.speakersOf(face('eve'))?.map(one => one.name)
    }
    expect([await names({}), page.talkersOf(page.getAvatars())]).toEqual([['Eve', 'Una', 'Ida'], 3])
    expect([page.isInPlace(3, 'ida', face('eve')), page.isInPlace(3, 'una', face('eve'))]).toEqual([true, false])
    expect([await names({ third: '' }), page.talkersOf(page.getAvatars())]).toEqual([['Eve', 'Una'], 3])
    // For a moment the same one can have two places here.
    expect(await names({ third: 'una' })).toBeUndefined()
    expect([await names({ on: false }), page.talkersOf(page.getAvatars()), page.isInPlace(3, 'ida', face('eve'))]).toEqual([['Eve', 'Una'], 2, false])
  })

  it('is known to the whole page, with names and colours', async () => {
    const told = vi.fn()
    const stop = page.subscribeAvatars(told)
    await page.createFaceHost(asked(() => json(status({ double }))).fetchFn, page.noteAvatars).status()
    expect(page.speakersOf(face('eve'))?.map(one => [one.name, one.colour])).toEqual([['Eve', '#b5e0ff'], ['Una', '#b5e0ff']])
    // One who has no place any more is still named, in what was said before.
    expect([page.speakerWith('ida')?.name, page.speakerWith('nobody')]).toEqual(['Ida', undefined])
    expect([page.isInPlace(1, 'eve', face('eve')), page.isInPlace(2, 'una', face('eve')), page.isInPlace(2, 'ida', face('eve'))]).toEqual([true, true, false])
    await page.createFaceHost(asked(() => json(status({ double }))).fetchFn, page.noteAvatars).status()
    expect(told).toHaveBeenCalledTimes(1)
    stop()
  })

  it.each([
    ['one is chosen', { double: { ...double, on: false } }],
    ['a place is empty', { double: { ...double, second: '' } }],
    ['the second has just become the first', { double: { ...double, second: 'eve' } }],
    ['the server knows of one only', {}],
  ])('is one while %s', async (_name, more) => {
    const read = await page.createFaceHost(asked(() => json(status(more))).fetchFn, page.noteAvatars).status()
    expect(page.speakersOf(face('eve'))).toBeNull()
    if (!('double' in more)) expect(read).not.toHaveProperty('double')
  })

  it('may have any of them say mm-hm, and nobody else', () => {
    const murmur = (...others: string[]): boolean => {
      const one = page.createMurmur({
        load: () => ({ readyState: 4, volume: 1, play: () => Promise.resolve(), pause: () => undefined }),
        volume: () => 1, avatar: () => 'eve', others: () => others,
      })
      one.take({ avatar: 'una', file: 'mmhm-1.wav' })
      return one.play()
    }
    expect([murmur('una'), murmur('ida', 'una'), murmur('ida'), murmur('')]).toEqual([true, true, false, false])
    expect(murmur()).toBe(false)
  })
})
