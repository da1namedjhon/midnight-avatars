// @vitest-environment jsdom
// Two avatars in the voice settings, against a server that keeps what is chosen as the real one does: how one becomes two,
// which place a press on a picture fills, what goes with an avatar that changes its place, and what the page says about it.
// A server that knows of one avatar only has none of it.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { pressOn } from '../../page/VoiceFacePlaces.tsx'

const page = vi.hoisted(() => ({ phone: false }))
vi.mock('../../page/remote-page.ts', () => ({ isRemotePage: () => page.phone, isRemoteHostname: () => page.phone }))

const NOVA = { id: 'nova', kind: 'image', width: 640, height: 640, frames: 1, voice: 'af_heart', effect: '', persona: '', name: 'Nova', colour: '#ff8f45' }
const EVE = { ...NOVA, id: 'eve', name: 'Eve', voice: 'bf_emma', colour: '#b5e0ff' }
const IDA = { ...NOVA, id: 'ida', name: 'Ida', voice: 'am_puck', colour: '#ffe08a' }

/** The server, with everything that is chosen in it. */
const host = {
  /** Whether it is one from before two avatars. */
  isOld: false,
  faces: [NOVA, EVE, IDA] as typeof NOVA[],
  first: 'nova',
  second: '',
  on: false,
  claude: {} as Record<string, string>,
  refuses: '',
  posts: [] as { route: string; body: unknown }[],
}
const json = (body: unknown, status = 200): Response => Response.json(body, { status })

function status(isAsked: boolean): Response {
  const [first, second] = [host.first, host.second].map(id => host.faces.find(face => face.id === id))
  const voice = second === undefined ? '' : second.voice === first?.voice ? 'am_adam' : second.voice
  return json({
    shown: false, state: 'off', message: '', selected: host.first, faces: host.faces, preparing: null, problem: '',
    ...isAsked && !host.isOld ? { double: { on: host.on, second: host.second, voice, possible: host.faces.length > 1 } } : {},
  })
}
/** Another one than these two, by a chance that is always the same. */
const other = (...ids: string[]): string => host.faces.find(face => !ids.includes(face.id))?.id ?? ''

function select(body: { id?: string; place?: number; double?: boolean; random?: boolean }): Response | null {
  if ((body.double === true || body.random === true) && host.faces.length < 2) return json({ error: 'Two avatars are needed.' }, 409)
  if (body.double !== undefined) {
    host.on = body.double
    if (host.on && host.second === '') host.second = other(host.first)
  }
  if (body.random === true) {
    const first = other(host.first, host.second)
    Object.assign(host, { first, second: other(first, host.second) })
  }
  if (body.id === undefined) return null
  const { first, second } = host
  if (body.place === 2) Object.assign(host, body.id === first ? { first: second, second: first } : { second: body.id })
  else Object.assign(host, body.id === second ? { first: second, second: first } : { first: body.id })
  return null
}

function config(isAsked: boolean): Response {
  const setting = (name: string, options: string[]): object => ({ value: host.claude[name] ?? '', default: 'haiku', options })
  const [models, efforts] = [['haiku', 'sonnet'], ['', 'low', 'high']]
  return json({
    frontModel: setting('frontModel', models), frontEffort: setting('frontEffort', efforts), workerModel: setting('workerModel', ['', 'opus']),
    ...isAsked && !host.isOld ? { secondModel: setting('secondModel', models), secondEffort: setting('secondEffort', efforts) } : {},
  })
}

function answer(url: string, init?: RequestInit): Response {
  const [route = '', query = ''] = url.split('?')
  const isAsked = new URLSearchParams(query).get('double') === '1'
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
  if (init?.method === 'POST') {
    host.posts.push({ route, body })
    if (host.refuses === route) return json({ error: 'The choice could not be saved.' }, 500)
  }
  switch (route) {
    case '/voice/status': return json({ stt: true, tts: true, voices: ['af_heart', 'bf_emma'], ttsVoice: 'af_heart' })
    case '/voice-face/status': return status(isAsked)
    case '/voice-face/select': return select(body) ?? status(isAsked)
    case '/voice-agent/config':
      Object.assign(host.claude, body)
      return config(isAsked)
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
const sides = (): HTMLElement | null => screen.queryByRole('radiogroup', { name: 'In the talk' })
const side = (name: string): HTMLInputElement => within(sides() as HTMLElement).getByRole('radio', { name })
const press = (button: HTMLElement): Promise<void> => settle(() => { fireEvent.click(button) })
/** Press on a picture. */
const picture = (name: string): Promise<void> => press(within(screen.getByRole('list', { name: 'Faces' })).getAllByRole('button', { name: new RegExp(`${name}$`) })[0] as HTMLElement)
/** The two places, and which of them is marked. */
const places = (): (string | null)[] => screen.queryAllByRole('button', { name: /^(First|Second) place: / })
  .map(one => `${one.getAttribute('aria-label') ?? ''}${one.getAttribute('aria-pressed') === 'true' ? ' *' : ''}`)
/** The pictures that are in use, with their numbers. */
const used = (): (string | null)[] => within(screen.getByRole('list', { name: 'Faces' })).getAllByRole('button')
  .filter(one => one.getAttribute('aria-pressed') === 'true').map(one => one.textContent)
const posts = (route: string): unknown[] => host.posts.filter(one => one.route === route).map(one => one.body)
const selects = (): unknown[] => posts('/voice-face/select')
const menu = (name: string): HTMLSelectElement => screen.getByRole<HTMLSelectElement>('combobox', { name })
const choose = (name: string, value: string): Promise<void> => settle(() => { fireEvent.change(menu(name), { target: { value } }) })
const isSaid = (text: RegExp | string): boolean => screen.queryAllByText(text).length > 0

beforeAll(async () => { await import('../../page/VoiceConfig.tsx') }, 60_000)

beforeEach(() => {
  page.phone = false
  Object.assign(host, {
    isOld: false, faces: [NOVA, EVE, IDA], first: 'nova', second: '', on: false, refuses: '', posts: [],
    claude: { frontModel: 'haiku', secondModel: 'haiku' },
  })
  localStorage.setItem('voice.settings', JSON.stringify({ tts: 'local' }))
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => Promise.resolve(answer(url, init))))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

/** The settings of a server in which these two talk. */
async function two(first = 'nova', second = 'eve'): Promise<void> {
  Object.assign(host, { on: true, first, second })
  await open()
}

describe('one or two', () => {
  it('is Single at first; Double fills the second place, which is marked for the next press', async () => {
    await open()
    expect([side('Single').checked, side('Double').checked]).toEqual([true, false])
    expect([places(), used()]).toEqual([[], ['Nova']])
    await press(side('Double'))
    expect(selects()).toEqual([{ double: true }])
    expect([side('Double').checked, places()]).toEqual([true, ['First place: Nova', 'Second place: Eve *']])
    expect(isSaid('The next avatar you press comes second.')).toBe(true)
    await press(side('Single'))
    expect([selects().at(-1), places(), used()]).toEqual([{ double: false }, [], ['Nova']])
    // The second is remembered.
    await press(side('Double'))
    expect(places()).toEqual(['First place: Nova', 'Second place: Eve *'])
  })

  it.each([[1], [0]])('cannot be Double with %d avatars, and says why', async (count) => {
    host.faces = [NOVA].slice(0, count)
    await open()
    const double = side('Double')
    expect([double.disabled, double.closest('label')?.title]).toEqual([true, 'Two avatars are needed for this. Add another one first.'])
  })

  it('stays what it was when the server cannot save it, and says so', async () => {
    host.refuses = '/voice-face/select'
    await open()
    await press(side('Double'))
    expect([places(), isSaid('The choice could not be saved.')]).toEqual([[], true])
  })

  it('is chosen by a press or with the space bar, and not by an arrow key, which is there to scroll', async () => {
    await two()
    const [single, double] = [side('Single'), side('Double')]
    double.focus()
    // What a browser does with an arrow key in such a group it does not do once the page has taken the key.
    const key = (name: string, held = {}): boolean => fireEvent.keyDown(document.activeElement as HTMLElement, { key: name, ...held })
    expect([key('ArrowDown'), key('ArrowUp'), document.activeElement]).toEqual([false, false, double])
    expect([key('ArrowLeft'), document.activeElement]).toEqual([false, single])
    expect([key('ArrowRight'), document.activeElement]).toEqual([false, double])
    // The rest is the browser's: the space bar, Tab, and going back a page.
    expect([key(' '), key('Tab'), key('ArrowLeft', { altKey: true }), document.activeElement]).toEqual([true, true, true, double])
    expect([selects(), double.checked]).toEqual([[], true])
    await press(single)
    expect(selects()).toEqual([{ double: false }])
  })

  it('has its place before the server has answered, and cannot be pressed until then', async () => {
    let tell = (): void => undefined
    const until = new Promise<void>((resolve) => { tell = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/voice-face/status')) await until
      return answer(url, init)
    }))
    await two()
    const both = [side('Single'), side('Double')]
    expect(both.map(one => [one.checked, one.disabled])).toEqual([[false, true], [false, true]])
    await settle(tell)
    expect(both.map(one => [one.checked, one.disabled])).toEqual([[false, false], [true, false]])
    expect(both).toEqual([side('Single'), side('Double')])
  })

  it('is shown from the beginning when the page knows it, and an answer from before a press does not undo that', async () => {
    await two()
    cleanup()
    let tell = (): void => undefined
    const until = new Promise<void>((resolve) => { tell = resolve })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const said = answer(url, init)
      if (url.startsWith('/voice-face/status')) await until
      return said
    }))
    const { VoiceFaceSettings } = await import('../../page/VoiceFaceSettings.tsx')
    await settle(() => { render(<VoiceFaceSettings engines={null} />) })
    expect([side('Double').checked, places()]).toEqual([true, ['First place: Nova', 'Second place: Eve *']])
    await press(side('Single'))
    await settle(tell)
    expect([side('Single').checked, host.on]).toEqual([true, false])
  })

  it('is not shown from what the page knew once the server does not answer any more', async () => {
    await two()
    cleanup()
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    const { VoiceFaceSettings } = await import('../../page/VoiceFaceSettings.tsx')
    await settle(() => { render(<VoiceFaceSettings engines={null} />) })
    expect([sides(), places(), screen.queryByRole('list', { name: 'Faces' }), screen.queryByRole('alert') === null]).toEqual([null, [], null, false])
  })

  it('is no question with a server that knows of one avatar only', async () => {
    host.isOld = true
    await open()
    expect([sides(), places(), used()]).toEqual([null, [], ['Nova']])
    await picture('Eve')
    expect([selects(), used()]).toEqual([[{ id: 'eve' }], ['Eve']])
    expect([menu('Talking model').value, menu('Talking effort').value]).toEqual(['haiku', ''])
  })
})

describe('a press on a picture', () => {
  it('fills the marked place, and marks the other one for the next', async () => {
    await two()
    expect(used().map(one => one?.replace(/\D/g, ''))).toEqual(['1', '2'])
    await picture('Ida')
    expect([selects(), places()]).toEqual([[{ id: 'ida', place: 2 }], ['First place: Nova *', 'Second place: Ida']])
    expect(isSaid('The next avatar you press comes first.')).toBe(true)
    await picture('Eve')
    expect([selects().at(-1), places()]).toEqual([{ id: 'eve' }, ['First place: Eve', 'Second place: Ida *']])
  })

  it('fills the place that was pressed before', async () => {
    await two()
    await press(screen.getByRole('button', { name: 'First place: Nova' }))
    expect([places(), selects()]).toEqual([['First place: Nova *', 'Second place: Eve'], []])
    await picture('Ida')
    expect(places()).toEqual(['First place: Ida', 'Second place: Eve *'])
  })

  it('on the one in the other place has the two change places, and the models stay with the places', async () => {
    host.claude = { frontModel: 'haiku', frontEffort: '', secondModel: 'sonnet', secondEffort: 'low' }
    await two()
    await picture('Nova')
    expect(selects()).toEqual([{ id: 'nova', place: 2 }])
    expect(places()).toEqual(['First place: Eve', 'Second place: Nova *'])
    expect(isSaid('Eve and Nova have changed places.')).toBe(true)
    expect(posts('/voice-agent/config')).toEqual([])
    expect([menu('Talking model, first place').value, menu('Talking model, second place').value, menu('Talking effort, second place').value]).toEqual(['haiku', 'sonnet', 'low'])
  })

  it('on the one that has the marked place changes nothing', async () => {
    await two()
    await picture('Eve')
    expect([selects(), places()]).toEqual([[], ['First place: Nova', 'Second place: Eve *']])
  })

  it('with nobody in the second place needs another one than the first', async () => {
    await two('nova', '')
    expect(places()).toEqual(['First place: Nova', 'Second place: empty *'])
    expect(isSaid('Press the second avatar below. Until then Nova talks alone.')).toBe(true)
    await picture('Nova')
    expect([selects(), isSaid('Nova is in the talk already. Press another avatar.')]).toEqual([[], true])
    await picture('Ida')
    expect([selects(), places()]).toEqual([[{ id: 'ida', place: 2 }], ['First place: Nova *', 'Second place: Ida']])
    expect(isSaid(/is in the talk already/)).toBe(false)
  })

  it.each([
    ['c', 1, 'fill'], ['c', 2, 'fill'], ['a', 1, 'nothing'], ['b', 2, 'nothing'], ['b', 1, 'swap'], ['a', 2, 'swap'],
  ] as const)('on %s with place %d marked, of a and b, is a %s', (id, marked, comes) => {
    expect(pressOn(id, ['a', 'b'], marked)).toBe(comes)
  })

  it('on the only one there is, with the other place marked, is no change of places', () => {
    expect([pressOn('a', ['a', ''], 2), pressOn('b', ['a', ''], 2)]).toEqual(['taken', 'fill'])
  })
})

describe('the same voice', () => {
  it('is said while both have it, with whose voice changes', async () => {
    host.faces = [NOVA, { ...EVE, voice: NOVA.voice }, IDA]
    await two()
    expect(isSaid('Nova and Eve have the same voice. Eve gets another one in this talk.')).toBe(true)
    await picture('Ida')
    expect(isSaid(/have the same voice/)).toBe(false)
  })
})

describe('the models of the two', () => {
  it('are chosen for each under its avatar, and the group Models says where they are', async () => {
    await two()
    expect(screen.queryByRole('combobox', { name: 'Talking model' })).toBeNull()
    expect(isSaid('Each avatar has a talking model of its own, under Avatar.')).toBe(true)
    expect(menu('Working model')).toBeTruthy()
    await choose('Talking model, second place', 'sonnet')
    await choose('Talking effort, first place', 'high')
    expect(posts('/voice-agent/config')).toEqual([{ secondModel: 'sonnet' }, { frontEffort: 'high' }])
    expect([menu('Talking model, first place').value, menu('Talking model, second place').value]).toEqual(['haiku', 'sonnet'])
    await press(side('Single'))
    expect([menu('Talking model').value, menu('Talking effort').value]).toEqual(['haiku', 'high'])
    expect(isSaid(/Each avatar has a talking model/)).toBe(false)
  })

  it('are chosen in the same way for one alone: its card has the model, and nothing to mark', async () => {
    await open()
    expect([places(), isSaid('The talking model is chosen with the avatar, under Avatar.'), isSaid('Press a picture below to change who talks.')]).toEqual([[], true, true])
    const group = within(screen.getByRole('group', { name: 'Avatar' }))
    expect(group.getByRole<HTMLSelectElement>('combobox', { name: 'Talking model' }).value).toBe('haiku')
    await choose('Talking model', 'sonnet')
    await choose('Talking effort', 'high')
    expect(posts('/voice-agent/config')).toEqual([{ frontModel: 'sonnet' }, { frontEffort: 'high' }])
    expect([menu('Talking model').value, menu('Talking effort').value]).toEqual(['sonnet', 'high'])
    await picture('Eve')
    expect([used(), menu('Talking model').value]).toEqual([['Eve'], 'sonnet'])
  })

  it('stay as they were when the server cannot save them, which is said under the places', async () => {
    host.refuses = '/voice-agent/config'
    await two()
    await choose('Talking model, second place', 'sonnet')
    expect([menu('Talking model, second place').value, isSaid('The choice could not be saved.')]).toEqual(['haiku', true])
  })
})

describe('others by chance', () => {
  it('are shown in their places at once when the button of the talk has changed them', async () => {
    await two()
    const { ShuffleFaceButton } = await import('../../page/VoiceTalk.tsx')
    await settle(() => { render(<ShuffleFaceButton />) })
    await press(screen.getByRole('button', { name: 'Random avatars' }))
    expect(selects()).toEqual([{ random: true }])
    expect(places()).toEqual(['First place: Ida', 'Second place: Nova *'])
  })
})

describe('on the phone', () => {
  it('has the same places and models', async () => {
    page.phone = true
    await two()
    expect(places()).toEqual(['First place: Nova', 'Second place: Eve *'])
    await choose('Talking model, second place', 'sonnet')
    expect(posts('/voice-agent/config')).toEqual([{ secondModel: 'sonnet' }])
  })
})
