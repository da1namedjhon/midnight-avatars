/**
 * What the full screen view of the talking face has around the face: the state of the
 * talk above it, what is being said under it, and the buttons to steer it with. The
 * face itself is the one of the small box (`VoiceFace.tsx`), which has only grown, so
 * nothing about it is loaded or interrupted by going there and back. It is the same view
 * on the page and on the desktop, with a button to change from one to the other.
 *
 * What the worker asks and what there is to say about the voice stand beside the face,
 * and over its lower part where there is no room beside it. The captions keep their
 * room when nothing is said, and share it with the field for a message while that is
 * open: the face would change its size with every sentence otherwise.
 *
 * The voice settings open in the view itself, beside the face or over its lower part: the
 * browser draws nothing but the view on the desktop. Escape closes them first.
 *
 * With two faces the small one has the lower right corner of the room, and what is asked stands above it. Where there is no room
 * beside the large one it goes up while anything is over the lower part, which is what `data-over` is for, if it is not up anyway.
 * With three there is one in the lower left corner as well, which does the same.
 *
 * While the view is open, everything else on the page is out of reach: the terminal
 * under it takes no key and no press. On the desktop the browser keeps Escape to itself,
 * also while the field for a message is open, and leaves with it, except while the settings
 * are open.
 */

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { ReactElement, RefObject } from 'react'
import { Note } from './shell.tsx'
import {
  canFillDesktop, closeFaceFull, fillDesktop, FULL_WAYS, getFaceFull, openFaceFull, showFaceSettings, subscribeFaceFull,
  takeEscape,
} from './voice-face-full.ts'
import { getLiveVoice, stopLiveWork, subscribeLiveVoice } from './voice-live.ts'
import { getSay, subscribeSay } from './voice-live-say.ts'
import type { LiveView } from './voice-live-session.ts'
import { speakerWith } from './voice-face-pair.ts'
import { useAvatars, useSpeakers } from './voice-face-two.ts'
import { pageFace } from './voice-face.ts'
import { VoiceConfig, VoiceConfigGear } from './VoiceConfig.tsx'
import { SaidBy } from './VoiceFaceName.tsx'
import {
  AskCards, ChatOnlyButton, chatOnlySign, CLAUDE_LABEL, MuteButton, SayField, ShuffleFaceButton, StopTalkingButton, TypeButton, VoiceNotes,
  VoiceState,
} from './VoiceTalk.tsx'
import css from './VoiceFaceFull.module.css'

/**
 * Put everything on the page out of reach but one element.
 * @param element - the element.
 * @returns makes the rest usable again.
 */
function keepWithin(element: HTMLElement): () => void {
  const off: Element[] = []
  for (let at: Element = element; at.parentElement !== null && at !== document.body; at = at.parentElement) {
    for (const other of at.parentElement.children) {
      if (other === at || other.hasAttribute('inert')) continue
      other.setAttribute('inert', '')
      off.push(other)
    }
  }
  // Something that comes to the page meanwhile, or takes the keyboard for itself.
  const onFocus = (event: FocusEvent): void => {
    if (event.target instanceof Node && !element.contains(event.target)) element.focus()
  }
  document.addEventListener('focusin', onFocus)
  return () => {
    document.removeEventListener('focusin', onFocus)
    for (const other of off) other.removeAttribute('inert')
  }
}

/**
 * Have the browser show the view on the whole desktop.
 * @param box - the element that is the view.
 * @param on - whether it is to be there.
 */
export function useFaceDesktop(box: RefObject<HTMLElement | null>, on: boolean): void {
  // Before anything is drawn, while what was pressed still counts for the browser.
  useLayoutEffect(() => on && box.current !== null ? fillDesktop(box.current) : undefined, [box, on])
}

/**
 * Keep the keyboard in the view while it is open, and leave it on Escape.
 * @param box - the element that is the view.
 * @param open - whether it is.
 */
export function useFaceFullKeys(box: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const view = box.current
    if (!open || view === null) return
    const release = keepWithin(view)
    if (!view.contains(document.activeElement)) view.focus()
    const onKey = (event: KeyboardEvent): void => {
      // In the field the key closes the field.
      if (event.key !== 'Escape' || event.target instanceof HTMLTextAreaElement) return
      // The settings take it for themselves.
      if (getFaceFull()?.settings === true) return
      event.stopPropagation()
      closeFaceFull()
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      release()
    }
  }, [box, open])
}

/**
 * The line above the face: what the voice is doing, and what Claude Code is. Why the face is
 * not sharp for a while is said here as well, because it is nothing to be done about.
 * @param props.named - whether the name of the face is in the middle of it (`VoiceFace.tsx`), which it leaves the room for.
 * @returns the line.
 */
export function FaceFullTop({ named }: { named: boolean }): ReactElement {
  const { worker, chatOnly } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const noHd = useSyncExternalStore(pageFace.subscribe, () => pageFace.view().noHd)
  const speakers = useSpeakers()
  const busy = worker?.state === 'working' || worker?.state === 'asking'
  return (
    <div className={css.top} data-named={named || undefined} data-several={speakers !== null || undefined}>
      <span className={css.now}>
        <VoiceState />
        {chatOnly === true && <span className={css.chat}>{chatOnlySign(speakers)}</span>}
        {noHd !== '' && <span className={css.soft} role="status" title={noHd}>{noHd}</span>}
      </span>
      <span className={css.worker}>
        {worker !== null && (
          <span className="cc-term-chip" data-worker={worker.state} title={worker.task}>{CLAUDE_LABEL[worker.state]}</span>
        )}
        {busy && (
          <button
            type="button"
            className="cc-kill"
            title="Stop what Claude Code is doing; the voice session goes on"
            onClick={() => { void stopLiveWork() }}
          >
            Stop work
          </button>
        )}
      </span>
    </div>
  )
}

/**
 * What the worker asks, and the notices.
 * @returns their place beside the face, empty while there are none.
 */
export function FaceFullAside(): ReactElement {
  const { asks, chatOnly } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const refused = useSyncExternalStore(subscribeFaceFull, () => getFaceFull()?.refused === true)
  return (
    // The sheet of the face asks whether there is anything in it.
    <div className={css.aside} data-over="">
      <AskCards asks={asks} typing={false} chatOnly={chatOnly === true} />
      {refused && <Note tone="notice">The browser did not give the desktop, so the face fills the page.</Note>}
      <VoiceNotes />
    </div>
  )
}

const closeSettings = (): void => { showFaceSettings(false) }

/**
 * The voice settings in the view, while they are open.
 * @param props.gear - their button in the bar, which has the keyboard again after them.
 * @returns the settings, or null.
 */
export function FaceFullSettings({ gear }: { gear: RefObject<HTMLButtonElement | null> }): ReactElement | null {
  const open = useSyncExternalStore(subscribeFaceFull, () => getFaceFull()?.settings === true)
  const onDesktop = useSyncExternalStore(subscribeFaceFull, () => getFaceFull()?.way === 'desktop')
  useEffect(() => open && onDesktop ? takeEscape() : undefined, [open, onDesktop])
  // However they were closed, unless something else has taken the keyboard or the view is gone as well.
  useEffect(() => open
    ? () => { if (getFaceFull() !== null && document.activeElement === document.body) gear.current?.focus() }
    : undefined, [open, gear])
  return open ? <div className={css.settings} data-over=""><VoiceConfig anchor={gear} onClose={closeSettings} /></div> : null
}

/**
 * The user's words for the caption: those being recognized, and until the reply to
 * them begins those that were. Some recognizers have none before the user has finished.
 * @param view - the session.
 * @returns the words, or ''.
 */
function ownWords({ transcript, state, lines }: LiveView): string {
  const last = lines.at(-1)
  return transcript === '' && state === 'thinking' && last?.who === 'you' ? last.text : transcript
}

/**
 * Everything under the face: the captions, the field for a message, and the buttons. Ending the
 * talk is not one of them; that is done from the page.
 * @param props.gear - receives the settings' button.
 * @returns the lower part of the view.
 */
export function FaceFullFoot({ gear }: { gear: RefObject<HTMLButtonElement | null> }): ReactElement {
  const { view } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const typing = useSyncExternalStore(subscribeSay, () => getSay().open)
  const other = useSyncExternalStore(subscribeFaceFull, () => getFaceFull()?.way === 'desktop' ? 'page' : 'desktop')
  const settings = useSyncExternalStore(subscribeFaceFull, () => getFaceFull()?.settings === true)
  const typeRef = useRef<HTMLButtonElement | null>(null)
  const avatars = useAvatars()
  const own = ownWords(view)
  return (
    <>
      <div className={css.words}>
        <div className={css.captions} role="group" aria-label="Captions">
          {own !== '' && <p className={css.own}><span>{own}</span></p>}
          {view.caption !== '' && (
            <p className={css.spoken}>
              {view.talking !== undefined && <SaidBy speaker={speakerWith(view.talking, avatars)} />}
              {view.caption}
            </p>
          )}
        </div>
        {typing && <div className={css.say}><SayField typeRef={typeRef} /></div>}
      </div>
      <div className={css.bar} role="group" aria-label="Voice controls">
        <MuteButton />
        <StopTalkingButton />
        <TypeButton typeRef={typeRef} />
        <ChatOnlyButton />
        <ShuffleFaceButton />
        <VoiceConfigGear open={settings} onToggle={() => { showFaceSettings(!settings) }} anchor={gear} />
        {(other === 'page' || canFillDesktop()) && (
          <button type="button" className="cc-action" title={FULL_WAYS[other].title} onClick={() => { openFaceFull('face', other) }}>
            {FULL_WAYS[other].label}
          </button>
        )}
        <button type="button" className="cc-action" title="Back to the page as it was" onClick={closeFaceFull}>Exit full screen</button>
      </div>
    </>
  )
}
