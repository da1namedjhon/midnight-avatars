/**
 * The whole page: a title row, and under it the talk or Claude Code. It is the one component that has to be put into the
 * document; everything else is brought by it.
 *
 * While voice is on the page has one view at a time over its whole width, and the title row has a tab for each
 * (`voice-desk-tab.ts`): the chat (`VoiceDesk.tsx`) and Claude Code (`VoiceWorkerPane.tsx`), with one line of the talk above
 * it. Both stay in the page once they are there, out of view, so that nothing of them is loaded or begun anew. The tabs are
 * tabs as a reader knows them, with the arrow keys to go through them.
 *
 * While voice is off the title row has the button that starts it and the settings, and under it is why it is off, and what
 * the last session of Claude Code has logged for as long as nobody closes that.
 */

import '@xterm/xterm/css/xterm.css'
import './voice-page.css'
import './VoiceNameFont.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, MouseEvent, ReactElement } from 'react'
import { HeadsetIcon } from './icons.tsx'
import { isRemotePage } from './remote-page.ts'
import { setPanel } from './shell.tsx'
import { chooseDeskTab, DESK_TABS, getDeskTab, panelId, subscribeDeskTab, tabId } from './voice-desk-tab.ts'
import type { DeskTab } from './voice-desk-tab.ts'
import { closeFaceFull, getFaceFull, holdSize, subscribeFaceFull } from './voice-face-full.ts'
import { getLiveVoice, keepLiveVoice, startLiveVoice, subscribeLiveVoice } from './voice-live.ts'
import type { WorkerState } from './voice-live-host.ts'
import { closeWorkerLog, getWorkerLog, subscribeWorkerLog } from './voice-live-log.ts'
import { bringVoiceWithPage } from './voice-with-page.ts'
import { VoiceConfig, VoiceConfigGear } from './VoiceConfig.tsx'
import { VoiceDesk } from './VoiceDesk.tsx'
import { VoiceDock } from './VoiceDock.tsx'
import { VoiceWorkerPane } from './VoiceWorkerPane.tsx'

const START_TITLE = 'Start voice session'

/** How what is behind a tab stands: the colour of its dot, the words for it, and what is written after the name; '' for nothing. */
type Standing = readonly [dot: 'busy' | 'waits' | 'failed' | 'quiet', words: string, note: string]

const WORKER_STANDING: Readonly<Record<WorkerState, Standing>> = {
  idle: ['quiet', 'ready', ''],
  working: ['busy', 'working', 'working'],
  asking: ['waits', 'waiting for you', 'waiting'],
  failed: ['failed', 'failed', 'failed'],
}

/** Which view a key goes to from the one that is on show. */
const TAB_STEPS: Readonly<Partial<Record<string, (at: number) => number>>> = {
  ArrowLeft: at => (at + DESK_TABS.length - 1) % DESK_TABS.length,
  ArrowRight: at => (at + 1) % DESK_TABS.length,
  Home: () => 0,
  End: () => DESK_TABS.length - 1,
}

/**
 * The tabs of the two views.
 * @param props.tab - the view on show.
 * @param props.onPress - takes a view that was pressed with a pointer, whose terminal is what is wanted then.
 * @returns them.
 */
function DeskTabs({ tab, onPress }: { tab: DeskTab; onPress: (tab: DeskTab) => void }): ReactElement {
  const isStarting = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase === 'starting')
  const worker = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.worker?.state ?? 'idle')
  const faces: Readonly<Record<DeskTab, { readonly name: string; readonly standing: Standing }>> = {
    chat: { name: 'Chat', standing: isStarting ? ['quiet', 'starting', ''] : ['busy', 'on', ''] },
    claude: { name: 'Claude Code', standing: WORKER_STANDING[worker] },
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = TAB_STEPS[event.key]
    if (step === undefined || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const next = DESK_TABS[step(DESK_TABS.indexOf(tab))]
    if (next === undefined) return
    event.preventDefault()
    chooseDeskTab(next)
    document.getElementById(tabId(next))?.focus()
  }
  return (
    <span className="cc-tabs" role="tablist" aria-label="Views" onKeyDown={onKeyDown}>
      {DESK_TABS.map((one) => {
        const { name, standing: [dot, words, note] } = faces[one]
        return (
          <button
            key={one}
            type="button"
            role="tab"
            id={tabId(one)}
            className="cc-tab"
            aria-selected={one === tab}
            aria-controls={panelId(one)}
            aria-label={`${name}, ${words}`}
            tabIndex={one === tab ? 0 : -1}
            onClick={(event: MouseEvent) => {
              if (one === tab) return
              if (event.detail > 0) onPress(one)
              chooseDeskTab(one)
            }}
          >
            <span className="cc-tab-dot" data-standing={dot} aria-hidden="true" />
            <span className="cc-tab-name">{name}</span>
            {note !== '' && <small data-standing={dot}>{note}</small>}
          </button>
        )
      })}
    </span>
  )
}

/**
 * Render the page, and bring voice with it.
 * @returns the page, which fills the window.
 */
export function VoicePage(): ReactElement {
  const [configOpen, setConfigOpen] = useState(false)
  const closeConfig = useCallback(() => { setConfigOpen(false) }, [])
  const gearRef = useRef<HTMLButtonElement | null>(null)
  const voiceOn = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase !== 'off')
  /** The view on show while voice is on; null while it is off. */
  const desk = useSyncExternalStore(subscribeDeskTab, getDeskTab)
  const worker = useSyncExternalStore(subscribeWorkerLog, getWorkerLog)
  const mainRef = useRef<HTMLDivElement | null>(null)
  /** Whether Claude Code's tab was pressed with a pointer, so that the keyboard goes there. */
  const wanted = useRef(false)

  useEffect(() => {
    const stops = [keepLiveVoice(), bringVoiceWithPage()]
    setPanel('voice')
    return () => {
      setPanel('none')
      closeFaceFull()
      for (const stop of stops) stop()
    }
  }, [])

  // What the last session logged stays to be read, and one that logged nothing leaves nothing.
  // Not for a session that another one follows at once, as after New session.
  useLayoutEffect(() => {
    if (!voiceOn && worker.open && !worker.live && worker.entries.length === 0) closeWorkerLog()
  }, [voiceOn, worker])

  // The full screen view of the face has settings of its own. It lies over the terminal, which keeps the size it has
  // while the view is open: in a page that got another size under it, the program would have to be drawn anew.
  const faceFull = useSyncExternalStore(subscribeFaceFull, () => getFaceFull() !== null)
  useLayoutEffect(() => {
    if (!faceFull) return
    setConfigOpen(false)
    return mainRef.current === null ? undefined : holdSize(mainRef.current)
  }, [faceFull])

  // The gear is in the chat, and what hangs from it goes with it.
  useEffect(() => { if (desk === 'claude') setConfigOpen(false) }, [desk])

  // The keyboard goes where a tab was pressed for it, and does not stay in a terminal that nobody can see. Before the
  // browser paints, because it drops the focus of a box that is no longer laid out.
  useLayoutEffect(() => {
    const isWanted = wanted.current
    wanted.current = false
    const main = mainRef.current
    if (desk === 'chat' && main?.contains(document.activeElement) === true) document.getElementById(panelId('chat'))?.focus()
    if (desk !== 'claude' || !isWanted) return
    const typing = main?.querySelector<HTMLElement>('.cc-term-screen textarea') ?? main?.querySelector<HTMLElement>('.cc-work-box:enabled, .cc-work-list')
    typing?.focus()
  }, [desk])

  const gear = <VoiceConfigGear open={configOpen} onToggle={() => { setConfigOpen(!configOpen) }} anchor={gearRef} />
  const offer = { gear, gearRef, onSetUp: () => { setConfigOpen(true) } }
  const isChat = desk === 'chat'
  return (
    <main className="cc-page">
      <header className="cc-head">
        <h1 className="cc-title">Midnight Avatars</h1>
        <span className="cc-head-ai">You talk to an AI. It can be wrong.</span>
        {desk !== null && <DeskTabs tab={desk} onPress={(tab) => { wanted.current = tab === 'claude' }} />}
        {!voiceOn && (
          <span className="cc-head-end">
            <button type="button" className="cc-action cc-head-icon" title={START_TITLE} aria-label={START_TITLE} onClick={() => { void startLiveVoice() }}>
              <HeadsetIcon />
            </button>
            {gear}
          </span>
        )}
      </header>
      <div className="cc-stage" data-desk={desk ?? undefined}>
        {desk === null ? <VoiceDock /> : isRemotePage() ? <VoiceDock {...offer} off={!isChat} /> : <VoiceDesk {...offer} tab={desk} />}
        {/* Before the terminal, so that it is next after the gear for the keyboard. */}
        {configOpen && <VoiceConfig anchor={gearRef} onClose={closeConfig} />}
        {/* Always there, so that the terminal keeps its place in the tree, and with it its screen, whatever comes and goes. */}
        <div
          className="cc-main"
          ref={mainRef}
          style={isChat ? { display: 'none' } : undefined}
          {...desk === null ? {} : { 'role': 'tabpanel', 'id': panelId('claude'), 'aria-labelledby': tabId('claude') }}
        >
          <VoiceWorkerPane off={isChat} />
          {!voiceOn && !worker.open && <p className="cc-empty">Voice is off. The headset button at the top starts it.</p>}
        </div>
      </div>
    </main>
  )
}
