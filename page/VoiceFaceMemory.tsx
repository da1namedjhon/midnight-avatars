/**
 * The texts that an avatar can look something up in while it talks, in the voice settings: its story and
 * its diary with what is set for each, and once what all of them may know about the user. Each is folded
 * until it is asked for, and only then fetched.
 *
 * They are long, and the avatar writes in one of them, so they are not saved with every step out of
 * the field as the persona above them is: there is a button for it. Closing the settings saves as well,
 * because the field is gone then. A file that was changed by hand meanwhile is never written over
 * without a word; the user sees what happened and decides.
 */

import { useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { MEMORY_CAPS, MemoryChanged, NO_ANSWER } from './voice-face-host.ts'
import type { MemoryName, MemoryText } from './voice-face-host.ts'
import { faceHost } from './voice-face.ts'
import { HelpHint } from './VoiceHelpHint.tsx'
import look from './VoiceFaceLook.module.css'
import css from './VoiceFaceMemory.module.css'

/** What a text is on the page: its title, what it is for, more of that for behind the question mark, and what stands in the empty field. */
interface Words {
  readonly title: string
  readonly hint: string
  readonly more?: string
  readonly empty: string
}
const WORDS: Readonly<Record<MemoryName, Words>> = {
  story: {
    title: 'Story',
    hint: 'Who this avatar is, in parts with a heading.',
    more: 'It looks a part up when the talk comes to it, and begins a talk with what is under Greeting.',
    empty: '## Where you come from\n…\n\n## Greeting\n…',
  },
  diary: {
    title: 'Diary',
    hint: 'What it writes down about your talks, one line each. You can change or delete any of it.',
    empty: 'Nothing yet',
  },
  user: {
    title: 'About you',
    hint: 'What every avatar may know about you.',
    more: 'It stays on this computer; only a part that is looked up goes to the model that talks.',
    empty: '## What you enjoy\n…\n\n## How you like to work\n…',
  },
}
const CHANGED = 'The file was changed since you opened this. Save puts your text in its place, and Undo shows what is there now.'

/**
 * One of the texts.
 * @param props.name - which one.
 * @param props.face - the id of its face, and what that is called on the page; null for the text about the user.
 * @returns the title, and under it, once it is opened, the text with its buttons.
 */
export function MemoryField({ name, face }: { name: MemoryName; face: { id: string; called: string } | null }): ReactElement {
  const { title, hint, more, empty } = WORDS[name]
  const id = face?.id ?? ''
  const label = face === null ? title : `${title} of ${face.called}`
  const hintId = useId()
  const purpose = <div className="cc-voice-hint" id={hintId}>{hint}</div>
  const [open, setOpen] = useState(false)
  /** What the server has; null until it is there. */
  const [kept, setKept] = useState<MemoryText | null>(null)
  /** What is typed and not saved; undefined for nothing. */
  const [draft, setDraft] = useState<string>()
  const [problem, setProblem] = useState('')
  const [said, setSaid] = useState('')
  const [busy, setBusy] = useState(false)
  /** Whether Clear was pressed once; it cannot be undone. */
  const [sure, setSure] = useState(false)
  const isTyped = kept !== null && draft !== undefined && draft !== kept.text

  /** Do something with the text, and show what the server has then. */
  const run = async (action?: () => Promise<void>, done = ''): Promise<void> => {
    setBusy(true)
    setProblem('')
    setSaid('')
    try {
      await action?.()
      setKept(await faceHost.memory(name, id))
      if (action !== undefined) setDraft(undefined)
      setSaid(done)
    } catch (error) {
      if (error instanceof MemoryChanged) {
        // The next Save is made to what is there now.
        await faceHost.memory(name, id).then(setKept, () => undefined)
        setProblem(CHANGED)
      } else {
        setProblem(error instanceof Error ? error.message : NO_ANSWER)
      }
    } finally {
      setBusy(false)
    }
  }

  const leave = useRef<() => void>()
  useEffect(() => {
    // Not over a file that the user has just been told of.
    leave.current = isTyped && !busy && problem !== CHANGED
      ? () => { void faceHost.keepMemory(name, id, { text: draft, version: kept.version }).catch(() => undefined) }
      : undefined
  })
  // The dropdown is gone with a press beside it or Escape, and the field with it.
  useEffect(() => () => { leave.current?.() }, [])

  return (
    <details
      className={css.memory}
      onToggle={(event) => {
        const isOpen = event.currentTarget.open
        setOpen(isOpen)
        // What is typed is still there, and belongs to the text it was made from.
        if (isOpen && !isTyped) void run()
      }}
    >
      <summary aria-label={label}>{title}</summary>
      {open && (
        <div className={css.inside}>
          {more === undefined ? purpose : <HelpHint about={label} text={more}>{purpose}</HelpHint>}
          {kept !== null && (
            <>
              <textarea
                className={look.text}
                rows={8}
                maxLength={MEMORY_CAPS[name]}
                aria-label={label}
                aria-describedby={hintId}
                placeholder={empty}
                value={draft ?? kept.text}
                readOnly={busy}
                onChange={(event) => {
                  const { value } = event.target
                  setDraft(value === kept.text ? undefined : value)
                  setSaid('')
                }}
              />
              <div className={css.buttons}>
                <button
                  type="button"
                  className="cc-action"
                  aria-label={`Save ${label}`}
                  disabled={!isTyped || busy}
                  onClick={() => { if (isTyped) void run(() => faceHost.keepMemory(name, id, { text: draft, version: kept.version }), 'Saved') }}
                >
                  Save
                </button>
                {isTyped && (
                  <button
                    type="button"
                    className="cc-action"
                    aria-label={`Undo ${label}`}
                    disabled={busy}
                    onClick={() => {
                      setDraft(undefined)
                      setProblem('')
                    }}
                  >
                    Undo
                  </button>
                )}
                <button
                  type="button"
                  className="cc-action"
                  data-sure={sure || undefined}
                  aria-label={sure ? `Clear ${label} for good` : `Clear ${label}`}
                  title={name === 'diary' ? 'Also the older lines that are kept in a file beside it' : undefined}
                  disabled={busy}
                  onBlur={() => { setSure(false) }}
                  onClick={() => {
                    setSure(!sure)
                    if (sure) void run(() => faceHost.clearMemory(name, id), 'Cleared')
                  }}
                >
                  {sure ? 'Clear for good' : 'Clear'}
                </button>
                <span role="status">{said}</span>
              </div>
            </>
          )}
          {problem !== '' && <div className="cc-voice-notice" role="alert">{problem}</div>}
        </div>
      )}
    </details>
  )
}
