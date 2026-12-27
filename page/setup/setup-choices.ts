/**
 * The user's choices as the setup page holds them: the folder for Claude Code, how much it may do, whether a spoken yes counts,
 * and who listens.
 *
 * Who listens is chosen through `who-listens.ts`, as in the voice settings. The server chooses Whisper itself as soon as it is there, unless the
 * user has chosen something else since they asked for it.
 */

import { useEffect, useRef, useState } from 'react'
import { fetchAppSettings, saveAppSettings } from '../app-settings.ts'
import type { AppSettings } from '../app-settings.ts'
import type { SetupState } from '../setup-host.ts'
import { useVoiceRecord } from '../VoiceControls.tsx'
import { chooseListener, listenerOf, lookWhoListens, watchListening } from '../who-listens.ts'
import type { Listener } from '../who-listens.ts'

export interface SetupChoices {
  /** null before the server's first answer. */
  readonly settings: AppSettings | null
  /** Why the last choice was not kept, or none are known; ''. */
  readonly problem: string
  /** Whether a part for private listening is there. */
  readonly canBePrivate: boolean
  readonly listener: Listener
  readonly chooseMode: (mode: NonNullable<AppSettings['workerMode']>) => void
  readonly chooseByVoice: (approveByVoice: boolean) => void
  readonly chooseListener: (listener: Listener) => void
  /** Say that they trust this folder, or with '' that they trust none. */
  readonly trust: (folder: string) => void
  /** Take over what the server has answered to somebody else. */
  readonly take: (settings: AppSettings) => void
}

/**
 * Hold the choices for as long as the page is there.
 * @param state - the setup.
 * @returns them.
 */
export function useSetupChoices(state: SetupState): SetupChoices {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [problem, setProblem] = useState('')
  const { settings: { stt } } = useVoiceRecord()
  /** One request at a time, so that the last answer is the newest state. */
  const line = useRef<Promise<unknown>>(Promise.resolve())
  const isGone = useRef(false)

  const send = (request: () => Promise<AppSettings>): void => {
    line.current = line.current.then(request).then((next) => {
      if (isGone.current) return
      setSettings(next)
      setProblem('')
    }, (error: unknown) => {
      if (!isGone.current) setProblem(error instanceof Error ? error.message : String(error))
    })
  }
  useEffect(() => {
    isGone.current = false
    const stopWatching = watchListening()
    return () => {
      isGone.current = true
      stopWatching()
    }
  }, [])

  // Whether the folder will do depends on where Claude Code runs, so another place is a reason to ask again.
  useEffect(() => { send(fetchAppSettings) }, [state.claude.used])

  const canBePrivate = state.parts.some(({ id, state: at }) => (id === 'listening' || id === 'listening-large') && at === 'there')
  // The server may have chosen it as it came.
  useEffect(() => { void lookWhoListens() }, [canBePrivate])

  return {
    settings,
    problem,
    canBePrivate,
    listener: listenerOf(stt),
    chooseMode: (workerMode) => { send(() => saveAppSettings({ workerMode })) },
    chooseByVoice: (approveByVoice) => { send(() => saveAppSettings({ approveByVoice })) },
    chooseListener: (listener) => { send(() => chooseListener(listener)) },
    trust: (trustedFolder) => { send(() => saveAppSettings({ trustedFolder })) },
    take: setSettings,
  }
}
