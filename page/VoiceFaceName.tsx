/**
 * The name of the face: a line of its own above the picture, in the colour of the face,
 * with a rule at each side. The column has it over the face, also while that is hidden,
 * and full screen in the line of the state. It is never drawn over the picture.
 *
 * While two or three avatars talk, the column has their names beside each other, and the one who is
 * talking is lit. These are no announcements: a reader would hear a name with every change of
 * the speaker, over the voice of the one it names.
 *
 * It is as large as the room allows, which the sheet works out from the width of the name
 * ({@link emsOf}), so that nothing is measured and nothing moves.
 */

import type { CSSProperties, ReactElement } from 'react'
import { emsOf } from './voice-face-name.ts'
import type { Speaker } from './voice-face-name.ts'
import type { Speakers } from './voice-face-pair.ts'
import css from './VoiceFaceName.module.css'

/**
 * What the sheets have to know of a name.
 * @param speaker - whose.
 * @returns its colour and its width.
 */
export const lookOf = ({ name, colour }: Speaker): CSSProperties => ({ '--name': colour, '--ems': emsOf(name) }) as CSSProperties

/**
 * The line with the name.
 * @param props.speaker - whose name; undefined for none.
 * @param props.className - where the line is, when that is not in the column.
 * @param props.turns - with several that take turns in it: whether it has changed since it is there, so that it fades in. Absent with one.
 * @returns the line, or null without a name. Another name in it is announced, unless they take turns; the rules are not.
 */
export function FaceName({ speaker, className = '', turns }: {
  speaker: Speaker | undefined
  className?: string | undefined
  turns?: { readonly fresh: boolean } | undefined
}): ReactElement | null {
  if (speaker === undefined) return null
  return (
    <div
      // Another element with every turn, so that each of them fades in.
      key={turns === undefined ? undefined : speaker.id}
      className={`${css.row ?? ''} ${className}`}
      role={turns === undefined ? 'status' : undefined}
      data-face-name=""
      data-fresh={turns?.fresh === true || undefined}
      style={lookOf(speaker)}
    >
      <span className={css.name}>{speaker.name}</span>
    </div>
  )
}

/**
 * The names of those that talk, the first at the left.
 * @param props.speakers - two or three of them.
 * @param props.talking - the id of the one who is talking; undefined while nobody is.
 * @returns the line.
 */
export function FaceNames({ speakers, talking }: { speakers: Speakers; talking: string | undefined }): ReactElement {
  return (
    <div className={css.names} data-face-name="">
      {speakers.map(speaker => (
        <div key={speaker.id} className={css.row} data-quiet={speaker.id !== talking || undefined} style={lookOf(speaker)}>
          <span className={css.name}>{speaker.name}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * Whose words a caption is, before them, while several talk.
 * @param props.speaker - whose; undefined for one that talks alone.
 * @param props.onPicture - whether the caption is over the picture, where a dark name could not be read.
 * @returns the name, or null without one.
 */
export function SaidBy({ speaker, onPicture = false }: { speaker: Speaker | undefined; onPicture?: boolean }): ReactElement | null {
  if (speaker === undefined) return null
  return <><span className={css.by} data-on-picture={onPicture || undefined} style={lookOf(speaker)}>{speaker.name}</span>{' '}</>
}
