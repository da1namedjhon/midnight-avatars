/** The moment for which no button of a request does anything once the requests on show have changed (`AskCards` in `VoiceTalk.tsx`), without waiting for it. */

const now = performance.now.bind(performance)
let ahead = 0

/**
 * Let time go by, for the page's own clock only.
 * @param ms - how much; left out, as long as that moment.
 */
export function passMoment(ms = 700): void {
  ahead += ms
  performance.now = () => now() + ahead
}
