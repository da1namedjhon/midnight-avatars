/**
 * What the setup page knows and what it does: the last answer of the server, the presses, and when it looks again.
 *
 * It looks once a second for as long as something is under way and somebody sees the page, and once when the window gets the
 * keyboard back, because the user may have been in Claude Code's window or in its installer. Presses go out one at a time. After one
 * that was refused it looks as well, because a part of it may have been done. An answer that is overtaken by the one to a later
 * request is dropped, so nothing on the page goes back to what it was.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AppGone, setupHost } from '../setup-host.ts'
import type { Avatar, Part, SetupState } from '../setup-host.ts'

/** How long between two looks. */
const LOOK_AGAIN_MS = 1_000

/** The buttons that send something. */
export type Press = 'install' | 'stop' | 'remove' | 'prepareWindows' | 'lookForClaude' | 'useClaude' | 'useKey' | 'openClaude' | 'installClaude' | 'tryClaude' | 'finish'

export interface SetupDesk {
  readonly state: SetupState
  /** Why there is no news, as a sentence; '' when the app answers. */
  readonly trouble: string
  /** The last press that was refused, and why; null once something was pressed again. */
  readonly refusal: { readonly press: Press; readonly says: string } | null
  /** The press that waits for its answer. Another one does nothing meanwhile. */
  readonly pressing: Press | null
  /**
   * Press something.
   * @param name - what.
   * @param send - its request.
   * @returns whether it was done.
   */
  readonly press: (name: Press, send: () => Promise<SetupState>) => Promise<boolean>
  /** Look now. */
  readonly look: () => void
}

/**
 * Whether anything changes without a press.
 * @param state - how everything stands.
 * @returns whether parts or avatars are being fetched, Windows is setting something up for one, or Claude Code is being tried or looked for.
 */
export function isUnderWay(state: SetupState): boolean {
  return state.claude.terminal === 'trying' || state.claude.search === 'running' || isAnyComing(state) || state.parts.some(part => part.isPreparing === true)
}

/** Whether any part or avatar is on its way, or the HD of one. */
export const isAnyComing = ({ parts, avatars }: SetupState): boolean => parts.some(isComing) || avatars.list.some(one => isComing(one) || isHdComing(one))

/** Whether the HD of an avatar is on its way that is there already. */
export const isHdComing = ({ hd }: Avatar): boolean => hd !== undefined && isComing(hd)

/** Whether a part or an avatar is on its way. */
export const isComing = ({ state }: { state: Part['state'] | Avatar['state'] }): boolean =>
  state === 'waiting' || state === 'fetching' || state === 'unpacking' || state === 'installing'

const inWords = (error: unknown): string => error instanceof Error ? error.message : String(error)

const isSeen = (): boolean => document.visibilityState !== 'hidden'
const onSeen = (listener: () => void): () => void => {
  document.addEventListener('visibilitychange', listener)
  return () => { document.removeEventListener('visibilitychange', listener) }
}

/**
 * Hold the setup for as long as its page is there.
 * @param first - the answer that is known already.
 * @param isOld - whether that is from some time ago, so that it is looked at again at once.
 * @returns it.
 */
export function useSetup(first: SetupState, isOld: boolean): SetupDesk {
  const [state, setState] = useState(first)
  const [trouble, setTrouble] = useState('')
  const [refusal, setRefusal] = useState<SetupDesk['refusal']>(null)
  const [pressing, setPressing] = useState<Press | null>(null)
  /** How many requests were sent, which one the page shows, and what is out. */
  const book = useRef({ sent: 0, shown: 0, isLooking: false, isPressing: false, isGone: false }).current
  const seen = useSyncExternalStore(onSeen, isSeen)

  /** Send a request, and show its answer unless a later one is on show. */
  const take = async (send: () => Promise<SetupState>): Promise<void> => {
    book.sent += 1
    const number = book.sent
    const next = await send()
    if (book.isGone || number < book.shown) return
    book.shown = number
    setState(next)
    setTrouble('')
  }

  const look = (): void => {
    // The answer to a press is newer than what a look at the same time would find.
    if (book.isLooking || book.isPressing) return
    book.isLooking = true
    const number = book.sent + 1
    take(setupHost.look).catch((error: unknown) => {
      if (!book.isGone && number > book.shown) setTrouble(inWords(error))
    }).finally(() => { book.isLooking = false })
  }

  const press: SetupDesk['press'] = async (name, send) => {
    if (book.isPressing) return false
    book.isPressing = true
    setPressing(name)
    setRefusal(null)
    let isRefused = false
    try {
      await take(send)
      return true
    } catch (error) {
      isRefused = !book.isGone && !(error instanceof AppGone)
      if (isRefused) setRefusal({ press: name, says: inWords(error) })
      else if (!book.isGone) setTrouble(inWords(error))
      return false
    } finally {
      book.isPressing = false
      if (!book.isGone) setPressing(null)
      if (isRefused) look()
    }
  }

  useEffect(() => {
    book.isGone = false
    if (isOld) look()
    window.addEventListener('focus', look)
    return () => {
      book.isGone = true
      window.removeEventListener('focus', look)
    }
  }, [])

  const wasSeen = useRef(seen)
  useEffect(() => {
    if (seen && !wasSeen.current) look()
    wasSeen.current = seen
  }, [seen])

  const isBusy = seen && isUnderWay(state)
  useEffect(() => {
    if (!isBusy) return
    const timer = setInterval(look, LOOK_AGAIN_MS)
    return () => { clearInterval(timer) }
  }, [isBusy])

  return { state, trouble, refusal, pressing, press, look }
}
