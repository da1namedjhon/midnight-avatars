/**
 * What the user chooses for each face in the voice settings, at the top of its fold (`VoiceFaceEdit.tsx`): what it is called, the local
 * voice it speaks with, what drifts over it, and who it is in the voice chat. The server keeps all of it
 * with the face, so a control shows what the server has confirmed, and every page shows
 * the same.
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { FACE_EFFECTS, NAME_CAP, PERSONA_CAP } from './voice-face-host.ts'
import type { FaceEffect, FaceInfo, FaceLook as Look } from './voice-face-host.ts'
import { localVoiceOptions } from './VoiceControls.tsx'
import type { PickOption } from './VoiceControls.tsx'
import css from './VoiceFaceLook.module.css'

const EFFECT_NAMES: Readonly<Record<FaceEffect, string>> = { embers: 'Embers', rain: 'Rain', snow: 'Snow', gold: 'Gold dust' }
const EFFECT_OPTIONS: readonly PickOption[] = [
  { value: '', text: 'None' },
  ...FACE_EFFECTS.map(effect => ({ value: effect, text: EFFECT_NAMES[effect] })),
]

/**
 * One list with its name before it.
 * @param props.label - its name on the page.
 * @param props.name - what the face is called.
 * @param props.value - what the server has.
 * @param props.options - what there is to choose from.
 * @param props.hint - the id of what is to be known about it; undefined for nothing.
 * @param props.busy - whether nothing can be changed at the moment.
 * @param props.onChoose - takes the picked value.
 * @returns the row.
 */
function LookRow({ label, name, value, options, hint, busy, onChoose }: {
  label: string
  name: string
  value: string
  options: readonly PickOption[]
  hint?: string | undefined
  busy: boolean
  onChoose: (value: string) => void
}): ReactElement {
  return (
    <label className={`cc-voice-row ${css.row ?? ''}`}>
      <span className="cc-voice-label">{label}</span>
      <select
        className="cc-term-pick"
        aria-label={`${label} of ${name}`}
        aria-describedby={hint}
        value={value}
        disabled={busy}
        onChange={(event) => { onChoose(event.target.value) }}
      >
        {options.map(option => <option key={option.value} value={option.value}>{option.text}</option>)}
      </select>
    </label>
  )
}

/** What a field to type in needs to know of a face. */
interface TextRowProps {
  /** What the face is called on the page. */
  name: string
  /** What the server has. */
  value: string
  /** Whether nothing can be changed at the moment. */
  busy: boolean
  /** Saves a text; gives whether it was saved. */
  onSave: (text: string) => Promise<boolean>
}

/**
 * Keep what is typed in a field until it is saved. That is when the field is left, also by
 * closing the settings, and it stays in the field while it could not be saved.
 * @param value - what the server has.
 * @param onSave - saves a text; gives whether it was saved.
 * @returns what the field shows, takes what is typed, and saves it.
 */
function useDraft(value: string, onSave: TextRowProps['onSave']): { shown: string; type: (text: string) => void; save: () => void } {
  /** What is typed and not saved yet; undefined for nothing. */
  const [draft, setDraft] = useState<string>()
  /** What is on its way to the server. */
  const sent = useRef<string>()
  const save = (): void => {
    if (draft === undefined || draft === sent.current) return
    if (draft === value) {
      setDraft(undefined)
      return
    }
    sent.current = draft
    void onSave(draft).then((saved) => {
      if (sent.current === draft) sent.current = undefined
      // Not what was typed after it.
      if (saved) setDraft(now => now === draft ? undefined : now)
    })
  }
  const leave = useRef(save)
  useEffect(() => { leave.current = save })
  // The dropdown is gone with a press beside it or Escape, and the field with it, without having been left.
  useEffect(() => () => { leave.current() }, [])
  return { shown: draft ?? value, type: setDraft, save }
}

/**
 * What a face is called. Enter saves it as well, and an empty field goes back to the name it was given.
 * @param props - the face, and what the server has.
 * @returns the row.
 */
function NameRow({ name, value, busy, onSave }: TextRowProps): ReactElement {
  const { shown, type, save } = useDraft(value, onSave)
  return (
    <label className={`cc-voice-row ${css.row ?? ''}`}>
      <span className="cc-voice-label">Name</span>
      <input
        type="text"
        className={css.text}
        maxLength={NAME_CAP}
        autoComplete="off"
        spellCheck={false}
        aria-label={`Name of ${name}`}
        title="What this face is called, over its picture and by itself. Leave it empty for the name it came with"
        value={shown}
        disabled={busy}
        onChange={(event) => { type(event.target.value) }}
        onKeyDown={(event) => { if (event.key === 'Enter') save() }}
        onBlur={save}
      />
    </label>
  )
}

/**
 * The text of who a face is.
 * @param props - the face, and what the server has.
 * @returns the row.
 */
function PersonaRow({ name, value, busy, onSave }: TextRowProps): ReactElement {
  const { shown, type, save } = useDraft(value, onSave)
  return (
    <label className={`cc-voice-row ${css.row ?? ''}`}>
      <span className="cc-voice-label">Persona</span>
      <textarea
        className={css.text}
        rows={3}
        maxLength={PERSONA_CAP}
        aria-label={`Persona of ${name}`}
        title="Who this face is when you talk by voice. It changes how it talks, not what it does"
        placeholder="Who they are, how they talk, one quirk"
        value={shown}
        disabled={busy}
        onChange={(event) => { type(event.target.value) }}
        onBlur={save}
      />
    </label>
  )
}

/**
 * What there is to choose for one face.
 * @param props.face - the face.
 * @param props.name - what it is called on the page.
 * @param props.voices - the local voices the host has; none while they are not known.
 * @param props.hint - the id of what says that the voice does not count at the moment; undefined when it does.
 * @param props.busy - whether nothing can be changed at the moment.
 * @param props.onChoose - takes what was picked or typed; gives whether it was saved.
 * @returns the name, the two lists and the text, each with its label before it; the server may know of no name or no text.
 */
export function FaceLook({ face, name, voices, hint, busy, onChoose }: {
  face: FaceInfo
  name: string
  voices: readonly string[]
  hint: string | undefined
  busy: boolean
  onChoose: (look: Look) => Promise<boolean>
}): ReactElement {
  return (
    <>
      {face.named !== null && <NameRow name={name} value={face.named.name} busy={busy} onSave={called => onChoose({ name: called })} />}
      <LookRow
        label="Voice"
        name={name}
        value={face.voice}
        options={[{ value: '', text: 'Default' }, ...localVoiceOptions(voices, face.voice)]}
        hint={hint}
        busy={busy}
        onChoose={(voice) => { void onChoose({ voice }) }}
      />
      <LookRow
        label="Effect"
        name={name}
        value={face.effect}
        options={EFFECT_OPTIONS}
        busy={busy}
        onChoose={(value) => { void onChoose({ effect: FACE_EFFECTS.find(effect => effect === value) ?? '' }) }}
      />
      {face.persona !== null && <PersonaRow name={name} value={face.persona} busy={busy} onSave={persona => onChoose({ persona })} />}
    </>
  )
}
