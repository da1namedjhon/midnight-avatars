/** The sign that something is under way, so that nobody takes the page for stuck. The words beside it say what it is. */
import type { ReactElement } from 'react'
import css from './Busy.module.css'

/** @returns a small ring that turns; whoever has the page read to them hears only the words beside it. */
export const Busy = (): ReactElement => <span className={css.busy} data-turns="" aria-hidden="true" />
