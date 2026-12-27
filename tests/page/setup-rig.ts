/** A made-up server for the tests of the setup: how everything stands, what it was asked, and answers that can be held back. */
import { vi } from 'vitest'
import type { AppSettings } from '../../page/app-settings.ts'
import type { Avatar, ClaudeState, Part, PartId, SetupState } from '../../page/setup-host.ts'

const MB = 1_000_000

/**
 * A part as it is before anything was fetched.
 * @param id - which.
 * @param change - what is different.
 * @returns it.
 */
export function part(id: PartId, change: Partial<Part> = {}): Part {
  const titles = { 'talk': 'Talk', 'listening': 'Private listening', 'listening-large': 'Large listening', 'face': 'Face' }
  return {
    id, title: titles[id], does: `What ${id} adds.`, state: 'missing', bytes: 100 * MB, got: 0, diskBytes: 120 * MB, isNeeded: id === 'talk',
    licences: [{ name: `${id}-model`, licence: 'MIT', url: `https://example.com/${id}` }], ...change,
  }
}

/**
 * An avatar that comes with the app, as it is before anything was fetched.
 * @param id - which.
 * @param change - what is different.
 * @returns it.
 */
export function avatar(id: string, change: Partial<Avatar> = {}): Avatar {
  return { id, name: `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`, line: `What ${id} is like.`, state: 'missing', bytes: 20 * MB, got: 0, diskBytes: 500 * MB, ...change }
}

/** The steps of the face, of which so many are done and one is at `share`. */
export const stepsAt = (at: number, share = 0): NonNullable<Part['steps']> => ['Linux', 'Download', 'Packages', 'Test'].map((title, index) => (
  { id: title.toLowerCase(), title, share: [10, 50, 30, 10][index] ?? 0, done: index < at ? 1 : index === at ? share : 0 }
))

export const CLAUDE: ClaudeState = { program: 'there', version: '2.1.0', signedIn: 'yes', terminal: 'works', says: 'Nothing stands in the way.' }

/**
 * A setup in which nothing has been done yet, on a PC that can do everything.
 * @param change - what is different.
 * @returns it.
 */
export function setup(change: Partial<SetupState> = {}): SetupState {
  return {
    isDone: false,
    app: { version: '1.0.0', folder: 'C:\\app', dataFolder: 'C:\\data' },
    checks: [{ id: 'windows', title: 'Windows', state: 'ok', says: 'Windows 11.' }, { id: 'memory', title: 'Memory', state: 'ok', says: '32 GB.' }],
    parts: [part('talk'), part('listening'), part('listening-large'), part('face', { state: 'later', why: 'It comes with a later version.' })],
    avatars: { why: 'The face is not installed yet.', list: [] },
    claude: { ...CLAUDE, signedIn: 'unknown', terminal: 'untried', says: 'The terminal has not been checked yet.' },
    freeBytes: 50_000 * MB,
    ...change,
  }
}

/** A setup in which only the last button is left. */
export const ready = (change: Partial<SetupState> = {}): SetupState => setup({ parts: [part('talk', { state: 'there' }), part('listening')], claude: CLAUDE, ...change })

const FOLDER: AppSettings = { workFolder: 'C:\\work', listening: 'whisper', workerMode: 'auto' }

export interface SetupRig {
  /** What `/setup/state` finds, and what a press answers unless `answers` has something for it. */
  state: SetupState
  settings: AppSettings
  /** What the app says of its Whisper; it says who listens only when this is there. */
  whisper?: 'missing' | 'off' | 'starting' | 'running'
  /** Answers by path, for the next request there; each is used once. */
  readonly answers: Map<string, () => Promise<Response>>
  /** What was asked, but for looks: the path and what was sent. */
  readonly sent: string[]
  looks: number
  isDown: boolean
}

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })

/**
 * Put the server in the place of `fetch`.
 * @param state - how everything stands at first.
 * @returns the server.
 */
export function setupRig(state: SetupState): SetupRig {
  const rig: SetupRig = { state, settings: FOLDER, answers: new Map(), sent: [], looks: 0, isDown: false }
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    if (rig.isDown) return Promise.reject(new TypeError('Failed to fetch'))
    const body = typeof init?.body === 'string' ? init.body : undefined
    if (body !== undefined) rig.sent.push(`${url} ${body}`)
    else if (url === '/setup/state') rig.looks += 1
    const answer = rig.answers.get(url)
    rig.answers.delete(url)
    if (answer !== undefined) return answer()
    if (url === '/app/settings') {
      if (body !== undefined) rig.settings = { ...rig.settings, ...JSON.parse(body) as object }
      return Promise.resolve(json(rig.settings))
    }
    if (url === '/app/status' && rig.whisper !== undefined) return Promise.resolve(json({ listening: rig.settings.listening, whisper: rig.whisper }))
    return Promise.resolve(url.startsWith('/setup/') ? json(rig.state) : json({ error: 'nothing here' }, 404))
  }))
  return rig
}
