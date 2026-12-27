/**
 * What the window shows: the setup until it was finished once, and the talk from then on. Until the server has said which of the
 * two, it shows neither. One that has nothing to say of a setup gets the talk.
 *
 * Opened again from the voice settings, the setup lies over the talk. That goes on under it and keeps its size, so that nothing
 * in it is drawn or begun anew, but it is out of reach for the keyboard and for a reader.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Busy } from './Busy.tsx'
import { setupHost } from './setup-host.ts'
import type { SetupState } from './setup-host.ts'
import { isAnyComing } from './setup/setup-desk.ts'
import { closeSetup, offerSetup, useSetupView } from './setup/setup-view.ts'
import { SetupPage } from './setup/SetupPage.tsx'
import { pageFace } from './voice-face.ts'
import { startLiveVoice } from './voice-live.ts'
import { VoicePage } from './VoicePage.tsx'

/** For how long nothing is shown before the page says that it is waiting. */
const QUIET_MS = 1_200
/** How often the talk asks how far the setup is, while something of it is still on its way. */
const FOLLOW_MS = 5_000

/** A word for a server that takes its time, such as one that has just been started. */
function Waiting(): ReactElement | null {
  const [isLong, setIsLong] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => { setIsLong(true) }, QUIET_MS)
    return () => { clearTimeout(timer) }
  }, [])
  return isLong ? <p className="cc-page cc-wait" role="status"><Busy />Looking at this PC…</p> : null
}

/**
 * Render the window.
 * @returns the setup, the talk, or both over one another.
 */
export function App(): ReactElement {
  const [shows, setShows] = useState<'nothing' | 'setup' | 'talk'>('nothing')
  const [state, setState] = useState<SetupState | null>(null)
  const { isOpen, isForAvatars } = useSetupView()
  const talk = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let isGone = false
    setupHost.look().then((found) => {
      if (isGone) return
      offerSetup()
      setState(found)
      setShows(found.isDone ? 'talk' : 'setup')
    }, () => { if (!isGone) setShows('talk') })
    return () => { isGone = true }
  }, [])

  const isOver = shows === 'talk' && isOpen
  /** What had the keyboard when the setup was opened, which gets it back. */
  const before = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (!isOver) return
    before.current = document.activeElement
    talk.current?.toggleAttribute('inert', true)
    return () => {
      talk.current?.toggleAttribute('inert', false)
      if (before.current instanceof HTMLElement) before.current.focus()
    }
  }, [isOver])

  // The setup goes on when it is closed. The first avatar that comes of it is shown without a press, so the talk has to hear of it.
  useEffect(() => {
    if (shows !== 'talk' || isOver || state === null || !isAnyComing(state)) return
    const timer = setTimeout(() => {
      setupHost.look().then((next) => {
        void pageFace.look()
        setState(next)
      }, () => { setState({ ...state }) })
    }, FOLLOW_MS)
    return () => { clearTimeout(timer) }
  }, [shows, isOver, state])

  const onLeave = (last: SetupState, isStart: boolean): void => {
    // First, so that the page finds voice on its way, and does not start it by itself.
    if (isStart) void startLiveVoice()
    setState(last)
    setShows('talk')
    closeSetup()
    // The face may have been installed or removed there.
    void pageFace.look()
  }

  return (
    <>
      {shows === 'nothing' && <Waiting />}
      {shows === 'talk' && <div ref={talk}><VoicePage /></div>}
      {(shows === 'setup' || isOver) && state !== null && <SetupPage first={state} isAgain={isOver} isForAvatars={isOver && isForAvatars} onLeave={onLeave} />}
    </>
  )
}
