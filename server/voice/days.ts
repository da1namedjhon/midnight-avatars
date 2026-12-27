/**
 * Windows of calendar days, for `GET /voice/stats`: which days `?from=&to=` ask for, and the list of them.
 *
 * All of it steps in LOCAL time, so that what is said in the evening counts for the day it was said on.
 *
 * @module voice/days
 */
import { dayOf } from '../avatar/day.ts'

/** Inclusive window of LOCAL calendar days one response reports over. */
export interface DayRange {
  /** First local day in the window, `YYYY-MM-DD`. */
  from: string
  /** Last local day in the window, `YYYY-MM-DD`, inclusive. */
  to: string
  /** How many days the window spans; always the length of {@link dayRange}'s result. */
  days: number
}

/** Strict `YYYY-MM-DD` pattern; a match may still name a day that no calendar has. */
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** Widest span `?from=`/`?to=` may ask for; a wider request is refused rather than enumerated. */
const MAX_WINDOW_DAYS = 366

/** Split a {@link DAY_PATTERN}-shaped string into its year, month, and day numbers. */
function dayParts(value: string): [number, number, number] {
  const [year, month, day] = value.split('-')
  return [Number(year), Number(month), Number(day)]
}

/** Whether `value` is a `YYYY-MM-DD` string naming a day the calendar actually has (`2020-02-30` does not). */
function isCalendarDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false
  const [year, month, day] = dayParts(value)
  return dayOf(new Date(year, month - 1, day).getTime()) === value
}

/**
 * How many days `from`..`to` spans inclusively. Differenced in UTC purely as
 * calendar arithmetic on two already-local day strings, so no change to or from
 * summer time can make a day count 23 or 25 hours long.
 * @param from - first local day, `YYYY-MM-DD`.
 * @param to - last local day, `YYYY-MM-DD`, inclusive.
 * @returns the day count; zero or negative when `to` precedes `from`.
 */
function dayCount(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = dayParts(from)
  const [toYear, toMonth, toDay] = dayParts(to)
  return (Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / 86_400_000 + 1
}

/**
 * Enumerate the inclusive local calendar days `from`..`to`, ascending.
 * @param from - first local day, `YYYY-MM-DD`.
 * @param to - last local day, `YYYY-MM-DD`, inclusive.
 * @returns ascending `YYYY-MM-DD` strings; empty when `to` precedes `from`.
 */
export function dayRange(from: string, to: string): string[] {
  const [year, month, day] = dayParts(from)
  const count = dayCount(from, to)
  const days: string[] = []
  for (let i = 0; i < count; i += 1) days.push(dayOf(new Date(year, month - 1, day + i).getTime()))
  return days
}

/**
 * Resolve a request's `?from=`/`?to=` into the window it reports over, or the
 * message its `400` should carry.
 *
 * Naming neither is the documented default rather than an error. Every other
 * partial or impossible request is refused: silently widening, clamping, or
 * swapping the bounds would answer a question the caller did not ask with
 * numbers it would read as the ones it did.
 * @param search - the request URL's query parameters.
 * @param now - the instant whose local day ends the default window.
 * @param historyDays - how many days the default window has.
 * @returns the resolved window, or `{ error }` to send as the `400` body.
 */
export function parseWindow(search: URLSearchParams, now: number, historyDays: number): DayRange | { error: string } {
  const from = search.get('from') ?? ''
  const to = search.get('to') ?? ''
  const today = dayOf(now)
  if (from === '' && to === '') {
    const ref = new Date(now)
    const first = dayOf(new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - historyDays + 1).getTime())
    return { from: first, to: today, days: historyDays }
  }
  if (from === '' || to === '') return { error: 'from and to must be given together' }
  for (const [label, value] of [['from', from], ['to', to]] as const) {
    if (!isCalendarDay(value)) {
      return { error: `${label} must be a real calendar day as YYYY-MM-DD, got ${JSON.stringify(value)}` }
    }
  }
  if (from > to) return { error: `from must not be after to, got from=${from}, to=${to}` }
  const days = dayCount(from, to)
  if (days > MAX_WINDOW_DAYS) return { error: `the window must span at most ${MAX_WINDOW_DAYS} days, got ${days}` }
  return { from, to, days }
}
