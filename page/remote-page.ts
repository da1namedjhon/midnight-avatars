/**
 * Whether this page is a phone's: it was not opened on the PC that runs the server.
 * Voice keeps other rules on it, because the sound, the microphone and the screen are
 * the phone's and not the PC's.
 *
 * The server answers only the PC it runs on, so there is no such page at present. What
 * asks for one here is ready for when there is a safe way to it, and so is Light mode
 * (`voice-settings.ts`), which only such a page has.
 */

/**
 * Whether a host name is another computer's.
 * @param hostname - as `location.hostname` gives it.
 * @returns false for the names of this computer itself.
 */
export function isRemoteHostname(hostname: string): boolean {
  if (hostname === 'localhost' || hostname === '[::1]') return false
  const parts = hostname.split('.')
  const loopbackV4 = parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  return !loopbackV4
}

/**
 * Whether this page is the phone's.
 * @returns false on the PC, and where there is no page at all.
 */
export function isRemotePage(): boolean {
  return typeof location !== 'undefined' && isRemoteHostname(location.hostname)
}
