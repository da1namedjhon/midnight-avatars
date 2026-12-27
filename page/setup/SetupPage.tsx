/**
 * The setup: what somebody sees who has just installed the app, from top to bottom on one page. What this PC can do, the parts to
 * fetch, Claude Code, the choices that only the user can make, and the button that begins the talk.
 *
 * It is there instead of the talk until it was finished once. Later it opens from the voice settings, over the talk, and then it
 * can be closed at any time (`App.tsx`).
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import { setupHost } from '../setup-host.ts'
import type { SetupState } from '../setup-host.ts'
import { pageFace } from '../voice-face.ts'
import { getLiveVoice, subscribeLiveVoice } from '../voice-live.ts'
import { ChoicesStep } from './ChoicesStep.tsx'
import { ClaudeStep } from './ClaudeStep.tsx'
import { PartsStep } from './PartsStep.tsx'
import { PcStep } from './PcStep.tsx'
import { Refusal, SetupStep } from './SetupStep.tsx'
import { useSetupChoices } from './setup-choices.ts'
import { isAnyComing, useSetup } from './setup-desk.ts'
import type { SetupDesk } from './setup-desk.ts'
import { useSetupProfile } from './setup-profile.ts'
import { missingFor, newsOf, standingsOf } from './setup-words.ts'
import css from './Setup.module.css'

const CREDITS = 'https://github.com/da1namedjhon/midnight-avatars/blob/main/NOTICE.md'

/** What the page tells a reader who does not see it, one piece of news in the place of the last. */
function useNews(state: SetupState): string {
  const before = useRef(state)
  const [news, setNews] = useState('')
  useEffect(() => {
    const next = newsOf(before.current, state)
    before.current = state
    if (next !== '') setNews(next)
  }, [state])
  return news
}

/** Several things in one sentence. */
const inARow = (things: readonly string[]): string => things.length < 2 ? things.join('') : `${things.slice(0, -1).join('; ')}; and ${things.at(-1)}`

/**
 * Step 5: the button that begins the talk, or what is missing for it.
 * @param props.desk - the setup.
 * @param props.missing - what is missing, in words.
 * @param props.isImpossible - whether this PC cannot have the talk at all.
 * @param props.isNext - whether this is what the user does next, so that its button stands out.
 * @param props.onPress - told of the press at once.
 * @param props.onStart - told once the server knows that the setup is over.
 * @returns the step.
 */
function ReadyStep({ desk: { state: { claude, isDone }, pressing, press }, desk, missing, isImpossible, isNext, onPress, onStart }: {
  desk: SetupDesk
  missing: readonly string[]
  isImpossible: boolean
  isNext: boolean
  onPress: (() => void) | undefined
  onStart: () => void
}): ReactElement {
  const isOn = useSyncExternalStore(subscribeLiveVoice, () => getLiveVoice().phase !== 'off')
  const isReady = missing.length === 0 && !isImpossible
  const start = async (): Promise<void> => {
    onPress?.()
    if (isDone || await press('finish', setupHost.finish)) onStart()
  }
  return (
    <SetupStep number={5} title="Ready" standing={isImpossible ? 'impossible' : isDone && isReady ? 'done' : 'todo'}>
      {isImpossible && <p>This PC cannot run the talk. Steps 1 and 2 say why.</p>}
      {!isImpossible && !isReady && <p>Still missing: {inARow(missing)}.</p>}
      {isOn && <p>The talk is on.</p>}
      {isReady && !isOn && <p>The browser asks for the microphone next. Voice starts once you allow it.</p>}
      {isReady && claude.signedIn === 'no' && <p>Claude Code is not signed in yet. Until it is, the avatar cannot answer.</p>}
      <div className={css.actions}>
        <button type="button" className={isReady && isNext ? css.main : css.button} disabled={!isReady} data-busy={pressing === 'finish'} onClick={() => { void start() }}>
          {isOn ? 'Go on talking' : 'Start talking'}
        </button>
      </div>
      <Refusal desk={desk} of={['finish']} />
    </SetupStep>
  )
}

/**
 * The page.
 * @param props.first - how everything stood when that was last asked.
 * @param props.isAgain - whether it was opened from the settings, over the talk.
 * @param props.isForAvatars - whether that was for the avatars that come with the app.
 * @param props.onLeave - told that it is over: how everything stands, and whether voice is to start.
 * @returns the page, which fills the window.
 */
export function SetupPage({ first, isAgain, isForAvatars = false, onLeave }: {
  first: SetupState
  isAgain: boolean
  isForAvatars?: boolean
  onLeave: (state: SetupState, isStart: boolean) => void
}): ReactElement {
  const desk = useSetup(first, isAgain)
  const { state, trouble, look } = desk
  const choices = useSetupChoices(state)
  const profile = useSetupProfile(state)
  const news = useNews(state)
  const page = useRef<HTMLElement | null>(null)
  // The page scrolls, and not the document: with the keyboard in it, the keys for that go there.
  useEffect(() => { if (!isForAvatars) page.current?.focus() }, [])
  // The talk goes on under it, and the first avatar that comes is shown there at once.
  const there = state.avatars.list.filter(avatar => avatar.state === 'there').length
  const before = useRef(there)
  useEffect(() => {
    if (there > before.current) void pageFace.look()
    before.current = there
  }, [there])

  const standings = standingsOf(state, choices.settings)
  // While parts are on their way there is nothing to press for them.
  const wantsParts = (standings.parts === 'todo' && !isAnyComing(state)) || [...state.parts, ...state.avatars.list].some(one => one.state === 'failed')
  const next = wantsParts ? 'parts' : standings.claude === 'todo' ? 'claude' : 'talk'
  return (
    <main className={`cc-page ${css.page}`} ref={page} tabIndex={-1} aria-label="Setup">
      <div className={css.column}>
        <header className={css.top}>
          {isAgain && <button type="button" className={css.button} onClick={() => { onLeave(state, false) }}>Back to the talk</button>}
          <h1>Midnight Avatars</h1>
          <p>
            Talk out loud with an avatar while Claude Code does the work. You talk to an AI, and it can be wrong. Everything but
            Claude runs on this PC, unless you let the browser listen.
          </p>
        </header>
        <div className={css.trouble} role="alert">
          {trouble !== '' && (
            <>
              <span>{trouble}</span>
              <button type="button" className={css.button} onClick={look}>Try again</button>
            </>
          )}
        </div>
        {state.whyNoAvatars !== undefined && standings.parts !== 'impossible' && (
          <section className={css.voiceOnly} aria-label="What this PC can do">
            <h2>Voice chat works on this PC, the avatars do not.</h2>
            <p>The avatars are drawn by the part Face. {state.whyNoAvatars}</p>
            <p>You can still set up the voice chat below: you talk, it answers out loud, and Claude Code does the work. Nothing is downloaded for the avatars.</p>
          </section>
        )}
        <PcStep checks={state.checks} standing={standings.pc} />
        <PartsStep desk={desk} profile={profile} standing={standings.parts} isNext={next === 'parts'} isForAvatars={isForAvatars} />
        <ClaudeStep desk={desk} standing={standings.claude} isNext={next === 'claude'} />
        <ChoicesStep choices={choices} standing={standings.choices} />
        <ReadyStep
          desk={desk}
          missing={missingFor(state, choices.settings)}
          isImpossible={standings.parts === 'impossible'}
          isNext={next === 'talk'}
          onPress={profile?.settle}
          onStart={() => { onLeave({ ...state, isDone: true }, true) }}
        />
        <footer className={css.foot}>
          <p>
            The hard parts are the work of others: Claude Code by Anthropic, the voice Kokoro by hexgrad, Whisper by OpenAI, the moving
            face Ditto by Ant Group, and many more. <a href={CREDITS} target="_blank" rel="noreferrer">All credits</a>
          </p>
          <p>Version {state.app.version}. Everything it keeps is in <code>{state.app.dataFolder}</code></p>
        </footer>
      </div>
      <p className={css.unseen} role="status">{news}</p>
    </main>
  )
}
