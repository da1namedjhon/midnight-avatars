// @vitest-environment jsdom
// What every part of the page shares: whether it is on show, and the one kind of note.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { Note, setPanel, subscribePanel, usePanel } from '../../page/shell.tsx'

afterEach(() => {
  cleanup()
  setPanel('none')
})

describe('the shared note', () => {
  it('announces an error and carries no dismiss control of its own', () => {
    const view = render(<Note tone="error">The server did not answer</Note>)

    const note = view.getByRole('alert')
    expect(note.className).toBe('cc-note is-error')
    expect(note.textContent).toBe('The server did not answer')
    expect(view.queryByRole('button')).toBeNull()
  })

  it('announces a notice as a status and dismisses when it can be cleared', () => {
    const cleared = vi.fn()
    const view = render(<Note tone="notice" onDismiss={cleared}>Saved · 4.2 KB</Note>)

    const note = view.getByRole('status')
    expect(note.className).toBe('cc-note is-notice')
    const dismiss = view.getByRole('button', { name: 'Dismiss' })

    fireEvent.click(dismiss)

    expect(cleared).toHaveBeenCalledTimes(1)
  })
})

describe('what is on show', () => {
  function Shown(): ReactElement {
    return <p>{usePanel()}</p>
  }

  it('is told to the parts of the page and to those outside of it, once for each change', () => {
    const outside = vi.fn()
    const stop = subscribePanel(outside)
    render(<Shown />)
    expect(screen.getByText('none')).toBeTruthy()
    act(() => { setPanel('voice') })
    act(() => { setPanel('voice') })
    expect(screen.getByText('voice')).toBeTruthy()
    stop()
    act(() => { setPanel('none') })
    expect(outside.mock.calls).toEqual([['voice']])
  })
})
