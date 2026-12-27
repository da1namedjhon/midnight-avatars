// @vitest-environment jsdom
// The notes that say how long something takes and why, so that nobody takes a step that shows nothing new for stuck.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setupHost } from '../../page/setup-host.ts'
import type { Part } from '../../page/setup-host.ts'
import { AvatarList } from '../../page/setup/AvatarList.tsx'
import { PartRow } from '../../page/setup/PartRow.tsx'
import { avatar, part } from './setup-rig.ts'

Element.prototype.scrollIntoView = vi.fn()
afterEach(cleanup)

const IDS = ['linux', 'card', 'download', 'python', 'packages', 'models', 'engines', 'trial']
/** The face while it is at one of its steps. */
const faceAt = (id: string, state: Part['state'] = 'installing'): Partial<Part> => (
  { state, steps: IDS.map((one, index) => ({ id: one, title: one, share: 10, done: index < IDS.indexOf(id) ? 1 : 0 })) }
)
/** What the row of a part says of the wait. */
function noteOf(id: Part['id'], change: Partial<Part>): string | undefined {
  cleanup()
  render(<PartRow part={part(id, change)} isTicked isPressed={false} onTick={vi.fn()} onPrepare={vi.fn()} onRemove={vi.fn()} />)
  return screen.queryAllByText(/^(About|Up to|How long) /).map(one => one.textContent).join('|') || undefined
}

describe('the notes on what takes long', () => {
  it('gives each long step of the face a time and a reason, and the short ones none', () => {
    expect(noteOf('face', faceAt('linux'))).toMatch(/^About a minute\. /)
    expect(noteOf('face', faceAt('packages'))).toMatch(/^About 3 to 15 minutes\. /)
    expect(noteOf('face', faceAt('trial'))).toMatch(/^About 2 to 10 minutes\. /)
    for (const id of ['card', 'python', 'models']) expect(noteOf('face', faceAt(id))).toBeUndefined()
  })

  it('explains the engines at length, and says which one is being built', () => {
    const at = (done: number): string => {
      cleanup()
      const steps = (faceAt('engines').steps ?? []).map(one => one.id === 'engines' ? { ...one, done } : one)
      render(<PartRow part={part('face', { state: 'installing', steps })} isTicked isPressed={false} onTick={vi.fn()} onPrepare={vi.fn()} onRemove={vi.fn()} />)
      return screen.getByText(/^This is the longest step/).closest('div')?.textContent ?? ''
    }
    expect([0, .25, .5, .75, .95].map(done => /ready to build 3|engine \d of 3/.exec(at(done))?.[0]))
      .toEqual(['ready to build 3', 'engine 1 of 3', 'engine 2 of 3', 'engine 3 of 3', 'engine 3 of 3'])
    for (const word of ['only once', '15 to 30 minutes on a laptop', 'it is normal that it stands still', 'plugged in', 'finished engines are kept']) expect(at(.25).replace(/\s+/g, ' ')).toContain(word)
  })

  it('says it of a download, of unpacking and of WSL, and nothing once it is over or has not begun', () => {
    expect(noteOf('face', faceAt('download', 'fetching'))).toMatch(/depends on your connection/)
    expect(noteOf('talk', { state: 'fetching' })).toMatch(/depends on your connection/)
    expect(noteOf('listening-large', { state: 'unpacking' })).toMatch(/^Up to 2 minutes\. /)
    expect(noteOf('face', { state: 'needs-admin', isPreparing: true })).toMatch(/^About 5 minutes\. /)
    for (const state of ['missing', 'there', 'failed', 'waiting'] as const) expect(noteOf('talk', { state })).toBeUndefined()
  })

  it('turns a ring at whatever is under way, and at nothing else', () => {
    const turning = (id: Part['id'], change: Partial<Part>): (string | null | undefined)[] => {
      noteOf(id, change)
      return [...document.querySelectorAll('[data-turns]')].map(one => one.closest('li ol > li')?.textContent ?? one.parentElement?.textContent)
    }
    expect(turning('face', faceAt('engines'))).toEqual(['Installing', 'engines'])
    expect(turning('talk', { state: 'fetching' })).toEqual(['Downloading'])
    expect(turning('listening-large', { state: 'unpacking' })).toEqual(['Unpacking'])
    expect(turning('face', { state: 'needs-admin', isPreparing: true })).toEqual(['Windows is at work'])
    for (const state of ['missing', 'there', 'failed', 'needs-admin'] as const) expect(turning('talk', { state })).toEqual([])
    expect(turning('face', faceAt('download', 'waiting'))).toEqual([])
  })

  it('says it once for the avatars while one is taken apart', () => {
    const list = (state: 'installing' | 'waiting' | 'there'): void => {
      cleanup()
      render(<AvatarList avatars={{ why: '', list: [avatar('ada', { state }), avatar('bo', { state })] }} isGoal={false} lack="" withFace={undefined} isTicked={() => false} onTick={vi.fn()} onRetry={vi.fn()} />)
    }
    list('installing')
    expect(screen.getAllByText(/^Last step, about 1 to 5 minutes for each avatar: .* This goes on by itself/)).toHaveLength(1)
    list('waiting')
    expect(screen.getAllByText(/are unpacked by themselves/)).toHaveLength(1)
    list('there')
    expect(screen.queryByText(/minutes for each|by themselves/)).toBeNull()
  })

  it('tells an app that is only slow from one that has ended', async () => {
    const saidAfter = async (error: Error): Promise<unknown> => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(error)))
      return setupHost.look().catch((thrown: unknown) => (thrown as Error).message)
    }
    expect(await saidAfter(new DOMException('late', 'TimeoutError'))).toMatch(/^Midnight Avatars has not answered for a while\. .* this page goes on by itself\.$/)
    expect(await saidAfter(new TypeError('Failed to fetch'))).toMatch(/is not running any more/)
    vi.unstubAllGlobals()
  })
})
