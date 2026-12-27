/**
 * Waiting for a microphone to come back after it was lost under a live session.
 *
 * Only the lost device, or one that was not there after the loss, is opened.
 * Whatever else is connected is left alone: a webcam across the room is not what
 * the user was talking into. A headset plugged into another port comes back as
 * another device, which is why a new one counts.
 *
 * The phone's microphone is not unplugged, but taken away by the phone while the page is
 * out of view, and the list of devices says nothing of that. A session that goes on there
 * simply asks for it again ({@link askForMic}).
 */

/** How often to look between the browser's own notices; a wireless headset is listed before it can be opened. */
export const MIC_RETURN_POLL_MS = 2_000

/** Chrome's names for whichever device the system prefers; each is listed under its own id as well. */
const ALIASES: ReadonlySet<string> = new Set(['', 'default', 'communications'])

/** The microphone that was lost. */
export interface LostMic {
  /** The saved choice it was opened for; undefined for the default one. */
  readonly deviceId: string | undefined
  /** Its track's label, which for the default one ends in the device's own. */
  readonly label: string
}

export interface MicReturnDeps {
  readonly devices: Pick<MediaDevices, 'enumerateDevices' | 'addEventListener' | 'removeEventListener'>
  setTimer(handler: () => void, everyMs: number): number
  clearTimer(id: number): void
  /**
   * Try to open one microphone.
   * @param deviceId - the microphone.
   * @returns true when there is nothing left to wait for.
   */
  reopen(deviceId: string): Promise<boolean>
}

/**
 * Watch for the microphone until it is open again.
 * @param lost - the microphone that went away.
 * @param deps - the browser's devices, the clock and the way to open one.
 * @returns stops watching.
 */
export function watchForMic(lost: LostMic, deps: MicReturnDeps): () => void {
  let stopped = false
  let looking = false
  let again = false
  /** Microphones that have been connected ever since the loss; null until they have been listed once. */
  let staying: ReadonlySet<string> | null = null

  const look = async (): Promise<void> => {
    const listed = await deps.devices.enumerateDevices().catch(() => null)
    if (listed === null) return
    const first = staying === null
    const mics = listed.filter(one => one.kind === 'audioinput' && !ALIASES.has(one.deviceId))
    const before = staying ?? new Set(mics.map(one => one.deviceId))
    staying = new Set(mics.map(one => one.deviceId).filter(id => before.has(id)))
    // Only what is there to compare with: a device that fails as soon as it is
    // opened is then tried at the pace of the timer, not as fast as it fails.
    if (first) return
    const isLost = (one: MediaDeviceInfo): boolean =>
      one.deviceId === lost.deviceId || (one.label !== '' && lost.label.endsWith(one.label))
    const wanted = [...mics.filter(isLost), ...mics.filter(one => !isLost(one) && !before.has(one.deviceId))]
    for (const { deviceId } of wanted) {
      if (stopped) return
      if (await deps.reopen(deviceId)) {
        stop()
        return
      }
    }
  }

  const check = async (): Promise<void> => {
    again = true
    if (looking) return
    looking = true
    // A notice that arrives while looking may be the one that matters.
    while (again && !stopped) {
      again = false
      await look()
    }
    looking = false
  }

  const onChange = (): void => { void check() }
  const timer = deps.setTimer(onChange, MIC_RETURN_POLL_MS)
  deps.devices.addEventListener('devicechange', onChange)
  onChange()

  function stop(): void {
    if (stopped) return
    stopped = true
    deps.clearTimer(timer)
    deps.devices.removeEventListener('devicechange', onChange)
  }
  return stop
}

export interface MicAskDeps {
  /** Whether somebody sees the page. The microphone is not asked for otherwise. */
  seen(): boolean
  /** Whether the phone has said no. It might put its question again with every try, so only a touch leads to one then. */
  refused(): boolean
  /**
   * Call back with every touch of the page.
   * @returns stops doing so.
   */
  onTouch(handler: () => void): () => void
  setTimer(handler: () => void, everyMs: number): number
  clearTimer(id: number): void
  /**
   * Try to open the microphone. Must settle, and must not reject.
   * @returns true when there is nothing left to wait for.
   */
  open(): Promise<boolean>
}

/**
 * Ask for the phone's microphone until it is open: now, again and again, and with a touch.
 * @param deps - the page, the clock and the way to open it.
 * @returns stops asking.
 */
export function askForMic(deps: MicAskDeps): () => void {
  let stopped = false
  let asking = false
  const ask = async (): Promise<void> => {
    if (stopped || asking || !deps.seen()) return
    asking = true
    const isDone = await deps.open()
    asking = false
    if (isDone) stop()
  }
  const askUnlessRefused = (): void => { if (!deps.refused()) void ask() }
  const timer = deps.setTimer(askUnlessRefused, MIC_RETURN_POLL_MS)
  const forget = deps.onTouch(() => { void ask() })
  askUnlessRefused()

  function stop(): void {
    if (stopped) return
    stopped = true
    deps.clearTimer(timer)
    forget()
  }
  return stop
}
