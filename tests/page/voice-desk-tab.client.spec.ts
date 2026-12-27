// @vitest-environment jsdom
// Which view the page has while voice is on, and how long the choice is kept.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveVoice } from '../../page/voice-live.ts'

type Session = Pick<LiveVoice, 'phase' | 'fate'>
const voice = vi.hoisted(() => ({ state: {} as object, listeners: new Set<() => void>() }))
vi.mock('../../page/voice-live.ts', () => ({
  getLiveVoice: () => voice.state,
  subscribeLiveVoice: (listener: () => void) => {
    voice.listeners.add(listener)
    return () => { voice.listeners.delete(listener) }
  },
}))

/** Move the session. */
function goes(phase: Session['phase'], fate: Session['fate'] = 'ended'): void {
  voice.state = { phase, fate } satisfies Session
  for (const listener of [...voice.listeners]) listener()
}

/** Load the module as a page does that has just been opened, or as another copy that takes the place of this one. */
async function load(phase: Session['phase']): Promise<typeof import('../../page/voice-desk-tab.ts')> {
  vi.resetModules()
  voice.listeners.clear()
  voice.state = { phase, fate: 'ended' } satisfies Session
  const module = await import('../../page/voice-desk-tab.ts')
  module.subscribeDeskTab(() => undefined)
  return module
}

beforeEach(() => { sessionStorage.clear() })

describe('the view of the page', () => {
  it('is none while voice is off, and the chat when voice starts', async () => {
    const { getDeskTab, subscribeDeskTab } = await load('off')
    const seen: unknown[] = []
    const stop = subscribeDeskTab(() => { seen.push(getDeskTab()) })
    goes('starting')
    goes('on')
    stop()
    goes('off')
    expect([seen, getDeskTab()]).toEqual([['chat', 'chat'], null])
  })

  it('is kept through a reload of the page, which takes the session up again', async () => {
    const before = await load('on')
    before.chooseDeskTab('claude')
    // The page that goes says that the session has ended for it.
    goes('off')
    const after = await load('off')
    goes('starting')
    goes('on')
    expect(after.getDeskTab()).toBe('claude')
  })

  it('is kept through a new copy of the module, whichever of the two begins first', async () => {
    const before = await load('on')
    before.chooseDeskTab('claude')
    const after = await load('on')
    expect(after.getDeskTab()).toBe('claude')
    // The next one of this page is a new one all the same.
    goes('off')
    goes('starting')
    expect(after.getDeskTab()).toBe('chat')
  })

  it('is the chat again for the next session on the same page, and stays while one goes over into the next', async () => {
    const { chooseDeskTab, getDeskTab } = await load('off')
    goes('starting')
    goes('on')
    chooseDeskTab('claude')
    goes('starting')
    goes('on')
    expect(getDeskTab()).toBe('claude')
    goes('off')
    goes('starting')
    expect([getDeskTab(), sessionStorage.getItem('voice.view')]).toEqual(['chat', 'chat'])
  })

  it.each(['running', 'moved'] as const)('is not kept for a page that is loaded after the session has ended as "%s"', async (fate) => {
    const before = await load('on')
    before.chooseDeskTab('claude')
    goes('off', fate)
    const after = await load('off')
    goes('starting')
    expect(after.getDeskTab()).toBe('chat')
  })

  it('is the chat where something else is stored, or nothing can be', async () => {
    sessionStorage.setItem('voice.view', 'something else')
    expect((await load('on')).getDeskTab()).toBe('chat')
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const { chooseDeskTab, getDeskTab } = await load('on')
    chooseDeskTab('claude')
    expect(getDeskTab()).toBe('claude')
    blocked.mockRestore()
  })
})
