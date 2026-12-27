// When a lost microphone counts as back: the device itself, or one that was not
// there after the loss, and never another that has been connected all along. And when the
// phone's, which is not on any list, is asked for again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askForMic, MIC_RETURN_POLL_MS, watchForMic } from '../../page/voice-live-mic-return.ts'
import type { LostMic } from '../../page/voice-live-mic-return.ts'

const input = (deviceId: string, label = ''): MediaDeviceInfo => ({ kind: 'audioinput', deviceId, label }) as MediaDeviceInfo
const WEBCAM = input('webcam', 'Webcam')
const HEADSET = input('headset', 'Headset')
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

/** Watch for a microphone over a device list the case can change. */
async function watch(lost: LostMic, list: MediaDeviceInfo[], reopen = vi.fn((_id: string) => Promise.resolve(true))) {
  const devices = Object.assign(new EventTarget(), { list, enumerateDevices: () => Promise.resolve(devices.list) })
  const stop = watchForMic(lost, {
    devices,
    setTimer: (handler, everyMs) => setInterval(handler, everyMs) as unknown as number,
    clearTimer: (id) => { clearInterval(id) },
    reopen,
  })
  await flush()
  const change = async (next: MediaDeviceInfo[]): Promise<void> => {
    devices.list = next
    devices.dispatchEvent(new Event('devicechange'))
    await flush()
  }
  return { devices, stop, change, tried: () => reopen.mock.calls.map(([id]) => id) }
}

describe('watchForMic', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each([
    ['by the saved choice', { deviceId: 'headset', label: '' }],
    ['by the name of the default one', { deviceId: undefined, label: 'Default - Headset' }],
  ])('knows the lost one %s, even in a list that had not dropped it yet', async (_how, lost) => {
    const { change, tried } = await watch(lost, [WEBCAM, HEADSET])
    expect(tried()).toEqual([])
    await change([WEBCAM, input('default', 'Default - Headset'), HEADSET])
    expect(tried()).toEqual(['headset'])
  })

  it('takes a new one, but none that was there all along', async () => {
    const { change, tried } = await watch({ deviceId: 'headset', label: 'Headset' }, [WEBCAM])
    await change([WEBCAM, input('default', 'Default - Webcam')])
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 5)
    expect(tried()).toEqual([])
    await change([WEBCAM, input('other-port', 'Headset (2)')])
    expect(tried()).toEqual(['other-port'])
  })

  it('keeps trying one that is listed before it can be opened, then stops looking', async () => {
    const reopen = vi.fn((_id: string) => Promise.resolve(reopen.mock.calls.length >= 3))
    const { change, tried } = await watch({ deviceId: 'headset', label: 'Headset' }, [], reopen)
    await change([HEADSET])
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 10)
    expect(tried()).toEqual(['headset', 'headset', 'headset'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops when told to', async () => {
    const { stop, change, tried } = await watch({ deviceId: 'headset', label: 'Headset' }, [])
    stop()
    await change([HEADSET])
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 5)
    expect(tried()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('askForMic', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** Ask for the phone's microphone. A case says what becomes of each try. */
  async function asking(tries: (() => Promise<boolean>)[], page = { seen: true, refused: false }) {
    const open = vi.fn(() => tries.shift()?.() ?? Promise.resolve(true))
    const touched = new Set<() => void>()
    const stop = askForMic({
      seen: () => page.seen,
      refused: () => page.refused,
      onTouch: (handler) => {
        touched.add(handler)
        return () => { touched.delete(handler) }
      },
      setTimer: (handler, everyMs) => setInterval(handler, everyMs) as unknown as number,
      clearTimer: (id) => { clearInterval(id) },
      open,
    })
    await flush()
    const touch = async (): Promise<void> => {
      for (const handler of [...touched]) handler()
      await flush()
    }
    const isOver = (): boolean => touched.size === 0 && vi.getTimerCount() === 0
    return { page, open, stop, touch, isOver }
  }
  const no = (): Promise<boolean> => Promise.resolve(false)

  it('asks at once and again until it is open, and then no more', async () => {
    const { open, isOver } = await asking([no, no])
    expect(open).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 10)
    expect([open.mock.calls.length, isOver()]).toEqual([3, true])
  })

  it('asks only with a touch once the phone has refused it', async () => {
    const { open, touch, isOver } = await asking([no], { seen: true, refused: true })
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 10)
    expect(open).not.toHaveBeenCalled()
    await touch()
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 10)
    expect(open).toHaveBeenCalledTimes(1)
    await touch()
    expect([open.mock.calls.length, isOver()]).toEqual([2, true])
  })

  it('does not ask twice at once, nor for a page nobody sees, nor when it is over', async () => {
    const first = Promise.withResolvers<boolean>()
    const { page, open, touch, stop, isOver } = await asking([() => first.promise])
    await touch()
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 3)
    expect(open).toHaveBeenCalledTimes(1)
    page.seen = false
    first.resolve(false)
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 3)
    await touch()
    expect(open).toHaveBeenCalledTimes(1)
    stop()
    page.seen = true
    await vi.advanceTimersByTimeAsync(MIC_RETURN_POLL_MS * 3)
    expect([open.mock.calls.length, isOver()]).toEqual([1, true])
  })
})
