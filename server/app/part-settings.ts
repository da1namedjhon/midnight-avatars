/**
 * The settings of the parts, by their names in the settings file.
 * @module app/part-settings
 */

import * as voiceFace from '../avatar/voice-face.ts'
import * as audioDuck from '../host/audio-duck.ts'
import * as voiceAgent from '../talk/voice-agent.ts'
import * as voice from '../voice/voice.ts'
import type { PartSchema } from './settings.ts'
import * as whisper from './whisper.ts'

export const PART_SETTINGS: Readonly<Record<string, PartSchema>> = {
  [voice.name]: voice.Config as unknown as PartSchema,
  [voiceFace.name]: voiceFace.Config as unknown as PartSchema,
  [voiceAgent.name]: voiceAgent.Config as unknown as PartSchema,
  [audioDuck.name]: audioDuck.Config as unknown as PartSchema,
  whisper: whisper.Config as unknown as PartSchema,
}
