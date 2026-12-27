/**
 * Asks for the folder that Claude Code works in. Without a folder there is no talk. The setup asks for it
 * (`setup/ChoicesStep.tsx`), and so does the page where it would otherwise only say that voice did not start: they choose it in
 * a window of Windows, or type or paste the path there, and voice starts.
 *
 * Whether a folder is what is missing is asked of the server and not read from the message.
 *
 * Beside the folder they can say that they trust it. Claude Code asks that itself in its terminal. Only where it has none does
 * their word here count (`server/talk/folder-trust.ts`), which can turn out in the middle of a talk. So the sentence is always
 * there, says when it is needed, and nothing depends on it here. It is about the folder that is in the field: with another path
 * in there it is not ticked until they do it.
 */

import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactElement, ReactNode } from 'react'
import { browseForFolder, fetchAppSettings, saveAppSettings } from './app-settings.ts'
import type { AppSettings } from './app-settings.ts'
import { Busy } from './Busy.tsx'
import { startLiveVoice } from './voice-live.ts'
import styles from './VoiceFolder.module.css'

/**
 * The question, or the message in its place while it is not a folder that is missing.
 * @param props.children - the message.
 * @returns one of the two.
 */
export function VoiceFolder({ children }: { children: ReactNode }): ReactElement {
  /** What the server had as the folder, which cannot be used; null while no folder has to be asked for. */
  const [unusable, setUnusable] = useState<string | null>(null)
  useEffect(() => {
    let isGone = false
    fetchAppSettings().then(
      ({ workFolder, workFolderProblem }) => { if (!isGone && workFolderProblem !== undefined) setUnusable(workFolder) },
      // The message is there, and says what went wrong.
      () => undefined,
    )
    return () => { isGone = true }
  }, [])
  if (unusable === null) return <>{children}</>
  return (
    <FolderQuestion
      before={unusable}
      reason={unusable === '' ? '' : `${unusable} cannot be used any more.`}
      button={['Save and start', 'Starting…']}
      hasKeyboard
      onSaved={() => {
        // From here on the folder is not what is in the way; whatever else is, the message says.
        setUnusable(null)
        void startLiveVoice()
      }}
    />
  )
}

/**
 * The box with which they say that they trust the folder.
 * @param props.isTrusted - whether it is ticked.
 * @param props.onChange - told what they make of it.
 * @returns the box, with what it means.
 */
export function TrustBox({ isTrusted, onChange }: { isTrusted: boolean; onChange: (isTrusted: boolean) => void }): ReactElement {
  const id = useId()
  return (
    <>
      <label className={styles.trust}>
        <input type="checkbox" checked={isTrusted} aria-describedby={id} onChange={(event) => { onChange(event.target.checked) }} />
        <span>I trust what is in this folder. Claude Code follows instructions and settings it finds there.</span>
      </label>
      <p className={styles.help} id={id}>In its terminal, Claude Code asks you that itself. The app goes by this box only where there is no terminal.</p>
    </>
  )
}

/**
 * The question itself.
 * @param props.before - the folder until now; empty for none.
 * @param props.reason - what is wrong with that one, as a sentence; '' for nothing.
 * @param props.button - what is on the button, and what while it is being saved.
 * @param props.hasKeyboard - whether typing goes there at once, because the user has just pressed for it.
 * @param props.onSaved - told once the server has a folder.
 * @returns the form.
 */
export function FolderQuestion({ before, reason, button: [save, saving], hasKeyboard, onSaved }: {
  before: string
  reason: string
  button: readonly [save: string, saving: string]
  hasKeyboard: boolean
  onSaved: (settings: AppSettings) => void
}): ReactElement {
  const id = useId()
  const [folder, setFolder] = useState(before)
  const [problem, setProblem] = useState(reason)
  const [isSaving, setIsSaving] = useState(false)
  const [isBrowsing, setIsBrowsing] = useState(false)
  /** The folder they had said it of before, and what they have made of the box since; undefined for nothing. */
  const [trusted, setTrusted] = useState('')
  const [ticked, setTicked] = useState<boolean>()
  const isTrusted = ticked ?? (trusted !== '' && folder === trusted)
  const field = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (hasKeyboard) field.current?.focus()
    let isGone = false
    // Without an answer the box is empty, as for somebody who has not said it.
    fetchAppSettings().then(({ trustedFolder = '' }) => { if (!isGone) setTrusted(trustedFolder) }, () => undefined)
    return () => { isGone = true }
  }, [])

  const browse = async (): Promise<void> => {
    if (isBrowsing) return
    setIsBrowsing(true)
    setProblem('')
    try {
      const chosen = await browseForFolder(folder)
      if (chosen !== '') {
        setFolder(chosen)
        setTicked(undefined)
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
    setIsBrowsing(false)
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (isSaving) return
    setIsSaving(true)
    setProblem('')
    let settings: AppSettings
    try {
      settings = await saveAppSettings({ workFolder: folder, trustedFolder: isTrusted ? folder : '' })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
      setIsSaving(false)
      field.current?.focus()
      return
    }
    setIsSaving(false)
    onSaved(settings)
  }

  return (
    <form className={styles.folder} onSubmit={(event) => { void submit(event) }}>
      <label className={styles.ask} htmlFor={`${id}-path`}>Which folder may Claude Code work in?</label>
      <p className={styles.help} id={`${id}-help`}>
        It starts there, and can read and change files. Choose one whose contents you can restore.
      </p>
      <span className={styles.row}>
        <input
          ref={field}
          id={`${id}-path`}
          className={styles.path}
          type="text"
          value={folder}
          placeholder="C:\Users\me\projects"
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${id}-help ${id}-problem`}
          aria-invalid={problem !== ''}
          onChange={(event) => {
            setFolder(event.target.value)
            setTicked(undefined)
          }}
        />
        <button type="button" className="cc-action" aria-disabled={isBrowsing} onClick={() => { void browse() }}>{isBrowsing ? <><Busy />Browse</> : 'Browse…'}</button>
        <button type="submit" className="cc-action" disabled={isSaving || isBrowsing || folder.trim() === ''}>{isSaving ? saving : save}</button>
      </span>
      <p className={styles.help} aria-live="polite">{isBrowsing && 'Choose the folder in the window that Windows has opened, and press OK there.'}</p>
      <TrustBox isTrusted={isTrusted} onChange={setTicked} />
      <p className={styles.problem} id={`${id}-problem`} role="alert">{problem}</p>
    </form>
  )
}
