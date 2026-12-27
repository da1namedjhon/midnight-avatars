/**
 * The HD version of one avatar, in the voice settings: whether it has one, the button that has it made on this PC with what that takes,
 * how far that is, and the button that deletes it.
 *
 * It is offered for an avatar with a clip. That of a picture is made together with the avatar, when the picture is large enough. It is
 * made for the calm clip and for each mood, one after the other, and what is finished stays when it is stopped.
 *
 * The avatars that come with the app have theirs ready-made. The setup unpacks it by itself, so there is nothing to make and nothing to delete: only how
 * far that is, and another try where it went wrong.
 */

import { useState } from 'react'
import type { ReactElement } from 'react'
import { Busy } from './Busy.tsx'
import { sizeText } from './setup/setup-words.ts'
import type { FaceInfo, FaceStatus, HdCost, ReadyHd } from './voice-face-host.ts'
import { faceHost } from './voice-face.ts'
import css from './VoiceFaceSettings.module.css'

/** What it is, and what is still to be made of it takes. */
function offerOf({ bytes, seconds, isBegun }: HdCost): string {
  const minutes = Math.round(seconds / 60)
  const time = seconds < 50 ? 'under a minute' : minutes < 2 ? 'about a minute' : `about ${minutes} minutes`
  return `HD is a sharp picture in full screen on the PC. ${isBegun ? 'A part of it is made. The rest' : 'Making it'} takes ${time} on the graphics card and about ${
    sizeText(bytes)} on the drive.`
}

/** Whether it is on its way. */
export const isHdComing = ({ hdReady }: FaceInfo): boolean => hdReady !== undefined && ['waiting', 'fetching', 'installing'].includes(hdReady.state)

/** What is said of one that comes with the app while it is not there. */
function wordsOf({ state, says, percent }: ReadyHd): string {
  switch (state) {
    case 'installing': return `HD is being unpacked, ${percent} %. You can talk meanwhile.`
    case 'fetching': return 'HD is on its way. You can talk meanwhile.'
    case 'waiting': return says || 'HD is unpacked by itself when it is its turn. You can talk meanwhile.'
    default: return 'This avatar is not in HD yet, which is a sharp picture in full screen on the PC.'
  }
}

/**
 * The row.
 * @param props.face - the avatar.
 * @param props.name - what it is called on the page.
 * @param props.status - what the server has.
 * @param props.busy - whether nothing can be changed at the moment.
 * @param props.ask - sends a change.
 * @returns it; null for an avatar without a clip.
 */
export function FaceHd({ face, name, status: { hdWork, setup = '' }, busy, ask }: {
  face: FaceInfo
  name: string
  status: FaceStatus
  busy: boolean
  ask: (request: () => Promise<FaceStatus>) => void
}): ReactElement | null {
  /** Whether the deletion was pressed once; it takes minutes to make it again. */
  const [isSure, setIsSure] = useState(false)
  const { id, kind, hd, hdCost, hdReady } = face
  if (hdReady !== undefined) {
    if (hdReady.state === 'there') return null
    const isComing = isHdComing(face)
    return (
      <div className={css.hd}>
        <span role={isComing ? 'status' : undefined}>{hdReady.state === 'installing' && <Busy />}{wordsOf(hdReady)}</span>
        {hdReady.state === 'installing' && <progress className={css.progress} max={100} value={hdReady.percent} aria-label={`Unpacking HD, ${name}`} />}
        {hdReady.state === 'failed' && <span className="cc-voice-notice" role="alert">{hdReady.says}</span>}
        {!isComing && (
          <button type="button" className="cc-action" aria-label={`Try HD again, ${name}`} disabled={busy || setup !== ''} onClick={() => { ask(() => faceHost.makeHd(id)) }}>
            Try again
          </button>
        )}
      </div>
    )
  }
  if (kind !== 'video' || (!hd && hdCost === undefined)) return null
  const mine = hdWork?.id === id ? hdWork : undefined
  if (mine !== undefined && mine.percent !== null) {
    return (
      <div className={css.hd}>
        <span role="status"><Busy />HD is being made. No avatar is drawn until that is done.</span>
        <progress className={css.progress} max={100} value={mine.percent} aria-label={`Making HD, ${name}`} />
        <button type="button" className="cc-action" aria-label={`Stop making HD, ${name}`} onClick={() => { ask(() => faceHost.stopHd()) }}>Stop</button>
      </div>
    )
  }
  const isBegun = hdCost?.isBegun === true
  const isOtherMade = hdWork !== undefined && hdWork.percent !== null
  return (
    <div className={css.hd}>
      <span>{hdCost === undefined ? 'HD is there, a sharp picture in full screen on the PC.' : offerOf(hdCost)}</span>
      {mine !== undefined && mine.problem !== '' && <span className="cc-voice-notice" role="alert">{mine.problem}</span>}
      {!hd && isOtherMade && <span className="cc-voice-hint">HD is being made for another avatar now.</span>}
      <span className={css.choices}>
        {!hd && (
          <button
            type="button"
            className="cc-action"
            aria-label={`${isBegun ? 'Go on with HD' : 'Make HD'}, ${name}`}
            disabled={busy || isOtherMade || setup !== ''}
            onClick={() => { ask(() => faceHost.makeHd(id)) }}
          >
            {isBegun ? 'Go on with HD' : 'Make HD'}
          </button>
        )}
        {(hd || isBegun) && (
          <button
            type="button"
            className={css.remove}
            data-sure={isSure || undefined}
            aria-label={`Delete HD${isSure ? ' for good' : ''}, ${name}`}
            disabled={busy}
            onBlur={() => { setIsSure(false) }}
            onClick={() => {
              if (isSure) ask(() => faceHost.removeHd(id))
              setIsSure(!isSure)
            }}
          >
            {isSure ? 'Delete for good' : 'Delete HD'}
          </button>
        )}
      </span>
    </div>
  )
}
