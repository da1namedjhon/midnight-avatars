/**
 * A choice between a few sides in the voice settings, as one control with all names in it, such as how many avatars talk
 * (`VoiceFaceSettings.tsx`).
 *
 * It counts for the server at once and changes who talks, so it is only made by a press or with the space bar. The arrow
 * keys, with which a browser chooses the next one of a group, do not make it ({@link onArrow}).
 */

import { useId } from 'react'
import type { KeyboardEvent, ReactElement } from 'react'
import css from './VoiceSides.module.css'

/** One of them. */
export interface Side<Value extends string> {
  readonly value: Value
  readonly label: string
  /** Why it cannot be chosen; absent when it can. */
  readonly off?: string | undefined
}

/**
 * Keep an arrow key from choosing. A press leaves the keyboard on the side that was pressed, and the arrow key that is then meant
 * to scroll on would take the choice back without a word. Left and right go to the next side, where the space bar chooses it.
 * @param event - the key, on one of the sides.
 */
function onArrow(event: KeyboardEvent<HTMLElement>): void {
  // With one of these it is the browser's, such as Alt and Left for the page before.
  if (!event.key.startsWith('Arrow') || event.altKey || event.ctrlKey || event.metaKey) return
  event.preventDefault()
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  const sides = [...event.currentTarget.querySelectorAll<HTMLInputElement>('input:enabled')]
  const at = sides.findIndex(side => side === event.target)
  // It goes round, as in every group of a browser.
  sides.at(event.key === 'ArrowLeft' ? at - 1 : (at + 1) % sides.length)?.focus()
}

/**
 * The row.
 * @param props.label - what is chosen.
 * @param props.sides - what there is to choose from.
 * @param props.value - the one that holds, or '' while that is not known.
 * @param props.onChoose - takes another one.
 * @returns the name with the control beside it.
 */
export function VoiceSides<Value extends string>({ label, sides, value, onChoose }: {
  label: string
  sides: readonly Side<Value>[]
  value: Value | ''
  onChoose: (value: Value) => void
}): ReactElement {
  const id = useId()
  return (
    <div className="cc-voice-row">
      <span className="cc-voice-label" id={`${id}-label`}>{label}</span>
      <span className={css.sides} role="radiogroup" aria-labelledby={`${id}-label`} onKeyDown={onArrow}>
        {sides.map(side => (
          <label key={side.value} className={css.side} title={side.off}>
            <input
              type="radio"
              name={id}
              value={side.value}
              checked={value === side.value}
              disabled={side.off !== undefined}
              onChange={() => { onChoose(side.value) }}
            />
            {side.label}
          </label>
        ))}
      </span>
    </div>
  )
}
