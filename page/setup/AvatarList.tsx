/**
 * The avatars that come with the app, under the parts of step 2: a picture of each with its name, a line about it and its size, chosen by a
 * press, several at once. The button under the parts fetches them together with whatever part is ticked.
 *
 * They are drawn by the face, so they can be chosen once that is there, on its way or ticked, and the first comes with it by itself. One that is
 * there is changed and deleted in the voice settings, like any other avatar. After it was deleted it can be chosen here again.
 *
 * All are there in their normal picture first, and their HD is unpacked after that. The list says how far that is, and offers another try where it
 * went wrong.
 */

import { useEffect, useId, useRef } from 'react'
import type { ReactElement } from 'react'
import { avatarPicture } from '../setup-host.ts'
import type { Avatar, AvatarHd, AvatarsState } from '../setup-host.ts'
import { Busy } from '../Busy.tsx'
import { isComing, isHdComing } from './setup-desk.ts'
import { Sign } from './SetupStep.tsx'
import { sizeText } from './setup-words.ts'
import css from './Setup.module.css'

/** Whether the user can have it fetched now. */
export const canBeChosen = ({ state }: Avatar): boolean => state === 'missing' || state === 'failed'

/** How the HD of one stands that is there, unless it is there as well. */
function HdState({ name, hd: { state, why = '', error, percent = 0 }, isOpen, onRetry }: { name: string; hd: AvatarHd; isOpen: boolean; onRetry: () => void }): ReactElement | null {
  switch (state) {
    case 'there': return null
    case 'waiting': return <span>{why || 'HD comes by itself, a little later'}</span>
    case 'fetching': return <span><Busy />Getting HD ready</span>
    case 'installing':
      return <><progress aria-label={`${name}, HD`} max={100} value={percent} /><span><Busy />Unpacking HD, {percent} %. You can talk meanwhile.</span></>
    default:
      return (
        <>
          {error === undefined ? <span>Not in HD yet.</span> : <span className={css.failed}>{error}</span>}
          <button type="button" className={css.button} aria-label={`Try HD again, ${name}`} disabled={!isOpen} onClick={onRetry}>Try again</button>
        </>
      )
  }
}

/** How one stands, under its line. */
function AvatarState({ avatar: { name, state, error = '', why = '', bytes, got, isHere, diskBytes, percent = 0 }, isWithFace }: { avatar: Avatar; isWithFace: boolean }): ReactElement {
  const sizes = isHere === true ? `Here already, only to be unpacked. ${sizeText(diskBytes)} on the drive.` : `${sizeText(bytes)} to download, ${sizeText(diskBytes)} on the drive.`
  switch (state) {
    case 'there': return <span className={css.there}><Sign of="done" />There</span>
    case 'waiting': return <span>Waiting</span>
    case 'fetching':
      return <><progress aria-label={name} max={Math.max(1, bytes)} value={got} /><span><Busy />{sizeText(got)} of {sizeText(bytes)}</span></>
    case 'installing':
      return <><progress aria-label={name} max={100} value={percent} /><span><Busy />Unpacking, {percent} %</span></>
    case 'later': return <span>{why}</span>
    case 'failed': return <><span className={css.failed}>{error}</span><span>{sizes}</span></>
    default:
      return <span>{isWithFace ? `Comes with the face. ${sizes}` : sizes}{isHere !== true && got > 0 && ` ${sizeText(got)} of it are here already.`}</span>
  }
}

/** One of them. */
function AvatarRow({ avatar, isOpen, isWithFace, isTicked, onTick, onRetry }: {
  avatar: Avatar
  isOpen: boolean
  isWithFace: boolean
  isTicked: boolean
  onTick: (isTicked: boolean) => void
  onRetry: () => void
}): ReactElement {
  const id = useId()
  const canBe = canBeChosen(avatar)
  const inside = (
    <>
      <img src={avatarPicture(avatar.id)} alt="" width={96} height={96} loading="lazy" />
      <span className={css.who}>
        <strong id={`${id}-name`}>{avatar.name}</strong>
        <span id={`${id}-line`}>{avatar.line}</span>
        <span id={`${id}-state`} className={css.how}>
          <AvatarState avatar={avatar} isWithFace={isWithFace} />
          {avatar.hd !== undefined && <HdState name={avatar.name} hd={avatar.hd} isOpen={isOpen} onRetry={onRetry} />}
        </span>
      </span>
    </>
  )
  return (
    <li data-state={avatar.state} data-on={isTicked || undefined}>
      {canBe
        ? (
            <label className={css.avatar}>
              <input
                type="checkbox"
                checked={isTicked}
                disabled={!isOpen || isWithFace}
                aria-labelledby={`${id}-name`}
                aria-describedby={`${id}-line ${id}-state`}
                onChange={(event) => { onTick(event.currentTarget.checked) }}
              />
              {inside}
            </label>
          )
        : <div className={css.avatar}>{inside}</div>}
    </li>
  )
}

/**
 * The section.
 * @param props.avatars - what the server says of them.
 * @param props.lack - why none can be chosen now; '' when they can.
 * @param props.withFace - the one that comes with the face, while that is ticked.
 * @param props.isTicked - whether one is among those to fetch.
 * @param props.isGoal - whether the page was opened for this section, which then gets the keyboard and is scrolled to.
 * @param props.onTick - changes whether one is ticked.
 * @param props.onRetry - has the HD of one unpacked once more.
 * @returns it.
 */
export function AvatarList({ avatars: { list }, lack, withFace, isTicked, isGoal, onTick, onRetry }: {
  avatars: AvatarsState
  lack: string
  withFace: string | undefined
  isTicked: (avatar: Avatar) => boolean
  isGoal: boolean
  onTick: (id: string, isTicked: boolean) => void
  onRetry: (id: string) => void
}): ReactElement {
  const id = useId()
  const heading = useRef<HTMLHeadingElement | null>(null)
  useEffect(() => {
    if (!isGoal) return
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'start' })
  }, [])
  const isAnyThere = list.some(({ state }) => state === 'there')
  return (
    <section className={css.avatars} aria-labelledby={id} data-off={lack !== '' && !list.some(isComing) ? true : undefined}>
      <h3 id={id} ref={heading} tabIndex={-1}>Avatars</h3>
      <p>
        Who talks to you, all of them in HD. Choose as many as you like, now or later. You can also add your own picture in the voice settings.
        {isAnyThere && ' There you also change or delete what is here.'}
      </p>
      {lack !== '' && <p className={css.quiet}>{lack}</p>}
      {list.some(({ state }) => state === 'installing')
        ? (
            <p className={css.wait}>
              Last step, about 1 to 5 minutes for each avatar: its films are being unpacked into pictures, so that it can answer at once later. This goes
              on by itself, and you can talk as soon as the first one is there. When you close the app meanwhile, it goes on at the next start.
            </p>
          )
        : list.some(isHdComing)
          ? (
              <p className={css.wait}>
                HD is being unpacked, a sharp picture for full screen. That takes about 1 to 5 minutes for each avatar and goes on by itself, one after the
                other. You can talk meanwhile. When you close the app, it goes on at the next start.
              </p>
            )
          : list.some(({ state }) => state === 'waiting') && (
            <p className={css.wait}>Nothing to do here: the avatars you chose are unpacked by themselves as soon as it is their turn, after the face.</p>
          )}
      <ul>
        {list.map(avatar => (
          <AvatarRow
            key={avatar.id}
            avatar={avatar}
            isOpen={lack === ''}
            isWithFace={avatar.id === withFace}
            isTicked={isTicked(avatar)}
            onTick={(isOn) => { onTick(avatar.id, isOn) }}
            onRetry={() => { onRetry(avatar.id) }}
          />
        ))}
      </ul>
    </section>
  )
}
