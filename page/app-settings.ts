/**
 * What the user has chosen for the app itself, as the server keeps it (`server/app/settings.ts`): the folder that Claude Code
 * works in and whether they trust it, who listens, how much Claude Code may do, whether a spoken yes counts, and whether Claude
 * Code uses a key of their own. The settings of the voice on this page are another matter, and are in `voice-settings.ts`.
 */

import { appFetch } from './app-requests.ts'

/** The settings as the server says them. */
export interface AppSettings {
  /** The folder Claude Code works in; empty until one was chosen. */
  readonly workFolder: string
  /** Why Claude Code cannot work there, as a sentence; absent when it can. */
  readonly workFolderProblem?: string
  /** Who turns speech into text: Whisper on this PC, once it is installed, or the browser, or nobody. `who-listens.ts` changes it. */
  readonly listening?: 'whisper' | 'browser' | 'none'
  /** How much Claude Code may do without asking, by its own names. */
  readonly workerMode?: WorkerMode
  /** Whether a spoken yes can allow what Claude Code asks for; absent from an older server. */
  readonly approveByVoice?: boolean
  /** Whether Claude Code gets a key of the user's own that is set in the environment, in place of their plan; absent from an older server. */
  readonly useOwnKey?: boolean
  /** The folder the user has said they trust; empty for none. */
  readonly trustedFolder?: string
}

/** `auto`: Claude Code decides. `acceptEdits`: it changes files, and asks before commands. `default`: it asks before every change. */
export type WorkerMode = 'auto' | 'acceptEdits' | 'default'

const ROUTE = '/app/settings'

/** Read an answer; a refusal is thrown with the server's sentence. */
async function read(response: Response): Promise<AppSettings> {
  const body = await response.json() as Partial<AppSettings> & { error?: string }
  if (!response.ok) throw new Error(body.error ?? `The app answered ${response.status}.`)
  return { ...body, workFolder: body.workFolder ?? '' }
}

/**
 * Ask for the settings.
 * @returns them; rejects when the server does not answer.
 */
export async function fetchAppSettings(): Promise<AppSettings> {
  return await read(await appFetch(ROUTE))
}

/**
 * Have the server keep a choice.
 * @param change - what is to be another one; the rest stays.
 * @returns the settings from now on.
 * @throws Error with a sentence for the user when it cannot be used.
 */
export async function saveAppSettings(
  change: Partial<Pick<AppSettings, 'workFolder' | 'listening' | 'workerMode' | 'approveByVoice' | 'useOwnKey' | 'trustedFolder'>>,
): Promise<AppSettings> {
  let response: Response
  try {
    response = await appFetch(ROUTE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) })
  } catch {
    throw new Error('The app does not answer. Is it still running?')
  }
  return await read(response)
}

/**
 * Have Windows ask the user for a folder, in a window of its own on this PC.
 * @param from - the folder to begin in.
 * @returns its path; '' when they closed the window without one.
 * @throws Error with a sentence for the user when the window could not be opened.
 */
export async function browseForFolder(from: string): Promise<string> {
  let response: Response
  try {
    response = await appFetch('/app/folder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from }) })
  } catch {
    throw new Error('The app does not answer. Is it still running?')
  }
  const { folder = '', error } = await response.json().catch(() => ({})) as { folder?: string; error?: string }
  if (!response.ok) throw new Error(error ?? `The app answered ${response.status}.`)
  return folder
}
