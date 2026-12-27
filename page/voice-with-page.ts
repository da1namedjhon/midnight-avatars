/**
 * Voice comes with the page: once the page is on show the live voice session starts where none is on, and the
 * field for typing to it is there as soon as it can be used, so that the user can talk or type at once. It happens
 * each time the page comes on show, so what they end after that stays ended until then. When voice does not start is
 * in `voice-live.ts` ({@link startByItself}); the setting that turns that off keeps the field closed too.
 */

import { pageStorage, subscribePanel } from './shell.tsx'
import { getLiveVoice, startByItself, subscribeLiveVoice } from './voice-live.ts'
import { openSay } from './voice-live-say.ts'
import { loadVoiceSettings } from './voice-settings.ts'

/**
 * Bring voice each time the page comes on show.
 * @returns stops doing so.
 */
export function bringVoiceWithPage(): () => void {
  const out = new AbortController()
  /** Whether the field is still to open for the last time it came on show. */
  let isDue = false
  // Voice may be on already, or be starting with the page, and takes no message before it is on.
  const showField = (): void => {
    if (!isDue || getLiveVoice().phase !== 'on') return
    isDue = false
    openSay(true, true)
  }
  const unsubscribePanel = subscribePanel((panel) => {
    isDue = panel === 'voice' && loadVoiceSettings(pageStorage).startWithPage
    if (!isDue) return
    showField()
    void startByItself(out.signal)
  })
  const unsubscribeVoice = subscribeLiveVoice(showField)
  return () => {
    out.abort()
    unsubscribePanel()
    unsubscribeVoice()
  }
}
