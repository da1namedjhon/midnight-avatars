// Which speech recognition a browser has, under which of its two names.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserRecognizerConstructor } from '../../page/voice-browser-recognizer.ts'

class FakeRecognizer {}

afterEach(() => { vi.unstubAllGlobals() })

describe('the recognizer lookup', () => {
  it('finds the standard constructor', () => {
    vi.stubGlobal('window', { SpeechRecognition: FakeRecognizer })
    expect(browserRecognizerConstructor()).toBe(FakeRecognizer)
  })

  it('falls back to the prefixed one', () => {
    vi.stubGlobal('window', { webkitSpeechRecognition: FakeRecognizer })
    expect(browserRecognizerConstructor()).toBe(FakeRecognizer)
  })

  it('finds nothing in a browser without the API', () => {
    vi.stubGlobal('window', {})
    expect(browserRecognizerConstructor()).toBeUndefined()
  })
})
