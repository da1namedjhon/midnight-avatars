/**
 * What a face is called, and the colour its name is written in.
 *
 * A face that nobody has named gets one of the names below, and every face a colour from the palette.
 * What is chosen depends on its id and on the faces there are, so that no two are called the same or
 * have colours that are hard to tell apart. Whoever asks keeps the answer: asked again among other
 * faces, it could be another one.
 *
 * @module avatar/names
 */

/** What a face was given when it was new. */
export interface Given {
  readonly name: string
  /** As `#rrggbb`. */
  readonly colour: string
}

/** The most characters of a name. */
export const NAME_CAP = 20

/** Letters of any script with their accents, digits, and what stands between the parts of a name; at least one letter or digit. */
const NAME = /^(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} .'\u2019-]+$/u

/** Short, for nobody in particular, and none like another. */
const NAMES = [
  'Arlo', 'Brin', 'Cael', 'Davin', 'Elow', 'Fenn', 'Galen', 'Hollis', 'Isla', 'Jorin', 'Kestrel', 'Liora', 'Maren', 'Niall', 'Odell', 'Pell',
  'Quill', 'Rowan', 'Sable', 'Tamsin', 'Ulric', 'Veda', 'Wren', 'Xanthe', 'Yara', 'Zephy', 'Ansel', 'Cosmo', 'Dalia', 'Ember', 'Juno', 'Tobin',
] as const

/** All of them readable on the dark page, and none near the amber of a warning or the red of an error. */
const COLOURS = [
  '#5b9dff', '#3fd6c1', '#b48cff', '#ff7ac6', '#7ddc5a', '#d6e04a', '#7fd4ff', '#e3a9ff', '#d9a07a', '#c5ccd6', '#9dffe0', '#ffe9b0',
] as const

/**
 * A name as the user has written it.
 * @param text - the text, as it came from anywhere; '' is none.
 * @returns the name without superfluous spaces, or undefined when it cannot be one.
 */
export function nameOf(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined
  const name = text.normalize('NFC').replace(/\p{Zs}+/gu, ' ').replace(/^ | $/g, '')
  return name === '' || (NAME.test(name) && [...name].length <= NAME_CAP) ? name : undefined
}

/**
 * A colour as it was saved.
 * @param text - the text, as it came from anywhere.
 * @returns the colour, or undefined when it is not written as `#rrggbb`.
 */
export function colourOf(text: unknown): string | undefined {
  return typeof text === 'string' && /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : undefined
}

/** The entries of a list, beginning at the one that an id stands for. */
function from<T>(list: readonly T[], id: string): readonly T[] {
  const at = Number.parseInt(id, 16) % list.length
  return [...list.slice(at), ...list.slice(0, at)]
}

/**
 * Choose a name for a face.
 * @param id - the face, a hexadecimal number.
 * @param taken - the names of the others.
 * @returns one that none of them has.
 */
export function giveName(id: string, taken: readonly string[]): string {
  const used = new Set(taken.map(name => name.toLowerCase()))
  const names = from(NAMES, id)
  for (let round = 1; ; round += 1) {
    const free = names.map(name => round === 1 ? name : `${name} ${round}`).find(name => !used.has(name.toLowerCase()))
    if (free !== undefined) return free
  }
}

/** How far two colours are from one another. */
function between(one: string, other: string): number {
  const part = (colour: string, at: number): number => Number.parseInt(colour.slice(at, at + 2), 16)
  return Math.hypot(...[1, 3, 5].map(at => part(one, at) - part(other, at)))
}

/**
 * Choose a colour for the name of a face.
 * @param id - the face, a hexadecimal number.
 * @param taken - the colours of the others.
 * @returns the one of the palette that is least like any of them.
 */
export function giveColour(id: string, taken: readonly string[]): string {
  const apart = (colour: string): number => Math.min(...taken.map(other => between(colour, other)))
  return from(COLOURS, id).reduce((best, colour) => apart(colour) > apart(best) ? colour : best)
}
