/** How much the PC is to do: Balanced or Full, with what speaks for and against each. It is answered already with what fits this PC. */

import { useId } from 'react'
import type { ReactElement } from 'react'
import type { ProfileId } from '../setup-host.ts'
import { ForAndAgainst } from './PartRow.tsx'
import type { SetupProfile } from './setup-profile.ts'
import css from './Setup.module.css'

/** What the card of one says. */
interface Card {
  readonly id: ProfileId
  readonly title: string
  readonly good: readonly string[]
  readonly bad: readonly string[]
  readonly note: string
}

const CARDS: readonly Card[] = [
  {
    id: 'balanced',
    title: 'Balanced',
    good: ['The lips keep up with the voice', 'Leaves room for a game or other programs'],
    bad: ['Lips a bit less smooth'],
    note: 'For laptops and smaller PCs. One or two avatars at once run best.',
  },
  {
    id: 'full',
    title: 'Full',
    good: ['All pictures of the lips', 'Up to three avatars at once'],
    bad: ['Needs a strong graphics card and processor'],
    note: 'For strong PCs.',
  },
]

/**
 * The question, with a card for each answer.
 * @param props.profile - what is chosen, and what fits this PC.
 * @returns its place in the list of parts.
 */
export function ProfileChoice({ profile: { advice, chosen, choose } }: { profile: SetupProfile }): ReactElement {
  const group = useId()
  return (
    <li className={css.part}>
      <fieldset className={css.either}>
        <legend>How much should your PC do?</legend>
        <p className={css.quiet}>{advice.says}</p>
        <ul className={css.cards}>
          {CARDS.map(({ id, title, good, bad, note }) => (
            <li key={id} className={css.part}>
              <div className={css.partHead}>
                <label className={css.tick}>
                  <input
                    type="radio"
                    name={group}
                    checked={id === chosen}
                    aria-describedby={`${group}-${id} ${group}-${id}-note`}
                    onChange={() => { choose(id) }}
                  />
                  <strong>{title}</strong>
                </label>
                {id === advice.best && <span className={css.partState}><span className={css.best}>Best for this PC</span></span>}
              </div>
              <ForAndAgainst id={`${group}-${id}`} good={good} bad={bad} />
              <p id={`${group}-${id}-note`} className={css.quiet}>{note}</p>
            </li>
          ))}
        </ul>
        <p className={css.quiet}>
          Whichever you choose, the avatars are in HD in full screen. When the PC does not keep up, the app shows the normal picture and draws fewer of them by
          itself. You can change it here at any time: the voice settings have a button that opens this setup again.
        </p>
      </fieldset>
    </li>
  )
}
