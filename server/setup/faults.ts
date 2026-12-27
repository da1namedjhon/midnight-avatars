/**
 * What the setup says when something it was at has gone wrong: a sentence for the user, and all of it for the log.
 * @module setup/faults
 */

import { MakeError } from '../avatar/maker.ts'
import { LinuxError } from './linux.ts'
import { BusyError } from './lock.ts'
import { TakenError } from './record.ts'
import { Refusal } from './refusal.ts'

/** A file did not come, with a sentence that says why. */
export class FetchError extends Error {}

/** Those whose message is a sentence for the user. */
const PLAIN = [BusyError, FetchError, LinuxError, MakeError, Refusal, TakenError]

/** What a fault means to the user, as a sentence. */
export function inWords(error: unknown): string {
  if (PLAIN.some(kind => error instanceof kind)) return (error as Error).message
  const { code } = error as NodeJS.ErrnoException
  if (code === 'ENOSPC' || code === 'EDQUOT') return 'The drive is full.'
  if (code !== undefined) return 'A file in the folder of the app could not be read or written. Another program may have it open.'
  return `It was ended by a fault of this app: ${error instanceof Error ? error.message : String(error)}`
}

/** The same for the log, with what was behind it. */
export const inFull = (error: unknown): string => error instanceof Error ? [error.message, error.cause].filter(Boolean).map(String).join(' | ') : String(error)
