/**
 * What the voice settings know of the models. Two groups show it: Models has the working one, and all of them where there is no
 * avatar (`VoiceConfig.tsx`), and each avatar in the talk has its talking model with its picture, in the group Avatar (`VoiceFacePlaces.tsx`). It is held here
 * once, so that a change made in one of them shows in the other.
 *
 * Everything shown is what the host has confirmed. The requests go out one at a time, in the order of the presses, so that the
 * last answer is the newest state.
 */

import { useRef, useState } from 'react'
import { FACE_PLACES } from './voice-face-host.ts'
import type { FacePlace } from './voice-face-host.ts'
import { chooseVoiceModels, effortName } from './voice-live-host.ts'
import type { VoiceModels } from './voice-live-host.ts'
import { voiceFetch } from './voice-status.ts'

/** The host's names of Claude's models in words. */
const MODEL_NAMES: Readonly<Record<string, string>> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }

/** The words for a model that nobody has chosen. */
export const CLAUDES_CHOICE = 'Claude Code’s choice'

/** What is said when a request fails for no reason that is known. */
const inWords = (error: unknown): string => error instanceof Error ? error.message : 'The app’s server did not answer'

/**
 * A value of one of the model settings in words.
 * @param value - the value.
 * @param unset - the words for an empty one.
 * @returns the words.
 */
export function claudeName(value: string, unset: string): string {
  return value === '' ? unset : MODEL_NAMES[value] ?? effortName(value)
}

/** The model settings: which models there are and are chosen, and how hard they think. */
export interface ClaudeDesk {
  /** null before the first answer. */
  readonly models: VoiceModels | null
  /** Why the last {@link ask} failed; ''. */
  readonly problem: string
  /** Send a request, after whatever is on its way. */
  readonly ask: (request: () => Promise<VoiceModels>) => void
  /** The same for a caller that says itself what went wrong; it throws what the request threw. */
  readonly send: (request: () => Promise<VoiceModels>) => Promise<void>
}

/**
 * Hold the model settings for as long as the voice settings are open. Asking for them is the caller's.
 * @returns the settings.
 */
export function useClaudeDesk(): ClaudeDesk {
  const [models, setModels] = useState<VoiceModels | null>(null)
  const [problem, setProblem] = useState('')
  const line = useRef<Promise<unknown>>(Promise.resolve())

  const send: ClaudeDesk['send'] = (request) => {
    const answer = line.current.then(request).then(setModels)
    // Whoever sent it is told; the next one does not depend on it.
    line.current = answer.catch(() => undefined)
    return answer
  }
  return {
    models,
    problem,
    ask: (request) => { send(request).then(() => { setProblem('') }, (error: unknown) => { setProblem(inWords(error)) }) },
    send,
  }
}

/** The talking model of one avatar. */
export interface TalkingModel {
  /** The model's name for the host; '' for Claude Code's own choice. */
  readonly model: string
  /** How hard it thinks; '' for the model's own way. */
  readonly effort: string
  /** What there is to choose from. */
  readonly models: readonly { readonly id: string; readonly name: string }[]
  readonly efforts: readonly string[]
}

/** What can be chosen for an avatar. */
export type ChatChoice = Partial<Pick<TalkingModel, 'model' | 'effort'>>

/**
 * The talking models of the places in the talk. A model belongs to its place: avatars that change places leave it there, so
 * that nothing but a choice made by hand changes it.
 */
export interface PlaceModels {
  /** What each place has and can have. A server that knows of two has no third. */
  readonly of: Readonly<Partial<Record<FacePlace, TalkingModel>>>
  /**
   * Choose for one place. The others stay as they are.
   * @param place - the place.
   * @param choice - its model or its effort.
   * @throws in words for the user, when it was refused; nothing has changed then.
   */
  readonly choose: (place: FacePlace, choice: ChatChoice) => Promise<void>
}

/** The names that the settings have for each place. */
const OF_PLACE = {
  1: { model: 'frontModel', effort: 'frontEffort' },
  2: { model: 'secondModel', effort: 'secondEffort' },
  3: { model: 'thirdModel', effort: 'thirdEffort' },
} as const

/**
 * The talking models by place.
 * @param claude - the model settings.
 * @returns null while they are not known, and with a server that has no second one.
 */
export function placeModels({ models, send }: ClaudeDesk): PlaceModels | null {
  if (models?.secondModel === undefined) return null
  return {
    of: Object.fromEntries(FACE_PLACES.flatMap((place) => {
      const [model, effort] = [models[OF_PLACE[place].model], models[OF_PLACE[place].effort]]
      if (model === undefined || effort === undefined) return []
      const part: TalkingModel = {
        model: model.value,
        effort: effort.value,
        models: model.options.map(id => ({ id, name: claudeName(id, CLAUDES_CHOICE) })),
        efforts: effort.options,
      }
      return [[place, part] as const]
    })),
    choose: (place, choice) => {
      const { model, effort } = OF_PLACE[place]
      return send(() => chooseVoiceModels(voiceFetch, {
        ...choice.model === undefined ? {} : { [model]: choice.model }, ...choice.effort === undefined ? {} : { [effort]: choice.effort },
      }))
    },
  }
}
