// @vitest-environment jsdom
// The avatars that come with the app, on the setup page: when they can be chosen, what a press on several of them sends, how each says how it
// stands, and the ways there from the talk.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { BoundFunctions, queries } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Avatar, AvatarsState, SetupState } from '../../page/setup-host.ts'
import { SetupPage } from '../../page/setup/SetupPage.tsx'
import { avatar, part, ready, setupRig, stepsAt } from './setup-rig.ts'
import type { SetupRig } from './setup-rig.ts'

const face = vi.hoisted(() => ({ looks: 0 }))
vi.mock('../../page/voice-live.ts', () => ({ getLiveVoice: () => ({ phase: 'off' }), subscribeLiveVoice: () => () => undefined }))
vi.mock('../../page/voice-face.ts', () => ({ pageFace: { look: () => { face.looks += 1; return Promise.resolve() } } }))

const LIST = [avatar('ada'), avatar('bo', { diskBytes: 700e6 }), avatar('cy')]
const TALK = part('talk', { state: 'there' })
/** A PC on which the face is there, or not yet. */
const withFace = (list: readonly Avatar[] = LIST, more: Partial<SetupState> = {}): SetupState => ready({ parts: [TALK, part('face', { state: 'there' })], avatars: { why: '', list }, ...more })
const withoutFace = (change = {}, more: Partial<AvatarsState> = {}): SetupState => ready({ parts: [TALK, part('face', { bytes: 4e9, diskBytes: 12e9, ...change })], avatars: { why: 'The face is not installed yet.', withFace: 'ada', list: LIST, ...more } })

let rig: SetupRig
const settle = async (run: () => void = () => undefined, ms = 0): Promise<void> => {
  await act(async () => {
    run()
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const show = async (state: SetupState, isForAvatars = false): Promise<void> => {
  rig = setupRig(state)
  await settle(() => { render(<SetupPage first={state} isAgain isForAvatars={isForAvatars} onLeave={() => undefined} />) })
}
const section = (): BoundFunctions<typeof queries> => within(screen.getByRole('region', { name: 'Avatars' }))
const box = (name: string): HTMLInputElement => section().getByRole('checkbox', { name })
const tick = async (one: HTMLElement): Promise<void> => { await settle(() => { fireEvent.click(one) }) }
const boxes = (): string[] => section().getAllByRole<HTMLInputElement>('checkbox').map(({ checked, disabled }) => `${checked ? 'on' : 'off'}${disabled ? ', fixed' : ''}`)
const about = (one: HTMLElement): string => (one.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' ')
/** The button under the parts, whatever it does. */
const main = (): HTMLButtonElement | null => screen.queryByRole('button', { name: /^(?:Install|Add|Go on|Try again)\b/ })
const press = async (): Promise<void> => { await settle(() => { fireEvent.click(main() as HTMLElement) }) }

beforeEach(() => {
  vi.useFakeTimers()
  face.looks = 0
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('are shown with picture, name, line and size, and several can be chosen; one button fetches them all', async () => {
  await show(withFace())
  expect([boxes(), main()]).toEqual([['off', 'off', 'off'], null])
  expect(about(box('Ada'))).toBe('What ada is like. 20 MB to download, 500 MB on the drive.')
  expect([...document.querySelectorAll('img')].map(one => [one.getAttribute('src'), one.alt])).toEqual([['/setup/picture?avatar=ada', ''], ['/setup/picture?avatar=bo', ''], ['/setup/picture?avatar=cy', '']])
  await tick(box('Bo'))
  expect(main()?.textContent).toBe('Add Bo, 20 MB')
  await tick(box('Cy'))
  expect([main()?.textContent, main()?.nextElementSibling?.textContent]).toEqual(['Add 2 avatars, 40 MB', 'It takes 1.2 GB on the drive, where 50 GB are free.'])
  await press()
  expect(rig.sent).toEqual(['/setup/install {"parts":[],"avatars":["bo","cy"]}'])
  await tick(box('Bo'))
  expect(main()?.textContent).toBe('Add Cy, 20 MB')
})

it('that came along with the app count as no download, and those asked for before the app was closed are ticked', async () => {
  await show(withFace([avatar('ada', { state: 'there' }), avatar('bo', { isHere: true, isChosen: true }), avatar('cy', { isHere: true })]))
  expect(boxes()).toEqual(['on', 'off'])
  expect(about(box('Bo'))).toBe('What bo is like. Here already, only to be unpacked. 500 MB on the drive.')
  expect(main()?.textContent).toBe('Add Bo')
})

it('cannot be chosen before the face is ticked or there, and the first comes with it', async () => {
  await show(withoutFace())
  expect([boxes(), main()]).toEqual([['off, fixed', 'off, fixed', 'off, fixed'], null])
  expect(section().getByText('They are drawn by the face, which is not installed. Tick it above as well.')).toBeTruthy()
  await tick(screen.getByRole('checkbox', { name: 'Face' }))
  expect(boxes()).toEqual(['on, fixed', 'off', 'off'])
  expect(about(box('Ada'))).toContain('Comes with the face.')
  await tick(box('Cy'))
  expect(main()?.textContent).toBe('Install, 4 GB')
  await press()
  expect(rig.sent).toEqual(['/setup/install {"parts":["face"],"avatars":["ada","cy"]}'])
  // What was chosen counts for nothing while the face is not.
  await tick(screen.getByRole('checkbox', { name: 'Face' }))
  expect([boxes(), main()]).toEqual([['off, fixed', 'off, fixed', 'off, fixed'], null])
})

it.each([
  ['cannot be had on this PC', { state: 'impossible', why: 'It has no card.' }, null],
  ['needs an administrator', { state: 'needs-admin', why: 'WSL is not set up.' }, 'They are drawn by the face, which is not installed. It says above what is in its way.'],
  ['is on its way', { state: 'installing', steps: stepsAt(1) }, ''],
] as const)('when the face %s', async (_what, change, says) => {
  await show(withoutFace(change))
  if (says === null) {
    expect(screen.queryByRole('region', { name: 'Avatars' })).toBeNull()
    return
  }
  expect([says === '' || section().queryByText(says) !== null, box('Bo').disabled]).toEqual([true, says !== ''])
})

it('say what else is in the way although the face is there', async () => {
  await show(withFace(LIST, { avatars: { why: 'The face was made for another graphics card.', list: LIST } }))
  expect([section().queryByText('The face was made for another graphics card.') !== null, box('Bo').disabled]).toEqual([true, true])
})

it('say how each of them stands, by itself and to a reader, and are looked at for as long as one is on its way', async () => {
  const list = [
    avatar('ada', { state: 'there' }), avatar('bo', { state: 'fetching', got: 5e6 }), avatar('cy', { state: 'waiting' }), avatar('dee', { state: 'installing', percent: 40 }),
    avatar('eve', { state: 'later', why: 'It comes with the first release of this app.' }), avatar('fay', { state: 'failed', error: 'The server is gone.' }), avatar('gus', { got: 15e6 }),
  ]
  await show(withFace(list))
  const says = section().getAllByRole('listitem').map(one => one.textContent?.replace(/^.* is like\./, ''))
  expect(says).toEqual([
    'There', '5 MB of 20 MB', 'Waiting', 'Unpacking, 40 %', 'It comes with the first release of this app.', 'The server is gone.20 MB to download, 500 MB on the drive.',
    '20 MB to download, 500 MB on the drive. 15 MB of it are here already.',
  ])
  expect(section().getAllByRole('progressbar').map(one => one.getAttribute('aria-label'))).toEqual(['Bo', 'Dee'])
  // What has failed or come in part was wanted before.
  expect([boxes(), main()?.textContent, screen.queryByRole('button', { name: 'Stop' }) !== null]).toEqual([['on', 'on'], 'Try again, 25 MB', true])
  const looks = rig.looks
  rig.state = withFace(list.map(one => ({ ...one, state: 'there' })))
  await settle(undefined, 1_000)
  expect([rig.looks > looks, screen.getByRole('status').textContent, screen.queryByRole('button', { name: 'Stop' }), face.looks]).toEqual([
    true, ['Bo', 'Cy', 'Dee', 'Eve', 'Fay', 'Gus'].map(name => `${name} is there.`).join(' '), null, 1,
  ])
})

it('are there before their HD, which comes by itself: the page says how far it is, that one can talk meanwhile, and when it is there', async () => {
  const list = [avatar('ada', { state: 'there', hd: { state: 'there' } }), avatar('bo', { state: 'there', hd: { state: 'installing', percent: 40 } }), avatar('cy', { state: 'there', hd: { state: 'waiting' } })]
  await show(withFace(list))
  const says = (): (string | undefined)[] => section().getAllByRole('listitem').map(one => one.textContent?.replace(/^.* is like\./, ''))
  expect(says()).toEqual(['There', 'ThereUnpacking HD, 40 %. You can talk meanwhile.', 'ThereHD comes by itself, a little later'])
  expect(section().getByRole<HTMLProgressElement>('progressbar', { name: 'Bo, HD' }).value).toBe(40)
  expect(section().getAllByText(/^HD is being unpacked, a sharp picture for full screen\./)).toHaveLength(1)
  // It can be stopped, like everything else that takes long.
  expect([main(), screen.queryByRole('button', { name: 'Stop' }) !== null]).toEqual([null, true])
  rig.state = withFace(list.map(one => ({ ...one, hd: { state: 'there' } })))
  await settle(undefined, 1_000)
  expect([says(), screen.getByRole('status').textContent, screen.queryByRole('button', { name: 'Stop' })]).toEqual([['There', 'There', 'There'], 'Bo is in HD. Cy is in HD.', null])
  const { looks } = rig
  await settle(undefined, 5_000)
  expect(rig.looks).toBe(looks)
})

it('are there without HD where that failed, with the reason and another try, and with that alone where it was stopped', async () => {
  const error = 'The drive has 600 MB free, and HD needs 1.2 GB for Ada. Until then the normal picture is shown.'
  await show(withFace([avatar('ada', { state: 'there', hd: { state: 'failed', error } }), avatar('bo', { state: 'there', hd: { state: 'missing' } })]))
  expect(section().getAllByText(error)).toHaveLength(1)
  expect(section().getByText('Not in HD yet.')).toBeTruthy()
  await tick(section().getByRole('button', { name: 'Try HD again, Bo' }))
  expect(rig.sent).toEqual(['/setup/install {"parts":[],"avatars":["bo"]}'])
})

it('refuse in the step they are in, and are not begun where there is too little room', async () => {
  await show(withFace(LIST, { freeBytes: 600e6 }))
  await tick(box('Ada'))
  expect(main()?.disabled).toBe(false)
  rig.answers.set('/setup/install', () => Promise.resolve(new Response('{"error":"Ada: it cannot be had."}', { status: 409 })))
  await press()
  expect(screen.getByText('Ada: it cannot be had.').getAttribute('role')).toBe('alert')
  await tick(box('Bo'))
  expect([main()?.disabled, main()?.nextElementSibling?.textContent]).toEqual([true, 'There is too little space: this takes 1.2 GB on the drive, and 600 MB are free.'])
})

it('have the keyboard and are in view when the page was opened for them', async () => {
  await show(withFace(), true)
  expect(document.activeElement).toBe(section().getByRole('heading', { name: 'Avatars' }))
  expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1)
})
