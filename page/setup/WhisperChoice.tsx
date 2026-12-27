/** Who writes down what the user says: the large Whisper, the small one, or none yet. One is enough, so it is a choice, with what speaks for and against each. */

import { useId } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { Part } from '../setup-host.ts'
import css from './Setup.module.css'

/** The two of them. */
export type WhisperId = 'listening' | 'listening-large'

/** What the card of a model says in the place of the description that the server has. */
export interface Model {
  readonly title: string
  readonly good: readonly string[]
  readonly bad: readonly string[]
}

/** The numbers are those of `docs/hardware.md`. */
export const MODELS: Readonly<Record<WhisperId, Model>> = {
  'listening-large': {
    title: 'Large model',
    good: ['Understands you better, above all names and unclear speech', 'English and many other languages'],
    bad: ['Takes about 2.2 GB of the graphics card while you talk, beside the face', 'Large download'],
  },
  'listening': {
    title: 'Small model',
    good: ['Takes nothing of the graphics card, so all of it is there for the face', 'Small download'],
    bad: ['Uses the processor instead, so the answer comes later', 'Mishears more often', 'English only'],
  },
}

/**
 * Tell which of the two is better on this PC.
 * @param parts - all parts.
 * @returns its id.
 */
export function bestWhisper(parts: readonly Part[]): WhisperId {
  const large = parts.find(part => part.id === 'listening-large')
  return large === undefined || large.state === 'impossible' ? 'listening' : 'listening-large'
}

/**
 * The question, with a card for each model.
 * @param props.name - what makes the buttons of the cards and the last one here a group.
 * @param props.best - the better one for this PC.
 * @param props.isNone - whether neither is chosen.
 * @param props.onNone - chooses neither; undefined while one is there or on its way.
 * @param props.children - the cards.
 * @returns its place in the list of parts.
 */
export function WhisperChoice({ name, best, isNone, onNone, children }: {
  name: string
  best: WhisperId
  isNone: boolean
  onNone: (() => void) | undefined
  children: ReactNode
}): ReactElement {
  const id = useId()
  return (
    <li className={css.part}>
      <fieldset className={css.either}>
        <legend>Private listening: choose one</legend>
        <p>Whisper turns what you say into text on this PC, so your voice never leaves it. There are two models, and you need only one.</p>
        <p className={css.quiet}>
          {best === 'listening-large' ? 'This PC has room for the large one.' : 'This PC can only run the small one.'}
        </p>
        <ul className={css.cards}>{children}</ul>
        {onNone !== undefined && (
          <label className={css.option}>
            <input type="radio" name={name} checked={isNone} aria-labelledby={`${id}-none`} aria-describedby={`${id}-says`} onChange={onNone} />
            <span>
              <strong id={`${id}-none`}>Neither for now</strong>
              <span id={`${id}-says`}>You type, or the browser listens. Chrome and Edge send your voice to Google or Microsoft for that. You can install one later.</span>
            </span>
          </label>
        )}
      </fieldset>
    </li>
  )
}
