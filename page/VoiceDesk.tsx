/**
 * The talk of the live voice session on the PC, where it has the whole width of the page: the chat, and the line that is left
 * of it over Claude Code. Which of the two is on show is `voice-desk-tab.ts`'s to say.
 *
 * The chat has the faces at the left, with the sentence that is said and the buttons of the session under them, and at the right
 * the conversation, the controls that are needed less often, and what waits for the user. How large the faces are follows from
 * the room there is (`voice-desk-room.ts`); where there are none to be seen the conversation has all of it. The parts are those
 * of the column in `VoiceDock.tsx`.
 *
 * The chat stays in the page behind the other view, so that nothing of it is loaded or begun anew: its faces rest there
 * (`VoiceFace.tsx`), and voice, the microphone and the sound go on, which are not the page's at all.
 *
 * A request of Claude Code is asked in the chat and over Claude Code itself.
 */

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement, RefObject } from 'react'
import { deskRoom } from './voice-desk-room.ts'
import { panelId, tabId } from './voice-desk-tab.ts'
import type { DeskTab } from './voice-desk-tab.ts'
import { facePicture } from './voice-face-host.ts'
import { speakerOf } from './voice-face-name.ts'
import { speakerWith } from './voice-face-pair.ts'
import { useAvatars } from './voice-face-two.ts'
import { getLiveVoice, subscribeLiveVoice } from './voice-live.ts'
import { VoiceButtons, VoiceConversation, VoiceMore, VoiceRequests } from './VoiceDock.tsx'
import type { VoiceDockProps } from './VoiceDock.tsx'
import { countFaces, faceIsShown, seatedIn, useFace, VoiceFacePlace } from './VoiceFace.tsx'
import { lookOf, SaidBy } from './VoiceFaceName.tsx'
import { MuteButton, StopTalkingButton, VoiceState } from './VoiceTalk.tsx'

/** A width and a height, in CSS pixels. */
interface Size {
  readonly width: number
  readonly height: number
}

/**
 * Follow how large an element is.
 * @param of - the element.
 * @param off - whether it is out of view, where it has no size. It has its size at once when it is back, before it is seen.
 * @returns the size it had when it was last laid out.
 */
function useSize(of: RefObject<HTMLElement | null>, off: boolean): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const measure = (): void => {
    const { clientWidth: width = 0, clientHeight: height = 0 } = of.current ?? {}
    if (width === 0 || height === 0) return
    setSize(was => was.width === width && was.height === height ? was : { width, height })
  }
  useLayoutEffect(measure, [off])
  useEffect(() => {
    if (of.current === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(of.current)
    return () => { observer.disconnect() }
  }, [])
  return size
}

/**
 * The chat.
 * @param props - what the page offers, and whether another view is on show.
 * @returns it.
 */
function VoiceChat({ onSetUp, gear, gearRef, off = false }: VoiceDockProps): ReactElement {
  const { phase, view, next } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice)
  const faces = countFaces(useFace())
  const own = useRef<HTMLElement | null>(null)
  const { width, height } = useSize(own, off)
  const room = deskRoom(width, height, faces)
  return (
    <section
      ref={own}
      className="cc-live cc-desk-chat"
      aria-label="Voice session"
      data-state={phase === 'starting' ? 'starting' : view.state}
      data-size={room.size}
      data-bare={faces === 0 || undefined}
    >
      <div className="cc-desk-faces">
        <VoiceFacePlace
          desk={room}
          onSetUp={() => { onSetUp?.() }}
          gear={gearRef}
          status={<><VoiceState /><StopTalkingButton short /></>}
          caption={view.caption}
          talking={view.talking}
          next={next}
          off={off}
        />
        <VoiceButtons gear={gear} />
      </div>
      <div className="cc-desk-side">
        <VoiceConversation />
        <VoiceMore />
        <VoiceRequests typing={false} />
      </div>
    </section>
  )
}

/**
 * The small pictures of those who talk, the one who does marked.
 * @returns them; none where the user has hidden the faces.
 */
function TalkPictures(): ReactElement | null {
  const face = useFace()
  const { state, talking } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const seated = faceIsShown(face) ? seatedIn(face) : []
  if (seated.length === 0) return null
  return (
    <span className="cc-desk-pictures">
      {seated.map(({ face: one }) => {
        const speaker = speakerOf(one)
        const talks = seated.length === 1 ? state === 'speaking' : one.id === talking
        return (
          <img
            key={one.id}
            src={facePicture(one, false)}
            alt={speaker?.name ?? ''}
            draggable={false}
            data-talks={talks || undefined}
            style={speaker === undefined ? undefined : lookOf(speaker)}
          />
        )
      })}
    </span>
  )
}

/**
 * What is left of the talk over Claude Code, in one line: who talks, what is said, and the two buttons that cannot wait.
 * @returns the line.
 */
function TalkLine(): ReactElement {
  const { caption, talking } = useSyncExternalStore(subscribeLiveVoice, getLiveVoice).view
  const avatars = useAvatars()
  return (
    <div className="cc-desk-line" role="group" aria-label="The talk">
      <TalkPictures />
      <VoiceState />
      <span className="cc-desk-says" title={caption === '' ? undefined : caption}>
        {caption !== '' && talking !== undefined && <SaidBy speaker={speakerWith(talking, avatars)} />}
        {caption}
      </span>
      <span className="cc-desk-btns">
        <StopTalkingButton short />
        <MuteButton />
      </span>
    </div>
  )
}

/**
 * What the page has of the talk. Claude Code itself is the page's to draw, under this.
 * @param props - what the page offers, and the view.
 * @returns the chat, and in the other view the line of the talk with what waits for the user.
 */
export function VoiceDesk({ tab, ...offer }: VoiceDockProps & { readonly tab: DeskTab }): ReactElement {
  const isChat = tab === 'chat'
  return (
    <>
      {/* It takes the keyboard from a terminal that goes out of view for it. */}
      <div
        className="cc-desk-view"
        role="tabpanel"
        id={panelId('chat')}
        aria-labelledby={tabId('chat')}
        tabIndex={-1}
        style={isChat ? undefined : { display: 'none' }}
      >
        <VoiceChat {...offer} off={!isChat} />
      </div>
      {!isChat && <TalkLine />}
      {!isChat && (
        <div className="cc-desk-asked">
          <VoiceRequests typing after={`#${tabId(tab)}`} />
        </div>
      )}
    </>
  )
}
