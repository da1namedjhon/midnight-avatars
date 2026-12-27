/**
 * The rows that a talking model and its effort are chosen with for each avatar in the talk (`VoiceFacePlaces.tsx`).
 */

import type { ReactElement } from 'react'
import type { PickOption } from './VoiceControls.tsx'
import { effortName } from './voice-live-host.ts'
import { CLAUDES_CHOICE } from './voice-models-desk.ts'
import type { TalkingModel } from './voice-models-desk.ts'

/** A row of the dropdown. */
const ROW = 'cc-voice-row'

/**
 * One list with its name before it.
 * @param props.label - its name.
 * @param props.name - what a reader calls it, where there is more than one with this label.
 * @param props.row - the class of the row; a row of the dropdown when absent.
 * @param props.value - what the host has.
 * @param props.options - what there is to choose from.
 * @param props.onChoose - takes the picked value.
 * @returns the row.
 */
export function PickRow({ label, name, row = ROW, value, options, onChoose }: {
  label: string
  name: string
  row?: string | undefined
  value: string
  options: readonly PickOption[]
  onChoose: (value: string) => void
}): ReactElement {
  return (
    <label className={row}>
      <span className="cc-voice-label">{label}</span>
      <select className="cc-term-pick" aria-label={name} value={value} onChange={(event) => { onChoose(event.target.value) }}>
        {options.map(option => <option key={option.value} value={option.value} disabled={option.disabled === true}>{option.text}</option>)}
      </select>
    </label>
  )
}

/**
 * The model of an avatar. One that is chosen and that the host does not name stays in the list.
 * @param props.name - as for {@link PickRow}.
 * @param props.row - as for {@link PickRow}.
 * @param props.part - what is chosen for it.
 * @param props.onChoose - takes the picked model.
 * @returns the row.
 */
export function ModelRow({ name, row, part: { model, models }, onChoose }: {
  name: string
  row?: string | undefined
  part: TalkingModel
  onChoose: (model: string) => void
}): ReactElement {
  const options: PickOption[] = models.map(one => ({ value: one.id, text: one.name }))
  if (!models.some(one => one.id === model)) options.unshift({ value: model, text: model === '' ? CLAUDES_CHOICE : model })
  return <PickRow label="Model" name={name} row={row} value={model} options={options} onChoose={onChoose} />
}

/**
 * What the effort of an avatar's model can be.
 * @param part - what is chosen for it.
 * @returns the entries of the list; empty when its model has none to choose from.
 */
export function effortsOf({ effort, efforts }: TalkingModel): readonly PickOption[] {
  if (!efforts.some(one => one !== '')) return []
  return [...new Set(['', ...efforts, effort])].map(one => ({ value: one, text: one === '' ? 'The model’s own' : effortName(one) }))
}
