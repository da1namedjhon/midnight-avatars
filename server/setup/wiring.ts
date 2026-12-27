/**
 * Puts the setup together from the settings, for the running app and for the command line. It needs none of the packages by itself.
 * @module setup/wiring
 */

import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '../app/settings.ts'
import type { EngineGate } from '../avatar/engine-gate.ts'
import { FaceStore } from '../avatar/faces.ts'
import { FaceMemory } from '../avatar/memory.ts'
import { faceTarget } from '../avatar/process.ts'
import { readSamples, sharpenIn, takeIn } from '../avatar/samples.ts'
import type { SampleHome } from '../avatar/samples.ts'
import type { Config as FaceConfig } from '../avatar/voice-face.ts'
import { APP_DIR, AVATARS_DIR, DATA_DIR, isOwnLinux, KOKORO_DIR, LINUX_DIR, TURN_MODEL_PATH, VAD_MODEL_PATH, WHISPER_MODELS_DIR, WHISPER_PATH } from '../host/places.ts'
import type { Context } from '../host/platform.ts'
import { findClaudeInWsl } from '../talk/find-claude-wsl.ts'
import { findClaude, NoClaude } from '../talk/find-claude.ts'
import { checkLinux } from '../talk/place-wsl.ts'
import { ownKeyNames, signedIn, terminalTrial, visibleClaude } from '../talk/terminal-trial.ts'
import type { Config as TalkConfig } from '../talk/voice-agent.ts'
import { FetchLine } from '../voice/fetch-line.ts'
import { freeBytes, ModelFetcher } from '../voice/model-fetch.ts'
import { talkModels, VOICE_DEFAULT_DTYPE, whisperModels } from '../voice/models.ts'
import type { ModelPlaces } from '../voice/models.ts'
import { ClaudeHome } from './claude-home.ts'
import { ClaudeSetup } from './claude.ts'
import { Downloads } from './downloads.ts'
import { readFaceFiles, releaseUrl } from './face-files.ts'
import { FaceSetup } from './face.ts'
import type { FaceOptions } from './face.ts'
import { lookAtWsl, OwnLinux } from './linux.ts'
import { SetupLock } from './lock.ts'
import { lookAtPc } from './pc.ts'
import { DOWNLOADS_DIR, FACE_NOTE_PATH, LOCK_PATH, MENU_DIR, SETUP_PATH, WHISPER_CUDA_PATH } from './places.ts'
import { FetchedRecord } from './record.ts'
import { SampleSetup } from './samples.ts'
import { Setup } from './setup.ts'
import type { SetupOptions } from './setup.ts'
import { openWindow } from './window.ts'

/** Where the parts lie, or are to lie. */
export interface PartPlaces extends Pick<SetupOptions, 'whisper' | 'otherWhisper'>, Pick<FaceOptions, 'facesDir' | 'otherFace'> {
  talk: ModelPlaces
}

/** Where they lie when the settings say nothing about it. */
export const USUAL_PLACES: PartPlaces = {
  talk: { kokoroModelDir: KOKORO_DIR, kokoroDtype: VOICE_DEFAULT_DTYPE, turnModelPath: TURN_MODEL_PATH, vadModelPath: VAD_MODEL_PATH },
  whisper: { program: WHISPER_PATH, cudaProgram: WHISPER_CUDA_PATH, modelsDir: WHISPER_MODELS_DIR },
  facesDir: AVATARS_DIR,
}

/**
 * Take from the settings where the parts lie.
 * @param settings - of the app.
 * @returns the places.
 */
export function placesFrom(settings: Settings): PartPlaces {
  const { kokoroModelDir, kokoroDtype, turnModelPath } = settings.part('voice') as unknown as ModelPlaces
  // The talk gives this file to the page, so its settings decide.
  const { vadModelPath } = settings.part('voice-agent') as unknown as TalkConfig
  const { program, cudaProgram, modelsDir } = settings.part('whisper') as unknown as PartPlaces['whisper']
  const { distro, facesDir } = settings.part('voice-face') as unknown as FaceConfig
  // The setup writes and removes only what it has a place of its own for.
  const isOther = settings.isSet('voice', 'whisperUrl') || ['program', 'cudaProgram', 'modelsDir'].some(key => settings.isSet('whisper', key))
  return {
    talk: { kokoroModelDir, kokoroDtype, turnModelPath, vadModelPath: vadModelPath === '' ? VAD_MODEL_PATH : vadModelPath },
    whisper: { program, cudaProgram, modelsDir },
    facesDir,
    otherWhisper: isOther ? 'The settings name a Whisper of your own, so it is not installed or removed from here.' : undefined,
    otherFace: distro === '' || isOwnLinux(distro) ? undefined : `The settings say that the avatar engine is in your Linux ${distro}, so it is not installed from here.`,
  }
}

/** @returns the version of the app. */
export function appVersion(): string {
  return (JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')) as { version: string }).version
}

/**
 * Whether VS Code on Windows has the extension of Claude Code. The one that it carries inside itself is not used: only the names of folders are read.
 * @param home - the user's folder.
 */
export function hasEditorExtension(home = homedir()): boolean {
  try {
    return readdirSync(join(home, '.vscode', 'extensions')).some(name => name.startsWith('anthropic.claude-code-'))
  } catch {
    // There is no VS Code.
    return false
  }
}

/** Whether there is a Claude Code on Windows that can be started. */
function isOnWindows(): boolean {
  try {
    findClaude('')
    return true
  } catch (error) {
    if (error instanceof NoClaude) return false
    throw error
  }
}

/** What finding Claude Code needs of the app. */
export interface ClaudeHooks {
  settings: Pick<Settings, 'isSet'>
  /** Whether a talk runs, also one that no page has just now. */
  isTalking: () => boolean
  /** Told when the settings of the talk name another Claude Code than before. */
  onChange: () => void
}

/**
 * The setup's side of Claude Code. When the user's settings do not name where that is, it finds it, and changes the settings of the talk by that, for the
 * first time in here; see `claude-home.ts`.
 * @param ctx - what the talk is given.
 * @param config - the settings of the talk; they are read anew each time.
 * @param hooks - the app.
 * @returns it.
 */
export function appClaude(ctx: Context, config: TalkConfig, { settings, isTalking, onChange }: ClaudeHooks): ClaudeSetup {
  const trial = terminalTrial(ctx, config)
  const home = new ClaudeHome({
    config,
    isNamed: settings.isSet('voice-agent', 'claudeOn') || config.claudeBin.trim() !== '',
    path: SETUP_PATH,
    isOnWindows,
    isInEditor: hasEditorExtension,
    look: () => lookAtWsl(homedir()),
    find: (distro, known, signal) => (
      findClaudeInWsl({ subprocess: ctx.subprocess, wslExe: config.wslExe, distro, hostCwd: homedir(), graceMs: config.stopGraceMs, known }, signal)
    ),
    busy: () => {
      if (isTalking()) return 'Voice is on, and stays with the Claude Code that it has begun with. Stop voice first, then choose again.'
      return trial.state().terminal === 'trying' ? 'The terminal of Claude Code is being checked. Choose again once that is over.' : undefined
    },
    onChange,
    info: (message) => { ctx.logger.info(`setup: ${message}`) },
  })
  return new ClaudeSetup({
    trial,
    home,
    signedIn: signal => signedIn(ctx, config, signal),
    key: { isUsed: () => config.useOwnKey, names: signal => ownKeyNames(ctx, config, signal) },
    // Whether it is in that Linux is seen only when it is started.
    find: () => {
      if (config.claudeOn === 'wsl') checkLinux(config.distro)
      else findClaude(config.claudeBin)
    },
    visible: () => visibleClaude(config),
    open: (program) => { openWindow(program, (message) => { ctx.logger.warn(message) }) },
  })
}

/** What the app does when something has come or gone. */
export interface SetupHooks extends Pick<SetupOptions, 'letGo' | 'onAsked'> {
  info: (message: string) => void
  /** Called when something has come, and when something was removed. */
  onChange?: () => void
}

/**
 * The setup of this app. What fetches is in it and nowhere else.
 * @param places - where the parts lie.
 * @param claude - its side of Claude Code.
 * @param hooks - who hears of what.
 * @returns it.
 */
export function appSetup(places: PartPlaces, claude: SetupOptions['claude'], { info, onChange = () => {}, letGo, onAsked }: SetupHooks): Setup {
  const models = [...talkModels(places.talk), ...whisperModels({ ...places.whisper, downloadsDir: DOWNLOADS_DIR })]
  const lock = new SetupLock(LOCK_PATH)
  const record = new FetchedRecord(DATA_DIR)
  const line = new FetchLine()
  const fetcher = new ModelFetcher({ models, downloadsDir: DOWNLOADS_DIR, record, info, lock, line, onThere: onChange })
  const linux = new OwnLinux(LINUX_DIR)
  const downloads = (): Downloads => new Downloads({ downloadsDir: DOWNLOADS_DIR, filesDir: join(APP_DIR, 'files'), record, info, lock, line })
  const face = new FaceSetup({
    list: readFaceFiles(APP_DIR), app: APP_DIR, data: DATA_DIR, facesDir: places.facesDir, downloadsDir: DOWNLOADS_DIR, downloads: downloads(),
    notePath: FACE_NOTE_PATH, menuDir: MENU_DIR, linux, lock, info, otherFace: places.otherFace,
  })
  const samples = new SampleSetup({
    samples: readSamples(APP_DIR, info), releaseUrl: name => releaseUrl(APP_DIR, name), downloads: downloads(), lock, face, info,
    free: () => freeBytes(places.facesDir).catch(() => undefined),
    onTaken: (id) => { setup.taken(id) },
    onFailed: (id, isHd) => { setup.failed(id, isHd) },
  })
  const setup = new Setup({
    app: { version: appVersion(), folder: APP_DIR, dataFolder: DATA_DIR },
    path: SETUP_PATH,
    models,
    fetcher,
    face,
    samples,
    lock,
    record,
    look: () => lookAtPc(undefined, () => linux.look()),
    whisper: places.whisper,
    otherWhisper: places.otherWhisper,
    letGo,
    onAsked,
    onRemoved: onChange,
    claude,
  })
  return setup
}

/**
 * The avatars for the command line, where no talking face has them.
 * @param ctx - runs programs, and hears what goes wrong.
 * @param config - the settings of the talking face.
 * @param gate - whether anything may be started in the Linux of the app.
 * @returns them.
 */
export function avatarHome(ctx: Context, config: FaceConfig, gate: EngineGate): SampleHome {
  const { facesDir, stopGraceMs, prepareMs } = config
  const log = (message: string): void => { ctx.logger.warn(message) }
  const store = new FaceStore(facesDir, log)
  const memory = new FaceMemory({ folder: id => store.path(id), shared: facesDir, renamed: () => store.renamed(), now: Date.now, log })
  const target = faceTarget(config)
  const tools = { store, subprocess: ctx.subprocess, target, hostCwd: homedir(), graceMs: stopGraceMs, longestMs: prepareMs }
  return {
    why: () => isOwnLinux(target.distro) ? gate.why() : '',
    there: () => store.samples(),
    take: (sample, film, how) => takeIn({ ...tools, memory }, sample, film, how),
    sharpen: (sample, film, how) => sharpenIn(tools, sample, film, how),
  }
}
