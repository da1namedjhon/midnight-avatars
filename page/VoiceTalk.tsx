/**
 * What a voice session shows of itself and is steered with, wherever that is: the
 * chat (`VoiceDesk.tsx`, `VoiceDock.tsx`) and the full screen view of the face
 * (`VoiceFaceFull.tsx`) are put together from these parts, so that a request of
 * the worker, a notice or a button is the same in all of them.
 *
 * The microphone level is not state: it moves with every frame, and is written
 * straight onto the state dot as a custom property.
 */

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent, ReactElement, RefObject } from 'react'
import { isRemotePage } from './remote-page.ts'
import { Note } from './shell.tsx'
import { NO_ANSWER } from './voice-face-host.ts'
import { namesInWords } from './voice-face-name.ts'
import type { Speakers } from './voice-face-pair.ts'
import { useSpeakers, useTalkers } from './voice-face-two.ts'
import { faceHost, pageFace } from './voice-face.ts'
import {
  answerLiveAsk, getLiveVoice, stopLiveTalking, stopLiveVoice, subscribeLiveVoice, toggleLiveChatOnly, toggleLiveMute,
} from './voice-live.ts'
import type { LiveVoice } from './voice-live.ts'
import type { AskAnswer, WorkerAsk, WorkerState } from './voice-live-host.ts'
import { getSay, openSay, sendSay, subscribeSay, writeSay } from './voice-live-say.ts'
import type { LiveState } from './voice-live-session.ts'
import { subscribeVoiceLevel } from './voice-level.ts'
import { getListening, subscribeListening } from './who-listens.ts'

const STATE_LABEL: Readonly<Record<LiveState, string>> = {
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Thinking',
  speaking: 'Speaking',
}

/** Whether Claude is in use. The worker's own row says how its task stands. */
export const CLAUDE_LABEL: Readonly<Record<WorkerState, string>> = {
  idle: 'Claude ready',
  working: 'Claude in use',
  asking: 'Claude waiting',
  failed: 'Claude error',
}

/** What the browser reports as the key code of a press that an input method took. */
const IME_KEY_CODE = 229

/**
 * What the session is doing, in words.
 * @param live - the session.
 * @returns the words.
 */
function stateLabel({ phase, view, micLost, noWhisper, typesOnly }: LiveVoice): string {
  if (phase === 'starting') return 'Starting'
  if (view.state === 'listening' && typesOnly) return 'Typing only'
  if (view.state === 'listening' && noWhisper) return 'Not listening'
  if (view.state === 'listening' && micLost) return 'No microphone'
  return view.state === 'listening' && view.muted ? 'Muted' : STATE_LABEL[view.state]
}

/**
 * How the dot shows what the session is doing.
 * @param live - the session.
 * @returns its state; `deaf` while it would be listening and cannot hear.
 */
function dotState({ phase, view, micLost, noWhisper }: LiveVoice): LiveState | 'starting' | 'deaf' {
  if (phase === 'starting') return 'starting'
  return view.state === 'listening' && (micLost || noWhisper) ? 'deaf' : view.state
}

/**
 * The state dot, which moves with the microphone, and the state in words.
 * @returns both, in one line.
 */
export function VoiceState(): ReactElement {
  const live = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const dotRef = useRef<HTMLSpanElement | null>(null)
  useEffect(() => subscribeVoiceLevel((level) => {
    dotRef.current?.style.setProperty('--level', String(level))
  }), [])
  return (
    <span className="cc-live-now">
      <span className="cc-live-dot" data-state={dotState(live)} ref={dotRef} aria-hidden="true" />
      <span className="cc-live-state" role="status">{stateLabel(live)}</span>
    </span>
  )
}

/** Whether a request has buttons that answer it. A question can be without. */
const hasButtons = ({ kind, options }: Pick<WorkerAsk, 'kind' | 'options'>): boolean => kind === 'permission' || options.length > 0

/**
 * How a request can be answered, where the buttons do not say it by themselves.
 * @param ask - the request.
 * @param typing - whether the pane a question can be answered in by typing is on show.
 * @param chatOnly - whether what is said does not reach the worker.
 * @returns the words for it, or ''.
 */
function howToAnswer({ kind, options, byVoice }: WorkerAsk, typing: boolean, chatOnly: boolean): string {
  if (hasButtons({ kind, options })) return byVoice === false && !chatOnly ? 'Use a button for this one' : ''
  if (!chatOnly) return typing ? 'Answer by voice, or type it to Claude Code' : 'Answer by voice'
  return typing ? 'Type your answer to Claude Code' : 'Switch Chat only off to answer by voice'
}

/** The requests whose card names a file but not what is to go into it, by their titles (`permissionText` in `worker-text.ts`). */
const FILE_TITLES: ReadonlySet<string> = new Set(['Write a file', 'Edit a file'])

/** What a card needs beside its request. */
interface AskCardProps {
  ask: WorkerAsk
  /** As in {@link howToAnswer}. */
  typing: boolean
  /** As there. */
  chatOnly: boolean
  /** Whether a press counts by now; see {@link AskCards}. */
  isSettled: () => boolean
}

/**
 * One thing the worker is waiting on, with the buttons that settle it.
 * @param props - the request, and what there is around it.
 * @returns the card.
 */
function AskCard({ ask, typing, chatOnly, isSettled }: AskCardProps): ReactElement {
  // Held until the host has answered, so a second press cannot answer twice.
  const [sending, setSending] = useState(false)
  const words = howToAnswer(ask, typing, chatOnly)
  const isOnScreen = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.worker?.terminal !== undefined)
  const how = words !== '' && <span className="cc-live-quiet">{words}</span>
  const settle = (answer: AskAnswer): void => {
    if (!isSettled()) return
    setSending(true)
    void answerLiveAsk(ask.askId, answer).then(() => { setSending(false) })
  }
  return (
    <div className="cc-live-ask" role="group" aria-label={ask.title === '' ? 'The worker is asking' : ask.title}>
      <div className="cc-live-ask-text">
        {ask.title !== '' && <span className="cc-live-ask-title">{ask.title}</span>}
        {/* What is said of it can be less, so this is the place where the exact one is shown: never cut. */}
        {ask.detail !== '' && (
          <span
            className={ask.kind === 'permission' ? 'cc-live-ask-detail cc-mono' : 'cc-live-ask-detail'}
            role="region"
            aria-label="Request detail"
            tabIndex={0}
          >
            {ask.detail}
          </span>
        )}
        {ask.kind === 'permission' && FILE_TITLES.has(ask.title) && (
          <span className="cc-live-quiet">{`The content is not shown here.${isOnScreen ? ' The terminal shows it.' : ''}`}</span>
        )}
        {hasButtons(ask) && how}
      </div>
      <span className="cc-live-btns">
        {ask.kind === 'permission'
          ? (
            <>
              <button type="button" className="cc-action cc-live-allow" disabled={sending} onClick={() => { settle({ allow: true }) }}>
                Allow
              </button>
              <button type="button" className="cc-kill" disabled={sending} onClick={() => { settle({ allow: false }) }}>
                Deny
              </button>
            </>
          )
          : ask.options.map(option => (
            <button
              key={option}
              type="button"
              className="cc-action"
              disabled={sending}
              onClick={() => { settle({ answers: option }) }}
            >
              {option}
            </button>
          ))}
        {!hasButtons(ask) && how}
      </span>
    </div>
  )
}

/** For how long no button of a request does anything once the requests on show have changed (ms). */
const SETTLE_MS = 700

/**
 * The requests of the worker, a card for each.
 *
 * With one that comes or goes the others move, and a button can come up right under a press that was meant for another: the second
 * click of a double click would allow the request after the one that was read. So for a moment after that no press counts. The
 * buttons are not switched off for it, or they would flicker, lose the keyboard and be read out anew.
 * @param props.asks - the requests, in their order on the page.
 * @param props.typing - as in {@link howToAnswer}.
 * @param props.chatOnly - as there.
 * @returns the cards.
 */
export function AskCards({ asks, typing, chatOnly }: { asks: readonly WorkerAsk[]; typing: boolean; chatOnly: boolean }): ReactElement {
  const changedAt = useRef(0)
  const shown = asks.map(ask => ask.askId).join()
  useLayoutEffect(() => { changedAt.current = performance.now() }, [shown])
  const isSettled = (): boolean => performance.now() - changedAt.current >= SETTLE_MS
  return <>{asks.map(ask => <AskCard key={ask.askId} ask={ask} typing={typing} chatOnly={chatOnly} isSettled={isSettled} />)}</>
}

/**
 * Whether there is anything to say about the voice.
 * @param live - the session.
 * @returns whether {@link VoiceNotes} shows something.
 */
export function hasNotes({ soundBlocked, micLost, noWhisper, typesOnly, noBargeIn, view }: LiveVoice): boolean {
  return soundBlocked || micLost || (noWhisper && !typesOnly) || (noBargeIn !== '' && !noWhisper) || view.notice !== ''
}

/**
 * What there is to say about the voice: what it waits for, and what went wrong.
 * @returns the notices, or nothing.
 */
export function VoiceNotes(): ReactElement {
  const { soundBlocked, micLost, noWhisper, typesOnly, noBargeIn, view } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const { whisper } = useSyncExternalStore(subscribeListening, getListening)
  const phone = isRemotePage()
  return (
    <>
      {soundBlocked && (
        <Note tone="notice">
          {phone
            ? 'The phone plays no sound here yet. Tap anywhere to hear the voice; it waits until then.'
            : 'The browser plays no sound here yet. Click anywhere or press a key to hear the voice; it waits until then.'}
        </Note>
      )}
      {micLost && (
        <Note tone="notice">
          {phone
            ? 'The phone has taken the microphone away. Voice stays on and listens again when it is back, or when you tap anywhere.'
            : 'No microphone is connected. You can type, and voice listens again when you connect it.'}
        </Note>
      )}
      {/* Who has chosen to type need not be told all the time; the state says it. */}
      {noWhisper && !typesOnly && (
        <Note tone="notice">
          {whisper === 'starting'
            ? 'Whisper is starting, and voice hears you as soon as it runs. You can type until then.'
            : `Whisper is not running${phone ? ' on the PC' : ''}, so voice cannot hear you. You can type, and the replies are spoken.`}
        </Note>
      )}
      {/* About speaking over a reply, which nobody can while they are not heard at all. */}
      {noBargeIn !== '' && !noWhisper && (
        <Note tone="notice">
          {`Interrupting by voice is off: speech detection did not load (${noBargeIn}). Your turn starts when a reply ends, or when you press Stop talking.`}
        </Note>
      )}
      {view.notice !== '' && <Note tone="notice">{view.notice}</Note>}
    </>
  )
}

/**
 * What is said for as long as "Chat only" is on.
 * @param speakers - those that talk; null while one does.
 * @returns the sign.
 */
export function chatOnlySign(speakers: Speakers | null): string {
  if (speakers === null) return 'Claude Code hears nothing'
  return `Chat only for ${speakers.length > 2 ? 'all three' : 'both'}. Claude Code hears nothing`
}

/**
 * The switch that keeps Claude Code out of the talk, one for all of the avatars that talk.
 * @returns the button, or null on a server without the mode.
 */
export function ChatOnlyButton(): ReactElement | null {
  const { phase, view } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const speakers = useSpeakers()
  const [on, off] = speakers === null
    ? ['Nothing you say reaches Claude Code.', 'Just talk:']
    : [
      `Nothing you say to ${speakers.length > 2 ? 'any' : 'either'} of them reaches Claude Code.`,
      `Just talk with ${namesInWords(speakers.map(({ name }) => name))}:`,
    ]
  if (view.chatOnly === null) return null
  return (
    <button
      type="button"
      className={view.chatOnly ? 'cc-action cc-live-chat-only is-on' : 'cc-action cc-live-chat-only'}
      title={view.chatOnly
        ? `${on} Press to hand work over again`
        : `${off} nothing you say reaches Claude Code. Work under way goes on`}
      aria-pressed={view.chatOnly}
      disabled={phase === 'starting'}
      onClick={() => { void toggleLiveChatOnly() }}
    >
      Chat only
    </button>
  )
}

/**
 * The switch for the microphone, as wide as the longer of its two names.
 * @returns the button.
 */
export function MuteButton(): ReactElement {
  const { phase, view, typesOnly } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  return (
    <button
      type="button"
      className={view.muted ? 'cc-action cc-live-fit is-on' : 'cc-action cc-live-fit'}
      data-widest="Unmute mic"
      aria-pressed={view.muted}
      disabled={phase === 'starting' || typesOnly}
      onClick={toggleLiveMute}
    >
      {view.muted ? 'Unmute mic' : 'Mute mic'}
    </button>
  )
}

/**
 * The button that ends the talk. The session goes on with its work, which it says.
 * @returns the button.
 */
export function EndVoiceButton(): ReactElement {
  return (
    <button
      type="button"
      className="cc-action"
      title="End the talk. Claude Code goes on with its work, and starting voice takes it up again"
      onClick={() => { void stopLiveVoice() }}
    >
      End voice
    </button>
  )
}

/** Two arrows that cross, drawn at the size of the gear. */
const SHUFFLE_GLYPH = (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M1.5 4.5h2c1 0 1.9.5 2.5 1.3l4 4.4c.6.8 1.5 1.3 2.5 1.3h2M1.5 11.5h2c1 0 1.9-.5 2.5-1.3l.6-.7M9.4 6.5l.6-.7c.6-.8 1.5-1.3 2.5-1.3h2" />
    <path d="m12.5 2.5 2 2-2 2M12.5 9.5l2 2-2 2" />
  </svg>
)

/**
 * The button that changes to another of the user's avatars by chance, and to as many others as are
 * chosen to talk. That is a choice like one made in the settings: it holds for the day, and the talk goes on.
 * @returns the button, and behind it why nothing changed, until a press does.
 */
export function ShuffleFaceButton(): ReactElement {
  const count = useTalkers()
  const [problem, setProblem] = useState('')
  // Not disabled meanwhile, which would take the keyboard from it.
  const underWay = useRef(false)
  const there = useRef(true)
  useEffect(() => {
    there.current = true
    return () => { there.current = false }
  }, [])

  const shuffle = async (): Promise<void> => {
    if (underWay.current) return
    underWay.current = true
    let why = ''
    try {
      const { faces, selected, preparing, double } = await faceHost.status()
      const others = faces.filter(face => face.id !== selected)
      const next = faces.length < 2 ? undefined : others[Math.floor(Math.random() * others.length)]
      if (preparing !== null) why = 'A new avatar is being prepared. Try again when it is ready.'
      else if (next === undefined) why = 'There is no other avatar yet. Add one in the settings.'
      // The server draws all of them at once, so that they fit each other. Three count as two and more.
      else if (double?.on === true) pageFace.adopt(await faceHost.random())
      else pageFace.adopt(await faceHost.select(next.id))
    } catch (error) {
      why = error instanceof Error ? error.message : NO_ANSWER
    }
    underWay.current = false
    if (there.current) setProblem(why)
  }

  return (
    <>
      <button
        type="button"
        className="cc-action cc-live-shuffle"
        title={count > 1
          ? `Switch to ${count > 2 ? 'three' : 'two'} other avatars by chance, with their voices`
          : 'Switch to another avatar by chance, with its voice'}
        aria-label={count > 1 ? 'Random avatars' : 'Random avatar'}
        onClick={() => { void shuffle() }}
      >
        {SHUFFLE_GLYPH}
      </button>
      {problem !== '' && <span className="cc-live-shuffle-note" role="status">{problem}</span>}
    </>
  )
}

/**
 * The button that silences a reply, as speaking over it does. It leaves the worker alone.
 * @param props.short - whether it says no more than "Stop", next to the state.
 * @returns the button; it stays where it is while it cannot be used, so that nothing beside it moves.
 */
export function StopTalkingButton({ short = false }: { short?: boolean }): ReactElement {
  const canStop = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.canStop)
  return (
    <button
      type="button"
      className={short ? 'cc-action cc-live-hush' : 'cc-action'}
      title="Silence the rest of this reply. Claude Code goes on with its work"
      aria-label={short ? 'Stop talking' : undefined}
      disabled={!canStop}
      onClick={() => { stopLiveTalking() }}
    >
      {short ? 'Stop' : 'Stop talking'}
    </button>
  )
}

/**
 * The button that opens the field for a message to the voice, and closes it.
 * @param props.typeRef - receives it, for the field to give the keyboard back to.
 * @returns the button.
 */
export function TypeButton({ typeRef }: { typeRef: RefObject<HTMLButtonElement | null> }): ReactElement {
  const starting = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase === 'starting')
  const { open } = useSyncExternalStore(subscribeSay, getSay)
  return (
    <button
      type="button"
      ref={typeRef as RefObject<HTMLButtonElement>}
      className={open ? 'cc-action is-on' : 'cc-action'}
      title="Type to the voice instead of speaking. This is not the box of Claude Code"
      aria-expanded={open}
      disabled={starting}
      onClick={() => { openSay(!open) }}
    >
      Type a message
    </button>
  )
}

/** Whether the keyboard is in a field of the page. A terminal's screen has one as well. */
function isTyping(): boolean {
  return document.activeElement?.matches('input, textarea, [contenteditable]') === true
}

/**
 * The field for a message to the voice. It takes the keyboard when it opens and keeps
 * it, for as many messages as there are to be. One that opened by itself leaves it where
 * the user is typing.
 * @param props.typeRef - the button that has the keyboard after it.
 * @returns the field with its button.
 */
export function SayField({ typeRef }: { typeRef: RefObject<HTMLButtonElement | null> }): ReactElement {
  const { text } = useSyncExternalStore(subscribeSay, getSay)
  const chatOnly = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().view.chatOnly === true)
  const box = useRef<HTMLTextAreaElement | null>(null)
  const phone = isRemotePage()
  useEffect(() => {
    const field = box.current
    if (field === null || (getSay().byItself && isTyping())) return
    field.focus()
    // Behind what was left in it.
    field.setSelectionRange(field.value.length, field.value.length)
  }, [])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Every key is the field's own: the page's shortcuts listen further up.
    event.stopPropagation()
    // Both keys belong to an input method while it is composing. Some browsers
    // report only the key code for the press that ends it.
    // oxlint-disable-next-line typescript/no-deprecated
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === IME_KEY_CODE) return
    if (event.key === 'Escape') {
      openSay(false)
      typeRef.current?.focus()
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    if (!event.repeat) sendSay()
  }

  return (
    <div className="cc-live-say">
      <textarea
        ref={box}
        className="cc-live-say-box"
        rows={1}
        aria-label="Message the voice"
        title="This goes to the voice, not to Claude Code. Escape closes the field"
        placeholder={`${chatOnly ? 'Type to the voice, chat only.' : 'Type to the voice.'}${phone ? '' : ' Enter sends, Shift+Enter starts a new line.'}`}
        value={text}
        onChange={(event) => { writeSay(event.currentTarget.value) }}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="cc-action"
        aria-label="Send to the voice"
        disabled={text.trim() === ''}
        onClick={() => {
          sendSay()
          // The button goes dead with the field empty, and would take the focus with it.
          box.current?.focus()
        }}
      >
        Send
      </button>
    </div>
  )
}
