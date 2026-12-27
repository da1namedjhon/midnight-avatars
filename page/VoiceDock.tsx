/**
 * The talk of the live voice session: the column that a phone has it in, and its parts,
 * of which the PC makes a chat over the whole page (`VoiceDesk.tsx`). While voice is off, both
 * have the reason for it from here.
 *
 * From top to bottom the column is made of parts that know nothing of one another: the name of the
 * face, or of all avatars while several talk (`VoiceFaceName.tsx`), the face
 * with the state of the talk and the sentence being spoken (`VoiceFace.tsx`), the
 * buttons for the session, the conversation, the controls that are needed less often,
 * and what waits for the user: the notices and the requests of Claude Code. The
 * conversation is the one that gives way when another needs more room, and what still
 * does not fit scrolls in its own part. Claude Code itself, how it stands and the
 * button that stops its work are in its own pane (`VoiceWorkerPane.tsx`).
 *
 * What is typed to the voice is typed under the conversation. The field is not the
 * message box of Claude Code's pane, and nothing typed in it gets there.
 *
 * "Chat only" keeps Claude Code out of the talk. While it is on, a line under the
 * conversation says so, and what Claude Code asks is answered with the buttons. An
 * older server has no such mode, and then there is no such button.
 *
 * Everything it draws comes from the page store in `voice-live.ts`, so nothing is lost
 * while it is out of view.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'
import { useFollowEnd } from './follow-end.ts'
import { isRemotePage } from './remote-page.ts'
import { Note } from './shell.tsx'
import { getFaceFull, subscribeFaceFull } from './voice-face-full.ts'
import { speakerOf } from './voice-face-name.ts'
import type { Speaker } from './voice-face-name.ts'
import { speakerWith } from './voice-face-pair.ts'
import type { Avatars } from './voice-face-pair.ts'
import { useAvatars, useSpeakers } from './voice-face-two.ts'
import { dismissLiveProblem, getLiveVoice, renewLiveVoice, subscribeLiveVoice } from './voice-live.ts'
import type { LiveVoice } from './voice-live.ts'
import { getSay, openSay, subscribeSay } from './voice-live-say.ts'
import type { LiveLine } from './voice-live-session.ts'
import { DockMenu, DockMenuButton } from './VoiceDockMenu.tsx'
import { faceIsShown, useFace, VoiceFacePlace } from './VoiceFace.tsx'
import { FaceName, FaceNames } from './VoiceFaceName.tsx'
import { VoiceFolder } from './VoiceFolder.tsx'
import {
  AskCards, ChatOnlyButton, chatOnlySign, EndVoiceButton, hasNotes, MuteButton, SayField, ShuffleFaceButton, StopTalkingButton, TypeButton,
  VoiceNotes, VoiceState,
} from './VoiceTalk.tsx'

/** For how long a press that has to be confirmed waits for the second one, in milliseconds. */
const CONFIRM_MS = 3_000

/**
 * The button that ends this session and starts another. Work that is under way ends
 * with it, so while there is any a second press has to confirm the first.
 * @param props.busy - whether the worker is working or waits for an answer.
 * @param props.starting - whether the session is still starting.
 * @returns the button.
 */
function RenewButton({ busy, starting }: { busy: boolean; starting: boolean }): ReactElement {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => { setArmed(false) }, CONFIRM_MS)
    return () => { clearTimeout(timer) }
  }, [armed])
  // Work that began after an unconfirmed press has not been asked about.
  useEffect(() => { setArmed(false) }, [busy])
  return (
    <button
      type="button"
      className={armed ? 'cc-kill' : 'cc-action'}
      title={busy
        ? 'End this session and the work Claude Code is doing, and start a new one'
        : 'End this session and start a new one that knows nothing of it'}
      disabled={starting}
      onClick={() => {
        if (busy && !armed) {
          setArmed(true)
          return
        }
        setArmed(false)
        void renewLiveVoice()
      }}
    >
      {armed ? 'Confirm new session' : 'New session'}
    </button>
  )
}

/**
 * Say why voice is off, and what became of the session.
 * @param problem - why, as a sentence or the beginning of one.
 * @param fate - what became of it.
 * @returns the line.
 */
function endedText(problem: string, fate: LiveVoice['fate']): string {
  switch (fate) {
    // On the phone it is read under the button that starts voice, where nothing may have been on yet.
    case 'ended': return isRemotePage() ? problem : `Voice session ended: ${problem}`
    case 'moved': return `${problem} The headset button brings it back.`
    case 'running':
      return `Voice stopped on this page: ${problem.replace(/\.$/, '')}. The session is still running, and the headset button takes it up again.`
    default: {
      const unhandled: never = fate
      throw new Error(`voice: unhandled fate ${String(unhandled)}`)
    }
  }
}

/** What the talk needs from the page it is on. */
export interface VoiceDockProps {
  /** Open the voice settings. */
  onSetUp?: () => void
  /** The settings' gear, which is in the column for as long as there is one. */
  gear?: ReactNode
  /** Its button. */
  gearRef?: RefObject<HTMLButtonElement | null>
  /** Whether it is out of view although the page is on show. */
  off?: boolean
}

/** What one of those who talk said without anybody else speaking in between. */
interface Passage {
  readonly id: number
  readonly who: LiveLine['who']
  /** Whose name is over it; undefined for the user, and for a voice without one. */
  readonly speaker: Speaker | undefined
  readonly texts: readonly string[]
}

/**
 * Whose name is over a line of the voice.
 * @param line - the line.
 * @param now - the face in use.
 * @param avatars - what is known of all of them.
 * @returns the name it has now where that is known; undefined for a voice without one.
 */
function speakerIn({ by, avatar }: LiveLine, now: Speaker | undefined, avatars: Avatars): Speaker | undefined {
  // One of several that talked. Of an old line the host knows only which avatar it was.
  if (avatar !== undefined) return avatar === now?.id ? now : speakerWith(avatar, avatars) ?? by
  return by === undefined || by.id === now?.id ? now : by
}

/**
 * Put what was said in a row together. The voice's lines are its sentences.
 * @param lines - the conversation, oldest first.
 * @param now - the face in use. Its lines have the name it has now, and so have those of which nobody knows who said them.
 * @param avatars - what is known of all of them.
 * @returns the passages.
 */
function passagesOf(lines: readonly LiveLine[], now: Speaker | undefined, avatars: Avatars): readonly Passage[] {
  const passages: (Passage & { texts: string[]; whose: string | undefined })[] = []
  for (const line of lines) {
    const { id, who, text } = line
    const speaker = who === 'you' ? undefined : speakerIn(line, now, avatars)
    // Two of whom no names are known are still not the same one.
    const whose = who === 'you' ? undefined : line.avatar ?? speaker?.id
    const last = passages.at(-1)
    if (last?.who === who && last.whose === whose) last.texts.push(text)
    else passages.push({ id, who, speaker, whose, texts: [text] })
  }
  return passages
}

/**
 * The conversation, which stays at its end until the user scrolls away from it.
 * @returns the list, without the sentence that stands under the face while it is spoken.
 */
export function VoiceConversation(): ReactElement {
  const { lines, caption } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const face = useFace()
  const faced = faceIsShown(face)
  const { ref, onScroll, behind, toEnd } = useFollowEnd<HTMLOListElement>(lines, caption, faced)
  const last = lines.at(-1)
  const readThere = faced && caption !== '' && last?.who === 'voice' && last.text === caption
  const passages = passagesOf(readThere ? lines.slice(0, -1) : lines, speakerOf(face.face), useAvatars())
  return (
    <div className="cc-live-talk">
      <ol className="cc-live-lines" aria-label="Recent conversation" tabIndex={0} ref={ref} onScroll={onScroll}>
        {lines.length === 0 && <li className="cc-live-quiet">What you and the voice say appears here.</li>}
        {passages.map(({ id, who, speaker, texts }) => (
          <li key={id} data-who={who}>
            {speaker === undefined
              ? <span className="cc-live-who">{who === 'you' ? 'You' : 'Voice'}</span>
              : <span className="cc-live-who" data-named="" style={{ color: speaker.colour }}>{speaker.name}</span>}
            <span>{texts.join(' ')}</span>
          </li>
        ))}
      </ol>
      {behind && (
        <button type="button" className="cc-term-jump" title="Scroll to what was said last" onClick={toEnd}>
          {'\u25BE Newest'}
        </button>
      )}
    </div>
  )
}

/**
 * The buttons for the session.
 * @param props.gear - the settings' button.
 * @returns the row.
 */
export function VoiceButtons({ gear }: { gear?: ReactNode }): ReactElement {
  return (
    <div className="cc-live-main">
      <MuteButton />
      <EndVoiceButton />
      <ShuffleFaceButton />
      {gear}
    </div>
  )
}

/**
 * The controls that are needed less often, with the field for a message and the sign
 * that goes with "Chat only".
 * @returns them.
 */
export function VoiceMore(): ReactElement {
  const { phase, view } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const { worker } = view
  const speakers = useSpeakers()
  const sayOpen = useSyncExternalStore(subscribeSay, () => getSay().open)
  // The full screen view of the face has the field while it is open.
  const typing = useSyncExternalStore(subscribeFaceFull, getFaceFull) === null && sayOpen
  const typeRef = useRef<HTMLButtonElement | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = useCallback(() => { setMenuOpen(false) }, [])
  // New session was pressed in it, and is not to be pressed twice.
  useEffect(() => {
    if (phase !== 'starting' || !menuOpen) return
    setMenuOpen(false)
    moreRef.current?.focus()
  }, [phase])
  return (
    <div className="cc-live-more">
      {view.chatOnly === true && <span className="cc-live-chat">{chatOnlySign(speakers)}</span>}
      {typing && <SayField typeRef={typeRef} />}
      <span className="cc-live-btns">
        <TypeButton typeRef={typeRef} />
        <ChatOnlyButton />
        <DockMenuButton open={menuOpen} onToggle={() => { setMenuOpen(!menuOpen) }} anchor={moreRef} />
      </span>
      {menuOpen && (
        <DockMenu anchor={moreRef} onClose={closeMenu}>
          <RenewButton busy={worker?.state === 'working' || worker?.state === 'asking'} starting={phase === 'starting'} />
        </DockMenu>
      )}
    </div>
  )
}

/** Where the keyboard goes from the last request, once that is answered: a place where a second press does nothing. */
const TO_TALK = '.cc-live .cc-live-lines'

/**
 * What waits for the user: the notices about the voice, and under them the requests of
 * the worker, which stands still until one is answered.
 * @param props.typing - whether Claude Code's pane is on show, where a request can be answered as well.
 * @param props.after - a selector for where the keyboard goes from the last request.
 * @returns them, or null while there are none.
 */
export function VoiceRequests(
  { typing, after = TO_TALK }: { typing: boolean; after?: string },
): ReactElement | null {
  const live = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const { asks, chatOnly } = live.view
  const box = useRef<HTMLDivElement | null>(null)
  /** Whether the keyboard was last in a request, and how many there were then. */
  const within = useRef(false)
  const before = useRef(asks.length)

  // A card goes with its answer, and the keyboard with it. It goes on at the next
  // request, but not on a button: a second press would answer what nobody has read.
  const waiting = asks.map(ask => ask.askId).join()
  useLayoutEffect(() => {
    const fewer = asks.length < before.current
    before.current = asks.length
    if (!fewer || !within.current || (document.activeElement !== null && document.activeElement !== document.body)) return
    within.current = false
    const next = box.current?.querySelector<HTMLElement>('.cc-live-ask [role="region"]')
      ?? document.querySelector<HTMLElement>(after)
    next?.focus()
  }, [waiting])

  if (asks.length === 0 && !hasNotes(live)) return null
  return (
    <>
      {hasNotes(live) && (
        // It can scroll, and has nothing in it that would take the keyboard there.
        <div className="cc-live-notes" role="group" aria-label="Notices" tabIndex={0}><VoiceNotes /></div>
      )}
      {asks.length > 0 && (
        <div className="cc-live-asks" ref={box} onFocus={() => { within.current = true }}>
          <AskCards asks={asks} typing={typing} chatOnly={chatOnly === true} />
        </div>
      )}
    </>
  )
}

/**
 * Render the column.
 * @param props - what the page offers.
 * @returns the column, the reason voice is off, or null when there is neither.
 */
export function VoiceDock(props: VoiceDockProps): ReactElement | null {
  const { phase, view, next, problem, fate } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const { live, face } = useFace()
  const speakers = useSpeakers()

  // What was typed stays for the next session, but does not open its column with the field.
  useEffect(() => { if (phase === 'off') openSay(false) }, [phase])

  if (phase === 'off') {
    if (problem === '') return null
    return (
      <div className="cc-live-ended">
        <VoiceFolder>
          <Note tone={fate === 'moved' ? 'notice' : 'error'} onDismiss={dismissLiveProblem}>{endedText(problem, fate)}</Note>
        </VoiceFolder>
      </div>
    )
  }

  return (
    <section className="cc-live" aria-label="Voice session" data-state={phase === 'starting' ? 'starting' : view.state}>
      {live && speakers !== null
        ? <FaceNames speakers={speakers} talking={view.talking} />
        : <FaceName speaker={live ? speakerOf(face) : undefined} />}
      <VoiceFacePlace
        onSetUp={() => { props.onSetUp?.() }}
        gear={props.gearRef}
        status={<><VoiceState /><StopTalkingButton short /></>}
        caption={view.caption}
        talking={view.talking}
        next={next}
        off={props.off ?? false}
      />
      <VoiceButtons gear={props.gear} />
      <VoiceConversation />
      <VoiceMore />
      <VoiceRequests typing={false} />
    </section>
  )
}
