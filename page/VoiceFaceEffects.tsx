/**
 * The canvas over the talking face with what drifts there (`voice-face-effects.ts`).
 *
 * It lies over the still picture and the moving face alike and knows neither: it has a
 * clock and a canvas of its own, and the face is not drawn anew for it. It takes no press
 * and says nothing to a screen reader. There is no canvas while the face has no effect, or while
 * the computer has too much to draw (`voice-face-ease.ts`).
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { PLAIN, useFaceEase } from './voice-face-ease.ts'
import { startFaceDrift } from './voice-face-effects.ts'
import type { FaceDrift } from './voice-face-effects.ts'
import type { FaceInfo } from './voice-face-host.ts'
import css from './VoiceFace.module.css'

const REDUCED = '(prefers-reduced-motion: reduce)'

/**
 * What drifts over a face. It stays the same element when the face or its effect changes, so that one can go over
 * into the other.
 * @param props.face - the face.
 * @param props.seen - whether it can be seen; nothing runs otherwise.
 * @returns the canvas, or null while there is nothing on it.
 */
export function FaceEffects({ face, seen }: { face: FaceInfo; seen: boolean }): ReactElement | null {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const drift = useRef<FaceDrift | null>(null)
  /** Whether there is a canvas. After its last effect it stays until that has gone. */
  const [there, setThere] = useState(false)
  const spares = useFaceEase() >= PLAIN
  const effect = spares ? '' : face.effect
  if (effect !== '' && !there) setThere(true)

  useEffect(() => {
    const own = canvas.current
    if (own === null) return
    const started = startFaceDrift({
      canvas: own,
      still: () => reduced.matches,
      onGone: () => { setThere(false) },
      now: () => performance.now(),
      random: () => Math.random(),
      requestFrame: handler => requestAnimationFrame(handler),
      cancelFrame: (id) => { cancelAnimationFrame(id) },
    })
    if (started === null) return
    const reduced = window.matchMedia(REDUCED)
    drift.current = started
    const size = new ResizeObserver(() => { started.size(own.clientWidth, own.clientHeight, window.devicePixelRatio) })
    size.observe(own)
    reduced.addEventListener('change', started.renew)
    own.addEventListener('contextrestored', started.renew)
    return () => {
      own.removeEventListener('contextrestored', started.renew)
      reduced.removeEventListener('change', started.renew)
      size.disconnect()
      started.stop()
      drift.current = null
    }
  }, [there])

  useEffect(() => { drift.current?.show(effect, face) }, [there, face, effect])

  useEffect(() => {
    const turn = (): void => { drift.current?.run(seen && document.visibilityState === 'visible') }
    turn()
    document.addEventListener('visibilitychange', turn)
    return () => { document.removeEventListener('visibilitychange', turn) }
  }, [there, seen])

  return there ? <canvas ref={canvas} className={css.drift} aria-hidden="true" /> : null
}
