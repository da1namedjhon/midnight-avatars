/**
 * Where the setup keeps and puts things, besides what `host/places.ts` names. All of it is in the app's own folder.
 * @module setup/places
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { DATA_DIR, LINUX_NAME, TOOLS_DIR } from '../host/places.ts'

/** Whether the user has gone through the setup. */
export const SETUP_PATH = join(DATA_DIR, 'setup.json')

/** What is known of the app's own Linux, and how far the installation of the face in it is; see `face.ts`. */
export const FACE_NOTE_PATH = join(DATA_DIR, 'face.json')

/** Archives until they are unpacked, and parts of them. */
export const DOWNLOADS_DIR = join(DATA_DIR, 'downloads')

/** Who fetches or removes at the moment; see `lock.ts`. */
export const LOCK_PATH = join(DOWNLOADS_DIR, 'at-work.lock')

/** The program that listens on an NVIDIA card. The one for the processor is `WHISPER_PATH`. */
export const WHISPER_CUDA_PATH = join(TOOLS_DIR, 'whisper-cuda', 'whisper-server.exe')

/** The folder that WSL makes in the start menu for the app's own Linux, and leaves there empty when that is removed. */
export const MENU_DIR = join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', LINUX_NAME)
