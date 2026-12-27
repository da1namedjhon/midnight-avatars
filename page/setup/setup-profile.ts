/**
 * How much the PC is to do, as the setup page holds it: Balanced or Full.
 *
 * It is no setting of its own, but another view of how many pictures of the lips are drawn (`voice-settings.ts`), so the page and the voice settings
 * always agree. As long as nobody has chosen, that setting is missing in the record of this browser, and the proposal for this PC stands on the page.
 * The press that installs the face or ends the setup makes it the choice, so it also holds for whoever has never touched the question. What was chosen
 * once is never changed by a proposal.
 *
 * Whoever had the face before there was this question keeps what they have, which is Full: nothing is proposed over it.
 */

import { isRemotePage } from '../remote-page.ts'
import type { Profile, ProfileId, SetupState } from '../setup-host.ts'
import { useVoiceRecord } from '../VoiceControls.tsx'
import type { LipPictures } from '../voice-settings.ts'
import { isComing } from './setup-desk.ts'

const PICTURES: Readonly<Record<ProfileId, LipPictures>> = { balanced: 'fewer', full: 'auto' }

export interface SetupProfile {
  /** What fits this PC, and why. */
  readonly advice: Profile
  /** The one that stands on the page: chosen, or proposed. */
  readonly chosen: ProfileId
  readonly choose: (id: ProfileId) => void
  /** Make what is only proposed the choice. */
  readonly settle: () => void
}

/**
 * Hold it for as long as the page is there.
 * @param state - the setup.
 * @returns it; undefined where this PC cannot have the face, and on the phone, which draws no lips.
 */
export function useSetupProfile({ isDone, parts, profile: advice }: SetupState): SetupProfile | undefined {
  const { settings: { lipPictures }, update } = useVoiceRecord()
  if (advice === undefined || isRemotePage()) return undefined
  const face = parts.find(({ id }) => id === 'face')
  const isFromBefore = isDone && face !== undefined && (face.state === 'there' || isComing(face))
  const proposed = isFromBefore ? 'full' : advice.best
  const choose = (id: ProfileId): void => { update({ lipPictures: PICTURES[id] }) }
  return {
    advice,
    chosen: lipPictures === undefined ? proposed : lipPictures === 'fewer' ? 'balanced' : 'full',
    choose,
    settle: () => { if (lipPictures === undefined && !isFromBefore) choose(proposed) },
  }
}
