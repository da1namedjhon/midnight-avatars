/**
 * How long an agent of the live voice session has been running, or how long it
 * ran: one short text that counts by itself. Nothing around it is drawn again for
 * a second that passes, because the count is in no store.
 */

import { useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { usePanel } from './shell.tsx'
import { hostNow } from './voice-live-agents.ts'

const counters = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

/**
 * Be told of every second. There is one timer for all, so that several counts
 * move together, and none while nothing counts.
 * @param listener - called once a second.
 * @returns the unsubscribe.
 */
function subscribeSeconds(listener: () => void): () => void {
  counters.add(listener)
  timer ??= setInterval(() => { for (const counter of [...counters]) counter() }, 1_000)
  return () => {
    counters.delete(listener)
    if (counters.size > 0) return
    clearInterval(timer)
    timer = undefined
  }
}

/** For a time that stands still. */
const subscribeNothing = (): (() => void) => () => undefined

/**
 * A length of time the way Claude Code writes it: `8s`, `1m 24s`, `1h 2m`.
 * @param ms - the time; one below zero counts as none.
 * @returns the text, cut to whole seconds, and from an hour on to whole minutes.
 */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(ms, 0) / 1_000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

/**
 * The time between two moments, or up to now. It counts only while the page is on
 * show. A screen reader is given it once it stands still: a name that
 * changes with every second would be read out again and again.
 * @param props.from - when it began, in epoch ms on the host's clock.
 * @param props.to - when it ended; without it, it is still going on.
 * @param props.lead - what goes before the time, for as long as the time is there.
 * @returns the text.
 */
export function Elapsed({ from, to, lead = '' }: { from: number; to?: number | undefined; lead?: string }): ReactElement {
  const running = to === undefined
  const counting = usePanel() === 'voice' && running
  const text = useSyncExternalStore(counting ? subscribeSeconds : subscribeNothing, () => formatElapsed((to ?? hostNow()) - from))
  // Room for a second digit of the last number, so that nothing beside it moves from 9 to 10.
  const width = /\b\d\D$/.test(text) ? text.length + 1 : text.length
  return (
    <span className="cc-live-elapsed" aria-hidden={running || undefined}>
      {lead}
      <span style={{ minWidth: `${width}ch` }}>{text}</span>
    </span>
  )
}
