// Verification of what an avatar's files give without a lookup (`AvatarMemory.passages`), offline and with files of its own:
// which texts are in it, how they are cut, and that the choice among them works on them. That a passage reaches the talking
// model, and when none does, is in `verify-voice-agent.mjs`; the rest of the memory is in `verify-voice-face.mjs`.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, check, same, SRC, tally, temp } from './voice-rig.mjs'

const { FaceMemory } = await import(`${SRC}/avatar/memory.ts`)
const { broughtToMind } = await import(`${SRC}/talk/brought-to-mind.ts`)

let folders = 0
/** An avatar with these files. */
const avatar = (files, renamed = new Map()) => {
  const shared = join(temp, String(folders += 1))
  const folder = join(shared, 'one')
  mkdirSync(folder, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(name === 'user.md' ? shared : folder, name), text)
  const logs = []
  const memory = new FaceMemory({ shared, folder: () => folder, renamed: () => renamed, now: () => Date.UTC(2020, 11, 24, 12), log: line => logs.push(line) })
  return { memory: memory.of('one'), logs }
}
const STORY = '## Your island\nYou grew up on a rock with thirty gulls.\nThe ferry came on Thursdays.\n\n## How you greet\nWith a short "Ahoy".\n'

console.log('== what comes to mind without a lookup ==')
await check('the story without how it greets, the notes about the user, and the diary; not the lines that were moved out of it', () => {
  const { memory, logs } = avatar({
    'story.md': STORY, 'user.md': '## Friends\nCaptain Bramble keeps penguins.\n', 'diary.md': '2020-12-20: The goat ate the map.\n', 'diary-old.md': '2019-01-01: Long ago.\n',
  })
  same(memory.passages(), [
    { from: 'story', about: 'Your island', text: 'You grew up on a rock with thirty gulls. The ferry came on Thursdays.' },
    { from: 'user', about: 'Friends', text: 'Captain Bramble keeps penguins.' },
    { from: 'diary', about: '2020-12-20', text: 'The goat ate the map.' },
  ])
  same(logs, [])
})
await check('without files there is nothing, and one that cannot be read is as good as none', () => {
  same(avatar({}).memory.passages(), [])
  const { memory, logs } = avatar({ 'story.md': Buffer.from([0xff, 0xfe, 0x41]), 'diary.md': '2020-12-20: The goat ate the map.\n' })
  same(memory.passages().map(({ from }) => from), ['diary'])
  assert(logs.length === 1 && !logs[0].includes('goat'), logs.join())
})
await check('a long section is cut at the ends of sentences into pieces of 300 characters at most, and nothing of it is lost', () => {
  const sentences = Array.from({ length: 40 }, (_, at) => `Sentence number ${at} tells of ${'a thing '.repeat(at % 7)}by the sea${at % 3 === 0 ? '!' : '.'}`)
  const text = `${sentences.join(' ')} ${'word '.repeat(200).trim()}`
  const pieces = avatar({ 'story.md': `## Long\n${text}\n` }).memory.passages().map(one => one.text)
  assert(pieces.length > 5 && pieces.every(piece => piece.length <= 300), pieces.map(({ length }) => length).join())
  same(pieces.join(' '), text)
  assert(pieces.slice(0, 5).every(piece => /[.!]$/.test(piece)), pieces.slice(0, 5).join('\n'))
})
await check('every avatar is called what it is called now', () => {
  const { memory } = avatar({ 'story.md': '## You\nYour name is Old Brine, and gulls follow Brine.\n' }, new Map([['Old Brine', 'Captain'], ['Brine', 'him']]))
  same(memory.passages().map(one => one.text), ['Your name is Captain, and gulls follow him.'])
})
await check('the user’s words find the one they are about', () => {
  const { memory } = avatar({ 'story.md': STORY, 'diary.md': '2020-12-20: The goat ate the map.\n2020-12-24: We spoke of the goat and the map again.\n' })
  const best = said => broughtToMind(said, memory.passages(), '2020-12-24')[0]?.about
  same([best('a goat ran off and I had no map'), best('gulls were all over the ferry'), best('good morning to you')], ['2020-12-20', 'Your island', undefined])
})

rmSync(temp, { recursive: true, force: true })
const { failures, passes } = tally
console.log(failures === 0 ? `\nALL ${passes} CHECKS PASSED` : `\n${failures} CHECKS FAILED, ${passes} passed`)
process.exit(failures === 0 ? 0 : 1)
