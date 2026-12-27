/**
 * How a request for permission is said, and which one can be settled by a spoken yes.
 *
 * The host says it itself, in fixed words, because a model could leave something out or call it something else, by mistake or because a page has
 * told it to. What the user hears is then all that they agree to. So a yes can only count where the words are the whole request: a short
 * command of plain characters, one file in the folder of the work, a search, or a web address that carries nothing. In anything else there is
 * something that a voice leaves out or nobody can follow by ear, such as quotes, `-D` beside `-d`, or a long row of digits. That is on the screen, and
 * takes a button. So does a file with a part of its path that begins with a dot: such files, those of Git and of Claude Code among them, can hold
 * commands that run later by themselves, and nothing of that is heard.
 *
 * The page turns a text into speech in its own way: an address becomes the word "link", and signs that no voice has a word for are dropped. So the
 * signs that make a difference are spelled out here, and the spaces beside them: no two different commands are said with the same words, other than by
 * capital letters. Words that sound the same, such as "color" and "colour", or "part 2" and "part2", are told apart only on the screen.
 *
 * Pure.
 *
 * @module talk/spoken-request
 */

import { posix, win32 } from 'node:path'
import { text } from './worker-text.ts'

/** A request in words. */
export interface SpokenRequest {
  /** What the worker wants to do, to go on after "wants to". */
  what: string
  /** With what: the exact command, file, words or address. Undefined when it cannot be said, so that it takes a button. */
  exactly: string | undefined
}

/** The most characters that somebody can follow by ear, the most of them that may be digits, and the most there may be once the signs are spelled out. */
const MAX_CHARS = 120
const MAX_DIGITS = 20
const MAX_SPOKEN = 240
/** What a command, a file or an address may be made of. None of it joins commands or fills anything in. */
const PLAIN = /^[A-Za-z0-9 ._\-/\\:=,@]+$/
/** What the words of a search may be made of: everything that a voice can say, and of the quotes only the apostrophe in a word. */
const SAYABLE = /^(?:[\p{L}\p{M}\p{N} ._\-/\\:=,@;!?()%$€£&+]|(?<=\p{L})'(?=\p{L}))+$/u
/** An option such as `-D`, which sounds like `-d`. */
const CAPITAL_OPTION = /(?<!\S)-(?!-)[A-Za-z0-9]*[A-Z]/
/** What a call of a shell may have beside the command. Anything else could change what the command does, and nobody would hear of it. */
const SHELL_FIELDS: ReadonlySet<string> = new Set(['command', 'description', 'timeout', 'run_in_background'])

/** The names of the signs that are spelled out. A hyphen at the beginning of a word, as in `-rf`, is a "dash", and one inside of it is a "hyphen". */
const NAMES: Readonly<Record<string, string>> = { '\\': 'backslash', '/': 'slash', _: 'underscore', ':': 'colon', '=': 'equals', '@': 'at', '.': 'dot', '-': 'dash', ',': 'comma' }
const SPOKEN_NAMES: ReadonlySet<string> = new Set([...Object.values(NAMES), 'hyphen', 'space'])
/** Such a name in the text itself, which would be heard as the sign. */
const NAME_AS_WORD = new RegExp(`(?<![a-z])(?:${[...SPOKEN_NAMES].join('|')})(?![a-z])`, 'i')
/** The signs in a command, a file or an address. */
const SPELLED = /[\\/_:=@.,-]/g
/** A space beside one of them, which is said: `build /usr` is not `build/usr`. Before a `-rf` it is not, since the "dash" tells of it, but between two dashes. */
const SPACE_BY_A_SIGN = / (?=[\\/_:=@.,])|(?<=[\\/_:=@.,-]) (?!-)|(?<=(?<![^ ])-+) (?=-)/g
const HYPHEN_IN_A_WORD = /(?<!(?<![^ ])-*)-/g
/** The signs in the words of a search. A dot and a hyphen inside a word stay as people write them, and so does a comma before a space. The dot after `www` does not. */
const SPELLED_IN_SEARCH = /[\\/_:=@]|(?<![\p{L}\p{N}])[.-]|[.-](?![\p{L}\p{N}])|(?<=(?<![\p{L}\p{N}])www)\.|,(?! |$)/giu

/** The most that a text may come to by {@link mostSounds}. The voice takes 510 signs of sound writing in one piece, and leaves out what is over that without a word. */
const MAX_SOUNDS = 490

/**
 * How many signs of sound writing a text can come to at the most, with what the page speaks in one piece with it left out. An ordinary word has about one to
 * a letter. But the voice spells out what it cannot read, and says "xi" as "Roman eleven".
 */
function mostSounds(words: string): number {
  return words.split(' ').reduce((sum, word) => {
    const letter = SPOKEN_NAMES.has(word) ? 1.5 : /^[ivxlcdm]+$/i.test(word) ? 8 : 5
    return [...word].reduce((most, sign) => most + (/\d/.test(sign) ? 13 : /w/i.test(sign) ? 10 : /[ -~]/.test(sign) && !/[$%&+]/.test(sign) ? letter : 17), sum + 1)
  }, 0)
}

/** A text with those signs as words. */
function named(exact: string, signs: RegExp): string {
  return exact.replace(signs, sign => ` ${NAMES[sign] ?? sign} `).replace(/ +/g, ' ').trim()
}

/** The words of a search the way they have to be written so that all of them are heard. */
function searchInWords(exact: string): string {
  return named(exact, SPELLED_IN_SEARCH)
}

/** Anything else, so that it could be written down again from what is heard; undefined when it could not, as with two spaces in a row. */
function inWords(exact: string): string | undefined {
  if (/^ | {2}| $/.test(exact) || NAME_AS_WORD.test(exact)) return undefined
  return named(exact.replace(SPACE_BY_A_SIGN, ' space ').replace(HYPHEN_IN_A_WORD, ' hyphen '), SPELLED)
}

/** The same for what is short and made of allowed signs only; undefined for anything else. */
function sayable(exact: string | undefined, allowed = PLAIN, spell: (exact: string) => string | undefined = inWords): string | undefined {
  if (exact === undefined || exact.length > MAX_CHARS || exact.trim() === '' || !allowed.test(exact) || (exact.match(/\p{N}/gu) ?? []).length > MAX_DIGITS) return undefined
  const words = spell(exact)
  return words === undefined || words.length > MAX_SPOKEN || mostSounds(words) > MAX_SOUNDS ? undefined : words
}

/** A command, likewise. */
function sayableCommand(command: string | undefined): string | undefined {
  return command === undefined || CAPITAL_OPTION.test(command) ? undefined : sayable(command)
}

/** A file by its path in the folder of the work; undefined when it is not in there, or lies in a hidden place. A link that leads out of the folder is not noticed. */
function fileInside(folder: string, path: string | undefined): string | undefined {
  const isWindows = /^(?:[a-z]:[\\/]|\\\\)/i.test(folder)
  const { isAbsolute, relative } = isWindows ? win32 : posix
  if (path === undefined || !isAbsolute(folder) || !isAbsolute(path)) return undefined
  const inner = relative(folder, path)
  // On Windows a colon in there is no part of a name.
  if (inner === '' || isAbsolute(inner) || (isWindows ? /(?:^|[\\/])\./ : /(?:^|\/)\./).test(inner) || (isWindows && inner.includes(':'))) return undefined
  return isWindows ? inner.replaceAll('\\', '/') : inner
}

/** A web address without its scheme; undefined for one that carries something beside the place of the page. */
function plainAddress(url: string | undefined): string | undefined {
  if (url === undefined || !PLAIN.test(url) || !URL.canParse(url)) return undefined
  const { protocol, username, password, host, pathname } = new URL(url)
  return !/^https?:$/.test(protocol) || username !== '' || password !== '' ? undefined : `${host}${pathname === '/' ? '' : pathname}`
}

/**
 * Put a request in words.
 * @param tool - the tool's name.
 * @param input - the call's input.
 * @param folder - the folder the worker works in, as the worker knows it.
 * @returns what is said of it.
 */
export function spokenRequest(tool: string, input: Record<string, unknown>, folder: string): SpokenRequest {
  const file = (): string | undefined => sayable(fileInside(folder, text(input['file_path']) ?? text(input['notebook_path'])))
  switch (tool) {
    case 'Bash': case 'PowerShell': {
      const isPlain = Object.keys(input).every(field => SHELL_FIELDS.has(field) || (field === 'dangerouslyDisableSandbox' && input[field] === false))
      return { what: `run a command${input['run_in_background'] === true ? ' in the background' : ''}`, exactly: isPlain ? sayableCommand(text(input['command'])) : undefined }
    }
    case 'Read': return { what: 'read a file', exactly: file() }
    case 'Write': return { what: 'write a file', exactly: file() }
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { what: 'edit a file', exactly: file() }
    case 'WebSearch': return { what: 'search the web', exactly: sayable(text(input['query']), SAYABLE, searchInWords) }
    case 'WebFetch': return { what: 'read a web page', exactly: sayable(plainAddress(text(input['url']))) }
    case 'ExitPlanMode': return { what: 'carry out a plan', exactly: undefined }
    default: return { what: 'use one of its tools', exactly: undefined }
  }
}

/** How an announcement ends: it asks for a yes or a no, or says why only a button counts. */
const ENDINGS = {
  ask: 'Yes or no?',
  screen: 'It is on the screen and needs a button.',
  several: 'Several requests are waiting, so use the buttons on the screen.',
}

/**
 * The words in which a request is announced.
 * @param request - the request in words.
 * @param ending - what the user can do about it.
 * @returns two short sentences.
 */
export function announcementOf({ what, exactly }: SpokenRequest, ending: keyof typeof ENDINGS): string {
  const said = exactly === undefined ? what : `${what}: ${exactly}`
  return `Claude Code wants to ${said}${/[.!?]$/.test(said) ? '' : '.'} ${ENDINGS[ending]}`
}
