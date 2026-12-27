// @vitest-environment jsdom
// The running time of an agent: how it is written, when it counts and when it
// stands still, and that nothing around it is drawn again for a second.
import { act, cleanup, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPanel } from '../../page/shell.tsx'
import { beginLiveAgents, noteLiveAgents } from '../../page/voice-live-agents.ts'
import { Elapsed, formatElapsed } from '../../page/VoiceElapsed.tsx'

const T0 = Date.UTC(2026, 11, 22, 17)
const pass = (ms: number): void => { act(() => { vi.advanceTimersByTime(ms) }) }
const shown = (): string => document.body.textContent ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  beginLiveAgents()
  act(() => { setPanel('voice') })
})

afterEach(() => {
  cleanup()
  act(() => { setPanel('none') })
  vi.useRealTimers()
})

describe('formatElapsed', () => {
  it('writes a time the way Claude Code does', () => {
    const written = [0, 999, 8_000, 59_999, 60_000, 84_000, 3_599_999, 3_600_000, 3_725_000, 90_000_000].map(formatElapsed)
    expect(written).toEqual(['0s', '0s', '8s', '59s', '1m 0s', '1m 24s', '59m 59s', '1h 0m', '1h 2m', '25h 0m'])
  })

  it('counts a start that has not come yet as none', () => {
    expect(formatElapsed(-5_000)).toBe('0s')
  })
})

describe('Elapsed', () => {
  it('counts by itself, without drawing what it stands in again', () => {
    let drawn = 0
    const Row = (): ReactElement => {
      drawn += 1
      return <p>Fix the build <Elapsed from={T0 - 58_000} /></p>
    }
    render(<Row />)
    expect(shown()).toBe('Fix the build 58s')
    pass(1_000)
    expect(shown()).toBe('Fix the build 59s')
    pass(25_000)
    expect(shown()).toBe('Fix the build 1m 24s')
    expect(drawn).toBe(1)
  })

  it('stands still once there is an end, and leaves no timer behind', () => {
    const { rerender } = render(<Elapsed from={T0 - 8_000} />)
    expect(vi.getTimerCount()).toBe(1)
    pass(2_000)
    rerender(<Elapsed from={T0 - 8_000} to={T0 + 2_500} />)
    expect(shown()).toBe('10s')
    expect(vi.getTimerCount()).toBe(0)
    pass(60_000)
    expect(shown()).toBe('10s')
    // Continued: a new start, and no end.
    rerender(<Elapsed from={T0 + 62_000} />)
    expect(shown()).toBe('0s')
    pass(3_000)
    expect(shown()).toBe('3s')
  })

  it('has one timer for all that count, until the last of them goes', () => {
    const both = render(<><Elapsed from={T0} /><Elapsed from={T0 - 60_000} /></>)
    expect(vi.getTimerCount()).toBe(1)
    pass(5_000)
    expect(shown()).toBe('5s1m 5s')
    both.rerender(<><Elapsed from={T0} /></>)
    expect(vi.getTimerCount()).toBe(1)
    both.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not count while the page is hidden, and is right when it is back', () => {
    render(<Elapsed from={T0} />)
    act(() => { setPanel('none') })
    expect(vi.getTimerCount()).toBe(0)
    pass(90_000)
    expect(shown()).toBe('0s')
    act(() => { setPanel('voice') })
    expect(shown()).toBe('1m 30s')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('goes by the host’s clock', () => {
    const hostNow = T0 - 7_200_000
    noteLiveAgents({ state: 'working', task: '', activity: '', sessionId: '', cwd: '', now: hostNow })
    render(<Elapsed from={hostNow - 84_000} />)
    expect(shown()).toBe('1m 24s')
    pass(1_000)
    expect(shown()).toBe('1m 25s')
  })

  it('is given to a screen reader only once it stands still', () => {
    const { container, rerender } = render(<Elapsed from={T0} lead=" · " />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
    rerender(<Elapsed from={T0} to={T0 + 4_000} lead=" · " />)
    expect(container.firstElementChild?.hasAttribute('aria-hidden')).toBe(false)
    expect(shown()).toBe(' · 4s')
  })

  it('keeps the room of its last number from one digit to two', () => {
    const { container } = render(<Elapsed from={T0 - 9_000} />)
    const room = (): string | undefined => container.querySelector<HTMLElement>('span span')?.style.minWidth
    expect([shown(), room()]).toEqual(['9s', '3ch'])
    pass(1_000)
    expect([shown(), room()]).toEqual(['10s', '3ch'])
    pass(59_000)
    expect([shown(), room()]).toEqual(['1m 9s', '6ch'])
    pass(1_000)
    expect([shown(), room()]).toEqual(['1m 10s', '6ch'])
  })
})
