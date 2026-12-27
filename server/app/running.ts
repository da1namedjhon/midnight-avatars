/**
 * Finds out whether the app of this user runs already, and where. It needs none of the packages, so that the setup on the command line can
 * ask it too.
 *
 * The app notes its port and its key in `running.json` (`page-key.ts`). When it was killed the file stays, and by then another program may have
 * the port, also one of another user of this PC. So whoever answers there is asked for a proof that it has the key. The key itself is
 * not sent. Only an address that has given the proof is opened.
 * @module app/running
 */

import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { RUNNING_PATH } from '../host/places.ts'
import { PageKey, TICKET } from './page-key.ts'
import { HOST } from './web-server.ts'

/** How long the app that may run already has to answer. */
const LOOK_MS = 3000
/** Bytes of chance in the question for the proof. */
const QUESTION_BYTES = 32

/** The app as it is noted. */
export interface Running {
  port: number
  key: PageKey
}

/** The address of the page at a port. */
export const addressOf = (port: number): string => `http://${HOST}:${port}/`

/**
 * The address that lets a browser in, once.
 * @param running - the app.
 * @returns the address, for the browser and nobody else.
 */
export const openAddressOf = ({ port, key }: Running): string => `${addressOf(port)}?${TICKET}=${key.ticket(port)}`

/** Note where the app runs. */
export function noteRunning({ port, key }: Running): void {
  mkdirSync(dirname(RUNNING_PATH), { recursive: true })
  writeFileSync(RUNNING_PATH, JSON.stringify({ port, key: key.text }))
}

/** Take the note away. */
export function forgetRunning(): void {
  rmSync(RUNNING_PATH, { force: true })
}

function readNote(): Running | undefined {
  try {
    const { port, key } = JSON.parse(readFileSync(RUNNING_PATH, 'utf8')) as { port?: unknown; key?: unknown }
    return typeof port === 'number' && typeof key === 'string' && key !== '' ? { port, key: new PageKey(key) } : undefined
  } catch {
    // It is there from the start to the end in good order.
    return undefined
  }
}

/**
 * Whether it is this user's app that listens on a port.
 * @param port - the port.
 * @returns the app, once it has shown that it has the key; undefined for anybody else.
 */
export async function runningAt(port: number): Promise<Running | undefined> {
  try {
    const question = randomBytes(QUESTION_BYTES).toString('base64url')
    const answer = await fetch(`${addressOf(port)}app/status?ask=${question}`, { signal: AbortSignal.timeout(LOOK_MS), redirect: 'error' })
    const { proof } = await answer.json() as { proof?: unknown }
    // Read only now: an app that has just begun to listen writes it before it answers anybody.
    const noted = readNote()
    return typeof proof === 'string' && noted?.port === port && noted.key.isProof(proof, port, question) ? noted : undefined
  } catch {
    return undefined
  }
}

/** This user's app, when it runs. */
export async function runningApp(): Promise<Running | undefined> {
  const noted = readNote()
  return noted === undefined ? undefined : await runningAt(noted.port)
}

/** The port at which this user's app runs; undefined when it does not. */
export async function runningPort(): Promise<number | undefined> {
  return (await runningApp())?.port
}
