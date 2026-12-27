/**
 * The music duck: while the voice speaks, the audio playing in OTHER Windows
 * apps is held down and comes back after. The lowering itself is the host's
 * (`POST /audio/duck`, served by `server/host/audio-duck.ts` over Core
 * Audio); this module only decides WHEN, which is the part with all the edges
 * in it.
 *
 * Refcounted rather than a boolean, because one sound can begin before the last
 * has ended. The first `begin` ducks, the last `end` lifts — and only
 * after {@link RELEASE_MS} of quiet, so the gap between two sentences of one
 * reply does not let the music surge back for a third of a second. A heartbeat
 * re-POSTs every {@link HEARTBEAT_MS} so the host's own hold timer cannot
 * expire underneath a long read, and so an app that starts playing mid-read is
 * caught too.
 *
 * Every dependency is injected — fetch, the two timer functions, the user
 * agent string and a getter for the live preferences — so the module is
 * DOM-free, and a test needs no browser. It never throws and never logs: where the
 * server cannot lower anything, the first non-JSON, non-2xx or thrown answer puts
 * the controller to sleep for the rest of the page's life instead of retrying on
 * every sentence.
 */

import type { Fetch } from './voice-local.ts'
import type { VoiceSettings } from './voice-settings.ts'

const DUCK_ROUTE = '/audio/duck'
/** Re-POST cadence; must stay well under the host's own hold expiry (45 s). */
export const HEARTBEAT_MS = 15_000
/** Quiet required before the music is let back up, so sentence gaps do not flap it. */
export const RELEASE_MS = 700

export interface DuckDeps {
  /** The page's fetch; `/audio/duck` is same-origin and relative. */
  fetchFn: Fetch
  /** The live preferences; `duck.enabled`, `duck.level` and `duck.except` are read per POST. */
  settings: () => VoiceSettings
  /** `navigator.userAgent`; names the browser this page is actually running in. */
  userAgent: string
  /**
   * `window.setTimeout`.
   * @param run - what to run.
   * @param ms - the delay.
   * @returns the handle to cancel with.
   */
  setTimer: (run: () => void, ms: number) => number
  /**
   * `window.clearTimeout`.
   * @param handle - what {@link DuckDeps.setTimer} returned.
   */
  clearTimer: (handle: number) => void
}

/**
 * The Windows process the page itself is playing through. Order matters: an
 * Edge or Opera user agent carries `Chrome/` too, so the derivative has to be
 * ruled out before the base. Every TTS byte leaves through THIS process, so
 * ducking it would duck the voice itself — which is why the answer is
 * unioned into the exclusions whatever the user's own list says.
 * @param userAgent - `navigator.userAgent`.
 * @returns the executable name, or undefined for a browser we cannot name.
 */
export function browserProcessName(userAgent: string): string | undefined {
  if (userAgent.includes('Edg/')) return 'msedge.exe'
  if (userAgent.includes('OPR/')) return 'opera.exe'
  if (userAgent.includes('Firefox/')) return 'firefox.exe'
  if (userAgent.includes('Chrome/')) return 'chrome.exe'
  return undefined
}

export interface Duck {
  /** One more sound is starting; the first of them ducks the music. */
  begin(): void
  /** One sound has stopped; the last of them lifts the music, after {@link RELEASE_MS}. */
  end(): void
  /** Drop every timer and lift the music if it is still held. */
  dispose(): void
}

/**
 * Build a duck controller.
 * @param deps - fetch, timers, and the live preferences.
 * @returns the handle the speaker holds while it sounds.
 */
export function createDuck(deps: DuckDeps): Duck {
  /** How many sounds are open right now. */
  let held = 0
  /** True between a POSTed `active: true` and its `active: false`. */
  let active = false
  /**
   * True once the route has answered as something other than the server's own route,
   * or once this controller was disposed: nothing is posted again either way.
   */
  let quiet = false
  let release: number | undefined
  let beat: number | undefined

  const clearRelease = (): void => {
    if (release === undefined) return
    deps.clearTimer(release)
    release = undefined
  }

  const stopBeat = (): void => {
    if (beat === undefined) return
    deps.clearTimer(beat)
    beat = undefined
  }

  /** Give up for good: no more POSTs, no more timers, nothing held. */
  const goQuiet = (): void => {
    quiet = true
    active = false
    held = 0
    clearRelease()
    stopBeat()
  }

  /**
   * Tell the host where the other apps should sit. The answer decides whether
   * this controller keeps talking at all.
   * @param on - true to duck, false to restore.
   */
  const post = (on: boolean): void => {
    const duck = deps.settings().duck
    const browser = browserProcessName(deps.userAgent)
    const except = browser === undefined || duck.except.includes(browser)
      ? duck.except
      : [...duck.except, browser]
    const body = on ? { active: true, level: duck.level, except } : { active: false }
    void deps.fetchFn(DUCK_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then((response) => {
      const json = (response.headers.get('content-type') ?? '').includes('application/json')
      if (!response.ok || !json) goQuiet()
    }, () => {
      // No server, a refused connection: the same as a route that is not there.
      goQuiet()
    })
  }

  const startBeat = (): void => {
    beat = deps.setTimer(() => {
      beat = undefined
      if (quiet || !active) return
      post(true)
      startBeat()
    }, HEARTBEAT_MS)
  }

  /** Let the music back up, if this controller is what is holding it down. */
  const restore = (): void => {
    stopBeat()
    if (!active) return
    active = false
    post(false)
  }

  return {
    begin(): void {
      if (quiet || !deps.settings().duck.enabled) return
      // A begin inside the release window keeps the duck that is still held
      // rather than posting a second one.
      clearRelease()
      held += 1
      if (active) return
      active = true
      post(true)
      startBeat()
    },
    end(): void {
      // Guarded rather than counted down blindly: a sound that began while
      // ducking was off, or after the route went quiet, has nothing to release.
      if (held === 0) return
      held -= 1
      if (held > 0) return
      clearRelease()
      release = deps.setTimer(() => {
        release = undefined
        restore()
      }, RELEASE_MS)
    },
    dispose(): void {
      clearRelease()
      held = 0
      restore()
      quiet = true
    },
  }
}
