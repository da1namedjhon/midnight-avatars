/**
 * What can be set for each avatar in the voice settings, one fold for each: its name, voice, effect and
 * persona (`VoiceFaceLook.tsx`), its story and its diary (`VoiceFaceMemory.tsx`), its moods
 * (`VoiceFaceMoods.tsx`), its HD version (`VoiceFaceHd.tsx`), and at the very end the button that deletes it. None of that needs the avatar to
 * be the one in use. A closed fold says which moods its avatar has.
 */

import { useState } from 'react'
import type { ReactElement } from 'react'
import type { FaceLook as Look, FaceStatus } from './voice-face-host.ts'
import { faceHost } from './voice-face.ts'
import { FaceHd, isHdComing } from './VoiceFaceHd.tsx'
import { FaceLook } from './VoiceFaceLook.tsx'
import { MemoryField } from './VoiceFaceMemory.tsx'
import { FaceMoods, moodsNote } from './VoiceFaceMoods.tsx'
import type { ShownFace } from './VoiceFacePicker.tsx'
import { Fold } from './VoiceFold.tsx'
import css from './VoiceFaceSettings.module.css'

/**
 * The avatars.
 * @param props.faces - the avatars, in the order of their pictures.
 * @param props.status - what the server has.
 * @param props.voices - the local voices the host has; none while they are not known.
 * @param props.mute - the id of what says that the voices of the faces do not count at the moment; undefined when they do.
 * @param props.busy - whether a change is on its way.
 * @param props.ask - sends a change.
 * @param props.dress - saves the name, the voice, the effect or the persona of a face; gives whether it was saved.
 * @returns the list.
 */
export function FaceEdit({ faces, status, voices, mute, busy, ask, dress }: {
  faces: readonly ShownFace[]
  status: FaceStatus
  voices: readonly string[]
  mute: string | undefined
  busy: boolean
  ask: (request: () => Promise<FaceStatus>) => void
  dress: (id: string, look: Look) => Promise<boolean>
}): ReactElement {
  /** The face whose deletion was pressed once; it cannot be undone. */
  const [sure, setSure] = useState('')
  /** Whether its HD version is being made, from the clips of its moods as well. */
  const isMade = (id: string): boolean => status.hdWork?.id === id && status.hdWork.percent !== null
  return (
    <ul className={css.edit} aria-label="What is set for each avatar">
      {faces.map(({ face, name, called }) => {
        const isSure = sure === face.id
        return (
          <li key={face.id}>
            <Fold title={name} note={moodsNote(face)}>
              <div className={css.about}>
                <FaceLook face={face} name={called} voices={voices} hint={mute} busy={busy} onChoose={look => dress(face.id, look)} />
                {status.remembers && (['story', 'diary'] as const).map(one => <MemoryField key={one} name={one} face={{ id: face.id, called }} />)}
                <FaceMoods face={face} name={called} busy={busy || isMade(face.id) || isHdComing(face)} ask={ask} />
                <FaceHd face={face} name={called} status={status} busy={busy} ask={ask} />
                <div className={css.end}>
                  <button
                    type="button"
                    className={css.remove}
                    data-sure={isSure || undefined}
                    aria-label={`Delete ${called}${isSure ? ` for good${status.remembers ? ', with its story and its diary' : ''}` : ''}`}
                    disabled={busy}
                    onBlur={() => { setSure('') }}
                    onClick={() => {
                      if (isSure) ask(() => faceHost.remove(face.id))
                      setSure(isSure ? '' : face.id)
                    }}
                  >
                    {!isSure ? 'Delete face' : status.remembers ? 'Delete for good, with its story and its diary' : 'Delete for good'}
                  </button>
                </div>
              </div>
            </Fold>
          </li>
        )
      })}
    </ul>
  )
}
