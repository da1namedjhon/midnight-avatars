/**
 * A part of the voice settings that is folded away until its heading is pressed: what is set
 * once and then left alone. What it holds is built when it is opened for the first time, and kept
 * from then on, so that nothing that was typed in it is lost by folding it.
 */

import { useId, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import css from './VoiceFold.module.css'

/**
 * The heading, and under it the content once it is opened.
 * @param props.title - the heading.
 * @param props.note - a few words at its end, such as what is chosen inside; '' or absent for none.
 * @param props.tone - that something in the content is wrong while it is out of sight; absent when nothing is.
 * @param props.children - the content.
 * @returns the part, closed at first.
 */
export function Fold({ title, note = '', tone, children }: {
  title: string
  note?: string
  tone?: 'wrong' | undefined
  children: ReactNode
}): ReactElement {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [built, setBuilt] = useState(false)
  return (
    <div className={css.fold}>
      <button
        type="button"
        className={css.head}
        aria-expanded={open}
        aria-controls={built ? id : undefined}
        onClick={() => {
          setOpen(!open)
          setBuilt(true)
        }}
      >
        <svg className={css.arrow} viewBox="0 0 10 10" aria-hidden="true"><path d="M3.5 1.5 7 5 3.5 8.5" /></svg>
        <span className={css.title}>{title}</span>
        {note !== '' && <span className={css.note} data-tone={tone}>{note}</span>}
      </button>
      {built && <div className={css.inside} id={id} hidden={!open}>{children}</div>}
    </div>
  )
}
