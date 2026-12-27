/**
 * How many pictures of the lips are drawn, in the group Avatar of the voice settings, and the lip report beside it
 * (`voice-face-report.ts`), for when they do not move as they should.
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { faceEase } from './voice-face-ease.ts'
import { getFaceFull } from './voice-face-full.ts'
import { chipName } from './voice-face-paint.ts'
import { faceReport } from './voice-face-report.ts'
import { pageFace } from './voice-face.ts'
import { lipPicturesOf } from './voice-settings.ts'
import type { LipPictures } from './voice-settings.ts'
import { useVoiceRecord } from './VoiceControls.tsx'
import { HelpHint } from './VoiceHelpHint.tsx'

const OPTIONS: readonly { readonly value: LipPictures; readonly text: string }[] = [
  { value: 'auto', text: 'Automatic' },
  { value: 'all', text: 'All, for a fast graphics card' },
  { value: 'fewer', text: 'Fewer, for a slower one' },
]
const HINT = 'Automatic draws fewer pictures of the lips when the graphics card is too slow for all of them. '
  + 'Fewer is less smooth and easier on the card, also while you play a game.'
/** For how long the button says that it has copied. */
const COPIED_MS = 1_500

/**
 * The choice and the button.
 * @returns both.
 */
export function LipRows(): ReactElement {
  const { settings, update } = useVoiceRecord()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  // Absent on a page that is not secure, whatever the types say.
  const clipboard = (navigator as { clipboard?: Clipboard }).clipboard
  const copy = (to: Clipboard): void => {
    const text = faceReport.text({
      pictures: lipPicturesOf(settings), chip: chipName(), view: pageFace.view(), full: getFaceFull()?.way,
      step: faceEase.step(), times: faceEase.times(),
    })
    void to.writeText(text).then(() => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => { setCopied(false) }, COPIED_MS)
    }, () => undefined)
  }
  return (
    <>
      <HelpHint about="Lip pictures" text={HINT}>
        <label className="cc-voice-row">
          <span className="cc-voice-label">Lip pictures</span>
          <select
            className="cc-term-pick"
            value={lipPicturesOf(settings)}
            onChange={(event) => { update({ lipPictures: OPTIONS.find(({ value }) => value === event.target.value)?.value ?? 'auto' }) }}
          >
            {OPTIONS.map(({ value, text }) => <option key={value} value={value}>{text}</option>)}
          </select>
        </label>
      </HelpHint>
      {clipboard !== undefined && (
        <HelpHint about="the lip report" text="Numbers about the last sentences, for when the lips do not move. It holds no words and no names, and it goes only where you paste it.">
          <button type="button" className="cc-action" onClick={() => { copy(clipboard) }}>{copied ? 'Copied' : 'Copy lip report'}</button>
        </HelpHint>
      )}
    </>
  )
}
