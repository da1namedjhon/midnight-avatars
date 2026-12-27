/**
 * What one face has of moods, in the voice settings: which are there, and the buttons that delete one.
 * All of that is in a fold, so the closed fold has it in a few words as well ({@link moodsNote}).
 */

import type { ReactElement } from 'react'
import { ALL_MOODS, FACE_MOODS } from './voice-face-host.ts'
import type { FaceInfo, FaceMood, FaceStatus } from './voice-face-host.ts'
import { faceHost } from './voice-face.ts'
import css from './VoiceFaceSettings.module.css'

const missingFrom = (face: FaceInfo): readonly FaceMood[] => FACE_MOODS.filter(mood => !face.moods.includes(mood))

/**
 * What a face has, in one line.
 * @param face - the face.
 * @returns the line.
 */
export function moodsLine(face: FaceInfo): string {
  if (face.kind === 'image') return 'No moods: this face only moves its lips, blinks and sways'
  const missing = missingFrom(face)
  if (missing.length === 0) return 'All moods ready'
  return `${ALL_MOODS.length - missing.length} of ${ALL_MOODS.length} moods ready, missing: ${missing.join(', ')}`
}

/**
 * The same in a word or two, for where the rest is out of sight.
 * @param face - the face.
 * @returns the words.
 */
export function moodsNote(face: FaceInfo): string {
  const missing = missingFrom(face).length
  if (missing === 0) return 'All moods'
  return face.kind === 'image' ? 'No moods' : `${ALL_MOODS.length - missing} of ${ALL_MOODS.length} moods`
}

/**
 * The moods of one face.
 * @param props.face - the face.
 * @param props.name - what it is called on the page.
 * @param props.busy - whether nothing can be changed at the moment.
 * @param props.ask - sends a change.
 * @returns the line, and the buttons.
 */
export function FaceMoods({ face, name, busy, ask }: {
  face: FaceInfo
  name: string
  busy: boolean
  ask: (request: () => Promise<FaceStatus>) => void
}): ReactElement {
  return (
    <>
      <div>{moodsLine(face)}</div>
      {face.moods.length > 0 && (
        <details>
          <summary>Delete a mood</summary>
          <ul className={css.moods} aria-label={`Moods of ${name}`}>
            {face.moods.map(mood => (
              <li key={mood}>
                <span>{mood}</span>
                <button
                  type="button"
                  className={css.remove}
                  aria-label={`Delete ${mood}, ${name}`}
                  disabled={busy}
                  onClick={() => { ask(() => faceHost.removeMood(face.id, mood)) }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
