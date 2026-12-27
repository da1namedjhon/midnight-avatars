/**
 * Step 3: Claude Code. It is Anthropic's program and the user's own: this page opens its window and says what to do there, and
 * what it asks is answered by the user in that window alone. Whether its terminal opens is only tried when they press for it,
 * because that uses a little of their plan.
 *
 * It can be on Windows or in WSL. The server finds that out, and starts WSL for it only when it has to or when somebody sees this step.
 *
 * Claude Code is meant to be used with a Claude plan. When the server finds a key of the user's own as well, a box here says whether Claude Code
 * gets that. A key cannot be typed in here, and the page knows no more of one than the name of its variable.
 */

import { useEffect, useId } from 'react'
import type { ReactElement } from 'react'
import { saveAppSettings } from '../app-settings.ts'
import { Busy } from '../Busy.tsx'
import { setupHost } from '../setup-host.ts'
import type { ClaudeState } from '../setup-host.ts'
import { Refusal, SetupStep } from './SetupStep.tsx'
import type { SetupDesk } from './setup-desk.ts'
import type { Standing } from './setup-words.ts'
import css from './Setup.module.css'

const SIGNED_IN: Readonly<Record<ClaudeState['signedIn'], string>> = { yes: 'Yes', no: 'Not yet', unknown: 'Not known' }
const TERMINAL: Readonly<Record<ClaudeState['terminal'], string>> = {
  'works': 'Opens',
  'untried': 'Not checked yet',
  'trying': 'Being checked',
  'needs-trust': 'Waits for your yes',
  'failed': 'Does not open',
}

/** How long looking in WSL takes, and why. */
const SEARCH_WAIT = 'Mostly less than 15 seconds, and longer with several Linuxes. Windows may have to start WSL first.'
const TRIAL_WAIT = 'About half a minute. Claude Code does two small tasks in a terminal that nobody sees, to find out whether the app can show it.'

/** What there is to do while it is not installed. */
function Missing({ desk, isNext }: { desk: SetupDesk; isNext: boolean }): ReactElement {
  const { state: { claude }, pressing, press, look } = desk
  // When the settings name the place, there is nothing to look for but whether it is there now.
  const lookAgain = claude.search === undefined ? look : () => { void press('lookForClaude', setupHost.lookForClaude) }
  return (
    <>
      <p>
        Claude Code is Anthropic’s program for working with files and commands. The avatars talk through it, and it does the work
        you give them. It needs a Claude plan or an API key of your own.
      </p>
      <p>{claude.says}</p>
      <div className={css.actions}>
        <button
          type="button"
          className={isNext ? css.main : css.button}
          data-busy={pressing === 'installClaude'}
          onClick={() => { void press('installClaude', setupHost.installClaude) }}
        >
          Install Claude Code
        </button>
        <button type="button" className={css.button} data-busy={pressing === 'lookForClaude'} onClick={lookAgain}>Look again</button>
      </div>
      <p className={css.quiet}>It opens a window with Anthropic’s own installer. Come back here when that has finished.</p>
    </>
  )
}

/** Which one is used, where there is one on Windows and one in WSL, and the button for the other. */
function Both({ desk }: { desk: SetupDesk }): ReactElement | null {
  const { state: { claude: { used = '', other } }, pressing, press } = desk
  if (other === undefined) return null
  return (
    <>
      <p>Claude Code is there twice, {used} and {other.where}. The app uses the one {used}. Each has its own sign-in and its own conversations.</p>
      <div className={css.actions}>
        <button
          type="button"
          className={css.button}
          data-busy={pressing === 'useClaude'}
          onClick={() => { void press('useClaude', () => setupHost.useClaude(other.on)) }}
        >
          Use the one {other.where}
        </button>
      </div>
    </>
  )
}

/** Whether Claude Code gets the user's own key; nothing where there is none. */
function OwnKey({ desk }: { desk: SetupDesk }): ReactElement | null {
  const { state: { claude: { key } }, pressing, press } = desk
  const id = useId()
  if (key === undefined) return null
  const { names, isUsed } = key
  /** What changes with it is said by the setup, so that is asked afterwards. */
  const choose = async (useOwnKey: boolean): ReturnType<typeof setupHost.look> => {
    await saveAppSettings({ useOwnKey })
    return await setupHost.look()
  }
  return (
    <label className={css.option}>
      <input
        type="checkbox"
        checked={isUsed}
        aria-disabled={pressing === 'useKey'}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-says`}
        onChange={(event) => { void press('useKey', () => choose(event.target.checked)) }}
      />
      <span>
        <strong id={`${id}-name`}>Use my own key</strong>
        <span id={`${id}-says`}>
          {names.length === 0
            ? 'This is on, but no environment variable with a key of yours was found.'
            : `Claude Code then bills your key instead of your Claude plan, from the next talk on. It is in ${names.join(', ')}; the app shows only that name.`}
          {names.length > 0 && isUsed && ' Claude Code may ask once whether it may use it. Answer that in its own window or terminal.'}
        </span>
      </span>
    </label>
  )
}

/** What there is to do once it is installed. */
function There({ desk, standing, isNext }: { desk: SetupDesk; standing: Standing; isNext: boolean }): ReactElement {
  const { state: { claude: { version = '', signedIn, terminal, says, search, used = '', key } }, pressing, press } = desk
  const hasKey = key?.isUsed === true && key.names.length > 0
  const isTrying = terminal === 'trying'
  const isDone = standing === 'done'
  return (
    <>
      <p>{isTrying && <Busy />}{says}</p>
      {isTrying && <p className={css.wait}>{TRIAL_WAIT}</p>}
      <dl className={css.facts}>
        {used !== '' && <div><dt>Where</dt><dd>{used.slice(0, 1).toUpperCase()}{used.slice(1)}</dd></div>}
        <div><dt>Version</dt><dd>{version === '' ? 'Not known' : version}</dd></div>
        <div><dt>Signed in</dt><dd>{SIGNED_IN[signedIn]}</dd></div>
        <div><dt>Its terminal</dt><dd>{TERMINAL[terminal]}</dd></div>
      </dl>
      {search === 'running' && (
        <>
          <p><Busy />Looking for Claude Code in WSL as well.</p>
          <p className={css.wait}>{SEARCH_WAIT}</p>
        </>
      )}
      <Both desk={desk} />
      <OwnKey desk={desk} />
      {!isDone && (
        <>
          <div className={css.actions}>
            <button
              type="button"
              className={isNext ? css.main : css.button}
              data-busy={pressing === 'openClaude'}
              onClick={() => { void press('openClaude', setupHost.openClaude) }}
            >
              Open Claude Code
            </button>
          </div>
          <p>It opens a window of its own. In that window:</p>
          <ol className={css.todo}>
            <li>Sign in, if it asks. This app has no part in that and does not see it.</li>
            {hasKey && <li>Say whether it may use your key, if it asks that.</li>}
            <li>Say yes, if it asks whether you trust the folder. It is the app’s own.</li>
            <li>Close the window, and check here.</li>
          </ol>
        </>
      )}
      <div className={css.actions}>
        <button
          type="button"
          className={css.button}
          // Not `disabled`, which would take the keyboard away from it for these seconds.
          aria-disabled={isTrying}
          data-busy={pressing === 'tryClaude'}
          onClick={() => { if (!isTrying) void press('tryClaude', setupHost.tryClaude) }}
        >
          {isTrying ? 'Checking…' : 'Check now'}
        </button>
        <p>It takes about 15 seconds and {hasKey ? 'bills a little to your key' : 'uses a little of your Claude plan'}.</p>
      </div>
      {!isDone && (
        <p className={css.quiet}>You can leave the check out. Without its terminal, Claude Code’s work is shown as a plain list.</p>
      )}
    </>
  )
}

/**
 * The step.
 * @param props.desk - the setup.
 * @param props.standing - how the step stands.
 * @param props.isNext - whether this is what the user does next, so that its button stands out.
 * @returns it.
 */
export function ClaudeStep({ desk, standing, isNext }: { desk: SetupDesk; standing: Standing; isNext: boolean }): ReactElement {
  const { state: { claude: { program, says, search } }, look } = desk
  // Not as a press, which would keep the buttons from working until it is answered. What was found comes with the next looks.
  useEffect(() => {
    if (search === 'due') setupHost.lookForClaude().then(look, () => {})
  }, [search])
  return (
    <SetupStep number={3} title="Claude Code" standing={standing}>
      {program === 'looking' && (
        <>
          <p><Busy />{says}</p>
          <p className={css.wait}>{SEARCH_WAIT}</p>
        </>
      )}
      {/* That is mended in the settings, and there is nothing to press for it here. */}
      {program === 'unset' && <p>{says}</p>}
      {program === 'missing' && <Missing desk={desk} isNext={isNext} />}
      {program === 'there' && <There desk={desk} standing={standing} isNext={isNext} />}
      <Refusal desk={desk} of={['lookForClaude', 'useClaude', 'useKey', 'openClaude', 'installClaude', 'tryClaude']} />
    </SetupStep>
  )
}
