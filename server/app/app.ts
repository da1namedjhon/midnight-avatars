/**
 * Puts the app together: the settings, the web server, the programs it may start, and the parts, each with what it needs
 * (`host/platform.ts`). `main.ts` runs it.
 *
 * What the app itself answers, besides the page and the routes of the parts:
 *
 * - `GET /app/status` → `{ app, version, ready, listening, whisper, whisperOn? }`: how the app and its Whisper stand. `listening` is as in the
 *   settings; `whisperOn` says whether Whisper computes on the `card` or the `processor`, now or when it is started, and is left out for one that
 *   is not the app's own. The page asks this first of all, to find out whether it is let in (`page/shut-out.ts`), and as long as it listens or
 *   shows who does (`page/who-listens.ts`). How a second start knows that the app runs already is in `running.ts`.
 * - `GET /app/settings` → `{ workFolder, workFolderProblem?, listening, workerMode, approveByVoice, useOwnKey, trustedFolder }`; `workFolderProblem`
 *   says why Claude Code cannot work in the folder, also when there is none. `trustedFolder` is the folder the user has said they trust, empty for none.
 * - `POST /app/settings` with any of them but the second → the same, once it is saved, or `400 { error }` with a sentence for the user. It
 *   counts from then on: the folder, `workerMode` and `useOwnKey` for the next talk, whether they trust it, `approveByVoice` and `listening` at once. Whisper
 *   runs only while it is the one that listens, so that its memory is free otherwise.
 *
 * What answers `/app/folder` is in `folder-dialog.ts`, and what answers `/setup/…` in `setup/routes.ts`. Like all routes they answer `403` to anything that does not come straight from this PC, and
 * before that the web server has asked for the key of the page (`page-key.ts`).
 *
 * The app starts and shows its page also when nothing has been set up yet: no model, no Whisper, no Claude Code. Nothing is fetched by itself.
 * @module app/app
 */

import { linuxPath } from '../avatar/process.ts'
import * as voiceFace from '../avatar/voice-face.ts'
import * as audioDuck from '../host/audio-duck.ts'
import { isLocalRequest } from '../host/local-request.ts'
import { APP_NAME, PAGE_DIR, SETTINGS_PATH } from '../host/places.ts'
import type { Context, Logger, WebRoute } from '../host/platform.ts'
import * as terminal from '../host/terminal.ts'
import { nameLinux } from '../setup/pc.ts'
import { setupRoutes } from '../setup/routes.ts'
import { appClaude, appSetup, appVersion, placesFrom } from '../setup/wiring.ts'
import { clearLeft } from '../talk/temp-folders.ts'
import * as voiceAgent from '../talk/voice-agent.ts'
import * as voice from '../voice/voice.ts'
import { buildAudioDuck } from './duck-build.ts'
import { folderDialog } from './folder-dialog.ts'
import { readObject, sendJson } from './json.ts'
import { preparePage } from './page-build.ts'
import { PageKey } from './page-key.ts'
import { PART_SETTINGS } from './part-settings.ts'
import { Programs } from './programs.ts'
import { addressOf, forgetRunning, noteRunning, openAddressOf, runningApp, runningAt } from './running.ts'
import type { Running } from './running.ts'
import { folderProblem, insideLinux, Settings, SettingsError } from './settings.ts'
import { treeEndingTerminals } from './terminals.ts'
import { LocalWebServer } from './web-server.ts'
import * as whisper from './whisper.ts'

/** How many ports are tried from the wanted one on. */
const PORTS = 20

/** The app is running, or was found running. */
export interface RunningApp {
  /** The address of the page, for people. By itself it lets no browser in. */
  url: string
  /** Make an address that lets one browser in, once. It is for the browser, and not for a log. */
  openAddress(): string
  /** False when it ran already, and nothing was started. */
  isNew: boolean
  /** End it. @returns when everything has ended. */
  stop(): Promise<void>
  /** End what can be ended in the last moment of the process, without waiting. */
  stopNow(): void
}

/** How to start it. */
export interface AppOptions {
  /** The port to begin with; that of the settings when left out. */
  port?: number | undefined
  /** Hears what the user should know: that it takes a moment, or that the port is another one. */
  say: (message: string) => void
  logger: Logger
}

/** The user's folder as the place where Claude Code runs names it: as it is on Windows, and as a Linux path in WSL. */
const folderFor = (claudeOn: voiceAgent.Config['claudeOn'], folder: string): string =>
  claudeOn === 'windows' ? folder : insideLinux(folder)?.path ?? linuxPath(folder)

/**
 * Start the app, or find it running.
 * @param options - port, and who hears of it.
 * @returns the running app.
 * @throws {SettingsError} or {PageError} with a sentence for the user when it cannot start.
 */
export async function startApp({ port: wantedPort, say, logger }: AppOptions): Promise<RunningApp> {
  const settings = new Settings(SETTINGS_PATH, PART_SETTINGS, message => { logger.warn(message) })
  const reached = (running: Running): Pick<RunningApp, 'url' | 'openAddress'> => ({ url: addressOf(running.port), openAddress: () => openAddressOf(running) })
  const found = (running: Running): RunningApp => ({ ...reached(running), isNew: false, stop: () => Promise.resolve(), stopNow: () => {} })
  const running = await runningApp()
  if (running !== undefined) return found(running)

  const programs = new Programs(message => { logger.warn(message) })
  const key = new PageKey()
  const server = new LocalWebServer(message => { logger.warn(message) }, key)
  /** What has to be undone at the end, in the order it was done. */
  const undone: { undo: () => void | Promise<void>; label: string }[] = []
  let isReady = false

  const undoFrom = async (first: number): Promise<void> => {
    for (const { undo, label } of undone.splice(first).reverse()) {
      try {
        await undo()
      } catch (error) {
        logger.warn(`${label} did not end cleanly: ${String(error)}`)
      }
    }
  }

  const context: Context = {
    logger,
    webServer: server,
    subprocess: programs,
    effect: (start, label = 'something') => { undone.push({ undo: start(), label }) },
  }

  /** Start one part. One that cannot start is told, and the others go on without it. */
  const startPart = async (name: string, start: () => void): Promise<void> => {
    const before = undone.length
    try {
      start()
    } catch (error) {
      logger.warn(`${name} could not be started: ${error instanceof Error ? error.stack ?? error.message : String(error)}`)
      await undoFrom(before)
    }
  }

  const voiceSettings = settings.part(voice.name) as unknown as voice.Config
  const talkSettings = settings.part(voiceAgent.name) as unknown as voiceAgent.Config
  /** Give the talk what the user has chosen. It reads its settings anew for every talk, and `approveByVoice` for every request. */
  const applyChoices = (): void => {
    const { workFolder, workerMode, approveByVoice, useOwnKey } = settings.choices
    if (workFolder !== '' || !settings.isSet(voiceAgent.name, 'workerCwd')) {
      talkSettings.workerCwd = folderProblem(workFolder, talkSettings) === undefined ? folderFor(talkSettings.claudeOn, workFolder) : ''
    }
    talkSettings.trustedCwd = settings.isTrusted ? talkSettings.workerCwd : ''
    if (settings.isChosen('workerMode') || !settings.isSet(voiceAgent.name, 'workerMode')) talkSettings.workerMode = workerMode
    if (settings.isChosen('approveByVoice') || !settings.isSet(voiceAgent.name, 'approveByVoice')) talkSettings.approveByVoice = approveByVoice
    if (settings.isChosen('useOwnKey') || !settings.isSet(voiceAgent.name, 'useOwnKey')) talkSettings.useOwnKey = useOwnKey
  }
  // Before anything else reads them: the folder of the work is judged by it as well.
  await nameLinux(talkSettings)
  /** Whether a talk runs, once there can be one. */
  let isTalking = (): boolean => false
  // It says where Claude Code is, as far as that is known without looking in WSL.
  const claude = appClaude(context, talkSettings, { settings, isTalking: () => isTalking(), onChange: applyChoices })
  applyChoices()
  const places = placesFrom(settings)
  voiceSettings.vadModelPath = places.talk.vadModelPath

  // A Whisper that the settings name is somebody else's to start and to end.
  const isOwnWhisper = !settings.isSet(voice.name, 'whisperUrl')
  if (isOwnWhisper) voiceSettings.whisperUrl = ''
  const listener = new whisper.Whisper(settings.part('whisper') as unknown as whisper.Config, programs, logger, (url) => {
    if (isOwnWhisper) voiceSettings.whisperUrl = url
  })
  /** Whisper has been asked for. Once it is there it listens, unless the user has chosen something else since. */
  let isWhisperAwaited = false
  const listen = (): void => {
    if (!isOwnWhisper) return
    if (isWhisperAwaited && listener.state !== 'missing') {
      isWhisperAwaited = false
      try {
        settings.change({ listening: 'whisper' })
      } catch (error) {
        logger.warn(`Whisper is there, but that it is to listen could not be kept: ${String(error)}`)
      }
    }
    if (settings.choices.listening === 'whisper') void listener.start()
    else if (listener.state !== 'off' && listener.state !== 'missing') void listener.stop()
  }

  const setup = appSetup(places, claude, {
    info: (message) => { logger.info(`setup: ${message}`) },
    // What has come is used from then on. Whatever else needs a model looks for it each time.
    onChange: listen,
    onAsked: (ids) => { isWhisperAwaited ||= listener.state === 'missing' && ids.some(id => id === 'listening' || id === 'listening-large') },
    letGo: program => listener.letGo(program),
  })
  setup.begin()

  /** A route of the app itself. */
  const route = (path: string, handler: WebRoute['handler']): void => {
    server.register({
      kind: 'exact',
      path,
      handler: (req, res) => isLocalRequest(req) ? handler(req, res) : sendJson(res, 403, { error: 'only pages of this app on this PC can use this' }),
    })
  }
  const version = appVersion()
  setupRoutes(setup, claude, route)
  route('/app/status', (_req, res) => {
    const whisperNow = isOwnWhisper ? { whisper: listener.state, whisperOn: listener.isOnCard ? 'card' : 'processor' } : { whisper: 'running' }
    sendJson(res, 200, { app: APP_NAME, version, ready: isReady, listening: settings.choices.listening, ...whisperNow })
  })
  route('/app/settings', async (req, res) => {
    if (req.method === 'POST') {
      const change = await readObject(req)
      if (change === null) {
        sendJson(res, 400, { error: 'The settings have to come as a JSON object.' })
        return
      }
      try {
        settings.change(change, talkSettings)
        if (change.listening !== undefined) isWhisperAwaited = false
      } catch (error) {
        if (!(error instanceof SettingsError)) throw error
        sendJson(res, 400, { error: error.message })
        return
      }
      applyChoices()
      listen()
    } else if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'use GET or POST /app/settings' })
      return
    }
    const problem = talkSettings.workerCwd !== '' && settings.choices.workFolder === '' ? undefined : folderProblem(settings.choices.workFolder, talkSettings)
    sendJson(res, 200, { ...settings.choices, ...problem === undefined ? {} : { workFolderProblem: problem } })
  })

  route('/app/folder', folderDialog(programs))

  const first = wantedPort ?? settings.port
  for (let port = first; ; port += 1) {
    try {
      await server.listen(port)
      break
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException
      // EACCES: Windows keeps some ranges of ports for itself.
      if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error
      const other = code === 'EADDRINUSE' ? await runningAt(port) : undefined
      if (other !== undefined) return found(other)
      if (port + 1 >= first + PORTS || port >= 65_535) throw new SettingsError(`No port from ${first} to ${port} is free. Set another "port" in ${SETTINGS_PATH}.`)
      say(`Port ${port} is used by another program, so Midnight Avatars takes the next free one.`)
    }
  }

  let ending: Promise<void> | undefined
  const stop = (): Promise<void> => ending ??= (async () => {
    void listener.stop()
    claude.close()
    const stopped = setup.stop(true)
    await undoFrom(0)
    await programs.close()
    await stopped
    await server.close()
    forgetRunning()
  })()
  const stopNow = (): void => { programs.closeNow() }

  const here: Running = { port: server.port, key }
  try {
    // At once, before the server answers anybody: that is what `runningAt` goes by.
    noteRunning(here)
    clearLeft()
    const duckSettings = settings.part(audioDuck.name) as unknown as audioDuck.Config
    await Promise.all([
      preparePage(say, message => { logger.warn(message) }),
      buildAudioDuck(duckSettings.exe, message => { logger.warn(message) }),
    ])
    // The terminals before the talk, which has its Claude Code in one, and the other way round at the end.
    await startPart(terminal.name, () => { terminal.apply(context, new terminal.Config({}), treeEndingTerminals(programs)) })
    await startPart(voice.name, () => { voice.apply(context, voiceSettings) })
    await startPart(voiceFace.name, () => { voiceFace.apply(context, settings.part(voiceFace.name) as unknown as voiceFace.Config, undefined, setup.gate, setup.bringer) })
    await startPart(voiceAgent.name, () => { isTalking = voiceAgent.apply(context, talkSettings, () => { settings.change({ trustedFolder: '' }) }, () => claude.inTheWay()) })
    await startPart(audioDuck.name, () => { audioDuck.apply(context, duckSettings) })
  } catch (error) {
    await stop()
    throw error
  }
  listen()
  server.servePage(PAGE_DIR)
  isReady = true
  claude.begin()
  // Those that were still to come when the app was closed.
  void setup.resume().catch((error: unknown) => { logger.info(`setup: what was begun before is not gone on with: ${String(error)}`) })
  return { ...reached(here), isNew: true, stop, stopNow }
}
