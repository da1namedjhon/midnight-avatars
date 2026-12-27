/**
 * What looks like a password or a key, wherever text of the user's or of a program goes on to somewhere else. An avatar's diary keeps no
 * such line ({@link looksSecret}), and what a program says when it fails is shown without them ({@link withoutSecrets}).
 *
 * Neither catches everything: a secret that is an ordinary word looks like one.
 * @module host/secrets
 */

/** A line about a password, also without it, and a number that opens something. */
const NAMES_SECRET = /\b(?:pass(?:word|code|phrase|wort)s?|api[ _-]?keys?|(?:secret|private|access|recovery|licen[cs]e) (?:key|code|token)s?|(?:auth|bearer|login) tokens?|seed phrase|(?:safe|door|gate|alarm|lock) codes?|codes? (?:of|to|for) (?:\w+ )?(?:safe|door|gate|alarm|lock))\b|\bpin\b\D{0,12}\d{3}/i
/** The beginnings of well-known keys. */
const KEYS = 'sk-|pk_|rk_|gh[oprsu]_|github_pat_|glpat-|xox[abeprs]-|hf_|AKIA|ASIA(?=[A-Z0-9]{12})|AIza|eyJ'
const KEY_START = new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${KEYS}|-----BEGIN)`, 'u')
/** A word of at least eight characters with small and capital letters, digits and a sign, as passwords have. */
const MIXED = /(?=\S*\p{Ll})(?=\S*\p{Lu})(?=\S*\d)(?=\S*[^\p{L}\p{N}\s.,:;!?'"’“”()/-])\S{8,}/u
/** A long run of letters and digits, as keys are. */
const RUN = /(?=[A-Za-z_-]*\d)(?=[\d_-]*[A-Za-z])[A-Za-z0-9_-]{20,}/
/** Nine digits or more in a row, whatever separates them, and an account number that begins with a country. */
const NUMBER = /(?:\d[ .-]?){9}|\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3}/
const DAY = /\d{4}-\d\d-\d\d/g

/**
 * Whether a line looks like something that is never to be written down.
 * @param line - the line.
 * @returns true when it speaks of a password or a key, or has what could be one or the number of an account.
 */
export function looksSecret(line: string): boolean {
  return [NAMES_SECRET, KEY_START, MIXED].some(sign => sign.test(line)) || [RUN, NUMBER].some(sign => sign.test(line.replace(DAY, ' ')))
}

/** What stands in the place of something that was taken out. */
export const HIDDEN = '[hidden]'

/** A private key, as far as it is there. */
const PRIVATE_KEY = /-----BEGIN[^\n]*-----[\s\S]*?(?:-----END[^\n]*-----|$)/g
/** Name and password in an address of the web. */
const SIGN_IN = /(\b[a-z][a-z\d+.-]{1,15}:\/\/)[^\s/@"'`]{1,300}@/gi
/** A mail address, also as it is written in a web address. */
const MAIL = /[\p{L}\p{N}._%+'-]{1,64}(?:@|%40)(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,}/giu
/** A well-known key with all that is attached to it. A line break that was written as `\n` can stand right before it. */
const KEY = new RegExp(`(?<=^|[^\\p{L}\\p{N}]|\\\\[nrt])(?:${KEYS})[^\\s"'\`\\\\,;)}\\]<>]*`, 'gu')
/** A header that lets somebody in, whose value has several words. */
const HEADER = /((?:authorization|cookie)["'\\]*[ \t]*[:=][ \t]*\\?["'`]?)[^"'`\n]+/gi
/** What such things are called, also as a part of a longer name. */
const NAMES = '(?:key|token|secret|credential|pass(?:word|wd|phrase|code)|pwd)s?'
/** Such a name with its value: `key=value`, `"key": "value"`. A value in quotes goes up to the next one, or to the end of its line. */
const NAMED = new RegExp(`(${NAMES})(["'\\\\]*[ \\t]*(?:=+>?|:|%3D)[ \\t]*)(?!\\[hidden)((\\\\?["'\`])(?:(?!\\4)[^\\n])*\\4?|[^\\s"'\`&,;)}\\]]+)`, 'gi')
const BEARER = /(\bbearer[ \t]+)(?!\[hidden)([^\s"'`,;)}\]]+)/gi
/** An ordinary word, as after a name in a message: "Invalid API key: expected …". */
const WORD = /^[a-z]{1,15}[.!?]?$/
/** Behind one of these, on its line or the next, every long word that looks random is one: a key has often a second part. */
const NEAR = new RegExp(`${NAMES}|bearer|\\[hidden\\]`, 'i')
const LONG = /[^\s"'`,;()<>{}[\]]{8,}/g
/** Where a file is, or a page. */
const PLACE = /^(?:[~.]{0,2}[\\/]|[a-z]:[\\/]|(?:https?|file|node):)/i

/** Whether a word looks as if it was made by chance. */
const isRandom = (word: string): boolean => !PLACE.test(word) && (word.length < 16 ? MIXED.test(word) : /\d/.test(word) && /[a-z]/i.test(word))

/**
 * Take out what looks like a password, a key or a mail address, so that the rest can be shown and told.
 * @param text - what a program has said.
 * @returns it with {@link HIDDEN} in the place of each. File names and ordinary words stay, or nobody could see what is wrong.
 */
export function withoutSecrets(text: string): string {
  let isNear = false
  return text
    .replace(PRIVATE_KEY, HIDDEN)
    .replace(SIGN_IN, `$1${HIDDEN}@`)
    .replace(MAIL, HIDDEN)
    .replace(KEY, HIDDEN)
    .replace(HEADER, `$1${HIDDEN}`)
    .replace(BEARER, (all, before: string, value: string) => WORD.test(value) ? all : before + HIDDEN)
    .replace(NAMED, (all, name: string, between: string, value: string, quote = '') => {
      const isOrdinary = (between.includes(':') && WORD.test(value) && !/^(?:pass|pwd|secret)/i.test(name))
        // So many tokens, as models count them.
        || (/^tokens$/i.test(name) && /^\d{1,9}\.?$/.test(value))
      return isOrdinary ? all : name + between + quote + HIDDEN + quote
    })
    .split('\n')
    .map((line) => {
      const at = line.search(NEAR)
      const from = isNear ? 0 : at
      isNear = at !== -1
      return from === -1 ? line : line.replace(LONG, (word, start: number) => start + word.length > from && isRandom(word) ? HIDDEN : word)
    })
    .join('\n')
}
