/**
 * The keys a phone's keyboard does not have, in a row under a terminal's screen, which
 * is right above that keyboard while it is up.
 */
import type { ReactElement } from 'react'
import type { TermKey } from './terminal-session.tsx'

const KEYS: readonly { readonly key: TermKey; readonly text: string; readonly name: string }[] = [
  { key: 'escape', text: 'Esc', name: 'Escape' },
  { key: 'tab', text: 'Tab', name: 'Tab' },
  { key: 'backTab', text: '\u21E7Tab', name: 'Shift and Tab' },
  { key: 'interrupt', text: 'Ctrl C', name: 'Control and C' },
  { key: 'left', text: '\u2190', name: 'Left' },
  { key: 'up', text: '\u2191', name: 'Up' },
  { key: 'down', text: '\u2193', name: 'Down' },
  { key: 'right', text: '\u2192', name: 'Right' },
]

/**
 * The row.
 * @param props.onPress - presses a key in the terminal.
 * @returns the buttons. None of them takes the focus, which would close the keyboard.
 */
export function TerminalKeys({ onPress }: { onPress: (key: TermKey) => void }): ReactElement {
  return (
    <div className="cc-term-keys" role="group" aria-label="Keys for the terminal">
      {KEYS.map(({ key, text, name }) => (
        <button
          key={key}
          type="button"
          aria-label={name}
          onMouseDown={(event) => { event.preventDefault() }}
          onClick={() => { onPress(key) }}
        >
          {text}
        </button>
      ))}
    </div>
  )
}
