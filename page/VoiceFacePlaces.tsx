/**
 * The places of a talk with one, two or three avatars, in the voice settings above the pictures to choose from: who has each, and
 * under it the model that talks for it and how hard that thinks. One place is marked; it is the one that the next press on a
 * picture fills. What such a press does is decided here as well ({@link pressOn}). With one avatar there is nothing to mark.
 *
 * The models are read and written elsewhere (`voice-models-desk.ts`). Where they are not known, only the avatars are shown.
 */

import { useState } from 'react'
import type { ReactElement } from 'react'
import { FACE_PLACES, facePicture } from './voice-face-host.ts'
import type { FacePlace } from './voice-face-host.ts'
import { namesInWords } from './voice-face-name.ts'
import type { ChatChoice, PlaceModels, TalkingModel } from './voice-models-desk.ts'
import { useLightMode } from './VoiceFace.tsx'
import type { ShownFace } from './VoiceFacePicker.tsx'
import { effortsOf, ModelRow, PickRow } from './VoiceModelRows.tsx'
import css from './VoiceFacePlaces.module.css'
import settings from './VoiceFaceSettings.module.css'

/** What a place is called, by its number. */
export const PLACE_NAMES: Readonly<Record<FacePlace, string>> = { 1: 'First', 2: 'Second', 3: 'Third' }

/** The id of the avatar in each place that is in use, the first place first; '' for a place that is empty. */
export type Places = readonly string[]

/** What a press on a picture comes to. */
export type Press =
  /** The avatar goes to the marked place, and the next one is marked. */
  | 'fill'
  /** It is in another place, so the two change places. */
  | 'swap'
  /** It is in another place, and in the marked one is nobody to change with. */
  | 'taken'
  /** It is there already. */
  | 'nothing'

/**
 * What a press on a picture does while more than one talk.
 * @param id - whose picture it is.
 * @param places - who has the places.
 * @param marked - the place that is marked.
 * @returns what it comes to.
 */
export function pressOn(id: string, places: Places, marked: FacePlace): Press {
  const there = places[marked - 1]
  if (there === id) return 'nothing'
  if (!places.includes(id)) return 'fill'
  return there === '' ? 'taken' : 'swap'
}

/**
 * The place that is filled after another.
 * @param place - the one.
 * @param count - how many are in use.
 * @returns the next; the first after the last.
 */
export function nextPlace(place: FacePlace, count: number): FacePlace {
  return FACE_PLACES.find(one => one > place && one <= count) ?? 1
}

/**
 * The model of one place and its effort.
 * @param props.place - the place; undefined where there is only one.
 * @param props.part - what is chosen for it, and what there is to choose from.
 * @param props.onChoose - chooses.
 * @returns the two rows.
 */
function PlaceMenus({ place, part, onChoose }: {
  place: FacePlace | undefined
  part: TalkingModel
  onChoose: (choice: ChatChoice) => void
}): ReactElement {
  const efforts = effortsOf(part)
  const where = place === undefined ? '' : `, ${PLACE_NAMES[place].toLowerCase()} place`
  return (
    <>
      <ModelRow name={`Talking model${where}`} row={css.menu} part={part} onChoose={(model) => { onChoose({ model }) }} />
      {efforts.length > 0 && (
        <PickRow
          label="Effort"
          name={`Talking effort${where}`}
          row={css.menu}
          value={part.effort}
          options={efforts}
          onChoose={(effort) => { onChoose({ effort }) }}
        />
      )}
    </>
  )
}

/**
 * The places, and under them what goes on with them.
 * @param props.faces - the avatars.
 * @param props.places - who has them, one to three.
 * @param props.voices - what each speaks with in this talk, of all but the first.
 * @param props.marked - the place that is marked.
 * @param props.news - what the last press came to, where that is more than can be seen; ''.
 * @param props.opened - whether they were opened by hand, and not found open.
 * @param props.models - the models; null where they are not known.
 * @param props.onMark - marks a place.
 * @returns the places.
 */
export function VoiceFacePlaces({ faces, places, voices, marked, news, opened, models, onMark }: {
  faces: readonly ShownFace[]
  places: Places
  voices: readonly string[]
  marked: FacePlace
  news: string
  opened: boolean
  models: PlaceModels | null
  onMark: (place: FacePlace) => void
}): ReactElement {
  const light = useLightMode()
  const isAlone = places.length === 1
  /** Why a model was not changed. */
  const [problem, setProblem] = useState('')
  const there = places.map(id => faces.find(one => one.face.id === id))
  const names = there.map(one => one?.name).filter(name => name !== undefined)
  /** Those that speak with another voice than their own, which the server has them do only for as long as one before them has that. */
  const alike = there.flatMap((one, at) => {
    const own = one?.face.voice
    if (one === undefined || at === 0 || voices[at - 1] === own) return []
    const before = there.slice(0, at)
    const like = before.find((other, place) => own === (place === 0 ? other?.face.voice : voices[place - 1])) ?? before[0]
    return like === undefined ? [] : [{ id: one.face.id, name: one.name, like: like.name }]
  })
  const choose = async (place: FacePlace, choice: ChatChoice): Promise<void> => {
    setProblem('')
    try {
      await models?.choose(place, choice)
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'The app’s server did not answer')
    }
  }
  return (
    <>
      <div className={css.places} data-one={isAlone || undefined} data-three={places.length > 2 || undefined} data-opened={opened || undefined}>
        {FACE_PLACES.slice(0, places.length).map((place) => {
          const one = there[place - 1]
          const part = models?.of[place]
          const picture = one === undefined ? undefined : facePicture(one.face, light)
          const inside = (
            <>
              <span className={css.picture}>{picture !== undefined ? <img src={picture} alt="" /> : one === undefined ? '+' : /^./u.exec(one.name)?.[0]}</span>
              <span className={css.who}>
                {!isAlone && <span className={`${settings.number ?? ''} ${css.number ?? ''}`}>{place}</span>}
                <span className={css.name}>{one?.name ?? 'Nobody yet'}</span>
              </span>
            </>
          )
          return (
            <div key={place} className={css.place} data-marked={place === marked || undefined} data-empty={one === undefined || undefined}>
              {isAlone
                ? <div className={css.mark}>{inside}</div>
                : (
                    <button
                      type="button"
                      className={css.mark}
                      aria-pressed={place === marked}
                      aria-label={`${PLACE_NAMES[place]} place: ${one?.name ?? 'empty'}`}
                      onClick={() => { onMark(place) }}
                    >
                      {inside}
                    </button>
                  )}
              {part !== undefined && <PlaceMenus place={isAlone ? undefined : place} part={part} onChoose={(choice) => { void choose(place, choice) }} />}
            </div>
          )
        })}
      </div>
      <div className="cc-voice-hint" role="status">
        {isAlone ? 'Press a picture below to change who talks.' : news !== '' ? news : marked > 1 && there[marked - 1] === undefined && names.length > 0
          ? `Press the ${PLACE_NAMES[marked].toLowerCase()} avatar below. Until then ${namesInWords(names)} ${names.length === 1 ? 'talks alone' : 'talk'}.`
          : `The next avatar you press comes ${PLACE_NAMES[marked].toLowerCase()}.`}
      </div>
      {alike.map(({ id, name, like }) => (
        <div key={id} className="cc-voice-hint">{like} and {name} have the same voice. {name} gets another one in this talk.</div>
      ))}
      {problem !== '' && <div className="cc-voice-notice" role="alert">{problem}</div>}
    </>
  )
}
