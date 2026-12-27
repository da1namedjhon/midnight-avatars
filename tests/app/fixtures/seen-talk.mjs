// The talk as it is, except that a check can see what the app has given it: `verify-app.mjs` puts this in its place.
import * as talk from '../../../server/talk/voice-agent.ts'

export * from '../../../server/talk/voice-agent.ts'
/** What the last start was given. */
export const given = {}
export function apply(context, config, takeBackTrust, inTheWay) {
  Object.assign(given, { config, takeBackTrust })
  return talk.apply(context, config, takeBackTrust, inTheWay)
}
