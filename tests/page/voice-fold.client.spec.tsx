// @vitest-environment jsdom
// The two pieces that keep the voice settings short: what is folded away, and what is explained only when it is asked for.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Fold } from '../../page/VoiceFold.tsx'
import { HelpHint } from '../../page/VoiceHelpHint.tsx'

afterEach(cleanup)

describe('Fold', () => {
  it('is closed at first, and keeps what was typed in it when it is closed again', () => {
    render(<Fold title="Microphone" note="Not connected" tone="wrong"><input aria-label="Name" /></Fold>)
    const head = screen.getByRole('button', { name: /Microphone/ })
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText('Name')).toBeNull()
    expect(screen.getByText('Not connected').dataset.tone).toBe('wrong')
    fireEvent.click(head)
    expect(head.getAttribute('aria-expanded')).toBe('true')
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' })
    expect(document.getElementById(head.getAttribute('aria-controls') ?? '')?.contains(field)).toBe(true)
    fireEvent.change(field, { target: { value: 'typed' } })
    fireEvent.click(head)
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(head)
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('typed')
  })
})

describe('HelpHint', () => {
  it('shows the explanation at a press, and takes it away at the next', () => {
    render(<HelpHint about="the pause" text="How long you may be silent."><label>Pause <input /></label></HelpHint>)
    const ask = screen.getByRole('button', { name: 'About the pause' })
    expect(ask.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('How long you may be silent.')).toBeNull()
    fireEvent.click(ask)
    expect(ask.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(ask.getAttribute('aria-controls') ?? '')?.textContent).toBe('How long you may be silent.')
    fireEvent.click(ask)
    expect(screen.queryByText('How long you may be silent.')).toBeNull()
  })
})
