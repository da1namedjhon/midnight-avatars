/**
 * The avatars to choose from in the voice settings: the picture of each with its name under it, and one
 * press to use it. While several talk, the number of its place is on each of them. What can be set for each,
 * and deleting one, is elsewhere (`VoiceFaceEdit.tsx`), so that nobody hits it here.
 */

import type { CSSProperties, ReactElement } from 'react'
import { FACE_PLACES, facePicture } from './voice-face-host.ts'
import type { FaceInfo } from './voice-face-host.ts'
import { useLightMode } from './VoiceFace.tsx'
import { PLACE_NAMES } from './VoiceFacePlaces.tsx'
import css from './VoiceFaceSettings.module.css'

/** What the tag on a face stands for that is there in HD. */
const HD_MEANS = 'HD: sharp in full screen'

/** One avatar as the settings show it. */
export interface ShownFace {
  readonly face: FaceInfo
  /** What it is called there: its name, or its number where the server knows of no names. */
  readonly name: string
  /** The same within a sentence. */
  readonly called: string
}

/**
 * The pictures.
 * @param props.faces - the avatars.
 * @param props.selected - the ids of those in use, in the order of their places.
 * @param props.numbered - whether their places are shown.
 * @param props.busy - whether none can be chosen at the moment.
 * @param props.onPick - takes the id of the one that was pressed.
 * @returns the list.
 */
export function FacePicker({ faces, selected, numbered, busy, onPick }: {
  faces: readonly ShownFace[]
  selected: readonly string[]
  numbered: boolean
  busy: boolean
  onPick: (id: string) => void
}): ReactElement {
  const light = useLightMode()
  return (
    <ul className={css.faces} aria-label="Faces">
      {faces.map(({ face, name }) => {
        /** On a slow line a face without a small picture is told by its name alone. */
        const picture = facePicture(face, light)
        const place = numbered ? FACE_PLACES.find(one => selected[one - 1] === face.id) : undefined
        return (
          <li key={face.id} className={css.face}>
            <button
              type="button"
              className={css.pick}
              aria-pressed={selected.includes(face.id)}
              disabled={busy}
              onClick={() => { onPick(face.id) }}
            >
              <span className={css.picture}>
                {picture === undefined
                  ? <span className={css.initial} aria-hidden="true" style={{ '--name': face.named?.colour } as CSSProperties}>{/^./u.exec(name)?.[0]}</span>
                  : <img src={picture} alt="" />}
              </span>
              {place !== undefined && <span className={css.number} role="img" aria-label={PLACE_NAMES[place]}>{place}</span>}
              <span className={css.name}>{name}</span>
            </button>
            {face.hd && <span className={css.tag} role="img" aria-label={HD_MEANS} title={HD_MEANS}>HD</span>}
          </li>
        )
      })}
    </ul>
  )
}
