/**
 * A list that grows at its end and stays there, until the reader scrolls away from it.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/** How close to its end a list counts as being read there, in CSS pixels. */
const FOLLOW_PX = 24

/** What the list and the button back to its end need. */
export interface FollowEnd<Element extends HTMLElement> {
  /** The element that scrolls. */
  readonly ref: RefObject<Element>
  /** Its scroll handler. */
  readonly onScroll: () => void
  /** Whether the reader has scrolled away, so that there is a use for the button. */
  readonly behind: boolean
  /** Go back to the end. */
  readonly toEnd: () => void
}

/**
 * Keep a list at its end.
 * @param contents - what is in it; a change is what moves its end.
 * @returns what the list and its button need.
 */
export function useFollowEnd<Element extends HTMLElement>(...contents: readonly unknown[]): FollowEnd<Element> {
  const ref = useRef<Element>(null)
  /** Whether the reader is at the end, and so wants to stay there. */
  const following = useRef(true)
  /** Where the list was last scrolled to. */
  const top = useRef(0)
  const [behind, setBehind] = useState(false)

  const toEnd = (): void => {
    const list = ref.current
    if (list === null) return
    list.scrollTop = list.scrollHeight
    top.current = list.scrollTop
  }

  useLayoutEffect(() => { if (following.current) toEnd() }, contents)

  // The list also changes height by what stands around it, in a window that is
  // resized, and with a view that is hidden and shown again.
  useEffect(() => {
    const list = ref.current
    if (list === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (following.current) toEnd() })
    observer.observe(list)
    return () => { observer.disconnect() }
  }, [])

  const onScroll = (): void => {
    const list = ref.current
    if (list === null) return
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_PX
    // Only a move up leaves the end. The event comes a frame after the scrolling,
    // and the list can have grown or been narrowed in between.
    const left = list.scrollTop < top.current
    top.current = list.scrollTop
    if (atEnd || left) following.current = atEnd
    else if (following.current) toEnd()
    setBehind(!following.current)
  }

  return { ref, onScroll, behind, toEnd }
}
