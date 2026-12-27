/**
 * Looks which Whisper is on this PC: a program and a model for it, from the setup or put there by the user.
 *
 * Both programs find their models in one folder. The large model is left to the one for a graphics card when that is there, because on a
 * processor it takes longer than anybody waits.
 * @module setup/whisper-there
 */

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { WHISPER_LARGE, WHISPER_SMALL } from '../voice/models.ts'

/** A program with the model it takes, as whole paths. */
export interface WhisperPair {
  program: string
  model: string
}

/** Where to look, and which model the user wants. */
export interface WhisperSearch {
  /** The program that computes on the processor. */
  program: string
  /** The one that computes on an NVIDIA card. */
  cudaProgram: string
  modelsDir: string
  /** A file name in that folder; empty when the user has not named one. */
  model: string
}

/**
 * Look what is there.
 * @param search - where.
 * @returns the pair for a card and the one for the processor; each is undefined when something of it is lacking.
 */
export function installedWhisper({ program, cudaProgram, modelsDir, model }: WhisperSearch): { large: WhisperPair | undefined; small: WhisperPair | undefined } {
  const names = existsSync(modelsDir) ? readdirSync(modelsDir).filter(name => name.endsWith('.bin')).sort() : []
  const pairOf = (path: string, name: string | undefined): WhisperPair | undefined => name === undefined ? undefined : { program: path, model: join(modelsDir, name) }
  const [onProcessor, onCard] = [existsSync(program), existsSync(cudaProgram)]
  if (model !== '') {
    const wanted = names.find(name => name === model)
    const isForCard = onCard && (model === WHISPER_LARGE || !onProcessor)
    return { large: isForCard ? pairOf(cudaProgram, wanted) : undefined, small: onProcessor && !isForCard ? pairOf(program, wanted) : undefined }
  }
  const has = (name: string): string | undefined => names.includes(name) ? name : undefined
  return {
    // Without the other program, the one for a card has to do with any model.
    large: onCard ? pairOf(cudaProgram, has(WHISPER_LARGE) ?? (onProcessor ? undefined : names[0])) : undefined,
    small: onProcessor ? pairOf(program, has(WHISPER_SMALL) ?? names.find(name => name !== WHISPER_LARGE) ?? (onCard ? undefined : names[0])) : undefined,
  }
}
