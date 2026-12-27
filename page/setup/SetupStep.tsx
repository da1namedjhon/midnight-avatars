/**
 * One step of the setup page: its number, its heading, how it stands, and what there is to do in it.
 *
 * How it stands is written, and has a sign of its own shape beside the heading, so that no colour is needed to tell. When the
 * button that has the keyboard goes away with its press, the keyboard stays in the step, at the heading.
 */

import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { SetupDesk, Press } from './setup-desk.ts'
import type { Standing } from './setup-words.ts'
import css from './Setup.module.css'

const STANDING_WORDS: Readonly<Record<Standing, string>> = { done: 'Done', todo: 'To do', impossible: 'Not possible' }

/** The signs, drawn in the colour around them. */
const SIGNS = {
  done: 'M3.5 8.4 6.6 11.4 12.5 5',
  no: 'M4.5 4.5 11.5 11.5 M11.5 4.5 4.5 11.5',
  mind: 'M8 3.5V9 M8 12.2V12.3',
  unknown: 'M5.8 6a2.2 2.2 0 1 1 3.2 2c-.7.4-1 .8-1 1.5 M8 12.4V12.5',
} as const

/**
 * A small sign: a check mark, a cross, an exclamation mark or a question mark.
 * @param props.of - which.
 * @returns it. What it means has to be said beside it.
 */
export function Sign({ of }: { of: keyof typeof SIGNS }): ReactElement {
  return (
    <svg className={css.sign} width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={SIGNS[of]} />
    </svg>
  )
}

/**
 * Why a press in this step was refused.
 * @param props.desk - the setup.
 * @param props.of - the presses of the step.
 * @returns the place for it, which is always there, because a reader does not hear what comes together with its place.
 */
export function Refusal({ desk: { refusal }, of }: { desk: SetupDesk; of: readonly Press[] }): ReactElement {
  return <p className={css.problem} role="alert">{refusal !== null && of.includes(refusal.press) ? refusal.says : ''}</p>
}

/**
 * The step.
 * @param props.number - which one it is.
 * @param props.title - its heading.
 * @param props.standing - how it stands.
 * @param props.children - what is in it.
 * @returns it.
 */
export function SetupStep({ number, title, standing, children }: {
  number: number
  title: string
  standing: Standing
  children: ReactNode
}): ReactElement {
  const id = useId()
  const heading = useRef<HTMLHeadingElement | null>(null)
  const isWithin = useRef(false)
  useLayoutEffect(() => {
    if (isWithin.current && (document.activeElement === null || document.activeElement === document.body)) heading.current?.focus({ preventScroll: true })
  })
  return (
    <section
      className={css.step}
      data-standing={standing}
      aria-labelledby={id}
      onFocus={() => { isWithin.current = true }}
      // Not called for an element that is taken away, which is the case this is about.
      onBlur={() => { isWithin.current = false }}
    >
      <span className={css.mark} aria-hidden="true">
        {standing === 'todo' ? number : <Sign of={standing === 'done' ? 'done' : 'no'} />}
      </span>
      <div className={css.head}>
        <h2 id={id} ref={heading} tabIndex={-1}><span className={css.unseen}>Step {number}:</span> {title}</h2>
        <span className={css.standing}>{STANDING_WORDS[standing]}</span>
      </div>
      <div className={css.body}>{children}</div>
    </section>
  )
}
