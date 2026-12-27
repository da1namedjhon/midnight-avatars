/**
 * The live voice session's Claude Code on its own screen: the terminal it runs in
 * on the host, drawn as it is and taking keys and the mouse.
 *
 * It is a screen and nothing more: the voice session starts the terminal and ends it.
 * The host keeps the two together, so the screen is there again after the page was out of
 * sight or was loaded anew, or voice was ended here and started again, and it can be
 * replaced by another under a new id.
 */
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { isRemotePage } from './remote-page.ts'
import { Note, usePanel } from './shell.tsx'
import { TerminalScreen, useTerminalSession } from './terminal-session.tsx'
import type { TerminalSession } from './terminal-session.tsx'
import { TerminalKeys } from './TerminalKeys.tsx'
import { getLiveVoice, subscribeLiveVoice } from './voice-live.ts'

/**
 * How long the screen is kept once the host names no session for it any more, in
 * milliseconds. Another model means another process, which takes a few seconds to
 * end and to start; the pane would turn into the log for them, and back.
 */
export const SCREEN_HOLD_MS = 5_000

/** What the worker's own screen shows. */
export interface WorkerScreen {
  /** The session; undefined while there is no screen. */
  readonly id: string | undefined
  /** Whether that session is over, and the next one is being waited for. */
  readonly restarting: boolean
}

/**
 * Follow which session the live voice session's Claude Code is in.
 * @returns the session the host names, or for a moment the last one it named.
 */
export function useWorkerScreen(): WorkerScreen {
  const on = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase !== 'off')
  const named = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.worker?.terminal?.id)
  const [last, setLast] = useState(named)
  useEffect(() => {
    if (named !== undefined || !on) {
      setLast(named)
      return
    }
    const timer = window.setTimeout(() => { setLast(undefined) }, SCREEN_HOLD_MS)
    return () => { window.clearTimeout(timer) }
  }, [named, on])
  const id = named ?? (on ? last : undefined)
  return { id, restarting: id !== undefined && named === undefined }
}

interface VoiceTerminalProps {
  /** The session on the screen. */
  id: string
  /** What is wrong with it, in a word or two; '' once nothing is. */
  onTrouble: (trouble: string) => void
  /** The host does not serve this session: something else has to be shown in its place. */
  onRefused: (id: string) => void
  /** Put the keyboard elsewhere: F6 was pressed, or the screen is going while it has it. Read once. */
  onLeave: () => void
  /** Whether the pane is out of view. */
  off?: boolean
  /** What lies over the screen. */
  children?: ReactNode
}

/**
 * What is to be said of a session that is not simply running.
 * @param session - the session.
 * @returns the words; '' when there is nothing to say.
 */
function troubleOf({ live, exitCode, stream }: TerminalSession): string {
  if (!live) return exitCode === null || exitCode === 0 ? 'ended' : `ended ${exitCode}`
  if (stream === 'lost') return 'disconnected'
  return stream === 'retry' ? 'reconnecting\u2026' : ''
}

/**
 * Render the screen.
 * @param props - the session, and what to tell the pane around it.
 * @returns the screen, whatever lies over it, and the last thing that went wrong.
 */
export function VoiceTerminal({ id, onTrouble, onRefused, onLeave, off = false, children }: VoiceTerminalProps): ReactElement {
  const hidden = usePanel() !== 'voice'
  const [error, setError] = useState('')
  const session = useTerminalSession({ hidden, report: setError, onLeave })
  const { hostRef, sessionId, stream } = session
  const trouble = troubleOf(session)

  // The host is told the size before the stream opens, so what it sends is drawn for this box.
  useEffect(() => {
    setError('')
    session.attach(id)
    session.sync()
  }, [id])

  // The phone is where it is looked at now, in the phone's size, which the PC may have changed since.
  const phone = isRemotePage()
  useEffect(() => { if (phone && !off && !hidden) session.sync(true) }, [off, hidden])

  useEffect(() => { if (stream === 'absent' && sessionId !== null) onRefused(sessionId) }, [stream, sessionId])
  useEffect(() => { onTrouble(trouble) }, [trouble])
  useEffect(() => () => { onTrouble('') }, [])

  // The keyboard goes with the screen it is in, and would end up nowhere.
  useLayoutEffect(() => {
    const host = hostRef.current
    return () => { if (host?.contains(document.activeElement) === true) onLeave() }
  }, [])

  return (
    <>
      <TerminalScreen session={session} />
      {phone && <TerminalKeys onPress={(key) => { session.press(key) }} />}
      {children}
      {/* Over the screen, not above it: a line that comes and goes may not change the size of a terminal. */}
      {error !== '' && (
        <div className="cc-work-over">
          <Note tone="error" onDismiss={() => { setError('') }}>{error}</Note>
        </div>
      )}
    </>
  )
}
