/**
 * Two or three faces that talk with the user together: which ones chance picks, and what they speak with when
 * some have the same voice.
 *
 * Pure: the caller passes the chance.
 *
 * @module avatar/pair
 */

/** What there is to know of a face for this. */
export interface Candidate {
  readonly id: string
  /** The voice it speaks with; '' for the default one. */
  readonly voice: string
}

/** The voice that '' stands for: `VOICE_DEFAULT_VOICE` in `../voice/voice.ts`, which is not asked, because it is a part of its own that may be missing. */
const DEFAULT_VOICE = 'af_heart'

/** The voices of Kokoro that sound best, by their kind: American or British, and a woman or a man. */
const VOICES: Readonly<Record<string, readonly string[]>> = {
  af: ['af_heart', 'af_bella', 'af_nicole', 'af_kore'],
  am: ['am_michael', 'am_fenrir', 'am_puck', 'am_echo'],
  bf: ['bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily'],
  bm: ['bm_george', 'bm_fable', 'bm_lewis', 'bm_daniel'],
}

const nameOf = (voice: string): string => voice === '' ? DEFAULT_VOICE : voice

/**
 * What faces speak with while they talk together. What is saved with them stays as it is: this is the one place that
 * decides about faces with the same voice.
 * @param voices - their own voices, by place; '' for the default one.
 * @returns the voices of this talk, all different. Of several that have the same one the first keeps it, and another gets one of the same kind.
 */
export function voicesFor(voices: readonly string[]): string[] {
  const taken: string[] = []
  return voices.map((voice, index) => {
    const isTaken = taken.includes(nameOf(voice))
    const free = (VOICES[nameOf(voice).slice(0, 2)] ?? VOICES['am'] ?? []).filter(one => !taken.includes(one))
    // Rather not the one of a face behind it, which would then need another one too.
    const later = voices.slice(index + 1).map(nameOf)
    const given = isTaken ? free.find(one => !later.includes(one)) ?? free[0] ?? voice : voice
    taken.push(nameOf(given))
    return given
  })
}

/**
 * Pick two faces by chance: never the two of now as they are, as many new ones as there can be, and of those pairs
 * one with two voices if there is any. With only two faces they change places.
 * @param faces - the faces there are.
 * @param now - the ids of the two in use; '' for none.
 * @param random - gives a number from 0 up to, but not including, 1.
 * @returns the first and the second, always different; undefined when there are fewer than two.
 */
export function drawPair(faces: readonly Candidate[], now: readonly [string, string], random: () => number): [string, string] | undefined {
  const pairs = faces.flatMap(first => faces.filter(({ id }) => id !== first.id).map(second => ({ first, second })))
    .filter(({ first, second }) => first.id !== now[0] || second.id !== now[1])
  const worth = ({ first, second }: typeof pairs[number]): number =>
    2 * [first, second].filter(({ id }) => !now.includes(id)).length + (nameOf(first.voice) === nameOf(second.voice) ? 0 : 1)
  const best = Math.max(...pairs.map(worth))
  const fit = pairs.filter(pair => worth(pair) === best)
  const drawn = fit[Math.floor(random() * fit.length)]
  return drawn === undefined ? undefined : [drawn.first.id, drawn.second.id]
}

/**
 * Pick three faces by chance, one after the other: rather one that is in none of the places of now, then one that is not in this very place, then one
 * with a voice of its own. So with only three faces they change places.
 * @param faces - the faces there are.
 * @param now - the ids of the three in use; '' for none.
 * @param random - as for {@link drawPair}.
 * @returns the three by place, all different; undefined when there are fewer.
 */
export function drawThree(faces: readonly Candidate[], now: readonly [string, string, string], random: () => number): [string, string, string] | undefined {
  const drawn: Candidate[] = []
  for (const before of now) {
    const worth = ({ id, voice }: Candidate): number =>
      (now.includes(id) ? 0 : 4) + (id === before ? 0 : 2) + (drawn.some(other => nameOf(other.voice) === nameOf(voice)) ? 0 : 1)
    const left = faces.filter(face => !drawn.includes(face))
    const best = Math.max(...left.map(worth))
    const fit = left.filter(face => worth(face) === best)
    const next = fit[Math.floor(random() * fit.length)]
    if (next === undefined) return undefined
    drawn.push(next)
  }
  return drawn.map(({ id }) => id) as [string, string, string]
}

/**
 * Pick somebody by chance to talk beside others, with a voice that none of them has if there is one.
 * @param faces - the faces there are.
 * @param there - the ids of those that are there.
 * @param random - as for {@link drawPair}.
 * @returns the id of the new one; undefined when there is no other.
 */
export function drawBeside(faces: readonly Candidate[], there: readonly string[], random: () => number): string | undefined {
  const others = faces.filter(({ id }) => !there.includes(id))
  const voices = there.map(one => nameOf(faces.find(({ id }) => id === one)?.voice ?? ''))
  const apart = others.filter(face => !voices.includes(nameOf(face.voice)))
  const fit = apart.length > 0 ? apart : others
  return fit[Math.floor(random() * fit.length)]?.id
}

/**
 * Pick faces by chance in place of those of now: another one, or as many as talk together, but no more than there are.
 * @param faces - the faces there are.
 * @param now - the ids of those in use, by place; '' for none.
 * @param random - as for {@link drawPair}.
 * @returns the new ones by place, all different; undefined when there is nothing to choose from.
 */
export function drawOthers(faces: readonly Candidate[], now: readonly string[], random: () => number): string[] | undefined {
  const [first = '', second = '', third = ''] = now
  if (faces.length < 2) return undefined
  if (Math.min(now.length, faces.length) > 2) return drawThree(faces, [first, second, third], random)
  if (now.length > 1) return drawPair(faces, [first, second], random)
  const others = faces.filter(({ id }) => id !== first)
  const next = others[Math.floor(random() * others.length)]
  return next === undefined ? undefined : [next.id]
}
