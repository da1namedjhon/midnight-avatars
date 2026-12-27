/**
 * The rarer controls of the voice column, under one button.
 *
 * The menu lies over the conversation: one with a place of its own would take its
 * height from there every time it opens.
 */

import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'

/** Space between the button and the menu, in CSS pixels. */
const GAP_PX = 6

/**
 * The button.
 * @param props.open - whether the menu is on show.
 * @param props.onToggle - opens or closes it.
 * @param props.anchor - receives the button, which the menu hangs from and gives the keyboard back to.
 * @returns the button.
 */
export function DockMenuButton({ open, onToggle, anchor }: {
  open: boolean
  onToggle: () => void
  anchor: RefObject<HTMLButtonElement | null>
}): ReactElement {
  return (
    <button
      type="button"
      ref={anchor as RefObject<HTMLButtonElement>}
      className={open ? 'cc-action is-on' : 'cc-action'}
      title="More voice controls"
      aria-expanded={open}
      onClick={onToggle}
    >
      More
    </button>
  )
}

/**
 * The menu. It has the keyboard while it is open. Escape and a press elsewhere close it.
 * @param props.anchor - the button it hangs from.
 * @param props.onClose - closes it.
 * @param props.children - its controls.
 * @returns the menu.
 */
export function DockMenu({ anchor, onClose, children }: {
  anchor: RefObject<HTMLButtonElement | null>
  onClose: () => void
  children: ReactNode
}): ReactElement {
  const box = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const [menu, button] = [box.current, anchor.current]
    const column = menu?.offsetParent
    if (menu === null || button === null || column == null) return
    const place = (): void => {
      const [on, from] = [column.getBoundingClientRect(), button.getBoundingClientRect()]
      // Upwards, where the conversation is.
      menu.style.bottom = `${on.bottom - from.top + GAP_PX}px`
      menu.style.right = `${on.right - from.right}px`
    }
    place()
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('resize', place) }
  }, [anchor])

  useEffect(() => { box.current?.querySelector('button')?.focus() }, [])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
      anchor.current?.focus()
    }
    const onPress = (event: PointerEvent): void => {
      const { target } = event
      if (!(target instanceof Node) || box.current?.contains(target) === true || anchor.current?.contains(target) === true) return
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPress, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onPress, true)
    }
  }, [anchor, onClose])

  return <div ref={box} className="cc-live-menu" role="group" aria-label="More voice controls">{children}</div>
}
