/**
 * Who listens to the user, in the voice settings (`VoiceConfig.tsx`): the switch for Whisper, which stands in the open, and the
 * choice between Whisper, the browser and nobody, which is folded away with the speech engines. Both are the one choice in
 * `who-listens.ts`. It holds for the whole app, and a talk that is on follows it.
 */

import { useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Busy } from './Busy.tsx'
import { HelpHint } from './VoiceHelpHint.tsx'
import { useVoiceRecord } from './VoiceControls.tsx'
import type { PickOption } from './VoiceControls.tsx'
import { chooseListener, listenerOf, useListening } from './who-listens.ts'
import type { Listener, Listening } from './who-listens.ts'

const WHAT_IT_DOES = 'Whisper turns what you say into text on this PC.'
const WHAT_IT_FREES = {
  card: ' If you only type, switch it off: that frees about 2 GB of memory on the graphics card.',
  processor: ' If you only type, switch it off: that frees memory of this PC. The graphics card is not used for it.',
}

/** The choice, and what became of the last one that was made here. */
export interface ListenerDesk extends Omit<Listening, 'listener'> {
  readonly listener: Listener
  /** Whether the server has said how it stands. */
  readonly isKnown: boolean
  /** Why the last choice could not be kept; ''. */
  readonly problem: string
  readonly choose: (listener: Listener) => void
}

/**
 * Hold the choice. One that was made shows at once, and not only when the server has it.
 * @returns it.
 */
export function useListenerDesk(): ListenerDesk {
  const { listener: kept, ...known } = useListening()
  const { settings: { stt } } = useVoiceRecord()
  const [chosen, setChosen] = useState<Listener | undefined>()
  const [problem, setProblem] = useState('')
  /** How many were made here, so that only the last one has the word. */
  const count = useRef(0)
  const choose = (listener: Listener): void => {
    const nth = count.current += 1
    setChosen(listener)
    setProblem('')
    const done = (why = ''): void => {
      if (nth !== count.current) return
      setProblem(why)
      setChosen(undefined)
    }
    chooseListener(listener).then(() => { done() }, (error: unknown) => { done(error instanceof Error ? error.message : String(error)) })
  }
  return { ...known, listener: chosen ?? listenerOf(stt), isKnown: kept !== undefined, problem, choose }
}

/** What is to be said of the choice, below the switch. */
function noteOf({ listener, whisper }: ListenerDesk): string {
  if (listener === 'none') return 'The microphone stays closed. You type, and the avatars still speak.'
  if (listener === 'browser') return 'The browser listens. Chrome and Edge send the sound of your voice to Google or Microsoft for that.'
  if (whisper === 'starting' || whisper === 'off') return 'Whisper is starting. That can take up to a minute.'
  return whisper === 'failed' ? 'Whisper did not start. Switch it off and on to try again.' : ''
}

/**
 * The switch for Whisper. Where it is not installed there is a way to the setup instead.
 * @param props.desk - the choice.
 * @param props.onSetup - opens the setup; undefined where there is none.
 * @returns the switch, with what is to be known about it.
 */
export function WhisperSwitch({ desk, onSetup }: { desk: ListenerDesk; onSetup: (() => void) | undefined }): ReactElement {
  const { listener, isKnown, whisper, whisperOn, problem, choose } = desk
  const isMissing = whisper === 'missing'
  const isStarting = listener === 'whisper' && (whisper === 'starting' || whisper === 'off')
  return (
    <>
      <HelpHint about="Whisper" text={WHAT_IT_DOES + (whisperOn === undefined || isMissing ? '' : WHAT_IT_FREES[whisperOn])}>
        <label className="cc-voice-toggle">
          <input
            type="checkbox"
            checked={listener === 'whisper' && !isMissing}
            disabled={!isKnown || isMissing}
            onChange={(event) => { choose(event.currentTarget.checked ? 'whisper' : 'none') }}
          />
          <span>Whisper, speech to text</span>
        </label>
      </HelpHint>
      {isMissing && (
        <div className="cc-voice-setup">
          <span className="cc-voice-hint">Whisper is not installed.</span>
          {onSetup !== undefined && <button type="button" className="cc-action" aria-label="Install Whisper in the setup" onClick={onSetup}>Install…</button>}
        </div>
      )}
      <div className="cc-voice-hint" role="status">{isStarting && <Busy />}{noteOf(desk)}</div>
      {problem !== '' && <div className="cc-voice-notice" role="alert">{problem}</div>}
    </>
  )
}

/** All who can listen, for a select. */
export function listenerOptions({ whisper }: ListenerDesk): readonly (PickOption & { readonly value: Listener })[] {
  return [
    { value: 'whisper', text: whisper === 'missing' ? 'Local (whisper, not installed)' : 'Local (whisper)', disabled: whisper === 'missing' },
    { value: 'browser', text: 'Browser (not private)' },
    { value: 'none', text: 'Nobody, typing only' },
  ]
}
