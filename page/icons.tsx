/**
 * The page's icons, as inline SVG in the colour of the text around them.
 */

import type { ReactElement } from 'react'

/** How far round the wheel each tooth stands, in degrees. */
const TEETH = [0, 45, 90, 135, 180, 225, 270, 315]

/**
 * A cogwheel, for settings.
 * @returns the icon, 16 pixels wide.
 */
export function GearIcon(): ReactElement {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" aria-hidden="true">
      <circle cx={8} cy={8} r={4.4} />
      <circle cx={8} cy={8} r={1.7} />
      {TEETH.map(turn => <path key={turn} d="M8 3.4V1.6" transform={`rotate(${turn} 8 8)`} />)}
    </svg>
  )
}

/**
 * A headset, for voice.
 * @returns the icon, 16 pixels wide.
 */
export function HeadsetIcon(): ReactElement {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" aria-hidden="true">
      <path d="M2.75 9.25v-1.5a5.25 5.25 0 0 1 10.5 0v1.5" />
      <rect x={1.25} y={8.5} width={3} height={4.5} rx={1.5} fill="currentColor" stroke="none" />
      <rect x={11.75} y={8.5} width={3} height={4.5} rx={1.5} fill="currentColor" stroke="none" />
      <path d="M13.25 13a2 2 0 0 1-2 2h-2" />
    </svg>
  )
}
