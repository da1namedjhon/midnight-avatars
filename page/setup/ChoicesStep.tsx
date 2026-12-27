/** Step 4: what only the user can decide. The folder Claude Code may work in, how much it may do there, whether a spoken yes counts, and who listens. */

import { useId, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import type { WorkerMode } from '../app-settings.ts'
import { FolderQuestion, TrustBox } from '../VoiceFolder.tsx'
import type { Listener } from '../who-listens.ts'
import type { SetupChoices } from './setup-choices.ts'
import { SetupStep } from './SetupStep.tsx'
import type { Standing } from './setup-words.ts'
import css from './Setup.module.css'

const SECURITY_URL = 'https://github.com/da1namedjhon/midnight-avatars/blob/main/SECURITY.md'

interface Option<T extends string> {
  readonly value: T
  readonly name: string
  readonly says: string
  /** Shown, but not to be chosen. */
  readonly isOut?: boolean
}

const MODES: readonly Option<WorkerMode>[] = [
  { value: 'auto', name: 'Decides by itself', says: 'It goes ahead with what it takes to be safe and asks about the rest. You are interrupted least, and it can be wrong.' },
  { value: 'acceptEdits', name: 'May change files, asks before commands', says: 'Files in the folder change without a question, and can be lost that way. Other commands wait for your yes.' },
  { value: 'default', name: 'Asks before every change', says: 'Nothing is changed before you say yes. It is the safest, and it asks often.' },
]

/** Who can listen, as far as this PC is. */
const listeners = (canBePrivate: boolean): readonly Option<Listener>[] => [
  {
    value: 'whisper',
    name: 'This PC',
    says: canBePrivate ? 'What you say stays on this PC.' : 'What you say stays on this PC. For that, install Private listening in step 2.',
    isOut: !canBePrivate,
  },
  { value: 'browser', name: 'The browser', says: 'Nothing to install, but Chrome and Edge send the sound of your voice to Google or Microsoft to have it written down.' },
  { value: 'none', name: 'Nobody', says: 'You type, and the avatars still speak. The microphone stays closed, and Whisper does not run, which frees its memory.' },
]

/**
 * A question with a few answers, each with what it means.
 * @param props.ask - the question.
 * @param props.options - the answers.
 * @param props.value - the one that holds; undefined while that is not known.
 * @param props.onChoose - told the one that was picked.
 * @param props.children - what is said under them.
 * @returns the group.
 */
function Choice<T extends string>({ ask, options, value, onChoose, children }: {
  ask: string
  options: readonly Option<T>[]
  value: T | undefined
  onChoose: (value: T) => void
  children?: ReactNode
}): ReactElement {
  const id = useId()
  return (
    <fieldset className={css.choice}>
      <legend>{ask}</legend>
      {options.map(({ value: one, name, says, isOut = false }) => (
        <label key={one} className={css.option} data-out={isOut || undefined}>
          <input
            type="radio"
            name={id}
            value={one}
            checked={one === value}
            disabled={isOut || value === undefined}
            aria-labelledby={`${id}-${one}`}
            aria-describedby={`${id}-${one}-says`}
            onChange={() => { onChoose(one) }}
          />
          <span>
            <strong id={`${id}-${one}`}>{name}</strong>
            <span id={`${id}-${one}-says`}>{says}</span>
          </span>
        </label>
      ))}
      {children}
    </fieldset>
  )
}

/** The folder: the one that holds, with whether they trust it and a button to take another, or the question for it. */
function Folder({ choices: { settings, take, trust } }: { choices: SetupChoices }): ReactElement | null {
  const [isChanging, setIsChanging] = useState(false)
  if (settings === null) return null
  const { workFolder, workFolderProblem = '', trustedFolder } = settings
  if (workFolderProblem === '' && !isChanging) {
    return (
      <>
        <div className={css.folder}>
          <span><strong>Claude Code works in</strong><code>{workFolder === '' ? 'the folder in settings.json' : workFolder}</code></span>
          <button type="button" className={css.button} aria-label="Change the folder" onClick={() => { setIsChanging(true) }}>Change</button>
        </div>
        {workFolder !== '' && <TrustBox isTrusted={trustedFolder === workFolder} onChange={(isTrusted) => { trust(isTrusted ? workFolder : '') }} />}
      </>
    )
  }
  return (
    <FolderQuestion
      before={workFolder}
      reason={workFolder === '' ? '' : workFolderProblem}
      button={['Save', 'Saving…']}
      hasKeyboard={isChanging}
      onSaved={(next) => {
        take(next)
        setIsChanging(false)
      }}
    />
  )
}

/** Whether a spoken yes counts. An older server does not say, and then there is no box. */
function ByVoice({ choices: { settings, chooseByVoice } }: { choices: SetupChoices }): ReactElement | null {
  const id = useId()
  if (settings?.approveByVoice === undefined) return null
  return (
    <label className={css.option}>
      <input
        type="checkbox"
        checked={settings.approveByVoice}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-says`}
        onChange={(event) => { chooseByVoice(event.target.checked) }}
      />
      <span>
        <strong id={`${id}-name`}>Allow by voice</strong>
        <span id={`${id}-says`}>
          You can say yes to short, simple requests. The app does not know who is speaking, so anybody in the room can. Without this, only buttons count.
        </span>
      </span>
    </label>
  )
}

/**
 * The step.
 * @param props.choices - the choices.
 * @param props.standing - how the step stands.
 * @returns it.
 */
export function ChoicesStep({ choices, standing }: { choices: SetupChoices; standing: Standing }): ReactElement {
  const { settings, problem, canBePrivate, listener, chooseMode, chooseListener } = choices
  return (
    <SetupStep number={4} title="Your choices" standing={standing}>
      <Folder choices={choices} />
      <Choice ask="How much may Claude Code do without asking?" options={MODES} value={settings?.workerMode} onChoose={chooseMode}>
        <p className={css.quiet}><a href={SECURITY_URL} target="_blank" rel="noreferrer">What this means for your PC</a></p>
      </Choice>
      <ByVoice choices={choices} />
      <Choice ask="Who listens to you?" options={listeners(canBePrivate)} value={settings === null ? undefined : listener} onChoose={chooseListener} />
      <p className={css.problem} role="alert">{problem}</p>
    </SetupStep>
  )
}
