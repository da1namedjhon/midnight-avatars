/**
 * What the user has chosen, kept in one file: `settings.json` in the app's data folder.
 *
 * It is read once, at the start, and checked with the settings each part describes itself (`Config`), so a wrong value is told
 * with its reason before anything runs. The file holds only what differs from the defaults:
 *
 * ```json
 * {
 *   "port": 4800,
 *   "workFolder": "C:\\Users\\me\\projects\\game",
 *   "listening": "whisper",
 *   "workerMode": "auto",
 *   "approveByVoice": true,
 *   "useOwnKey": false,
 *   "trustedFolder": "C:\\Users\\me\\projects\\game",
 *   "parts": { "voice": { "kokoroVoice": "bf_emma" } }
 * }
 * ```
 *
 * The first seven are for everyone, and the page can change all but the port ({@link Settings.change}). Under `parts` is anything
 * else, by the name of the part, for those who know what they do; that is changed in the file and counts from the next start.
 * @module app/settings
 */

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, normalize } from 'node:path'
import z from '../host/schema.ts'
import { WORKER_MODES } from '../talk/worker-mode.ts'

/** The port it is reached at when nothing else is set and nobody else has it. */
export const DEFAULT_PORT = 4800

/** Who turns speech into text: Whisper on this PC, once it is installed, or the browser, or nobody, for a user who only types. */
const LISTENING = ['whisper', 'browser', 'none'] as const

/** What the user may choose on the page. */
export interface Choices {
  /** The folder Claude Code works in, as Windows writes it; empty until the user has chosen one. */
  workFolder: string
  listening: typeof LISTENING[number]
  /**
   * How much Claude Code may do without asking, by its own names; `../talk/worker-mode.ts` says what each means. It has others that
   * ask less or nobody. Those are refused here as any wrong value is.
   */
  workerMode: typeof WORKER_MODES[number]
  /** Whether a spoken yes can allow what Claude Code asks for. Off, only buttons and its terminal can. */
  approveByVoice: boolean
  /**
   * Whether Claude Code gets a key of the user's own that is set in the environment, and bills that in place of their Claude plan. The key itself is never
   * here; see `claudeSignInEnv` in `../host/platform.ts`.
   */
  useOwnKey: boolean
  /**
   * The folder the user has said they trust. It counts only while Claude Code works in that very one ({@link Settings.isTrusted}),
   * and only where Claude Code cannot ask them itself; see `../talk/folder-trust.ts`.
   */
  trustedFolder: string
}

/** The whole file. */
interface SettingsFile extends Choices {
  port: number
  parts: Record<string, unknown>
}

/** The settings of a part, as it describes them. */
export type PartSchema = z<unknown> & { dict?: Readonly<Record<string, unknown>> }

/** The settings cannot be used, with a sentence that says why. */
export class SettingsError extends Error {}

const CHOICES = {
  workFolder: z.string().default(''),
  listening: z.union(LISTENING).default('whisper'),
  workerMode: z.union(WORKER_MODES).default('auto'),
  approveByVoice: z.boolean().default(true),
  useOwnKey: z.boolean().default(false),
  trustedFolder: z.string().default(''),
}

/** @returns whether a value is a JSON object. */
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Where Claude Code runs: on Windows, or in a Linux inside it; `distro` is the name of that, empty while it is not known. */
export interface ClaudeAt {
  readonly claudeOn: 'windows' | 'wsl'
  readonly distro: string
}

/**
 * Take apart a folder of a Linux inside Windows, which Windows shows under `\\wsl.localhost\<name of the Linux>`.
 * @param folder - any path of Windows.
 * @returns the name, and the path as that Linux has it; undefined for any other folder.
 */
export function insideLinux(folder: string): { linux: string; path: string } | undefined {
  const [, linux, path = ''] = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/i.exec(normalize(folder)) ?? []
  return linux === undefined ? undefined : { linux, path: path.replaceAll('\\', '/') || '/' }
}

/** What is in the way of a folder for a Claude Code that runs in Linux: the same path in another Linux is another folder. */
function linuxProblem(folder: string, distro: string): string | undefined {
  const inside = insideLinux(folder)
  if (inside === undefined) return folder.startsWith('\\\\') ? `Claude Code runs in Linux, and cannot work in ${folder}. Choose a folder on a drive of this PC.` : undefined
  const { linux } = inside
  if (distro === '') {
    return `This folder is in the Linux called ${linux}, and the settings do not say in which one Claude Code runs. If it is this one, set `
      + `"distro" to "${linux}" under "parts", "voice-agent" in settings.json, and start Midnight Avatars again.`
  }
  return linux.toLowerCase() === distro.toLowerCase() ? undefined : `This folder is in the Linux called ${linux}, but Claude Code runs in the one called ${distro}.`
}

/**
 * Look whether Claude Code can work in a folder.
 * @param folder - its path.
 * @param claude - where Claude Code runs.
 * @returns why not, as a sentence; undefined when it can.
 */
export function folderProblem(folder: string, claude: ClaudeAt = { claudeOn: 'windows', distro: '' }): string | undefined {
  if (folder === '') return 'No folder has been chosen yet.'
  // `\\.\` and `\\?\` begin a path to a device, which is not looked up like a folder.
  if (!isAbsolute(folder) || !/^[a-z]:[\\/]|^[\\/]{2}[^\\/.?]/i.test(folder)) return 'Give the whole path of the folder, beginning with its drive, such as C:\\Users\\me\\projects.'
  const problem = claude.claudeOn === 'wsl' ? linuxProblem(folder, claude.distro) : undefined
  if (problem !== undefined) return problem
  try {
    const found = statSync(folder, { throwIfNoEntry: false })
    if (found === undefined) return `There is no folder ${folder}.`
    return found.isDirectory() ? undefined : `${folder} is a file, not a folder.`
  } catch {
    // Also a network folder of a PC that is not there.
    return `Windows cannot open the folder ${folder}.`
  }
}

/**
 * Read a path as a person gives it: with spaces around it, or in the quotes that Windows puts there with "Copy as path".
 * @param typed - what was typed or pasted.
 * @returns the path, with Windows' own separators and none at its end.
 */
export function typedFolder(typed: string): string {
  const path = typed.trim().replace(/^"(.*)"$/, '$1').trim()
  return path === '' ? '' : normalize(path).replace(/(?<=[^:\\])\\+$/, '')
}

/** The settings of the running app. */
export class Settings {
  private readonly path: string
  private readonly schema: z<unknown>
  /** What is in the file, untouched, so that writing it back does not freeze today's defaults in it. */
  private raw: Record<string, unknown>
  private current: SettingsFile

  /**
   * Read the file; one that is not there means that nothing has been chosen yet.
   * @param path - the file.
   * @param parts - the settings of each part, by its name.
   * @param warn - hears of names in the file that mean nothing.
   * @throws {SettingsError} when it cannot be used.
   */
  constructor(path: string, parts: Readonly<Record<string, PartSchema>>, warn: (message: string) => void) {
    this.path = path
    this.schema = z.object({
      ...CHOICES,
      port: z.natural().min(1).max(65_535).default(DEFAULT_PORT),
      parts: z.object({ ...parts }),
    }) as z<unknown>
    this.raw = this.read()
    this.current = this.check(this.raw)
    const known = { ...CHOICES, port: true, parts: true }
    const strange = Object.keys(this.raw).filter(key => !(key in known))
    for (const [name, values] of Object.entries(isObject(this.raw.parts) ? this.raw.parts : {})) {
      const names = parts[name]?.dict
      if (parts[name] === undefined) strange.push(`parts.${name}`)
      else if (names !== undefined && isObject(values)) strange.push(...Object.keys(values).filter(key => !(key in names)).map(key => `parts.${name}.${key}`))
    }
    if (strange.length > 0) warn(`${path}: nothing in the app is called ${strange.join(', ')}`)
  }

  get port(): number {
    return this.current.port
  }

  /** What the user has chosen. */
  get choices(): Choices {
    const { workFolder, listening, workerMode, approveByVoice, useOwnKey, trustedFolder } = this.current
    return { workFolder, listening, workerMode, approveByVoice, useOwnKey, trustedFolder }
  }

  /** Whether the user has said that they trust the folder Claude Code works in. */
  get isTrusted(): boolean {
    const { workFolder, trustedFolder } = this.current
    return workFolder !== '' && trustedFolder === workFolder
  }

  /**
   * The settings of one part, with its defaults.
   * @param name - the part.
   * @returns them, checked. The object is the caller's.
   */
  part(name: string): Record<string, unknown> {
    return { ...this.current.parts[name] as Record<string, unknown> }
  }

  /** Whether the file itself says something about one of the choices, or it is only at its default. */
  isChosen(choice: keyof Choices): boolean {
    return this.raw[choice] !== undefined
  }

  /** Whether the file itself says something about a setting of a part. */
  isSet(name: string, key: string): boolean {
    const { parts } = this.raw
    return isObject(parts) && isObject(parts[name]) && key in parts[name]
  }

  /**
   * Change what the user may choose, and keep it. What they have said about one folder is gone with another one.
   * @param change - the new values; what is left out stays, and what is not theirs to choose here is not looked at.
   * @param claude - where Claude Code runs, which has to be able to work in the folder.
   * @throws {SettingsError} when a value cannot be used; then nothing is changed.
   */
  change(change: Readonly<Record<string, unknown>>, claude?: ClaudeAt): void {
    const next = { ...this.raw }
    for (const key of Object.keys(CHOICES)) {
      if (change[key] !== undefined) next[key] = change[key]
    }
    // The checker reads null as nothing said, which here would mean yes.
    if (change.approveByVoice !== undefined && typeof change.approveByVoice !== 'boolean') throw new SettingsError('Allow by voice has to be on or off.')
    if (change.useOwnKey !== undefined && typeof change.useOwnKey !== 'boolean') throw new SettingsError('Use my own key has to be on or off.')
    if (change.workFolder !== undefined) {
      if (typeof change.workFolder !== 'string') throw new SettingsError('The folder has to be a path.')
      const folder = typedFolder(change.workFolder)
      const problem = folderProblem(folder, claude)
      if (problem !== undefined) throw new SettingsError(problem)
      next.workFolder = folder
      if (folder !== this.current.workFolder && change.trustedFolder === undefined) delete next.trustedFolder
    }
    if (change.trustedFolder !== undefined) {
      const folder = typeof change.trustedFolder === 'string' ? typedFolder(change.trustedFolder) : undefined
      if (folder === undefined || (folder !== '' && folder !== (next.workFolder ?? ''))) throw new SettingsError('You can only say that you trust the folder Claude Code works in.')
      next.trustedFolder = folder
    }
    const checked = this.check(next)
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      // Under another name first, so that a PC that goes off meanwhile leaves the old file and not half a new one.
      writeFileSync(`${this.path}.new`, `${JSON.stringify(next, null, 2)}\n`)
      renameSync(`${this.path}.new`, this.path)
    } catch (error) {
      throw new SettingsError(`The settings could not be saved: ${String(error)}`)
    }
    this.raw = next
    this.current = checked
  }

  private read(): Record<string, unknown> {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw new SettingsError(`The settings in ${this.path} cannot be read: ${String(error)}`)
    }
    try {
      // Editors on Windows may put a mark in front that JSON does not know.
      const parsed: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (isObject(parsed)) return parsed
    } catch (error) {
      throw new SettingsError(`The settings in ${this.path} are not valid JSON: ${(error as Error).message}. Correct the file, or delete it to begin with the defaults.`)
    }
    throw new SettingsError(`The settings in ${this.path} have to be a JSON object, in { }.`)
  }

  private check(raw: Record<string, unknown>): SettingsFile {
    try {
      return new this.schema(raw) as SettingsFile
    } catch (error) {
      throw new SettingsError(`A setting in ${this.path} cannot be used: ${(error as Error).message}`)
    }
  }
}
