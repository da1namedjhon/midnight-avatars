// @vitest-environment jsdom
// The setup page by itself, on a made-up server: what it says for each way things can stand, what every button sends, and that
// an answer which comes late changes nothing any more.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { BoundFunctions, queries } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeState, Part, PartId, SetupState } from '../../page/setup-host.ts'
import { SetupPage } from '../../page/setup/SetupPage.tsx'
import { CLAUDE, json, part, ready, setup, setupRig, stepsAt } from './setup-rig.ts'
import type { SetupRig } from './setup-rig.ts'

vi.mock('../../page/voice-live.ts', () => ({ getLiveVoice: () => ({ phase: 'off' }), subscribeLiveVoice: () => () => undefined }))

let rig: SetupRig
let left: { state: SetupState; isStart: boolean }[]
let visible: DocumentVisibilityState

beforeEach(() => {
  vi.useFakeTimers()
  visible = 'visible'
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** Do something, and let what it began come to its end. */
const settle = async (run: () => void = () => undefined, ms = 0): Promise<void> => {
  await act(async () => {
    run()
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const show = async (state: SetupState, { isAgain = false, before = (_rig: SetupRig): void => undefined } = {}): Promise<void> => {
  rig = setupRig(state)
  before(rig)
  left = []
  await settle(() => { render(<SetupPage first={state} isAgain={isAgain} onLeave={(last, isStart) => { left.push({ state: last, isStart }) }} />) })
}
const step = (title: string): BoundFunctions<typeof queries> => within(screen.getByRole('region', { name: `Step ${title}` }))
const button = (name: string | RegExp): HTMLButtonElement => screen.getByRole('button', { name })
const press = async (name: string | RegExp): Promise<void> => { await settle(() => { fireEvent.click(button(name)) }) }
const news = (): string | null => screen.getByRole('status').textContent
const standing = (title: string): string => {
  const words = ['Done', 'To do', 'Not possible'].filter(word => step(title).queryByText(word) !== null)
  expect(words).toHaveLength(1)
  return words[0] ?? ''
}
/** An answer that waits until it is let go. */
const held = (state: SetupState, status = 200): { answer: () => Promise<Response>; go: () => void } => {
  const { promise, resolve } = Promise.withResolvers<Response>()
  return { answer: () => promise, go: () => { resolve(json(state, status)) } }
}

const PC = '1: This PC'
const PARTS = '2: Parts'
const CLAUDE_STEP = '3: Claude Code'
const CHOICES = '4: Your choices'
const READY = '5: Ready'

describe('what the steps say', () => {
  it('begins with what the app is, and has five steps with headings', async () => {
    await show(setup())
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Midnight Avatars')
    expect(screen.getByText(/You talk to an AI, and it can be wrong\. Everything but Claude runs on this PC/)).toBeTruthy()
    expect(screen.getAllByRole('heading', { level: 2 }).map(head => head.textContent)).toEqual([PC, PARTS, CLAUDE_STEP, CHOICES, READY].map(name => `Step ${name}`))
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it('says at its end whose work it stands on, with a way to all credits', async () => {
    await show(setup())
    const foot = screen.getByRole('contentinfo')
    for (const maker of ['Anthropic', 'hexgrad', 'OpenAI', 'Ant Group']) expect(foot.textContent).toContain(maker)
    expect(screen.getByRole('link', { name: 'All credits' }).getAttribute('href')).toMatch(/\/NOTICE\.md$/)
  })

  it('puts what is fine in one line, and says the rest', async () => {
    const checks: SetupState['checks'] = [
      ...setup().checks,
      { id: 'card', title: 'Graphics card', state: 'no', says: 'There is none.' },
      { id: 'drive', title: 'Drive', state: 'warn', says: 'It is nearly full.' },
      { id: 'wsl', title: 'Linux', state: 'unknown', says: 'It did not answer.' },
    ]
    await show(setup({ checks }))
    expect(step(PC).getByText('Fine: Windows, Memory.')).toBeTruthy()
    expect(step(PC).getAllByRole('listitem').map(one => one.textContent)).toEqual([
      'Not possible: Graphics card There is none.', 'To keep in mind: Drive It is nearly full.', 'Not known: Linux It did not answer.',
    ])
    // The talk needs no card.
    expect(step(PC).getByText('Done')).toBeTruthy()
  })

  it('says before all steps when this PC can have the voice chat only, with the reason, and offers nothing for the avatars', async () => {
    const why = 'It needs an NVIDIA RTX card, and none was found.'
    await show(setup({ whyNoAvatars: why, parts: [part('talk'), part('listening'), part('listening-large', { state: 'impossible', why }), part('face', { state: 'impossible', why })] }))
    const note = screen.getByRole('region', { name: 'What this PC can do' })
    expect(note.textContent).toContain('Voice chat works on this PC, the avatars do not.')
    expect(note.textContent).toContain(why)
    expect(note.compareDocumentPosition(screen.getByRole('region', { name: `Step ${PC}` })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await press(/^Install/)
    expect(rig.sent).toEqual(['/setup/install {"parts":["talk","listening"],"avatars":[]}'])
    cleanup()
    await show(setup())
    expect(screen.queryByRole('region', { name: 'What this PC can do' })).toBeNull()
  })

  it('says when this PC cannot have the talk', async () => {
    await show(ready({ checks: [{ id: 'windows', title: 'Windows', state: 'no', says: 'It is too old.' }], parts: [part('talk', { state: 'impossible', why: 'It needs Windows 10.' })] }))
    for (const title of [PARTS, READY]) expect(standing(title)).toBe('Not possible')
    expect(step(PARTS).getByText('It needs Windows 10.')).toBeTruthy()
    expect(button('Start talking').disabled).toBe(true)
  })

  it('takes a full drive for a hindrance only until the talk is on it', async () => {
    const checks: SetupState['checks'] = [{ id: 'drive', title: 'Drive', state: 'no', says: 'It is full.' }]
    await show(setup({ checks }))
    expect(standing(PC)).toBe('Not possible')
    cleanup()
    await show(ready({ checks }))
    expect(standing(PC)).toBe('Done')
  })

  it('has size, licence and link for each part, and no tick for what cannot be had', async () => {
    await show(setup({ parts: [part('talk'), part('listening', { bytes: 497e6, got: 210e6, diskBytes: 1.62e9 }), part('listening-large', { state: 'impossible', why: 'There is no card.' }), part('face', { state: 'later', why: 'Later.' })] }))
    const parts = step(PARTS)
    expect(parts.getByText('497 MB to download, 1.6 GB on the drive afterwards. 210 MB of it are here already.')).toBeTruthy()
    const link = parts.getByRole('link', { name: 'talk-model' })
    expect([link.getAttribute('href'), link.parentElement?.textContent]).toEqual(['https://example.com/talk', 'talk-model (MIT)'])
    // Talk cannot be left out, and what has come in part is wanted already.
    expect(parts.getAllByRole<HTMLInputElement>('checkbox').map(({ checked, disabled }) => [checked, disabled])).toEqual([[true, true]])
    expect(parts.getAllByRole<HTMLInputElement>('radio').map(({ checked }) => checked)).toEqual([true, false])
    expect(parts.getByText('There is no card.')).toBeTruthy()
    expect(parts.getByText('Not yet')).toBeTruthy()
    expect(standing(PARTS)).toBe('To do')
  })

  it.each([
    [{ signedIn: 'yes', terminal: 'works' }, 'Done', ['Yes', 'Opens'], 0],
    [{ signedIn: 'unknown', terminal: 'untried' }, 'To do', ['Not known', 'Not checked yet'], 1],
    [{ signedIn: 'yes', terminal: 'needs-trust' }, 'To do', ['Yes', 'Waits for your yes'], 1],
    [{ signedIn: 'no', terminal: 'failed' }, 'To do', ['Not yet', 'Does not open'], 1],
    [{ signedIn: 'no', terminal: 'works' }, 'To do', ['Not yet', 'Opens'], 1],
  ] as const)('says how Claude Code stands: %o', async (change, stands, words, opens) => {
    await show(setup({ claude: { ...CLAUDE, ...change, says: 'What is the matter.' } }))
    const claude = step(CLAUDE_STEP)
    expect(standing(CLAUDE_STEP)).toBe(stands)
    for (const word of ['2.1.0', 'What is the matter.', ...words]) expect(claude.getByText(word)).toBeTruthy()
    expect(claude.queryAllByRole('button', { name: 'Open Claude Code' })).toHaveLength(opens)
    expect(claude.getByText('It takes about 15 seconds and uses a little of your Claude plan.')).toBeTruthy()
  })

  it('has no button that looks like a login', async () => {
    for (const claude of [CLAUDE, { ...CLAUDE, signedIn: 'no' }, { ...CLAUDE, program: 'missing' }] as const) {
      await show(setup({ claude }))
      for (const one of screen.getAllByRole('button')) expect(one.textContent).not.toMatch(/log ?in|sign ?in/i)
      cleanup()
    }
  })

  it('names what is missing for a talk, one after the other', async () => {
    await show(setup({ claude: { ...CLAUDE, program: 'missing' } }), { before: (one) => { one.settings = { workFolder: '', workFolderProblem: 'None yet.' } } })
    expect(step(READY).getByText('Still missing: the part Talk, from step 2; Claude Code, from step 3; and a folder to work in, from step 4.')).toBeTruthy()
    expect(button('Start talking').disabled).toBe(true)
    cleanup()
    await show(ready())
    expect(step(READY).getByText('The browser asks for the microphone next. Voice starts once you allow it.')).toBeTruthy()
    expect(button('Start talking').disabled).toBe(false)
  })
})

describe('the parts', () => {
  /** All parts, each with what is different of it. */
  const four = (change: Partial<Record<PartId, Partial<Part>>> = {}): Part[] => (['talk', 'listening', 'listening-large', 'face'] as const).map(id => part(id, change[id]))
  /** What can be ticked or chosen, and what is. */
  const ticks = (): string[] => [...step(PARTS).getAllByRole<HTMLInputElement>('checkbox'), ...step(PARTS).queryAllByRole<HTMLInputElement>('radio')]
    .filter(({ checked }) => checked).map(one => one.closest('label')?.querySelector('strong')?.textContent ?? '')
  const choice = (): BoundFunctions<typeof queries> => within(screen.getByRole('group', { name: 'Private listening: choose one' }))

  it('has all ticked at first that this PC can have, and nothing any more once something is there', async () => {
    await show(setup({ parts: four() }))
    expect([ticks(), rig.sent]).toEqual([['Talk', 'Face', 'Large model'], []])
    cleanup()
    await show(ready({ parts: four({ talk: { state: 'there' } }) }))
    expect(ticks()).toEqual(['Neither for now'])
  })

  it('has the user choose one Whisper of two, with what speaks for and against each, or neither', async () => {
    await show(setup({ parts: four() }))
    const cards = choice().getAllByRole('list')[0]?.children ?? []
    expect([...cards].map(card => [...card.querySelectorAll('[data-is]')].map(one => one.getAttribute('data-is')))).toEqual([['Pro', 'Pro', 'Con', 'Con'], ['Pro', 'Pro', 'Con', 'Con', 'Con']])
    expect(choice().getByText('This PC has room for the large one.')).toBeTruthy()
    expect(cards[0]?.textContent).toContain('Best for this PC')
    expect(button(/^Install/).textContent).toBe('Install, 300 MB')
    fireEvent.click(screen.getByRole('radio', { name: 'Small model' }))
    expect([ticks(), button(/^Install/).textContent]).toEqual([['Talk', 'Face', 'Small model'], 'Install, 300 MB'])
    fireEvent.click(screen.getByRole('radio', { name: 'Neither for now' }))
    expect([ticks(), button(/^Install/).textContent]).toEqual([['Talk', 'Face', 'Neither for now'], 'Install, 200 MB'])
    fireEvent.click(screen.getByRole('radio', { name: 'Large model' }))
    await press(/^Install/)
    expect(rig.sent).toEqual(['/setup/install {"parts":["talk","listening-large","face"],"avatars":[]}'])
  })

  it('proposes the small one only where the large one cannot run', async () => {
    await show(setup({ parts: four({ 'listening-large': { state: 'impossible', why: 'There is no card.' } }) }))
    expect(ticks()).toEqual(['Talk', 'Face', 'Small model'])
    expect(choice().getByText('There is no card.')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Large model' })).toBeNull()
  })

  it('has no such choice any more once one is there: that one can be removed, and the other added', async () => {
    await show(ready({ parts: four({ 'talk': { state: 'there' }, 'listening-large': { state: 'there' } }) }))
    expect(screen.queryByRole('radio', { name: /model|Neither/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove Large listening' })).toBeTruthy()
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Small model' }).checked).toBe(false)
    expect(choice().getByText('Installed')).toBeTruthy()
  })

  it('installs what is ticked, with the sum of it on the button', async () => {
    await show(setup({ parts: [part('talk'), part('listening')] }))
    expect(button(/^Install/).textContent).toBe('Install, 200 MB')
    expect(step(PARTS).getByText(/^By pressing it you agree to the licences shown with Talk and Private listening\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Private listening' }))
    expect(button(/^Install/).textContent).toBe('Install, 100 MB')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Private listening' }))
    rig.state = setup({ parts: [part('talk', { state: 'fetching', got: 40e6 }), part('listening', { state: 'waiting' })] })
    await press(/^Install/)
    expect(rig.sent).toEqual(['/setup/install {"parts":["talk","listening"],"avatars":[]}'])
    const bar = screen.getByRole('progressbar', { name: 'Talk' }) as HTMLProgressElement
    expect([bar.value, bar.max]).toEqual([40e6, 100e6])
    expect(step(PARTS).getByText('40 MB of 100 MB')).toBeTruthy()
    expect(step(PARTS).getByText(/^You can close this page; it goes on/)).toBeTruthy()
    expect(news()).toBe('Talk: downloading.')
  })

  it('follows once a second until everything is here, and does not read out how far it is', async () => {
    await show(setup({ parts: [part('talk', { state: 'fetching' })] }))
    expect(rig.looks).toBe(0)
    rig.state = setup({ parts: [part('talk', { state: 'fetching', got: 50e6 })] })
    await settle(undefined, 1000)
    expect([rig.looks, news()]).toEqual([1, ''])
    expect(step(PARTS).getByText('50 MB of 100 MB')).toBeTruthy()
    rig.state = setup({ parts: [part('talk', { state: 'unpacking', got: 100e6 })] })
    await settle(undefined, 1000)
    expect(news()).toBe('Talk: unpacking.')
    rig.state = ready()
    await settle(undefined, 1000)
    expect([rig.looks, news()?.startsWith('Talk is installed.')]).toEqual([3, true])
    await settle(undefined, 5000)
    expect(rig.looks).toBe(3)
  })

  it('stops, and goes on with what was begun', async () => {
    await show(setup({ parts: [part('talk', { state: 'fetching', got: 40e6 })] }))
    rig.state = setup({ parts: [part('talk', { got: 40e6 })] })
    button('Stop').focus()
    await press('Stop')
    expect(rig.sent).toEqual(['/setup/stop {}'])
    expect(button(/^Install/).textContent).toBe('Install, 60 MB')
    // The button is gone, and the keyboard is still in its step.
    expect(document.activeElement).toBe(step(PARTS).getByRole('heading', { level: 2 }))
  })

  it('says why one failed, and tries again', async () => {
    await show(ready({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'failed', error: 'The connection broke off.', got: 30e6 })] }))
    expect(step(PARTS).getByText('The connection broke off.')).toBeTruthy()
    await press('Try again, 70 MB')
    expect(rig.sent).toEqual(['/setup/install {"parts":["listening"],"avatars":[]}'])
  })

  it('fetches nothing where the drive has too little space', async () => {
    await show(setup({ freeBytes: 100e6, parts: [part('talk')] }))
    expect(button(/^Install/).disabled).toBe(true)
    expect(step(PARTS).getByText('There is too little space: this takes 120 MB on the drive, and 100 MB are free.')).toBeTruthy()
  })

  it('removes a part with a second press, and never the talk', async () => {
    await show(ready({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'there' })] }))
    expect(screen.queryByRole('button', { name: 'Remove Talk' })).toBeNull()
    await press('Remove Private listening')
    expect(rig.sent.filter(one => one.startsWith('/setup'))).toEqual([])
    await press('Confirm: remove Private listening')
    expect(rig.sent).toContain('/setup/remove {"part":"listening"}')
  })

  it('looks how things stand after a press that was refused, because a part of it may have been done', async () => {
    await show(ready({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'there' })] }))
    const looks = rig.looks
    rig.answers.set('/setup/remove', () => {
      rig.state = ready()
      return Promise.resolve(json({ error: 'There are files that this app has not put there.' }, 409))
    })
    await press('Remove Private listening')
    await press('Confirm: remove Private listening')
    expect(rig.looks).toBe(looks + 1)
    expect(screen.queryByRole('button', { name: 'Remove Private listening' })).toBeNull()
    expect(step(PARTS).getByText('There are files that this app has not put there.')).toBeTruthy()
  })
})

describe('the face', () => {
  const GB = 1e9
  const NEEDS = 'It needs a card. It takes an hour or more on a slow connection.'
  const TERMS = 'Terms of the maker, not open source'
  /** The talk is there, and the face like this. */
  const withFace = (change: Partial<Part> = {}, more: Partial<SetupState> = {}): SetupState => ready({
    parts: [part('talk', { state: 'there' }), part('listening'), part('face', {
      bytes: 11 * GB, diskBytes: 14 * GB, needs: NEEDS,
      licences: [{ name: 'One', licence: 'MIT', url: 'https://example.com/one' }, { name: 'Engine', licence: TERMS, url: 'https://example.com/engine' }, { name: 'Libraries', licence: TERMS, url: 'https://example.com/libraries' }],
      ...change,
    })],
    freeBytes: 200 * GB,
    ...more,
  })
  const card = (): HTMLElement => {
    const all = step(PARTS).getAllByRole('listitem').filter(one => one.dataset['state'] !== undefined && one.textContent?.startsWith('Face') === true)
    expect(all).toHaveLength(1)
    return all[0] as HTMLElement
  }
  const steps = (): (readonly [string | null, string | undefined])[] => within(screen.getByRole('list', { name: 'Steps of Face' })).getAllByRole('listitem')
    .map(one => [one.textContent, one.getAttribute('aria-current') ?? undefined])

  it('says before anything is fetched what it needs, both sizes, how long it takes, and whose terms it is under, with links', async () => {
    await show(withFace())
    expect(within(card()).getByText(NEEDS)).toBeTruthy()
    expect(within(card()).getByText('11 GB to download, 14 GB on the drive afterwards.')).toBeTruthy()
    expect(card().textContent).toContain(`Licences: One (MIT), Engine and Libraries (${TERMS})`)
    expect(within(card()).getAllByRole('link').map(one => one.getAttribute('href'))).toEqual(['https://example.com/one', 'https://example.com/engine', 'https://example.com/libraries'])
    fireEvent.click(screen.getByRole('checkbox', { name: 'Face' }))
    expect(step(PARTS).getByText('By pressing it you agree to the licences shown with Face. It takes 14 GB on the drive, where 200 GB are free.')).toBeTruthy()
    await press('Install, 11 GB')
    expect(rig.sent).toEqual(['/setup/install {"parts":["face"],"avatars":[]}'])
  })

  it('has its steps in a list while it is installed, with the current one marked and one bar for all, also when the page comes back to it', async () => {
    await show(withFace({ state: 'fetching', got: 4 * GB, steps: stepsAt(1, .4) }))
    expect(steps()).toEqual([['Linux, done', undefined], ['Download, 4 GB of 11 GB', 'step'], ['Packages', undefined], ['Test', undefined]])
    const bar = screen.getByRole('progressbar') as HTMLProgressElement
    expect([bar.getAttribute('aria-label'), bar.value, bar.max]).toEqual(['Face', 30, 100])
    expect(step(PARTS).getByText(/^You can talk meanwhile, and close this page/)).toBeTruthy()
    rig.state = withFace({ state: 'installing', got: 11 * GB, steps: stepsAt(2, .5) })
    await settle(undefined, 1000)
    expect([steps()[1], steps()[2], bar.value]).toEqual([['Download, done', undefined], ['Packages', 'step'], 75])
    rig.state = withFace({ got: 11 * GB })
    await press('Stop')
    expect(rig.sent).toEqual(['/setup/stop {}'])
    // It was wanted, so nothing has to be ticked again.
    expect(button('Go on').disabled).toBe(false)
  })

  it('tells a reader of each step once, and not how far it is', async () => {
    await show(withFace({ state: 'installing', steps: stepsAt(0) }))
    const told: (string | null)[] = []
    for (const next of [{ steps: stepsAt(0, .5) }, { state: 'waiting', steps: stepsAt(1) }, { state: 'fetching', steps: stepsAt(1) }, { state: 'fetching', got: GB, steps: stepsAt(1, .1) }, { state: 'there' }] as const) {
      rig.state = withFace({ state: 'installing', ...next })
      await settle(undefined, 1000)
      told.push(news())
    }
    expect(told).toEqual(['', '', 'Face: Download.', 'Face: Download.', 'Face is installed.'])
  })

  it('leaves the other parts free to be installed at the same time', async () => {
    await show(withFace({ state: 'fetching', steps: stepsAt(1) }))
    expect(screen.queryByRole('button', { name: /^Install/ })).toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Private listening' }))
    await press('Install, 100 MB')
    expect(rig.sent).toEqual(['/setup/install {"parts":["listening"],"avatars":[]}'])
    expect(button('Stop').disabled).toBe(false)
  })

  it('has Windows set up what it needs with one press, waits for that, and then has nothing to press but says what to do', async () => {
    await show(withFace({ state: 'needs-admin', why: 'It needs WSL 2, and that is not set up.' }))
    expect(within(card()).getByText('It needs WSL 2, and that is not set up.')).toBeTruthy()
    expect(within(card()).getByText(/^Windows asks whether it may change this PC\./)).toBeTruthy()
    expect(screen.queryByRole('checkbox', { name: 'Face' })).toBeNull()
    rig.state = withFace({ state: 'needs-admin', isPreparing: true, why: 'Windows is setting it up in a window of its own.' })
    await press('Set up WSL')
    expect(rig.sent).toEqual(['/setup/prepare-windows {}'])
    expect([within(card()).queryByRole('button'), news()]).toEqual([null, 'Face: Windows is setting it up in a window of its own.'])
    rig.state = withFace({ state: 'needs-restart', why: 'Windows has to be restarted before this can go on.' })
    await settle(undefined, 1000)
    expect([within(card()).queryByRole('button'), news()]).toEqual([null, 'Face: Windows has to be restarted before this can go on.'])
    const { looks } = rig
    await settle(undefined, 5000)
    expect(rig.looks).toBe(looks)
  })

  it('says what went wrong, and goes on from there', async () => {
    await show(withFace({ state: 'failed', error: 'The engines could not be made.', got: 11 * GB }))
    expect(within(card()).getByText('The engines could not be made.')).toBeTruthy()
    // Everything has come, so there is no size to tell.
    await press('Go on')
    expect(rig.sent).toEqual(['/setup/install {"parts":["face"],"avatars":[]}'])
    cleanup()
    await show(withFace({ got: 4 * GB }))
    expect(button('Go on, 7 GB').disabled).toBe(false)
    // Or it is given up, and what has come of it goes.
    rig.state = withFace()
    await press('Remove Face')
    expect(screen.getByRole('group', { name: 'Remove the face?' }).textContent).toContain('What has come of it so far goes, and the app’s own Linux. Your avatars,')
    rig.sent.length = 0
    await press('Confirm: remove Face')
    expect([rig.sent, screen.queryByRole('button', { name: 'Remove Face' })]).toEqual([['/setup/remove {"part":"face"}'], null])
  })

  it('asks before it is removed what goes and what stays, and the keyboard finds its way back', async () => {
    await show(withFace({ state: 'there', got: 11 * GB }))
    await press('Remove Face')
    const question = screen.getByRole('group', { name: 'Remove the face?' })
    expect(question.textContent).toContain('Linux goes, with everything in it: 14 GB. Your avatars, their memories, the talk and any other Linux on this PC stay.')
    expect(document.activeElement).toBe(button('Keep it'))
    fireEvent.keyDown(button('Keep it'), { key: 'Escape' })
    expect([screen.queryByRole('group', { name: 'Remove the face?' }), document.activeElement, rig.sent]).toEqual([null, button('Remove Face'), []])
    await press('Remove Face')
    await press('Keep it')
    expect(rig.sent).toEqual([])
    await press('Remove Face')
    const answer = held(withFace())
    rig.answers.set('/setup/remove', answer.answer)
    await press('Confirm: remove Face')
    expect(button('Confirm: remove Face').textContent).toBe('Removing…')
    await press('Confirm: remove Face')
    await press('Keep it')
    expect([rig.sent, screen.queryByRole('group', { name: 'Remove the face?' }) === null]).toEqual([['/setup/remove {"part":"face"}'], false])
    await settle(answer.go)
    expect([screen.queryByRole('group', { name: 'Remove the face?' }), news()]).toEqual([null, 'Face is not installed.'])
    expect(document.activeElement).toBe(step(PARTS).getByRole('heading', { level: 2 }))
    // What has just been removed is not what the user is asked to install.
    expect(screen.queryByRole('button', { name: /^Install/ })).toBeNull()
  })

  it('waits longer for its removal than for any other press', async () => {
    const limits: number[] = []
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms)
      return new AbortController().signal
    })
    await show(withFace({ state: 'there' }))
    limits.length = 0
    await press('Remove Face')
    await press('Confirm: remove Face')
    expect(limits).toEqual([300_000])
  })
})

describe('Claude Code', () => {
  it('opens its window and is checked, which goes on until there is a result', async () => {
    await show(ready({ claude: { ...CLAUDE, terminal: 'needs-trust', says: 'It asks whether you trust the folder.' } }))
    await press('Open Claude Code')
    rig.state = ready({ claude: { ...CLAUDE, terminal: 'trying', says: 'It is being opened.' } })
    await press('Check now')
    expect(rig.sent).toEqual(['/setup/claude/window {}', '/setup/claude/try {}'])
    // It keeps the keyboard, and does nothing meanwhile.
    expect([button('Checking…').disabled, button('Checking…').getAttribute('aria-disabled')]).toEqual([false, 'true'])
    expect([step(CLAUDE_STEP).getByText('It is being opened.').querySelector('[data-turns]') !== null, step(CLAUDE_STEP).queryByText(/^About half a minute\. /) !== null]).toEqual([true, true])
    await press('Checking…')
    expect(rig.sent).toHaveLength(2)
    rig.state = ready()
    await settle(undefined, 1000)
    expect([standing(CLAUDE_STEP), news()]).toEqual(['Done', 'Claude Code: Nothing stands in the way.'])
  })

  it('is installed with a window of its own where it is missing, and looked for again', async () => {
    await show(setup({ claude: { program: 'missing', signedIn: 'unknown', terminal: 'untried', says: 'It was not found.' } }))
    expect(step(CLAUDE_STEP).getByText(/needs a Claude plan or an API key of your own/)).toBeTruthy()
    await press('Install Claude Code')
    expect(rig.sent).toEqual(['/setup/claude/install {}'])
    rig.state = setup()
    await press('Look again')
    expect([rig.looks, button('Open Claude Code').disabled]).toEqual([1, false])
  })

  it('says what to set where it is not known in which Linux it runs, and offers nothing to press', async () => {
    const says = 'The settings do not say in which Linux. Set it there.'
    await show(setup({ claude: { program: 'unset', signedIn: 'unknown', terminal: 'untried', says } }))
    expect(step(CLAUDE_STEP).getByText(says)).toBeTruthy()
    expect(step(CLAUDE_STEP).queryAllByRole('button')).toEqual([])
  })

  const NONE: ClaudeState = { program: 'missing', signedIn: 'unknown', terminal: 'untried', says: 'It was not found.', search: 'over' }

  it('says that it is looked for in WSL and how long that takes, offers nothing meanwhile, and shows what was found', async () => {
    const looking = ready({ claude: { ...NONE, program: 'looking', says: 'Looking for Claude Code in WSL.', search: 'running' } })
    await show(looking)
    const claude = step(CLAUDE_STEP)
    expect([claude.getByText('Looking for Claude Code in WSL.').querySelector('[data-turns]') !== null, claude.queryAllByRole('button')]).toEqual([true, []])
    expect(claude.getByText('Mostly less than 15 seconds, and longer with several Linuxes. Windows may have to start WSL first.')).toBeTruthy()
    expect(step('5: Ready').getByText('Still missing: Claude Code, which is still being looked for.')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/not found|Install Claude Code/)
    rig.state = ready({ claude: { ...CLAUDE, search: 'over', used: 'in WSL (Ubuntu)' } })
    await settle(undefined, 1000)
    expect(claude.getByText('In WSL (Ubuntu)')).toBeTruthy()
    expect([standing(CLAUDE_STEP), news(), screen.queryByRole('button', { name: /^Use the one/ })]).toEqual(['Done', 'Claude Code in WSL (Ubuntu): Nothing stands in the way.', null])
    // It was over, so nobody has looked again.
    const { looks } = rig
    await settle(undefined, 5000)
    expect([rig.looks, rig.sent]).toEqual([looks, []])
  })

  it('has WSL looked at once when somebody sees the step, and the buttons work meanwhile', async () => {
    const running = ready({ claude: { ...CLAUDE, search: 'running', used: 'on Windows' } })
    await show(ready({ claude: { ...CLAUDE, search: 'due', used: 'on Windows' } }), { before: (one) => { one.state = running } })
    expect(rig.sent).toEqual(['/setup/claude/look {}'])
    expect(step(CLAUDE_STEP).getByText('Looking for Claude Code in WSL as well.')).toBeTruthy()
    await press('Check now')
    expect(rig.sent).toEqual(['/setup/claude/look {}', '/setup/claude/try {}'])
    rig.state = ready({ claude: { ...CLAUDE, search: 'over', used: 'on Windows' } })
    await settle(undefined, 3000)
    expect([rig.sent.length, step(CLAUDE_STEP).queryByText('Looking for Claude Code in WSL as well.')]).toEqual([2, null])
  })

  it('says which one is used where there are two, changes to the other with a press, and asks anew whether the folder will do', async () => {
    const windows = ready({ claude: { ...CLAUDE, search: 'over', used: 'on Windows', other: { on: 'wsl', where: 'in WSL (Ubuntu)' } } })
    await show(windows)
    expect(step(CLAUDE_STEP).getByText(/^Claude Code is there twice, on Windows and in WSL \(Ubuntu\)\. The app uses the one on Windows\./)).toBeTruthy()
    rig.state = ready({ claude: { ...CLAUDE, signedIn: 'no', terminal: 'untried', says: 'It is not signed in.', search: 'over', used: 'in WSL (Ubuntu)', other: { on: 'windows', where: 'on Windows' } } })
    const { settings } = rig
    rig.settings = { ...settings, workFolderProblem: 'Claude Code cannot work in it.' }
    await press('Use the one in WSL (Ubuntu)')
    expect([rig.sent, news()]).toEqual([['/setup/claude/use {"on":"wsl"}'], 'Claude Code in WSL (Ubuntu): It is not signed in.'])
    expect([standing(CHOICES), button('Start talking').disabled]).toEqual(['To do', true])
    rig.answers.set('/setup/claude/use', () => Promise.resolve(json({ error: 'Voice is on. Stop voice first.' }, 409)))
    await press('Use the one on Windows')
    expect([rig.sent.at(-1), step(CLAUDE_STEP).getByRole('alert').textContent]).toEqual(['/setup/claude/use {"on":"windows"}', 'Voice is on. Stop voice first.'])
    rig.state = windows
    rig.settings = settings
    await press('Use the one on Windows')
    expect([standing(CLAUDE_STEP), standing(CHOICES)]).toEqual(['Done', 'Done'])
  })

  it('says why there is none in either, offers the installer, and looks in both again', async () => {
    const says = 'It was not found. Claude Code in VS Code is not enough by itself.'
    await show(setup({ claude: { ...NONE, says } }))
    expect(step(CLAUDE_STEP).getByText(says)).toBeTruthy()
    expect(button('Install Claude Code').disabled).toBe(false)
    rig.state = setup({ claude: { ...NONE, program: 'looking', says: 'Looking.', search: 'running' } })
    await press('Look again')
    expect([rig.sent, step(CLAUDE_STEP).queryByRole('button')]).toEqual([['/setup/claude/look {}'], null])
    rig.state = setup({ claude: { ...NONE, says } })
    await settle(undefined, 1000)
    expect(button('Look again').disabled).toBe(false)
  })

  const ownKey = (): HTMLInputElement => step(CLAUDE_STEP).getByRole('checkbox', { name: 'Use my own key' })
  const saysOfKey = (): string | null | undefined => document.getElementById(ownKey().getAttribute('aria-describedby') ?? '')?.textContent
  const NAMES = ['ANTHROPIC_API_KEY']

  it('says nothing of a key of their own where there is none, and has nowhere to type one', async () => {
    await show(ready())
    expect([step(CLAUDE_STEP).queryByRole('checkbox'), step(CLAUDE_STEP).queryByRole('textbox')]).toEqual([null, null])
    expect(step(CLAUDE_STEP).queryByText(/key/i)).toBeNull()
  })

  it('offers one that is there by its name, off at first, and shows what the server has after each change', async () => {
    const off = ready({ claude: { ...CLAUDE, key: { names: NAMES, isUsed: false } } })
    const on = ready({ claude: { ...CLAUDE, key: { names: NAMES, isUsed: true } } })
    await show(off)
    expect([ownKey().checked, saysOfKey(), step(CLAUDE_STEP).queryByRole('textbox')]).toEqual([
      false, 'Claude Code then bills your key instead of your Claude plan, from the next talk on. It is in ANTHROPIC_API_KEY; the app shows only that name.', null,
    ])
    rig.state = on
    await settle(() => { fireEvent.click(ownKey()) })
    expect([rig.sent, ownKey().checked]).toEqual([['/app/settings {"useOwnKey":true}'], true])
    expect(saysOfKey()).toMatch(/ Claude Code may ask once whether it may use it\. Answer that in its own window or terminal\.$/)
    rig.answers.set('/app/settings', () => Promise.resolve(json({ error: 'It could not be saved.' }, 400)))
    await settle(() => { fireEvent.click(ownKey()) })
    expect([rig.sent.at(-1), ownKey().checked, step(CLAUDE_STEP).getByRole('alert').textContent]).toEqual(['/app/settings {"useOwnKey":false}', true, 'It could not be saved.'])
    rig.state = off
    await settle(() => { fireEvent.click(ownKey()) })
    expect([ownKey().checked, step(CLAUDE_STEP).getByRole('alert').textContent]).toEqual([false, ''])
  })

  it('tells who is not signed in of the key as the other way, and what the check costs then', async () => {
    const says = 'Claude Code is not signed in. Or let it use a key of your own.'
    const claude: ClaudeState = { ...CLAUDE, signedIn: 'no', terminal: 'untried', says, key: { names: NAMES, isUsed: false } }
    await show(ready({ claude }))
    const text = (): string => screen.getByRole('region', { name: `Step ${CLAUDE_STEP}` }).textContent ?? ''
    expect([step(CLAUDE_STEP).queryByText(says) === null, text().includes('uses a little of your Claude plan'), text().includes('Say whether it may use your key')]).toEqual([false, true, false])
    rig.state = ready({ claude: { ...claude, key: { names: NAMES, isUsed: true } } })
    await settle(() => { fireEvent.click(ownKey()) })
    expect([text().includes('bills a little to your key'), text().includes('Say whether it may use your key, if it asks that.')]).toEqual([true, true])
  })

  it('keeps the box when it is on and the key is gone, so that it can be turned off', async () => {
    await show(ready({ claude: { ...CLAUDE, key: { names: [], isUsed: true } } }))
    expect([ownKey().checked, saysOfKey()]).toEqual([true, 'This is on, but no environment variable with a key of yours was found.'])
    rig.state = ready()
    await settle(() => { fireEvent.click(ownKey()) })
    expect([rig.sent, step(CLAUDE_STEP).queryByRole('checkbox')]).toEqual([['/app/settings {"useOwnKey":false}'], null])
  })

  it('says a refusal in its own step, until something is pressed again', async () => {
    await show(ready({ claude: { ...CLAUDE, terminal: 'failed' } }))
    rig.answers.set('/setup/claude/window', () => Promise.resolve(json({ error: 'The window did not open.' }, 409)))
    await press('Open Claude Code')
    expect(step(CLAUDE_STEP).getByRole('alert').textContent).toBe('The window did not open.')
    await press('Open Claude Code')
    expect(step(CLAUDE_STEP).getByRole('alert').textContent).toBe('')
  })
})

describe('the choices', () => {
  it('asks for the folder, says what is wrong with one, and keeps a good one', async () => {
    await show(ready(), { before: (one) => { one.settings = { workFolder: '', workFolderProblem: 'None yet.', workerMode: 'auto', listening: 'whisper' } } })
    const field = screen.getByLabelText<HTMLInputElement>('Which folder may Claude Code work in?')
    // The page begins at its top, and not in the middle.
    expect(document.activeElement).not.toBe(field)
    fireEvent.change(field, { target: { value: 'C:\\none' } })
    rig.answers.set('/app/settings', () => Promise.resolve(json({ error: 'There is no folder C:\\none.' }, 400)))
    await press('Save')
    expect(step(CHOICES).getAllByRole('alert')[0]?.textContent).toBe('There is no folder C:\\none.')
    expect(standing(CHOICES)).toBe('To do')
    fireEvent.change(field, { target: { value: 'C:\\work' } })
    rig.answers.set('/app/settings', () => Promise.resolve(json({ workFolder: 'C:\\work', workerMode: 'auto' })))
    await press('Save')
    expect([standing(CHOICES), screen.queryByRole('textbox'), button('Start talking').disabled]).toEqual(['Done', null, false])
    await press('Change the folder')
    expect(document.activeElement).toBe(screen.getByRole('textbox'))
  })

  it('has the box for whether they trust the folder beside it, without Change, and shows what the server has', async () => {
    await show(ready())
    const box = (): HTMLInputElement => step(CHOICES).getByRole('checkbox', { name: /^I trust what is in this folder/ })
    expect(box().checked).toBe(false)
    await settle(() => { fireEvent.click(box()) })
    expect([rig.sent.at(-1), box().checked]).toEqual(['/app/settings {"trustedFolder":"C:\\\\work"}', true])
    rig.answers.set('/app/settings', () => Promise.resolve(json({ error: 'It could not be saved.' }, 400)))
    await settle(() => { fireEvent.click(box()) })
    expect([rig.sent.at(-1), box().checked]).toEqual(['/app/settings {"trustedFolder":""}', true])
    expect(step(CHOICES).getByText('It could not be saved.')).toBeTruthy()
  })

  it('sends how much Claude Code may do, and shows what the server has', async () => {
    await show(ready())
    const [auto, edits, asks] = screen.getAllByRole<HTMLInputElement>('radio')
    expect(auto?.checked).toBe(true)
    await settle(() => { fireEvent.click(edits as HTMLElement) })
    expect([edits?.checked, rig.sent]).toEqual([true, ['/app/settings {"workerMode":"acceptEdits"}']])
    rig.answers.set('/app/settings', () => Promise.resolve(json({ error: 'That cannot be chosen.' }, 400)))
    await settle(() => { fireEvent.click(asks as HTMLElement) })
    expect(edits?.checked).toBe(true)
    expect(step(CHOICES).getByRole('alert').textContent).toBe('That cannot be chosen.')
    expect(screen.getByRole('link', { name: 'What this means for your PC' }).getAttribute('href')).toMatch(/SECURITY\.md$/)
  })

  const byVoice = (): HTMLInputElement => step(CHOICES).getByRole('checkbox', { name: 'Allow by voice' })
  const allowing = (approveByVoice: boolean) => ({ before: (one: SetupRig) => { one.settings = { ...one.settings, approveByVoice } } })

  it('has the box for a yes by voice right below how much Claude Code may do, saves it, and shows what the server has', async () => {
    await show(ready(), allowing(true))
    expect(step(CHOICES).getByRole('group', { name: 'How much may Claude Code do without asking?' }).nextElementSibling).toBe(byVoice().closest('label'))
    const says = document.getElementById(byVoice().getAttribute('aria-describedby') ?? '')
    expect(says?.textContent).toBe(
      'You can say yes to short, simple requests. The app does not know who is speaking, so anybody in the room can. Without this, only buttons count.',
    )
    expect(byVoice().checked).toBe(true)
    await settle(() => { fireEvent.click(byVoice()) })
    expect([rig.sent, byVoice().checked]).toEqual([['/app/settings {"approveByVoice":false}'], false])
    rig.answers.set('/app/settings', () => Promise.resolve(json({ error: 'It could not be saved.' }, 400)))
    await settle(() => { fireEvent.click(byVoice()) })
    expect([rig.sent.at(-1), byVoice().checked]).toEqual(['/app/settings {"approveByVoice":true}', false])
    expect(step(CHOICES).getByRole('alert').textContent).toBe('It could not be saved.')
    cleanup()
    await show(ready(), allowing(false))
    expect([byVoice().checked, rig.sent]).toEqual([false, []])
  })

  it('has no box for a yes by voice with an older server, which does not say', async () => {
    await show(ready())
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Decides by itself' }).checked).toBe(true)
    expect(screen.queryByRole('checkbox', { name: 'Allow by voice' })).toBeNull()
    expect(screen.queryByText(/You can say yes to short/)).toBeNull()
  })

  const here = (): HTMLInputElement => screen.getByRole('radio', { name: 'This PC' })
  const browser = (): HTMLInputElement => screen.getByRole('radio', { name: 'The browser' })
  const recognizer = (): unknown => (JSON.parse(localStorage.getItem('voice.settings') ?? '{}') as { stt?: string }).stt

  it('has the browser listen until a private part is there, and then this PC', async () => {
    await show(setup({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'fetching' })] }), { before: (one) => { one.whisper = 'missing' } })
    expect([here().disabled, browser().checked]).toEqual([true, true])
    expect(screen.getByText(/Chrome and Edge send the sound of your voice to Google or Microsoft/)).toBeTruthy()
    rig.state = ready({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'there' })] })
    rig.whisper = 'starting'
    await settle(undefined, 1000)
    await settle()
    // The server has chosen it as it came.
    expect([here().checked, recognizer(), rig.sent]).toEqual([true, 'local', []])
    await settle(() => { fireEvent.click(browser()) })
    expect([browser().checked, recognizer(), rig.settings.listening]).toEqual([true, 'browser', 'browser'])
  })

  it('can have nobody listen, also before Whisper is there, which then changes nothing', async () => {
    const nobody = (): HTMLInputElement => screen.getByRole('radio', { name: 'Nobody' })
    await show(setup({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'fetching' })] }), { before: (one) => { one.whisper = 'missing' } })
    await settle(() => { fireEvent.click(nobody()) })
    expect([nobody().checked, recognizer(), rig.sent]).toEqual([true, 'none', ['/app/settings {"listening":"none"}']])
    rig.state = ready({ parts: [part('talk', { state: 'there' }), part('listening', { state: 'there' })] })
    rig.whisper = 'off'
    await settle(undefined, 1000)
    await settle()
    expect([nobody().checked, here().disabled, recognizer()]).toEqual([true, false, 'none'])
  })

  it('leaves the browser alone that was chosen although a private part is there', async () => {
    const parts = [part('talk', { state: 'there' }), part('listening', { state: 'there' })]
    await show(ready({ parts }), { before: (one) => { Object.assign(one, { settings: { ...one.settings, listening: 'browser' }, whisper: 'off' }) } })
    expect([browser().checked, rig.sent]).toEqual([true, []])
    cleanup()
    await show(ready({ parts, isDone: true }), { isAgain: true })
    expect([browser().checked, rig.sent]).toEqual([true, []])
  })
})

describe('answers', () => {
  it('drops the one to an older look that comes after the one to a press', async () => {
    await show(setup({ parts: [part('talk', { state: 'fetching', got: 10e6 })] }))
    const old = held(setup({ parts: [part('talk', { state: 'fetching', got: 20e6 })] }))
    rig.answers.set('/setup/state', old.answer)
    await settle(undefined, 1000)
    rig.state = setup({ parts: [part('talk', { got: 30e6 })] })
    await press('Stop')
    expect(button(/^Install/).textContent).toBe('Install, 70 MB')
    await settle(old.go)
    expect(button(/^Install/).textContent).toBe('Install, 70 MB')
  })

  it('does not look, or press again, while a press waits for its answer', async () => {
    await show(setup({ parts: [part('talk', { state: 'fetching' })] }))
    const slow = held(setup())
    rig.answers.set('/setup/stop', slow.answer)
    await press('Stop')
    await press('Stop')
    await settle(() => { window.dispatchEvent(new Event('focus')) }, 3000)
    expect([rig.sent, rig.looks]).toEqual([['/setup/stop {}'], 0])
    await settle(slow.go)
    expect(button(/^Install/)).toBeTruthy()
  })

  it('looks once when the window gets the keyboard back, and not while nobody sees the page', async () => {
    await show(setup())
    rig.state = ready()
    await settle(() => { window.dispatchEvent(new Event('focus')) }, 3000)
    expect([rig.looks, standing(PARTS)]).toEqual([1, 'Done'])
    cleanup()
    await show(setup({ parts: [part('talk', { state: 'fetching' })] }))
    const turn = (to: DocumentVisibilityState) => () => {
      visible = to
      document.dispatchEvent(new Event('visibilitychange'))
    }
    await settle(turn('hidden'))
    await settle(undefined, 5000)
    expect(rig.looks).toBe(0)
    await settle(turn('visible'))
    expect(rig.looks).toBe(1)
    cleanup()
    await settle(undefined, 5000)
    expect(rig.looks).toBe(1)
  })

  it('says that the app has ended, and goes on once it is back', async () => {
    await show(setup({ parts: [part('talk', { state: 'fetching' })] }))
    rig.isDown = true
    await settle(undefined, 1000)
    const said = 'Midnight Avatars is not running any more. Start it again, and this page goes on where it was.'
    expect(screen.getByText(said)).toBeTruthy()
    rig.isDown = false
    await settle(undefined, 1000)
    expect(screen.queryByText(said)).toBeNull()
    rig.isDown = true
    await press('Stop')
    expect(screen.getByText(said)).toBeTruthy()
    rig.isDown = false
    await press('Try again')
    expect(screen.queryByText(said)).toBeNull()
  })
})

describe('the end', () => {
  it('has the server know it, and then starts', async () => {
    await show(ready())
    await press('Start talking')
    expect(rig.sent).toEqual(['/setup/done {"isDone":true}'])
    expect(left.map(({ state, isStart }) => [state.isDone, isStart])).toEqual([[true, true]])
  })

  it('stays when the server refuses', async () => {
    await show(ready())
    rig.answers.set('/setup/done', () => Promise.resolve(json({ error: 'It could not be kept.' }, 409)))
    await press('Start talking')
    expect([step(READY).getByRole('alert').textContent, left]).toEqual(['It could not be kept.', []])
  })

  it('has a way back only when it was opened again, and looks anew then', async () => {
    await show(ready())
    expect(screen.queryByRole('button', { name: 'Back to the talk' })).toBeNull()
    cleanup()
    await show(ready({ isDone: true }), { isAgain: true })
    expect(rig.looks).toBe(1)
    await press('Back to the talk')
    expect(left.map(one => one.isStart)).toEqual([false])
    expect(rig.sent).toEqual([])
  })
})
