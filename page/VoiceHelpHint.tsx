/**
 * A long explanation in the voice settings, behind a small question mark. It wraps what it
 * explains, a row of the dropdown, a checkbox with its words or a heading, and puts the question
 * mark behind the words of that. A press shows the explanation in place, below it, and another
 * takes it away. It is a button, so a finger, the mouse and the keyboard all do the same, and
 * nothing depends on a pointer that rests on it.
 */

import { useId, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import css from './VoiceHelpHint.module.css'

/**
 * What it explains, with the question mark.
 * @param props.about - what is explained, as the page calls it.
 * @param props.text - the explanation.
 * @param props.children - one row, checkbox or heading.
 * @returns all of it; the explanation once it is asked for.
 */
export function HelpHint({ about, text, children }: { about: string; text: string; children: ReactNode }): ReactElement {
  const id = useId()
  const [open, setOpen] = useState(false)
  return (
    <div className={css.help}>
      {children}
      <button
        type="button"
        className={css.ask}
        aria-label={`About ${about}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => { setOpen(!open) }}
      >
        <span className={css.mark} aria-hidden="true">?</span>
      </button>
      {open && <div className={`cc-voice-hint ${css.text ?? ''}`} id={id}>{text}</div>}
    </div>
  )
}
