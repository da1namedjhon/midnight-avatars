// @vitest-environment jsdom
// Three avatars in the voice settings, against a server that keeps what is chosen as the real one does: when Triple is there to
// be chosen, what becomes of the places when one is, which place each press fills, and that the models stay with
// the places. A server that knows of two at the most has none of it. What holds for two as for three
// is in voice-two-settings.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextPlace, pressOn } from '../../page/VoiceFacePlaces.tsx'

vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => false, isRemoteHostname: () => false }))

const NOVA = { id: 'nova', kind: 'image', width: 640, height: 640, frames: 1, voice: 'af_heart', effect: '', persona: '', name: 'Nova', colour: '#ff8f45' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', voice: 'bf_emma', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', voice: 'am_puck', colour: '#ffe08a' }
const UNA = { ...NOVA, id: 'una', name: 'Una', voice: 'am_onyx', colour: '#f3dc8c' }

/** The server, with everything that is chosen in it. */
const host = {
  /** How many avatars it can have talk. */
  most: 3,
  faces: [NOVA, EVE, IDA, UNA] as typeof NOVA[],
  /** Who has the places; those that are not in use are remembered. */
  places: ['nova', '', ''],
  count: 1,
  claude: {} as Record<string, string>,
  posts: [] as { route: string; body: unknown }[],
}
const json = (body: unknown, status = 200): Response => Response.json(body, { status })

function status(query: URLSearchParams): Response {
  const [selected = '', second = '', third = ''] = host.places
  const voices: string[] = []
  for (const id of host.places) {
    const own = host.faces.find(face => face.id === id)?.voice ?? ''
    voices.push(own !== '' && voices.includes(own) ? 'am_adam' : own)
  }
  return json({
    shown: false, state: 'off', message: '', selected, faces: host.faces, preparing: null, problem: '',
    ...query.get('double') === '1' ? { double: { on: host.count > 1, second, voice: voices[1], possible: host.faces.length > 1 } } : {},
    ...query.get('triple') === '1' && host.most > 2 ? { triple: { on: host.count > 2, third, voice: voices[2], possible: host.faces.length > 2 } } : {},
  })
}

function select(body: { id?: string; place?: number; double?: boolean; avatars?: number; random?: boolean }): Response | null {
  if (body.avatars === 3 && host.most < 3) return json({ error: 'There is no such avatar.' }, 404)
  if (body.avatars !== undefined) host.count = body.avatars
  if (body.double !== undefined) host.count = body.double ? Math.max(host.count, 2) : 1
  if (body.random === true) host.places = ['una', 'ida', 'nova']
  if (body.id === undefined) {
    const free = (): string => host.faces.find(face => !host.places.includes(face.id))?.id ?? ''
    for (let at = 1; at < host.count; at += 1) if (host.places[at] === '') host.places[at] = free()
    return null
  }
  // No place stays empty before one that is filled.
  const at = Math.min((body.place ?? 1) - 1, host.places.findIndex((id, one) => id === '' || one === 2))
  const from = host.places.indexOf(body.id)
  if (from >= 0) host.places[from] = host.places[at] ?? ''
  host.places[at] = body.id
  return null
}

function config(query: URLSearchParams): Response {
  const setting = (name: string, options: string[]): object => ({ value: host.claude[name] ?? '', default: 'sonnet', options })
  const [models, efforts] = [['haiku', 'sonnet', 'opus'], ['', 'low', 'high']]
  const of = (place: string): object => ({ [`${place}Model`]: setting(`${place}Model`, models), [`${place}Effort`]: setting(`${place}Effort`, efforts) })
  return json({
    ...of('front'), workerModel: setting('workerModel', ['', 'opus']),
    ...query.get('double') === '1' ? of('second') : {},
    ...query.get('triple') === '1' && host.most > 2 ? of('third') : {},
  })
}

function answer(url: string, init?: RequestInit): Response {
  const [route = '', text = ''] = url.split('?')
  const query = new URLSearchParams(text)
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
  if (init?.method === 'POST') host.posts.push({ route, body })
  switch (route) {
    case '/voice/status': return json({ stt: true, tts: true, voices: ['af_heart', 'bf_emma'], ttsVoice: 'af_heart' })
    case '/voice-face/status': return status(query)
    case '/voice-face/select': return select(body) ?? status(query)
    case '/voice-agent/config':
      Object.assign(host.claude, body)
      return config(query)
    default: return json({ ok: true })
  }
}

async function settle(run: () => void = () => undefined): Promise<void> {
  await act(async () => {
    run()
    for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => { setTimeout(resolve, 0) })
  })
}

/** Open the voice settings on a page that has just been loaded. */
async function open(): Promise<void> {
  vi.resetModules()
  const { VoiceConfig } = await import('../../page/VoiceConfig.tsx')
  const Stage = () => <VoiceConfig anchor={useRef<HTMLButtonElement | null>(null)} onClose={() => undefined} />
  await settle(() => { render(<Stage />) })
}
/** The same with three that talk. */
async function three(...places: string[]): Promise<void> {
  Object.assign(host, { count: 3, places: places.length > 0 ? places : ['nova', 'eve', 'ida'] })
  await open()
}
const sides = (): string[] => within(screen.getByRole('radiogroup', { name: 'In the talk' })).getAllByRole<HTMLInputElement>('radio')
  .map(one => `${one.value}${one.checked ? ' *' : ''}${one.disabled ? ' off' : ''}`)
const side = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>('radio', { name })
const press = (button: HTMLElement): Promise<void> => settle(() => { fireEvent.click(button) })
/** Press on a picture. */
const picture = (name: string): Promise<void> => press(within(screen.getByRole('list', { name: 'Faces' })).getAllByRole('button', { name: new RegExp(`${name}$`) })[0] as HTMLElement)
/** Who has each place, and which of them is marked. */
const places = (): string[] => screen.queryAllByRole('button', { name: /^(First|Second|Third) place: / })
  .map(one => `${(one.getAttribute('aria-label') ?? '').replace(' place', '')}${one.getAttribute('aria-pressed') === 'true' ? ' *' : ''}`)
/** The numbers on the pictures in use. */
const used = (): (string | undefined)[] => within(screen.getByRole('list', { name: 'Faces' })).getAllByRole('button')
  .filter(one => one.getAttribute('aria-pressed') === 'true').map(one => one.textContent.replace(/\D/g, ''))
const posts = (route: string): unknown[] => host.posts.filter(one => one.route === route).map(one => one.body)
const selects = (): unknown[] => posts('/voice-face/select')
const menu = (name: string): HTMLSelectElement => screen.getByRole<HTMLSelectElement>('combobox', { name })
const models = (): string[] => ['first', 'second', 'third'].map(place => menu(`Talking model, ${place} place`).value)
const choose = (name: string, value: string): Promise<void> => settle(() => { fireEvent.change(menu(name), { target: { value } }) })
const isSaid = (text: RegExp | string): boolean => screen.queryAllByText(text).length > 0

beforeAll(async () => { await import('../../page/VoiceConfig.tsx') }, 60_000)

beforeEach(() => {
  Object.assign(host, {
    most: 3, faces: [NOVA, EVE, IDA, UNA], places: ['nova', '', ''], count: 1, posts: [],
    // As a server has it on which nothing was chosen yet.
    claude: { frontModel: 'opus', secondModel: 'sonnet', thirdModel: 'sonnet' },
  })
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url, init))))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Triple', () => {
  it('fills the places that are empty, marks the third, and the ones before keep who they have', async () => {
    host.places = ['nova', 'ida', '']
    await open()
    expect([sides(), places()]).toEqual([['single *', 'double', 'triple'], []])
    await press(side('Triple'))
    expect(selects()).toEqual([{ avatars: 3 }])
    expect([sides(), places(), used().sort()]).toEqual([['single', 'double', 'triple *'], ['First: Nova', 'Second: Ida', 'Third: Eve *'], ['1', '2', '3']])
    expect(isSaid('The next avatar you press comes third.')).toBe(true)
  })

  it('goes over to two and to one and back, and remembers who the third was', async () => {
    await three()
    await press(side('Double'))
    expect([sides(), places()]).toEqual([['single', 'double *', 'triple'], ['First: Nova', 'Second: Eve *']])
    await press(side('Single'))
    expect([sides(), places(), used()]).toEqual([['single *', 'double', 'triple'], [], ['']])
    await press(side('Triple'))
    expect(places()).toEqual(['First: Nova', 'Second: Eve', 'Third: Ida *'])
    expect(selects()).not.toContainEqual({ double: true })
  })

  it.each([
    [2, ['single *', 'double', 'triple off'], 'Three avatars are needed for this. Add more first.'],
    [1, ['single *', 'double off', 'triple off'], 'Three avatars are needed for this. Add more first.'],
  ])('cannot be chosen with %d avatars, and says why', async (count, shown, why) => {
    host.faces = host.faces.slice(0, count)
    await open()
    expect([sides(), side('Triple').closest('label')?.title]).toEqual([shown, why])
  })

  it('is not there with a server that knows of two at the most, which is asked for two as ever', async () => {
    host.most = 2
    await open()
    expect(sides()).toEqual(['single *', 'double'])
    await press(side('Double'))
    expect([selects(), sides(), places()]).toEqual([[{ double: true }], ['single', 'double *'], ['First: Nova', 'Second: Eve *']])
    await picture('Ida')
    expect(places()).toEqual(['First: Nova *', 'Second: Ida'])
    await press(side('Single'))
    expect(selects().at(-1)).toEqual({ double: false })
  })
})

describe('a press on a picture', () => {
  it('fills the marked place and marks the next, round from the third to the first', async () => {
    await three('nova', 'eve', 'ida')
    expect(places()).toEqual(['First: Nova', 'Second: Eve', 'Third: Ida *'])
    await picture('Una')
    expect([selects(), places()]).toEqual([[{ id: 'una', place: 3 }], ['First: Nova *', 'Second: Eve', 'Third: Una']])
    await picture('Ida')
    expect([selects().at(-1), places()]).toEqual([{ id: 'ida' }, ['First: Ida', 'Second: Eve *', 'Third: Una']])
    expect(isSaid('The next avatar you press comes second.')).toBe(true)
    await picture('Nova')
    expect([selects().at(-1), places()]).toEqual([{ id: 'nova', place: 2 }, ['First: Ida', 'Second: Nova', 'Third: Una *']])
  })

  it('on one in another place has the two change places, the third of them stays, and so do the models of all places', async () => {
    host.claude = { frontModel: 'opus', secondModel: 'sonnet', thirdModel: 'haiku' }
    await three()
    await picture('Nova')
    expect(selects()).toEqual([{ id: 'nova', place: 3 }])
    expect([places(), isSaid('Ida and Nova have changed places.')]).toEqual([['First: Ida', 'Second: Eve', 'Third: Nova *'], true])
    expect([models(), posts('/voice-agent/config')]).toEqual([['opus', 'sonnet', 'haiku'], []])
  })

  it('for the third place while the second is empty shows the avatar where the server has put it', async () => {
    await three('nova', '', '')
    expect(places()).toEqual(['First: Nova', 'Second: empty *', 'Third: empty'])
    expect(isSaid('Press the second avatar below. Until then Nova talks alone.')).toBe(true)
    await press(screen.getByRole('button', { name: 'Third place: empty' }))
    await picture('Una')
    expect(selects()).toEqual([{ id: 'una', place: 3 }])
    expect(places().map(one => one.replace(' *', ''))).toEqual(['First: Nova', 'Second: Una', 'Third: empty'])
  })

  it.each([
    ['c', 3, 'nothing'], ['a', 3, 'swap'], ['b', 1, 'swap'], ['d', 3, 'fill'], ['d', 2, 'fill'],
  ] as const)('on %s with place %d marked, of a, b and c, is a %s', (id, marked, comes) => {
    expect(pressOn(id, ['a', 'b', 'c'], marked)).toBe(comes)
  })

  it('has the next place behind each, among those in use', () => {
    expect([nextPlace(1, 3), nextPlace(2, 3), nextPlace(3, 3), nextPlace(1, 2), nextPlace(2, 2)]).toEqual([2, 3, 1, 2, 1])
  })
})

describe('the same voice', () => {
  it('is said of each that gets another one, with whose it has', async () => {
    host.faces = [NOVA, EVE, { ...IDA, voice: EVE.voice }, UNA]
    await three()
    expect(isSaid('Eve and Ida have the same voice. Ida gets another one in this talk.')).toBe(true)
    expect(screen.queryAllByText(/have the same voice/)).toHaveLength(1)
  })
})

describe('the models of the three', () => {
  it('are shown as the server has them where nothing was chosen, and a choice is kept for its place only', async () => {
    await three()
    expect(models()).toEqual(['opus', 'sonnet', 'sonnet'])
    await choose('Talking model, third place', 'haiku')
    await choose('Talking effort, third place', 'low')
    expect(posts('/voice-agent/config')).toEqual([{ thirdModel: 'haiku' }, { thirdEffort: 'low' }])
    expect(models()).toEqual(['opus', 'sonnet', 'haiku'])
    // Another avatar in that place talks with what is chosen for it.
    await picture('Una')
    expect([models(), menu('Talking effort, third place').value]).toEqual([['opus', 'sonnet', 'haiku'], 'low'])
  })
})

describe('others by chance', () => {
  it('are asked for by the button of the talk, which says that it is about three', async () => {
    await three()
    const { ShuffleFaceButton } = await import('../../page/VoiceTalk.tsx')
    await settle(() => { render(<ShuffleFaceButton />) })
    const button = screen.getByRole('button', { name: 'Random avatars' })
    expect(button.title).toBe('Switch to three other avatars by chance, with their voices')
    await press(button)
    expect([selects(), places()]).toEqual([[{ random: true }], ['First: Una', 'Second: Ida', 'Third: Nova *']])
  })
})
