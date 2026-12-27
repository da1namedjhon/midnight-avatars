/** Step 1: what this PC was looked at for. What is fine takes one quiet line, and the rest says what is the matter. */

import type { ReactElement } from 'react'
import type { Check } from '../setup-host.ts'
import { SetupStep, Sign } from './SetupStep.tsx'
import type { Standing } from './setup-words.ts'
import css from './Setup.module.css'

/** The sign of a check that is not fine, and what it means for whoever cannot see it. */
const SIGN_OF = { warn: ['mind', 'To keep in mind'], no: ['no', 'Not possible'], unknown: ['unknown', 'Not known'] } as const

/**
 * The step.
 * @param props.checks - what was looked at.
 * @param props.standing - how the step stands.
 * @returns it.
 */
export function PcStep({ checks, standing }: { checks: readonly Check[]; standing: Standing }): ReactElement {
  const fine = checks.filter(check => check.state === 'ok')
  return (
    <SetupStep number={1} title="This PC" standing={standing}>
      {fine.length > 0 && <p className={css.quiet}>Fine: {fine.map(check => check.title).join(', ')}.</p>}
      <ul className={css.checks}>
        {checks.map(({ id, title, state, says }) => {
          if (state === 'ok') return null
          const [sign, words] = SIGN_OF[state]
          return (
            <li key={id} data-state={state}>
              <Sign of={sign} />
              <span><span className={css.unseen}>{words}: </span><strong>{title}</strong> {says}</span>
            </li>
          )
        })}
      </ul>
    </SetupStep>
  )
}
