/**
 * Step 2: how much the PC is to do (`ProfileChoice.tsx`), the parts that are fetched (`PartRow.tsx`), and the avatars that come with the app
 * (`AvatarList.tsx`). One button fetches all that are ticked, and goes on with what was broken off.
 *
 * At first all is ticked that makes it whole: the talk, Whisper, and the face with its first avatar, as far as this PC can have them. The size of all
 * of it stands at the button, and nothing is fetched before that is pressed. Once something was begun, only what has come in part, or is on its way, is
 * ticked again when it stops. What they remove is not.
 *
 * Whisper is there with a large model and a small one, of which one is enough: see `WhisperChoice.tsx`.
 *
 * The face takes long. So while something is on its way another part can still be ticked and installed, and the server fetches one
 * after the other.
 */

import { useId, useState } from 'react'
import type { ReactElement } from 'react'
import { setupHost } from '../setup-host.ts'
import type { Avatar, Part, PartId, SetupState } from '../setup-host.ts'
import { AvatarList, canBeChosen } from './AvatarList.tsx'
import { isHalfHere, isOpenTo, PartRow } from './PartRow.tsx'
import { ProfileChoice } from './ProfileChoice.tsx'
import type { SetupProfile } from './setup-profile.ts'
import { Refusal, SetupStep } from './SetupStep.tsx'
import { isAnyComing, isComing } from './setup-desk.ts'
import type { SetupDesk } from './setup-desk.ts'
import { sizeText } from './setup-words.ts'
import type { Standing } from './setup-words.ts'
import { bestWhisper, MODELS, WhisperChoice } from './WhisperChoice.tsx'
import type { Model, WhisperId } from './WhisperChoice.tsx'
import css from './Setup.module.css'

/** What can be ticked. */
type Thing = Part | Avatar

/** The sum of a size over some of them. */
const sumOf = (things: readonly Thing[], size: (thing: Thing) => number): number => things.reduce((sum, thing) => sum + size(thing), 0)

/** Several names in one sentence. */
const inARow = (names: readonly string[]): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`

/** Whether the user has asked for this avatar before, and it has not come yet. */
const wasAskedFor = (one: Thing): boolean => 'isChosen' in one && one.isChosen === true

/** What the button does with these. The face goes on with the step it was at. */
function verbFor(parts: readonly Part[], avatars: readonly Avatar[]): string {
  const ticked = [...parts, ...avatars]
  if (parts.some(part => part.id === 'face') && ticked.every(one => isHalfHere(one) || wasAskedFor(one))) return 'Go on'
  if (ticked.some(({ state }) => state === 'failed')) return 'Try again'
  return parts.length > 0 ? 'Install' : avatars.length === 1 ? `Add ${avatars[0]?.name ?? ''}` : `Add ${avatars.length} avatars`
}

/** Why no avatar can be chosen, as sentences; '' when they can, and undefined when this PC cannot have any. */
function lackOf({ parts, avatars }: SetupState, isFaceTicked: boolean): string | undefined {
  const face = parts.find(({ id }) => id === 'face')
  if (avatars.why === '' || face === undefined || isComing(face) || isFaceTicked) return ''
  if (face.state === 'impossible') return undefined
  if (face.state === 'there') return avatars.why
  return `They are drawn by the face, which is not installed. ${isOpenTo(face) ? 'Tick it above as well.' : 'It says above what is in its way.'}`
}

/** What has come in part, or is on its way. */
const begunOf = <T extends Thing>(things: readonly T[]): ReadonlySet<T['id']> => new Set(things.filter(one => isHalfHere(one) || isComing(one)).map(({ id }) => id))

const isWhisper = (id: PartId): id is WhisperId => id === 'listening' || id === 'listening-large'

/** What is ticked when the page opens. */
function pickedAtFirst(parts: readonly Part[]): ReadonlySet<PartId> {
  const begun = begunOf(parts)
  if (begun.size > 0 || parts.some(({ state }) => state === 'there')) return begun
  const best = bestWhisper(parts)
  return new Set(parts.map(({ id }) => id).filter(id => !isWhisper(id) || id === best))
}

/** The same choice with one more, or one less. */
function changed<T>(before: ReadonlySet<T>, id: T, isOn: boolean): ReadonlySet<T> {
  const next = new Set(before)
  if (isOn) next.add(id)
  else next.delete(id)
  return next
}

/**
 * The step.
 * @param props.desk - the setup.
 * @param props.profile - how much the PC is to do; undefined where that is no question.
 * @param props.standing - how the step stands.
 * @param props.isNext - whether this is what the user does next, so that its button stands out.
 * @param props.isForAvatars - whether the page was opened for the avatars.
 * @returns it.
 */
export function PartsStep({ desk, profile, standing, isNext, isForAvatars }: {
  desk: SetupDesk
  profile: SetupProfile | undefined
  standing: Standing
  isNext: boolean
  isForAvatars: boolean
}): ReactElement {
  const { state, pressing, press } = desk
  const { parts, avatars, freeBytes } = state
  const [picked, setPicked] = useState<ReadonlySet<PartId>>(() => pickedAtFirst(parts))
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set([...begunOf(avatars.list), ...avatars.list.filter(wasAskedFor).map(({ id }) => id)]))
  const tick = (id: PartId, isOn: boolean): void => {
    // One Whisper is enough, so a tick at one takes away the other.
    setPicked(before => new Set([...changed(before, id, isOn)].filter(one => !isOn || !isWhisper(id) || !isWhisper(one) || one === id)))
  }
  const isTicked = (part: Part): boolean => isOpenTo(part) && (part.isNeeded || picked.has(part.id))
  const ticked = parts.filter(isTicked)
  const isFaceTicked = ticked.some(({ id }) => id === 'face')
  const lack = lackOf(state, isFaceTicked)
  const withFace = isFaceTicked ? avatars.withFace : undefined
  const isChosen = (avatar: Avatar): boolean => lack === '' && canBeChosen(avatar) && (avatar.id === withFace || chosen.has(avatar.id))
  const wanted = avatars.list.filter(isChosen)
  const isBusy = isAnyComing(state)
  const all: readonly Thing[] = [...ticked, ...wanted]
  const toFetch = sumOf(all, one => 'isHere' in one && one.isHere === true ? 0 : one.bytes - one.got)
  const toKeep = sumOf(all, one => one.diskBytes)
  const isTooMuch = toKeep - sumOf(all, one => one.got) > freeBytes
  const canTalk = standing === 'done'
  const name = useId()
  const whispers = parts.filter(({ id }) => isWhisper(id))
  const best = bestWhisper(parts)
  /** Whether it is still a choice between them, and not one that is there with the other to add. */
  const isEither = whispers.every(one => isOpenTo(one) || one.state === 'impossible') && whispers.some(isOpenTo)
  const rowOf = (part: Part, model?: Model): ReactElement => (
    <PartRow
      key={part.id}
      part={part}
      card={model && { ...model, isBest: part.id === best, ...isEither ? { group: name } : {} }}
      isTicked={isTicked(part)}
      isPressed={pressing === 'prepareWindows'}
      onTick={(isOn) => { tick(part.id, isOn) }}
      onPrepare={() => { void press('prepareWindows', setupHost.prepareWindows) }}
      onRemove={() => {
        tick(part.id, false)
        return press('remove', () => setupHost.remove(part.id))
      }}
    />
  )
  return (
    <SetupStep number={2} title="Parts" standing={standing}>
      <ul className={css.parts}>
        {profile !== undefined && <ProfileChoice profile={profile} />}
        {parts.map((part) => {
          if (whispers.length < 2 || !isWhisper(part.id)) return rowOf(part)
          if (part !== whispers[0]) return null
          return (
            <WhisperChoice
              key="whisper"
              name={name}
              best={best}
              isNone={!whispers.some(isTicked)}
              onNone={isEither ? () => { setPicked(before => new Set([...before].filter(id => !isWhisper(id)))) } : undefined}
            >
              {(['listening-large', 'listening'] as const).map((id) => {
                const one = whispers.find(whisper => whisper.id === id)
                return one && rowOf(one, MODELS[id])
              })}
            </WhisperChoice>
          )
        })}
      </ul>
      {lack !== undefined && avatars.list.length > 0 && (
        <AvatarList
          avatars={avatars}
          lack={lack}
          withFace={withFace}
          isTicked={isChosen}
          isGoal={isForAvatars}
          onTick={(id, isOn) => { setChosen(before => changed(before, id, isOn)) }}
          onRetry={(id) => { void press('install', () => setupHost.install([], [id])) }}
        />
      )}
      {isBusy && (
        <div className={css.actions}>
          <button type="button" className={css.button} data-busy={pressing === 'stop'} onClick={() => { void press('stop', setupHost.stop) }}>Stop</button>
          <p>
            You can {canTalk && 'talk meanwhile, and '}close this page; it goes on for as long as the app runs. What has come stays when you stop.
          </p>
        </div>
      )}
      {all.length > 0 && (
        <div className={css.actions}>
          <button
            type="button"
            className={isNext ? css.main : css.button}
            disabled={isTooMuch}
            data-busy={pressing === 'install'}
            onClick={() => {
              if (isFaceTicked) profile?.settle()
              void press('install', () => setupHost.install(ticked.map(({ id }) => id), wanted.map(({ id }) => id)))
            }}
          >
            {verbFor(ticked, wanted)}{toFetch > 0 && `, ${sizeText(toFetch)}`}
          </button>
          <p>
            {isTooMuch
              ? `There is too little space: this takes ${sizeText(toKeep)} on the drive, and ${sizeText(freeBytes)} are free.`
              : `${ticked.length === 0 ? '' : `By pressing it you agree to the licences shown with ${inARow(ticked.map(({ title }) => title))}. `}It takes ${sizeText(toKeep)} on the drive, where ${sizeText(freeBytes)} are free.`}
          </p>
        </div>
      )}
      {!isBusy && all.length === 0 && parts.some(isOpenTo) && <p className={css.quiet}>To add another part, tick it.</p>}
      <Refusal desk={desk} of={['install', 'stop', 'remove', 'prepareWindows']} />
    </SetupStep>
  )
}
