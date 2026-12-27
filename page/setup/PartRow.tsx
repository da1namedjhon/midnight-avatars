/**
 * One part in the list of step 2: what it adds and needs, how large it is, under which licences it stands, how far it is, and how it
 * goes away again.
 *
 * The face is one of them, and longer than the others. While it is installed it has its steps in a list, under one bar for all of them.
 * It may need Windows to set something up first, which Windows does and asks for itself. Before it is removed the page asks,
 * because more goes with it than a file, and says what stays.
 */

import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { Avatar, Part } from '../setup-host.ts'
import { Busy } from '../Busy.tsx'
import { isComing } from './setup-desk.ts'
import { Sign } from './SetupStep.tsx'
import { sizeText, stepOf } from './setup-words.ts'
import type { Model } from './WhisperChoice.tsx'
import css from './Setup.module.css'

/** For how long a press that has to be confirmed waits for the second one, in milliseconds. */
const CONFIRM_MS = 4_000

/** Whether the user can have it fetched now. */
export const isOpenTo = ({ state }: Part): boolean => state === 'missing' || state === 'failed'

/** Whether something of a part or an avatar has come, and not all. */
export const isHalfHere = ({ state, got }: Pick<Part | Avatar, 'state' | 'got'>): boolean => state === 'failed' || (state === 'missing' && got > 0)

const LINK = { target: '_blank', rel: 'noreferrer' } as const

/** The licences, those that are under the same one together. */
function Licences({ licences }: Pick<Part, 'licences'>): ReactElement {
  const kinds = [...new Set(licences.map(({ licence }) => licence))]
  return (
    <p className={css.quiet}>
      Licences: {kinds.map((kind, at) => {
        const those = licences.filter(({ licence }) => licence === kind)
        return (
          <span key={kind}>
            {at > 0 && ', '}
            {those.map(({ name, url }, nth) => (
              <Fragment key={name}>{nth > 0 && (nth === those.length - 1 ? ' and ' : ', ')}<a href={url} {...LINK}>{name}</a></Fragment>
            ))} ({kind})
          </span>
        )
      })}
    </p>
  )
}

/**
 * The button that takes a part off the drive again, with a second press.
 * @param props.part - the part.
 * @param props.onRemove - does it.
 * @returns the button.
 */
function RemoveButton({ part: { title, diskBytes }, onRemove }: { part: Part; onRemove: () => void }): ReactElement {
  const [isArmed, setIsArmed] = useState(false)
  useEffect(() => {
    if (!isArmed) return
    const timer = setTimeout(() => { setIsArmed(false) }, CONFIRM_MS)
    return () => { clearTimeout(timer) }
  }, [isArmed])
  return (
    <button
      type="button"
      className={css.plain}
      aria-label={isArmed ? `Confirm: remove ${title}` : `Remove ${title}`}
      onClick={() => {
        if (isArmed) onRemove()
        setIsArmed(!isArmed)
      }}
    >
      {isArmed ? `Remove ${sizeText(diskBytes)}?` : 'Remove'}
    </button>
  )
}

/**
 * The question before the face is removed: what goes, and what stays. The keyboard begins at the answer that changes nothing.
 * @param props.part - the face.
 * @param props.onRemove - removes it; resolves when that is over, however it went.
 * @param props.onKeep - closes the question.
 * @returns it.
 */
function RemoveQuestion({ part: { title, state, diskBytes }, onRemove, onKeep }: { part: Part; onRemove: () => Promise<unknown>; onKeep: () => void }): ReactElement {
  const id = useId()
  const keep = useRef<HTMLButtonElement | null>(null)
  const [isGoing, setIsGoing] = useState(false)
  useEffect(() => { keep.current?.focus() }, [])
  return (
    <div
      className={css.ask}
      role="group"
      aria-labelledby={`${id}-head`}
      aria-describedby={`${id}-what`}
      onKeyDown={(event) => { if (event.key === 'Escape' && !isGoing) onKeep() }}
    >
      <strong id={`${id}-head`}>Remove the face?</strong>
      <p id={`${id}-what`}>
        {state === 'there' ? `The app’s own Linux goes, with everything in it: ${sizeText(diskBytes)}.` : 'What has come of it so far goes, and the app’s own Linux.'}
        {' '}Your avatars, their memories, the talk and any other Linux on this PC stay.
        {state === 'there' && ' No avatar is drawn until the face is installed again.'}
      </p>
      <div className={css.actions}>
        <button
          type="button"
          className={css.button}
          data-busy={isGoing}
          aria-label={`Confirm: remove ${title}`}
          onClick={() => {
            if (isGoing) return
            setIsGoing(true)
            void onRemove().finally(onKeep)
          }}
        >
          {isGoing ? 'Removing…' : 'Remove'}
        </button>
        <button type="button" className={css.button} ref={keep} aria-disabled={isGoing} onClick={() => { if (!isGoing) onKeep() }}>Keep it</button>
      </div>
    </div>
  )
}

/** How a part stands, at the end of its first line. */
function PartState({ part: { state, isNeeded, isPreparing } }: { part: Part }): ReactElement | null {
  switch (state) {
    case 'there': return <span className={css.there}><Sign of="done" />Installed</span>
    case 'waiting': return <span>Waiting</span>
    case 'fetching': return <span><Busy />Downloading</span>
    case 'unpacking': return <span><Busy />Unpacking</span>
    case 'installing': return <span><Busy />Installing</span>
    case 'failed': return <span className={css.failed}>Failed</span>
    case 'impossible': return <span>Not possible on this PC</span>
    case 'later': return <span>Not yet</span>
    case 'needs-admin': return isPreparing === true ? <span><Busy />Windows is at work</span> : <span>Needs an administrator</span>
    case 'needs-restart': return <span>Needs a restart</span>
    case 'missing': return isNeeded ? <span>Needed</span> : null
    default: {
      const unhandled: never = state
      throw new Error(`setup: unhandled state ${String(unhandled)}`)
    }
  }
}

/**
 * How long a step takes, and why, by its id: so that nobody takes one that shows nothing new for a while for stuck. The times are those of one fast
 * PC, as `docs/hardware.md` has them, with room for a slower one; nobody can know them for this PC.
 */
const LONG_STEPS: Readonly<Record<string, string>> = {
  linux: 'About a minute. Windows is setting up the app’s own Linux.',
  packages: 'About 3 to 15 minutes. Thousands of small files are being unpacked, and the largest package alone is several GB.',
  trial: 'About 2 to 10 minutes. The new engines are loaded for the first time and draw a short test. Then your avatars are unpacked by themselves.',
}
const DOWNLOAD = 'How long this takes depends on your connection. It goes on after a break without beginning again.'

/** How many engines the face has. The server tells of the networks first and then of each engine, so one more thing is done than there are engines. */
const ENGINES = 3

/**
 * What to know while the engines are built. That is the longest step, and the bar moves only four times in it, so it says more than the others.
 * @param props.done - how much of the step is done, from 0 to 1.
 * @returns it.
 */
function EngineNote({ done }: { done: number }): ReactElement {
  const nth = Math.min(ENGINES, Math.floor(done * (ENGINES + 1)))
  return (
    <div className={css.wait}>
      <p><strong>This is the longest step. {nth === 0 ? 'It is getting ready to build 3 engines.' : `Building engine ${nth} of ${ENGINES}.`}</strong></p>
      <p>
        The avatars are being fitted to exactly your graphics card: NVIDIA’s tool tries many ways to draw them and keeps the fastest. Without
        that, a face could not keep up with its voice. It happens only once.
      </p>
      <p>
        It takes about 3 minutes on a fast PC, and 15 to 30 minutes on a laptop, sometimes longer. The bar moves only when an engine is
        finished, so it is normal that it stands still for 10 minutes or more.
      </p>
      <p>
        Leave the app’s window open, and the PC awake and plugged in. Games, or talking to the avatars meanwhile, make it slower. If it is broken
        off, the finished engines are kept.
      </p>
    </div>
  )
}

/** What to know of the wait while a part is on its way; undefined when nothing takes long just now. */
function waitOf(part: Part): string | undefined {
  if (part.isPreparing === true) return 'About 5 minutes. Windows is fetching and setting up WSL in a window of its own.'
  if (part.state === 'fetching') return DOWNLOAD
  if (part.state === 'unpacking') return 'Up to 2 minutes. Everything that was fetched is being unpacked and checked.'
  return part.state === 'installing' ? LONG_STEPS[stepOf(part)?.id ?? ''] : undefined
}

/** The bar of a part that is only fetched and unpacked. */
function Fetching({ part: { title, state, bytes, got } }: { part: Part }): ReactElement {
  return (
    <div className={css.coming}>
      <progress aria-label={title} max={Math.max(1, bytes)} value={state === 'unpacking' ? bytes : got} />
      <span>{state === 'unpacking' ? 'Everything is here, and is being unpacked.' : `${sizeText(got)} of ${sizeText(bytes)}`}</span>
    </div>
  )
}

/** One bar for all steps of a part, and the steps under it. */
function Steps({ part, steps }: { part: Part; steps: NonNullable<Part['steps']> }): ReactElement {
  const { title, state, bytes, got } = part
  const current = stepOf(part)
  const all = steps.reduce((sum, { share }) => sum + share, 0)
  const percent = Math.floor(100 * steps.reduce((sum, { share, done }) => sum + share * done, 0) / Math.max(1, all))
  /** What else there is to say of the step it is at. */
  const more = state === 'waiting' ? ', after the other download' : state === 'fetching' ? `, ${sizeText(got)} of ${sizeText(bytes)}` : ''
  return (
    <>
      <div className={css.coming}>
        <progress aria-label={title} max={100} value={percent} />
        <span>{percent} %</span>
      </div>
      <ol className={css.steps} aria-label={`Steps of ${title}`}>
        {steps.map((step) => {
          const standing = step === current ? 'now' : step.done < 1 ? 'later' : 'done'
          return (
            <li key={step.id} data-standing={standing} aria-current={standing === 'now' ? 'step' : undefined}>
              {standing === 'done' && <Sign of="done" />}
              {standing === 'now' && state !== 'waiting' && <span className={css.turning}><Busy /></span>}
              {(standing === 'later' || (standing === 'now' && state === 'waiting')) && <span className={css.dot} aria-hidden="true" />}
              <span>{step.title}{standing === 'now' && more}{standing === 'done' && <span className={css.unseen}>, done</span>}</span>
            </li>
          )
        })}
      </ol>
    </>
  )
}

/** What speaks for one of two to choose from, and what against it. */
export function ForAndAgainst({ id, good, bad }: Pick<Model, 'good' | 'bad'> & { id: string }): ReactElement {
  const list = (words: readonly string[], sign: string, says: string): readonly ReactElement[] => words.map(word => (
    <li key={word} data-is={says}><span aria-hidden="true">{sign}</span><span><span className={css.unseen}>{says}: </span>{word}</span></li>
  ))
  return <ul id={id} className={css.points}>{list(good, '+', 'Pro')}{list(bad, '−', 'Con')}</ul>
}

/**
 * One part.
 * @param props.part - it.
 * @param props.card - for one of two to choose from: what it is called there, what speaks for and against it, whether it is the better one here, and
 *   the group of the buttons while only one of them can be had.
 * @param props.isTicked - whether it is among those to fetch.
 * @param props.isPressed - whether Windows is being asked for what it needs.
 * @param props.onTick - changes whether it is ticked.
 * @param props.onPrepare - has Windows set up what it needs.
 * @param props.onRemove - takes it off the drive; resolves when that is over.
 * @returns its place in the list.
 */
export function PartRow({ part, card, isTicked, isPressed, onTick, onPrepare, onRemove }: {
  part: Part
  card?: (Model & { readonly isBest: boolean; readonly group?: string }) | undefined
  isTicked: boolean
  isPressed: boolean
  onTick: (isTicked: boolean) => void
  onPrepare: () => void
  onRemove: () => Promise<unknown>
}): ReactElement {
  const id = useId()
  const [isAsked, setIsAsked] = useState(false)
  const removal = useRef<HTMLButtonElement | null>(null)
  const { title, does, needs = '', state, why = '', isPreparing, error = '', bytes, got, diskBytes, isNeeded, steps, licences } = part
  const isOut = state === 'impossible' || state === 'later' || state === 'needs-admin' || state === 'needs-restart'
  const inPart = got > 0 && isOpenTo(part) ? ` ${sizeText(got)} of it are here already.` : ''
  const wait = waitOf(part)
  // Half a face takes as much of the drive as a whole one, and somebody may have changed their mind.
  const canGo = !isNeeded && (state === 'there' || (part.id === 'face' && isHalfHere(part)))
  return (
    <li className={css.part} data-state={state}>
      <div className={css.partHead}>
        {isOpenTo(part)
          ? (
              <label className={css.tick}>
                <input
                  type={card?.group === undefined ? 'checkbox' : 'radio'}
                  name={card?.group}
                  checked={isTicked}
                  disabled={isNeeded}
                  aria-describedby={`${id}-does`}
                  onChange={(event) => { onTick(event.currentTarget.checked) }}
                />
                <strong>{card?.title ?? title}</strong>
              </label>
            )
          : <strong>{card?.title ?? title}</strong>}
        <span className={css.partState}>{card?.isBest === true && isOpenTo(part) ? <span className={css.best}>Best for this PC</span> : <PartState part={part} />}</span>
      </div>
      {card === undefined ? <p id={`${id}-does`}>{does}</p> : <ForAndAgainst id={`${id}-does`} {...card} />}
      {needs !== '' && (state === 'missing' || state === 'needs-admin') && <p className={css.quiet}>{needs}</p>}
      {isOut && why !== '' && <p className={css.why}>{why}</p>}
      {state === 'needs-admin' && isPreparing !== true && (
        <div className={css.actions}>
          <button type="button" className={css.button} data-busy={isPressed} onClick={onPrepare}>Set up WSL</button>
          <p>
            Windows asks whether it may change this PC. After your yes it sets up WSL in a window of its own, which takes a few minutes.
            When you restart afterwards is up to you.
          </p>
        </div>
      )}
      {isComing(part) && (steps === undefined ? <Fetching part={part} /> : <Steps part={part} steps={steps} />)}
      {wait !== undefined && <p className={css.wait}>{wait}</p>}
      {state === 'installing' && stepOf(part)?.id === 'engines' && <EngineNote done={stepOf(part)?.done ?? 0} />}
      {state === 'failed' && <p className={css.problem}>{error}</p>}
      <p className={css.quiet}>
        {state === 'there' || isComing(part) ? `${sizeText(diskBytes)} on the drive.` : `${sizeText(bytes)} to download, ${sizeText(diskBytes)} on the drive afterwards.${inPart}`}
        {canGo && ' '}
        {canGo && part.id !== 'face' && <RemoveButton part={part} onRemove={() => { void onRemove() }} />}
        {canGo && part.id === 'face' && (
          <button type="button" className={css.plain} ref={removal} aria-label={`Remove ${title}`} aria-expanded={isAsked} onClick={() => { setIsAsked(!isAsked) }}>Remove</button>
        )}
      </p>
      {canGo && isAsked && (
        <RemoveQuestion
          part={part}
          onRemove={onRemove}
          onKeep={() => {
            setIsAsked(false)
            removal.current?.focus()
          }}
        />
      )}
      {licences.length > 0 && <Licences licences={licences} />}
    </li>
  )
}
