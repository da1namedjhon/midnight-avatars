/**
 * Which models the two voice processes run on, and how hard each thinks: the
 * values the server was started with (`Config` in `voice-agent.ts`), and over them the user's own choices from the voice
 * settings on the page.
 *
 * A choice becomes part of a command line, so only values from the fixed lists
 * here are taken, from the client and from the file alike. The configuration
 * may name any model; its value is then offered beside the list.
 *
 * The file holds only what differs from the configuration. Choosing the configured value
 * removes the choice, so that setting follows the configuration again.
 *
 * When several avatars talk with the user, the second and the third have a model and an effort of their own. They have no value in the configuration: until
 * the user chooses others they talk on {@link OTHERS_MODEL}, with the configured effort of the first. None of the three follows another one, so what is
 * changed for one leaves the others as they are.
 *
 * @module talk/model-choice
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Reasoning efforts of the talking model; empty leaves the CLI's default. */
export const FRONT_EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** Fixed efforts of the working model; empty leaves the choice to whoever gives a task. */
export const WORKER_EFFORTS = ['', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * The settings, under the names their `Config` fields have. An empty `frontEffort`
 * or `workerModel` leaves the CLI's default; with an empty `workerEffort` each
 * task names its own.
 */
export interface ModelSettings {
  frontModel: string
  frontEffort: string
  workerModel: string
  workerEffort: string
  /** The talking model of the second avatar, and its effort. */
  secondModel: string
  secondEffort: string
  /** The same of the third. */
  thirdModel: string
  thirdEffort: string
}

/** The settings that the configuration has. */
export type ConfiguredSettings = Omit<ModelSettings, 'secondModel' | 'secondEffort' | 'thirdModel' | 'thirdEffort'>

/** What the second and the third avatar talk on until the user chooses. They only talk, while the first also hands over the work. */
export const OTHERS_MODEL = 'sonnet'

/** One setting as the client shows it. */
export interface ModelSettingView {
  /** What the next process of its kind starts with. */
  value: string
  /** What holds without a choice: the configured value, or that of the second and the third avatar. */
  default: string
  /** Every value that may be chosen. */
  options: string[]
}

/** What may be chosen, by setting. */
const OPTIONS: Readonly<Record<keyof ModelSettings, readonly string[]>> = {
  frontModel: ['haiku', 'sonnet', 'opus'],
  frontEffort: FRONT_EFFORTS,
  workerModel: ['', 'opus', 'sonnet', 'haiku'],
  workerEffort: WORKER_EFFORTS,
  secondModel: ['haiku', 'sonnet', 'opus'],
  secondEffort: FRONT_EFFORTS,
  thirdModel: ['haiku', 'sonnet', 'opus'],
  thirdEffort: FRONT_EFFORTS,
}

const SETTINGS = Object.keys(OPTIONS) as (keyof ModelSettings)[]
const CONFIGURED: readonly (keyof ModelSettings)[] = ['frontModel', 'frontEffort', 'workerModel', 'workerEffort'] satisfies (keyof ConfiguredSettings)[]
const isConfigured = (setting: keyof ModelSettings): boolean => CONFIGURED.includes(setting)

/** The current model settings, with the user's choices kept in a file. */
export class ModelChoice {
  private readonly path: string
  private readonly defaults: ModelSettings
  private chosen: Partial<ModelSettings>

  /**
   * Load the choices. A missing file means none; an unreadable one, and any
   * value in it that is not on offer, is left out and logged.
   * @param path - the choices file.
   * @param defaults - the configured values.
   * @param log - writes one warning line.
   */
  constructor(path: string, defaults: ConfiguredSettings, log: (message: string) => void) {
    this.path = path
    const { frontModel, frontEffort, workerModel, workerEffort } = defaults
    this.defaults = {
      frontModel, frontEffort, workerModel, workerEffort,
      secondModel: OTHERS_MODEL, secondEffort: frontEffort, thirdModel: OTHERS_MODEL, thirdEffort: frontEffort,
    }
    this.chosen = this.load(log)
  }

  /** The settings a process started now runs with. */
  get current(): ModelSettings {
    return { ...this.defaults, ...this.chosen }
  }

  /**
   * Describe the settings for the client.
   * @param withSecond - whether it knows of a second avatar. Without that nothing is said of its settings.
   * @param withThird - the same for a third.
   * @returns each setting's value, default and options.
   */
  view(withSecond: true, withThird: true): Record<keyof ModelSettings, ModelSettingView>
  view(withSecond?: boolean, withThird?: boolean): Record<keyof ConfiguredSettings, ModelSettingView>
  view(withSecond = false, withThird = false): Record<keyof ConfiguredSettings, ModelSettingView> {
    const one = (setting: keyof ModelSettings): ModelSettingView => ({
      value: this.current[setting], default: this.defaults[setting], options: this.optionsOf(setting),
    })
    return {
      frontModel: one('frontModel'), frontEffort: one('frontEffort'), workerModel: one('workerModel'), workerEffort: one('workerEffort'),
      ...withSecond ? { secondModel: one('secondModel'), secondEffort: one('secondEffort') } : {},
      ...withThird ? { thirdModel: one('thirdModel'), thirdEffort: one('thirdEffort') } : {},
    }
  }

  /**
   * Check a request from the client.
   * @param body - the request's fields.
   * @returns the settings it asks for, or what is wrong with it.
   */
  read(body: Record<string, unknown>): Partial<ModelSettings> | string {
    const fields = Object.entries(body)
    if (fields.length === 0) return `expected one or more of ${SETTINGS.join(', ')}`
    const request: Partial<ModelSettings> = {}
    for (const [name, value] of fields) {
      const setting = SETTINGS.find(known => known === name)
      if (setting === undefined) return `${JSON.stringify(name.slice(0, 40))} is not a setting; expected ${SETTINGS.join(', ')}`
      if (typeof value !== 'string' || !this.optionsOf(setting).includes(value)) {
        return `${setting} must be one of ${this.optionsOf(setting).map(option => JSON.stringify(option)).join(', ')}`
      }
      request[setting] = value
    }
    return request
  }

  /**
   * Change settings, and keep them across restarts.
   * @param request - the settings to change, from {@link read}.
   * @returns the settings whose value is now another.
   * @throws when the file cannot be written; nothing has changed then.
   */
  choose(request: Partial<ModelSettings>): (keyof ModelSettings)[] {
    const before = this.current
    const chosen: Partial<ModelSettings> = {}
    for (const setting of SETTINGS) {
      const value = request[setting] ?? before[setting]
      // What the user has chosen for the second or the third is kept also when it is what holds anyway, since that has no configured value to go back to.
      const isKept = !isConfigured(setting) && (request[setting] ?? this.chosen[setting]) !== undefined
      if (isKept || value !== this.defaults[setting]) chosen[setting] = value
    }
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    writeFileSync(temp, `${JSON.stringify(chosen, null, 2)}\n`, 'utf8')
    renameSync(temp, this.path)
    this.chosen = chosen
    return SETTINGS.filter(setting => this.current[setting] !== before[setting])
  }

  private optionsOf(setting: keyof ModelSettings): string[] {
    // What the configuration names for the first may be had for the others too.
    const own = this.defaults[setting === 'secondModel' || setting === 'thirdModel' ? 'frontModel' : setting]
    return OPTIONS[setting].includes(own) ? [...OPTIONS[setting]] : [own, ...OPTIONS[setting]]
  }

  private load(log: (message: string) => void): Partial<ModelSettings> {
    let stored: unknown
    try {
      stored = JSON.parse(readFileSync(this.path, 'utf8'))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') log(`the model choices in ${this.path} cannot be read, so the defaults apply: ${String(error)}`)
      return {}
    }
    const fields = stored !== null && typeof stored === 'object' ? stored as Record<string, unknown> : {}
    const chosen: Partial<ModelSettings> = {}
    for (const setting of SETTINGS) {
      const value = fields[setting]
      if (value === undefined) continue
      if (typeof value === 'string' && this.optionsOf(setting).includes(value)) chosen[setting] = value
      else log(`${setting} in ${this.path} is not a value on offer, so its default applies`)
    }
    return chosen
  }
}

/**
 * The model one session's processes run on, each started with the setting of its
 * time. A resumed session stays on the model it last ran on unless one is named,
 * so going back to the CLI's default takes the default's name.
 */
export class RunModel {
  private readonly read: () => string
  /** The setting the last process was started with. */
  private setting = ''
  /** The model a new session got from the CLI's default, once one has said so. */
  private defaultName: string | undefined

  /** @param read - gives the current setting; empty is the CLI's default. */
  constructor(read: () => string) {
    this.read = read
  }

  /** The setting has changed since the last process was started. */
  get isStale(): boolean {
    return this.setting !== this.read()
  }

  /**
   * Take the current setting for a process that is started now.
   * @param isResumed - whether it goes on with a session.
   * @returns the model to name on its command line; empty for none.
   */
  begin(isResumed: boolean): string {
    const earlier = this.setting
    this.setting = this.read()
    return this.setting === '' && earlier !== '' && isResumed ? this.defaultName ?? 'default' : this.setting
  }

  /**
   * Take the model a process says it runs on.
   * @param model - its full name.
   * @param isNew - whether the process began a new session.
   */
  report(model: string | undefined, isNew: boolean): void {
    if (this.setting === '' && isNew) this.defaultName = model
  }
}
