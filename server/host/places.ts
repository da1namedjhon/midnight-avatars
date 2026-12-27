/**
 * Where things lie on the user's PC: the app's own folder with everything it keeps, and what is found from it.
 *
 * Every folder and file the app reads or writes by itself is named here, so that moving or renaming the app is a change in
 * one place. Each of them can be set to something else in the settings of the part that uses it; these are what holds when
 * nothing is set.
 *
 * Nothing here creates a folder or looks whether one is there. Whoever writes makes its folder first, and whoever reads says
 * in plain words what is missing.
 * @module host/places
 */

import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The app's name in paths. The folders below are made from it, and the environment names the app keeps to itself. */
export const APP_NAME = 'midnight-avatars'

/** Everything the app keeps for this user. */
export const DATA_DIR = join(homedir(), `.${APP_NAME}`)

/** What the user has chosen, and any setting of a part that is to be different from its default. */
export const SETTINGS_PATH = join(DATA_DIR, 'settings.json')

/** At which port the app runs, so that starting it once more opens it and does not start a second one. */
export const RUNNING_PATH = join(DATA_DIR, 'running.json')

/** What the talk keeps: models chosen, the last conversation, the trial of the visible terminal, records. */
export const TALK_DIR = join(DATA_DIR, 'talk')

/** The avatars: one folder each, with picture, prepared files, moods and memory. */
export const AVATARS_DIR = join(DATA_DIR, 'avatars')

/** Models that were downloaded, one folder per part. */
export const MODELS_DIR = join(DATA_DIR, 'models')

/** The voice: Kokoro's model and voice files. */
export const KOKORO_DIR = join(MODELS_DIR, 'kokoro')

/** The model that hears whether a sentence is finished. */
export const TURN_MODEL_PATH = join(MODELS_DIR, 'turn', 'smart-turn-v3.2-cpu.onnx')

/** The model that finds speech in the sound of the microphone. */
export const VAD_MODEL_PATH = join(MODELS_DIR, 'vad', 'silero_vad.onnx')

/** Models for listening on this PC, which whisper.cpp reads. */
export const WHISPER_MODELS_DIR = join(MODELS_DIR, 'whisper')

/** Names and words that Whisper should know, one to a line. */
export const WHISPER_WORDS_PATH = join(DATA_DIR, 'whisper-words.txt')

/** How long hearing and speaking took, per day. */
export const VOICE_STATS_PATH = join(DATA_DIR, 'voice-stats.json')

/** Programs that belong to the app and were built or downloaded for this PC. */
export const TOOLS_DIR = join(DATA_DIR, 'tools')

/** The helper that turns other programs down while the voice speaks. Built from `native/audio-duck.cs`. */
export const AUDIO_DUCK_PATH = join(TOOLS_DIR, 'audio-duck.exe')

/** Where the source of that helper lies, among the app's own files. */
export const AUDIO_DUCK_SOURCE = fileURLToPath(new URL('native/audio-duck.cs', import.meta.url))

/** The program that listens on this PC, whisper.cpp's server, with the libraries that came with it beside it. */
export const WHISPER_PATH = join(TOOLS_DIR, 'whisper', 'whisper-server.exe')

/** The app's own Linux inside Windows, in which the avatars are drawn: its name in WSL, and the folder with its disk. */
export const LINUX_NAME = 'MidnightAvatars'
export const LINUX_DIR = join(DATA_DIR, 'linux')

/** Whether a name is that of the app's own Linux. Windows does not tell large letters from small ones in it. */
export const isOwnLinux = (name: string): boolean => name.toLowerCase() === LINUX_NAME.toLowerCase()

/** The avatar engine inside WSL. `~` is the home folder of the Linux user: pass it to a shell with {@link shellPath}. */
export const ENGINE_DIR = `~/${APP_NAME}/avatar-engine`

/** The app's own program files: the folder that holds `server/`. */
export const APP_DIR = dirname(dirname(dirname(fileURLToPath(import.meta.url))))

/** The page as it is sent to the browser, made from `page/`. */
export const PAGE_DIR = join(APP_DIR, 'dist', 'page')

/**
 * A path inside WSL as one word of a bash command line. Quotes keep a shell from reading anything in a path, and also from
 * reading the `~` at its start; as the app cannot know the name of the Linux user, that one is written as `$HOME`.
 * @param path - a Linux path, absolute or starting with `~/`.
 * @returns the word, safe to put into a command.
 */
export function shellPath(path: string): string {
  const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`
  return path.startsWith('~/') ? `"$HOME"/${quoted(path.slice(2))}` : quoted(path)
}
