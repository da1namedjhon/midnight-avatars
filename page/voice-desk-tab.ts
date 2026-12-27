/**
 * Which of its two views the page has while voice is on: the chat, or Claude Code. Each has the whole width of the page, and the
 * title row has a tab for each (`VoicePage.tsx`).
 *
 * Voice starts with the chat. The view that was chosen after that is kept through a reload of the page, which takes the same
 * session up again (`voice-live-marker.ts`): it is in the storage of the browser's tab, as the word of the session is. What the
 * user ends begins with the chat the next time, on this page and on the next.
 *
 * While voice is off there is no such view.
 */

import { tabStorage } from './voice-live-marker.ts'
import { getLiveVoice, subscribeLiveVoice } from './voice-live.ts'

/** The views, in the order of their tabs. */
export const DESK_TABS = ['chat', 'claude'] as const

export type DeskTab = typeof DESK_TABS[number]

const KEY = 'voice.view'

/**
 * The id of a view's tab in the page, which names the view.
 * @param tab - the view.
 * @returns the id.
 */
export const tabId = (tab: DeskTab): string => `cc-desk-tab-${tab}`

/**
 * The id of what a tab puts on show.
 * @param tab - the view.
 * @returns the id.
 */
export const panelId = (tab: DeskTab): string => `cc-desk-${tab}`

/** The view the page before had, if it had one. */
function readTab(): DeskTab {
  try {
    const stored = tabStorage.getItem(KEY)
    return DESK_TABS.find(tab => tab === stored) ?? 'chat'
  } catch {
    // Blocked site data.
    return 'chat'
  }
}

let chosen = readTab()
const listeners = new Set<() => void>()
/** Whether {@link watch} has begun. */
let isWatched = false

/**
 * Have the chat back with every new start. It begins with the first who asks for the view and not with the module, which can be
 * loaded in the middle of `voice-live.ts`.
 */
function watch(): void {
  if (isWatched) return
  isWatched = true
  let before = getLiveVoice().phase
  /** Whether voice was on already since the page was loaded: only then is a start a new one. */
  let wasOn = before !== 'off'
  subscribeLiveVoice(() => {
    const { phase, fate } = getLiveVoice()
    if (phase === before) return
    const starts = before === 'off'
    before = phase
    // A page that goes says no more of the session than that it is over here, and the next one goes on with it. The same is
    // said of one that the user has ended for good; what tells them apart is that another start follows on this page.
    if (starts ? wasOn : phase === 'off' && fate !== 'ended') chooseDeskTab('chat')
    if (starts) wasOn = true
  })
}

/**
 * Change the view.
 * @param tab - the one to have.
 */
export function chooseDeskTab(tab: DeskTab): void {
  if (chosen === tab) return
  chosen = tab
  try {
    tabStorage.setItem(KEY, tab)
  } catch {
    // Blocked or full storage: it holds for this page load only.
  }
  for (const listener of [...listeners]) listener()
}

/**
 * The view on show.
 * @returns it; null while voice is off.
 */
export function getDeskTab(): DeskTab | null {
  return getLiveVoice().phase === 'off' ? null : chosen
}

/**
 * Subscribe to {@link getDeskTab}.
 * @param listener - called when it may have changed.
 * @returns the unsubscribe.
 */
export function subscribeDeskTab(listener: () => void): () => void {
  watch()
  const stop = subscribeLiveVoice(listener)
  listeners.add(listener)
  return () => {
    stop()
    listeners.delete(listener)
  }
}
