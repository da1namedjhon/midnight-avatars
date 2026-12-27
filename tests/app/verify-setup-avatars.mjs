// The avatars that come with the app: the list of them, choosing, fetching, their HD, and what becomes of one that is broken off at any point. The films are small
// ones of our own from a server on this PC, WSL is a stand-in (`fixtures/linux-world.mjs`) and so is what unpacks films (`fixtures/engine.mjs`): no Linux
// is started, nothing is fetched from the internet, and the graphics card is not touched.
//   node tests/app/verify-setup-avatars.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { FaceStore } from '../../server/avatar/faces.ts'
import { readSamples } from '../../server/avatar/samples.ts'
import { Config as FaceConfig } from '../../server/avatar/voice-face.ts'
import { APP_DIR } from '../../server/host/places.ts'
import { readCommand, runCommand } from '../../server/setup/commands.ts'
import { Downloads } from '../../server/setup/downloads.ts'
import { releaseUrl } from '../../server/setup/face-files.ts'
import { FetchedRecord } from '../../server/setup/record.ts'
import { avatarHome } from '../../server/setup/wiring.ts'
import { contents, sampleOf, serve, setupIn, sharpSampleOf } from './fixtures/bench.mjs'
import { assert, check, finish, same, temp, thrownBy, until } from './fixtures/checks.mjs'
import { engineIn, sharpened, textOf } from './fixtures/engine.mjs'
import { until as goesOn } from './fixtures/linux-world.mjs'

const server = await serve()
let nth = 0
const at = () => join(temp, `Jörg & [Co] (${nth += 1})`, 'data')
/** The files of a release that somebody has put into the downloads by hand. */
const byHand = ({ dir }, name, content = contents[name]) => {
  mkdirSync(join(dir, 'downloads'), { recursive: true })
  writeFileSync(join(dir, 'downloads', name), content)
}

/** A setup with three avatars to choose from, which are drawn by a face that is there already, or with `isReal` only once it is installed. */
const rig = ({ dir = at(), isReal = false, samples = ['ada', 'bo', 'cy'].map(id => sampleOf(id)), ...change } = {}) => {
  server.asked.length = 0
  server.how.clear()
  const bench = setupIn(dir, server.base, { samples, ...change })
  if (isReal) byHand(bench, 'depth.onnx')
  const engine = engineIn()
  const ctx = { subprocess: engine.subprocess, logger: { info() {}, warn() {}, error() {} } }
  bench.samples.join(avatarHome(ctx, new FaceConfig({ facesDir: bench.facesDir, stopGraceMs: 200 }), isReal ? bench.setup.gate : { why: () => '' }))
  const { samples: work, setup, facesDir } = bench
  const self = {
    ...bench, engine,
    /** The avatars as the app finds them when it starts. */
    store: () => new FaceStore(facesDir, () => {}),
    names: () => self.store().list().map(({ name }) => name).sort(),
    folders: () => existsSync(facesDir) ? readdirSync(facesDir, { withFileTypes: true }).filter(one => one.isDirectory()).map(({ name }) => name) : [],
    downloads: () => existsSync(join(dir, 'downloads')) ? readdirSync(join(dir, 'downloads')).filter(name => name !== 'at-work.lock').sort() : [],
    over: () => until(() => !work.isBusy && !bench.face.isBusy, 'its end', 60_000),
    states: async () => Object.fromEntries((await setup.state()).avatars.list.map(({ id, state }) => [id, state])),
    add: async (...ids) => {
      await setup.install([], ids)
      await self.over()
    },
  }
  return self
}
const refusal = async (body) => {
  const { status, message } = await thrownBy(body)
  assert(status === 409 && /^[A-Z].*\.$/.test(message), `${status} ${message}`)
  return message
}

console.log('== 0. the list ==')
await check('all avatars of this app are whole: thirteen, Vesper first, each with a picture, a film and one address for it', () => {
  const told = []
  const samples = readSamples(APP_DIR, (line) => { told.push(line) })
  same([told, samples.length, samples[0].id, new Set(samples.map(({ film }) => film.sha256)).size], [[], 13, 'vesper', 13])
  assert(samples.every(({ picture, film }) => existsSync(picture) && film.unpacked > film.bytes), 'a picture or a size')
  const address = releaseUrl(APP_DIR, samples[0].film.file)
  assert(address === undefined || address.startsWith('https://'), address)
})
await check('a folder that is damaged is left out and named, and the others stay in their order', () => {
  const app = join(temp, 'with samples')
  const files = { 'about.json': JSON.stringify({ place: 1, ...sampleOf('ada'), film: sampleOf('ada').film }), 'persona.txt': 'Somebody.', 'story.md': '# Who', 'picture.jpg': 'picture' }
  const put = (id, change = {}) => {
    mkdirSync(join(app, 'samples', id), { recursive: true })
    for (const [name, text] of Object.entries({ ...files, ...change })) if (text !== undefined) writeFileSync(join(app, 'samples', id, name), text)
  }
  const about = change => ({ 'about.json': JSON.stringify({ ...JSON.parse(files['about.json']), ...change }) })
  const film = change => about({ film: { ...sampleOf('ada').film, ...change } })
  put('later', about({ place: 9 }))
  put('first')
  const broken = {
    'half': { 'about.json': '{"place":' }, 'blind': { 'picture.jpg': undefined }, 'mute': { 'persona.txt': undefined }, 'windy': { 'persona.txt': 'x'.repeat(601) },
    'sly': film({ file: '../../x.zip' }), 'odd': film({ sha256: 'abc' }), 'huge': film({ unpacked: undefined }), 'loud': about({ effect: 'thunder' }), 'nobody': about({ name: '' }),
    'pale': about({ colour: 'red' }), 'blurred': about({ hd: { ...sampleOf('ada').film, bytes: 0 } }),
  }
  for (const [id, change] of Object.entries(broken)) put(id, change)
  writeFileSync(join(app, 'samples', 'README.md'), 'about them')
  const told = []
  same(readSamples(app, (line) => { told.push(line) }).map(({ id }) => id), ['first', 'later'])
  same(told.map(line => /^samples\/(\w+) is left out: /.exec(line)?.[1]).sort(), Object.keys(broken).sort())
  same(readSamples(join(temp, 'nowhere'), () => {}), [])
})

await check('the films of all avatars and the own file of the face come along with this app, in parts that GitHub takes', async () => {
  const { files } = JSON.parse(readFileSync(join(APP_DIR, 'avatar-engine', 'files.json'), 'utf8'))
  const [samples, own] = [readSamples(APP_DIR, () => {}), files.filter(({ group }) => group === 'own')]
  const wanted = [...samples.flatMap(({ film, hd }) => [film, hd ?? []].flat()).map(film => ({ name: film.file, ...film })), ...own]
  same([own.length, new Set(wanted.map(({ name }) => name)).size], [1, wanted.length])
  const there = readdirSync(join(APP_DIR, 'files'))
  assert(there.every(name => statSync(join(APP_DIR, 'files', name)).size < 50 * 1024 * 1024), 'one is too large')
  const dir = join(at(), 'downloads')
  const downloads = new Downloads({ downloadsDir: dir, filesDir: join(APP_DIR, 'files'), record: new FetchedRecord(dirname(dir)), info() {} })
  const list = wanted.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }))
  await downloads.fetch('all', list, new AbortController().signal)
  for (const file of list) assert(await downloads.isWhole(file), file.name)
  same(readdirSync(dir).length, wanted.length)
  rmSync(dir, { recursive: true })
})

console.log('== 1. from choosing to there ==')
await check('films that have come along with the app are taken from there without any address, whole or in parts, and the copy goes when it is used', async () => {
  const r = rig({ app: join(temp, 'with files'), hasRelease: false })
  const files = join(temp, 'with files', 'files')
  mkdirSync(files, { recursive: true })
  const [whole, parted] = [contents['avatar-ada.zip'], contents['avatar-bo.zip']]
  writeFileSync(join(files, 'avatar-ada.zip'), whole)
  for (const [nth, piece] of [parted.subarray(0, 100), parted.subarray(100, 150), parted.subarray(150)].entries()) writeFileSync(join(files, `avatar-bo.zip.${nth + 1}`), piece)
  same(await r.states(), { ada: 'missing', bo: 'missing', cy: 'later' })
  same((await r.setup.state()).avatars.list.map(({ isHere }) => isHere === true), [true, true, false])
  await r.add('ada', 'bo')
  same([await r.states(), server.asked, r.downloads()], [{ ada: 'there', bo: 'there', cy: 'later' }, [], []])
  same(r.engine.runs.map(({ film }) => film.equals(whole) || film.equals(parted)), [true, true])
  same(readdirSync(files).length, 4, 'what came along stays')
})
await check('one that came along damaged is refused and leaves nothing, and one of which a part is missing counts as not there', async () => {
  const r = rig({ app: join(temp, 'with bad files'), hasRelease: false })
  const files = join(temp, 'with bad files', 'files')
  mkdirSync(files, { recursive: true })
  const bad = Buffer.from(contents['avatar-ada.zip'])
  bad[50] ^= 1
  writeFileSync(join(files, 'avatar-ada.zip'), bad)
  writeFileSync(join(files, 'avatar-bo.zip.2'), contents['avatar-bo.zip'].subarray(100))
  same(await r.states(), { ada: 'missing', bo: 'later', cy: 'later' })
  await r.add('ada')
  const ada = await r.avatar('ada')
  same([ada.state, ada.error, r.downloads(), r.names()], ['failed', 'avatar-ada.zip, which came with the app, is damaged. Download the app again.', [], []])
})
await check('two at once: each is fetched, unpacked in its own folder without its films staying there, dressed, and the first of them talks and is shown', async () => {
  const r = rig()
  same(await r.states(), { ada: 'missing', bo: 'missing', cy: 'missing' })
  await r.add('cy', 'ada')
  same([await r.states(), r.names(), r.engine.most], [{ ada: 'there', bo: 'missing', cy: 'there' }, ['Ada', 'Cy'], 1])
  const [store, wanted] = [r.store(), sampleOf('ada')]
  const ada = store.list().find(({ name }) => name === 'Ada')
  same([store.selected?.id, store.shown], [ada.id, true], 'who talks')
  same([ada.voice, ada.effect, ada.colour, ada.persona], [wanted.voice, wanted.effect, wanted.colour, wanted.persona])
  same([textOf(r.facesDir, ada.id, 'story.md'), textOf(r.facesDir, ada.id, 'film.zip'), r.downloads()], [wanted.story, undefined, []])
  const run = r.engine.runs.find(({ out }) => out.endsWith(ada.id))
  assert(run.source.startsWith(`${run.out}/`), 'the Linux sees the folder of the avatars and no other')
  same(run.film.equals(contents['avatar-ada.zip']), true, 'its films')
  same(server.asked, ['avatar-ada.zip', 'avatar-cy.zip'], 'in the order of the list')
})
await check('one that comes later does not take the talk from the one that has it', async () => {
  const r = rig()
  await r.add('bo')
  const { id } = r.store().selected
  await r.add('ada')
  same([r.store().selected.id, r.names()], [id, ['Ada', 'Bo']])
})
await check('asked for twice at once, by two pages, each comes once', async () => {
  const r = rig()
  await Promise.all([r.setup.install([], ['ada', 'bo']), r.setup.install([], ['bo', 'ada']), r.setup.install([], ['bo'])])
  await r.setup.install([], ['ada'])
  await r.over()
  same([r.names(), r.engine.runs.length, server.asked.length], [['Ada', 'Bo'], 2, 2])
})
await check('deleted and chosen again it is new, and what the user has changed in one that is there stays', async () => {
  const r = rig()
  await r.add('ada')
  const { id } = r.store().list()[0]
  const story = join(r.facesDir, id, 'story.md')
  r.store().describe(id, 'Mine now.')
  writeFileSync(story, 'my own')
  await r.add('ada')
  same([r.engine.runs.length, readFileSync(story, 'utf8'), r.store().find(id).persona], [1, 'my own', 'Mine now.'])
  await r.store().remove(id)
  const again = rig({ dir: r.dir })
  same(await again.states(), { ada: 'missing', bo: 'missing', cy: 'missing' })
  await again.add('ada')
  const [next] = again.store().list()
  same([next.persona, next.id === id, textOf(r.facesDir, next.id, 'story.md')], [sampleOf('ada').persona, false, sampleOf('ada').story])
})

console.log('== 2. before the release, and what is not used ==')
await check('without a release it says so, and one whose file somebody has put there counts as fetched; that file stays', async () => {
  const r = rig({ hasRelease: false })
  const { why } = await r.avatar('ada')
  same([await r.states(), why], [{ ada: 'later', bo: 'later', cy: 'later' }, 'It comes with the first release of this app.'])
  assert((await refusal(() => r.setup.install([], ['ada']))).startsWith('Ada: '), 'who')
  byHand(r, 'avatar-bo.zip', 'something else')
  byHand(r, 'avatar-cy.zip')
  same(await r.states(), { ada: 'later', bo: 'later', cy: 'missing' })
  await r.add('cy')
  same([r.names(), r.downloads(), server.asked], [['Cy'], ['avatar-bo.zip', 'avatar-cy.zip'], []])
})
await check('films with a wrong checksum are not used, nothing of the avatar is there, and a press tries it again', async () => {
  const r = rig()
  server.how.set('avatar-ada.zip', ({ res }) => { res.end(Buffer.alloc(contents['avatar-ada.zip'].length)) })
  await r.add('ada', 'bo')
  const { state, error } = await r.avatar('ada')
  assert(state === 'failed' && /^[A-Z].*\.$/.test(error), `${state} ${error}`)
  // The next one comes all the same.
  same([r.names(), r.folders().length, r.downloads()], [['Bo'], 1, []])
  server.how.clear()
  await r.add('ada')
  same([r.names(), (await r.avatar('ada')).error], [['Ada', 'Bo'], undefined])
})
await check('something of the user\'s in the place of the films is left as it is', async () => {
  const r = rig()
  byHand(r, 'avatar-ada.zip', 'mine')
  await r.add('ada')
  same([(await r.avatar('ada')).state, textOf(r.dir, 'downloads', 'avatar-ada.zip'), r.folders(), server.asked], ['failed', 'mine', [], []])
})
for (const [how, says] of [['refuses', /damaged/], ['dies', /did not work/], ['forgets', /not all of it is there/]]) {
  await check(`unpacking that ${how} leaves nothing of the avatar, and the films need not be fetched again`, async () => {
    const r = rig()
    r.engine.how = how
    await r.add('ada')
    const { state, error } = await r.avatar('ada')
    assert(state === 'failed' && says.test(error), `${state} ${error}`)
    same([r.folders(), r.downloads(), r.store().shown], [[], ['avatar-ada.zip'], false])
    r.engine.how = 'good'
    await r.add('ada')
    same([r.names(), server.asked, r.downloads()], [['Ada'], ['avatar-ada.zip'], []])
  })
}
await check('there is no room, so nothing is begun', async () => {
  const film = { ...sampleOf('ada').film, unpacked: 1e15 }
  const r = rig({ samples: [sampleOf('ada', { film }), sampleOf('bo')] })
  assert(/ has [\d.]+ GB free, and 120000\d\.\d GB are needed\.$/.test(await refusal(() => r.setup.install([], ['ada', 'bo']))), 'the sizes')
  same([await r.states(), r.downloads()], [{ ada: 'missing', bo: 'missing' }, []])
})

console.log('== 3. broken off ==')
await check('stopped while it is fetched: what has come is kept and gone on with, and nothing of an avatar is there', async () => {
  const r = rig()
  server.how.set('avatar-ada.zip', ({ upTo }) => { upTo(150_000) })
  await r.setup.install([], ['ada', 'bo'])
  await until(async () => (await r.avatar('ada')).got > 100_000, 'some of it')
  same(await r.states(), { ada: 'fetching', bo: 'waiting', cy: 'missing' })
  await r.setup.stop()
  const { state, got } = await r.avatar('ada')
  assert(state === 'missing' && got > 100_000 && r.folders().length === 0 && (await r.avatar('bo')).state === 'missing', `${state} ${got}`)
  server.how.clear()
  await r.add('ada')
  assert(server.asked.at(-1).startsWith('avatar-ada.zip from ') && r.names().length === 1, server.asked.join())
})
await check('stopped while it is unpacked: that program has ended, its folder is gone, and the films stay', async () => {
  const r = rig()
  r.engine.how = 'slow'
  await r.setup.install([], ['ada'])
  const one = await until(async () => { const found = await r.avatar('ada'); return found.percent === 40 && found }, 'unpacking')
  same([one.state, r.folders().length, r.store().list().length], ['installing', 1, 0])
  await r.setup.stop()
  same([r.engine.runs[0].isOver, r.folders(), r.downloads(), (await r.avatar('ada')).state], [true, [], ['avatar-ada.zip'], 'missing'])
  r.engine.how = 'good'
  await r.add('ada')
  same([r.names(), server.asked.length], [['Ada'], 1])
})
await check('ended with the app in the middle: the next start takes the half one away, but no folder of the user\'s', async () => {
  const r = rig()
  await r.add('bo')
  const [whole] = r.folders()
  // As they are left: one half unpacked, one with its films only, and one whose films were not yet deleted.
  const film = id => writeFileSync(join(r.facesDir, id, 'film.zip'), 'films')
  for (const id of ['a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)]) mkdirSync(join(r.facesDir, id))
  cpSync(join(r.facesDir, whole, 'baked'), join(r.facesDir, 'a'.repeat(12), 'baked'), { recursive: true })
  writeFileSync(join(r.facesDir, 'a'.repeat(12), 'story.md'), 'of the sample')
  film('a'.repeat(12))
  film('b'.repeat(12))
  film(whole)
  writeFileSync(join(r.facesDir, 'c'.repeat(12), 'story.md'), 'of the user')
  const store = r.store()
  await store.sweep()
  same([r.folders().sort(), textOf(r.facesDir, whole, 'film.zip'), r.names()], [[whole, 'c'.repeat(12)].sort(), undefined, ['Bo']])
  same((await rig({ dir: r.dir }).states()).bo, 'there')
})
await check('closed while they are unpacked, the next start goes on with those that were asked for, and with no other', async () => {
  const r = rig()
  r.engine.how = 'slow'
  await r.setup.install([], ['ada', 'bo'])
  await until(() => r.engine.runs.length === 1, 'unpacking')
  await r.setup.stop(true)
  const next = rig({ dir: r.dir })
  const chosen = async () => (await next.setup.state()).avatars.list.filter(({ isChosen }) => isChosen).map(({ id }) => id)
  same([next.names(), await chosen()], [[], ['ada', 'bo']])
  await next.setup.resume()
  await next.over()
  same([next.names(), await chosen()], [['Ada', 'Bo'], []])
  // One that the user has deleted since then does not come back by itself.
  await next.store().remove(next.store().list().find(({ name }) => name === 'Bo').id)
  const third = rig({ dir: r.dir })
  await third.setup.resume()
  await third.over()
  same(third.names(), ['Ada'])
})
await check('whom the user has stopped, and one that has failed, does not come by itself at the next start', async () => {
  const r = rig()
  r.engine.how = 'slow'
  await r.setup.install([], ['ada'])
  await until(() => r.engine.runs.length === 1, 'unpacking')
  await r.setup.stop()
  await r.over()
  server.how.set('avatar-cy.zip', ({ res }) => { res.end(Buffer.alloc(contents['avatar-cy.zip'].length)) })
  await r.add('cy')
  same((await r.states()).cy, 'failed')
  const next = rig({ dir: r.dir })
  await next.setup.resume()
  await next.over()
  same([next.names(), next.engine.runs.length, server.asked], [[], 0, []])
})
await check('stopped and begun again at once, it comes', async () => {
  const r = rig()
  r.engine.how = 'slow'
  await r.setup.install([], ['ada', 'bo'])
  await until(() => r.engine.runs.length === 1, 'unpacking')
  const stopped = r.setup.stop()
  r.engine.how = 'good'
  await r.setup.install([], ['bo'])
  await stopped
  await r.over()
  same([r.names(), r.folders().length], [['Bo'], 1])
})

console.log('== 4. with the face ==')
await check('without the face none can be added; ticked together it waits for the face, and the first comes along unasked, once', async () => {
  const r = rig({ isReal: true })
  const { avatars } = await r.setup.state()
  same([avatars.why, avatars.withFace], ['The face is not installed yet. The setup does that.', 'ada'])
  assert((await refusal(() => r.setup.install([], ['bo']))).startsWith('An avatar needs the face.'), 'why')
  const gates = Promise.withResolvers()
  r.world.at.set('engines before', async () => { await gates.promise })
  await r.setup.install(['face'], ['cy'])
  await until(() => r.world.read().calls.some(call => call.startsWith('engines')), 'the engines')
  same([await r.states(), r.engine.runs.length], [{ ada: 'waiting', bo: 'missing', cy: 'waiting' }, 0])
  // One more while it is at it.
  await r.setup.install([], ['bo'])
  gates.resolve()
  await r.over()
  same([await r.states(), (await r.setup.state()).avatars.why], [{ ada: 'there', bo: 'there', cy: 'there' }, ''])
  const { id } = r.store().list().find(({ name }) => name === 'Ada')
  await r.store().remove(id)

  // Closed before the face was there, they wait for it, and are ticked with it.
  const early = rig({ isReal: true })
  early.world.at.set('engines before', async () => { await new Promise(() => {}) })
  await early.setup.install(['face'], ['cy'])
  await until(() => early.world.read().calls.some(call => call.startsWith('engines')), 'the engines')
  void early.setup.stop(true)
  const later = rig({ dir: early.dir, isReal: true })
  await later.setup.resume()
  same((await later.setup.state()).avatars.list.filter(({ isChosen }) => isChosen).map(({ id }) => id).sort(), ['ada', 'cy'])

  // Whoever has deleted it does not get it again with the next face.
  await r.setup.remove('face')
  const again = rig({ dir: r.dir, isReal: true })
  same((await again.setup.state()).avatars.withFace, undefined)
  await again.setup.install(['face'])
  await again.over()
  same([again.names(), await again.part('face').then(({ state }) => state)], [['Bo', 'Cy'], 'there'])
})
await check('a face that fails brings no avatar, says why, and the first comes with the next try', async () => {
  const r = rig({ isReal: true })
  r.world.at.set('engines before', () => ({ code: 1, out: '', err: 'RuntimeError: no memory\n' }))
  await r.setup.install(['face'])
  await r.over()
  const { state, error } = await r.avatar('ada')
  assert((await r.part('face')).state === 'failed' && state === 'failed' && /face/.test(error) && r.engine.runs.length === 0, `${state} ${error}`)
  r.world.at.clear()
  await r.setup.install(['face'])
  await r.over()
  same(r.names(), ['Ada'])
})
await check('before the release the face says what it lacks, and comes without an avatar when only that is lacking', async () => {
  const r = rig({ isReal: true, hasRelease: false })
  same([(await r.part('face')).state, (await r.setup.state()).avatars.withFace], ['missing', undefined])
  await r.setup.install(['face'])
  await r.over()
  same([(await r.part('face')).state, r.names()], ['there', []])
})
await check('removing the face ends what is under way and deletes the films that were fetched, and no avatar', async () => {
  const r = rig({ isReal: true })
  await r.setup.install(['face'])
  await r.over()
  r.engine.how = 'slow'
  await r.setup.install([], ['bo', 'cy'])
  await until(() => r.engine.runs.length === 2, 'unpacking')
  await r.setup.remove('face')
  same([r.engine.runs.at(-1).isOver, r.names(), r.folders().length, r.downloads(), await r.states()], [true, ['Ada'], 1, ['depth.onnx'], { ada: 'there', bo: 'missing', cy: 'missing' }])
})
await check('stopping ends the face and the avatars that wait for it', async () => {
  const r = rig({ isReal: true })
  r.world.at.set('import before', goesOn)
  await r.setup.install(['face'], ['bo'])
  await until(() => r.world.read().calls.some(call => call.startsWith('import')), 'the import')
  await r.setup.stop()
  same([r.face.isBusy, r.samples.isBusy, await r.states()], [false, false, { ada: 'missing', bo: 'missing', cy: 'missing' }])
})
await check('what is needed on the drive has the films in it, twice for the moment, and what becomes of them', async () => {
  const r = rig()
  const one = sampleOf('ada').film
  // While it is unpacked, the pictures of one clip lie there besides.
  const making = one.bytes + Math.ceil(one.unpacked * 1.2)
  same([r.samples.roomFor(['ada']), r.samples.roomFor([]), r.samples.roomFor(['ada', 'bo'])], [one.bytes + making, 0, one.unpacked + one.bytes + making])
  // A file of the user's stays, and is not fetched.
  byHand(r, 'avatar-ada.zip')
  same(r.samples.roomFor(['ada']), making)
})

console.log('== 5. the commands ==')
const run = async (r, words, { answer } = {}) => {
  const [out, err] = [[], []]
  const code = await runCommand(readCommand(words), {
    say: (line) => { out.push(line) }, warn: (line) => { err.push(line) }, show: () => {}, ask: () => Promise.resolve(answer), setup: r.setup,
    problem: undefined, runningAt: () => Promise.resolve(undefined), signal: AbortSignal.timeout(60_000),
  })
  return { code, out: out.join('\n'), err: err.join('\n') }
}
await check('avatars lists them, for people and as JSON; add brings them by name, after a yes', async () => {
  const r = rig()
  const list = await run(r, ['avatars'])
  assert(list.code === 0 && /missing\s+ada\s+Ada: The line of ada\. .*to fetch/.test(list.out), list.out)
  same(JSON.parse((await run(r, ['avatars', '--json'])).out).list.map(({ id, state }) => `${id} ${state}`), ['ada missing', 'bo missing', 'cy missing'])
  const unasked = await run(r, ['add', 'bo'])
  assert(unasked.code === 1 && unasked.err.includes('--yes') && r.names().length === 0, unasked.err)
  const wrong = await run(r, ['add', 'dora', '--yes'])
  assert(wrong.code === 1 && wrong.err.includes('There is no avatar called dora.'), wrong.err)
  const added = await run(r, ['add', 'Bo', 'ada', '--yes'])
  same([added.code, r.names(), added.out.includes('Bo: it is there.')], [0, ['Ada', 'Bo'], true])
  same(await run(r, ['add', 'bo']), { code: 0, out: 'Everything is there already.', err: '' })
})
await check('install face brings the first avatar as well, and what is wrong with an avatar is an error', async () => {
  const r = rig({ isReal: true })
  const { code, out } = await run(r, ['install', 'face', '--yes'])
  assert(code === 0 && out.includes('Ada: it is there.') && r.names().join() === 'Ada', out)
  r.engine.how = 'refuses'
  const failed = await run(r, ['add', 'cy', '--yes'])
  assert(failed.code === 1 && /Cy: .*damaged/.test(failed.out), failed.out)
})
await check('words that mean nothing are refused, with what is wrong', () => {
  for (const words of [['add'], ['avatars', 'ada']]) {
    let message = ''
    try { readCommand(words) } catch (error) { message = error.message }
    assert(message.endsWith('.'), words.join(' '))
  }
  same(readCommand(['add', 'Ada', '--yes']).avatars, ['ada'])
})

console.log('== 6. HD ==')
/** One whose avatars come in HD. */
const sharp = (options = {}) => {
  const r = rig({ samples: ['ada', 'bo'].map(id => sharpSampleOf(id)), ...options })
  return {
    ...r,
    /** How the HD of an avatar stands. */
    hd: async id => (await r.avatar(id)).hd,
    folder: id => join(r.facesDir, r.store().samples().get(id).id),
    ran: () => r.engine.runs.map(({ source }) => source.split('/').at(-1)),
    begin: async () => {
      await r.setup.resume()
      await r.over()
    },
  }
}
/** The same folder as it was left by a version of the app whose avatars had no HD. */
const older = async (...ids) => {
  const r = rig({ samples: ['ada', 'bo'].map(id => sampleOf(id)) })
  await r.add(...ids)
  return r.dir
}
await check('all avatars are there in their normal size first and can talk, then their HD comes, one after the other, and nothing of the files stays', async () => {
  const r = sharp()
  r.engine.hd = 'slow'
  await r.setup.install([], ['ada', 'bo'])
  await until(async () => (await r.hd('ada'))?.percent === 40, 'its HD')
  const { state, hd } = await r.avatar('ada')
  same([state, hd, (await r.avatar('bo')).state, (await r.hd('bo')).state, r.store().selected?.name, r.store().selected?.hd], ['there', { state: 'installing', percent: 40 }, 'there', 'waiting', 'Ada', false])
  const [{ out, source }] = r.engine.runs.slice(-1)
  assert(source.startsWith(`${out}/`), 'the Linux sees the folder of the avatars and no other')
  r.engine.hd = undefined
  r.engine.runs.at(-1).stop(1)
  await r.over()
  same([r.ran(), r.engine.most], [['film.zip', 'film.zip', 'hd.zip', 'hd.zip'], 1])
  same([(await r.hd('ada')).state, await r.hd('bo'), r.store().find(r.store().samples().get('bo').id).hd], ['failed', { state: 'there' }, true])
  same([r.downloads(), textOf(r.folder('bo'), 'hd.zip')], [['avatar-ada-hd.zip'], undefined])
  same(r.engine.runs[3].film.equals(contents['avatar-bo-hd.zip']), true)
})
await check('closed while HD is unpacked, the next start goes on with that, and what had come of it is no hindrance', async () => {
  const r = sharp()
  r.engine.hd = 'slow'
  await r.setup.install([], ['ada', 'bo'])
  await until(() => r.engine.runs.length === 3, 'its HD')
  await r.setup.stop(true)
  same([r.names(), r.engine.runs.every(({ isOver }) => isOver)], [['Ada', 'Bo'], true])
  // As a PC that goes off leaves it.
  writeFileSync(join(r.folder('ada'), 'hd.zip'), 'half')
  sharpened(r.folder('ada'), false)
  const next = sharp({ dir: r.dir })
  await next.store().sweep()
  same([textOf(r.folder('ada'), 'hd.zip'), next.names()], [undefined, ['Ada', 'Bo']])
  await next.begin()
  same([next.names(), await next.hd('ada'), await next.hd('bo')], [['Ada', 'Bo'], { state: 'there' }, { state: 'there' }])
})
await check('avatars from before there was HD get it at the next start of the app, without a press and one after the other, and only once', async () => {
  const dir = await older('ada', 'bo')
  const r = sharp({ dir })
  same([await r.hd('ada'), await r.hd('bo')], [{ state: 'missing' }, { state: 'missing' }])
  await r.begin()
  same([r.ran(), r.engine.most, await r.hd('ada'), await r.hd('bo')], [['hd.zip', 'hd.zip'], 1, { state: 'there' }, { state: 'there' }])
  const next = sharp({ dir })
  await next.begin()
  same(next.ran(), [])
})
await check('HD that the user has made stays as it is, and an avatar whose clips they have replaced is theirs', async () => {
  const dir = await older('ada', 'bo')
  const first = sharp({ dir })
  sharpened(first.folder('ada'), true, 'mine')
  // One of the clips is newer than the avatar.
  const clip = join(first.folder('bo'), 'baked', 'clip.npz')
  utimesSync(clip, new Date(), new Date(Date.now() + 60_000))
  await first.begin()
  same([first.ran(), textOf(first.folder('ada'), 'hd', 'picture.jpg'), await first.hd('ada'), await first.hd('bo')], [[], 'mine', { state: 'there' }, undefined])
  // Another clip altogether, with another number of pictures; and a moving clip in the place of all of it.
  const other = await older('ada', 'bo')
  const next = sharp({ dir: other, samples: [sharpSampleOf('ada', { film: { ...sampleOf('ada').film, frames: 99 } }), sharpSampleOf('bo', { film: { ...sampleOf('bo').film, frames: 132 } })] })
  same([await next.hd('ada'), await next.hd('bo')], [undefined, { state: 'missing' }])
  const calm = join(next.folder('bo'), 'clip')
  cpSync(join(next.folder('bo'), 'baked'), join(calm, 'baked'), { recursive: true })
  for (const file of ['face.json', 'idle.webm', 'picture.jpg']) cpSync(join(next.folder('bo'), file), join(calm, file))
  writeFileSync(join(calm, 'used'), '')
  same(await next.hd('bo'), undefined)
  await next.begin()
  same([next.ran(), next.names()], [[], ['Ada', 'Bo']])
})
for (const [how, says] of [['refuses', /damaged/], ['dies', /did not work/], ['forgets', /not all of it is there/]]) {
  await check(`HD whose unpacking ${how} is said at the avatar, which stays as it is; the next start does not try it again, and a press does`, async () => {
    const r = sharp()
    r.engine.hd = how
    await r.add('ada')
    const { state, hd } = await r.avatar('ada')
    assert(state === 'there' && hd.state === 'failed' && says.test(hd.error), JSON.stringify(hd))
    same([r.names(), r.store().shown, textOf(r.folder('ada'), 'hd.zip')], [['Ada'], true, undefined])
    const next = sharp({ dir: r.dir })
    await next.begin()
    same([next.ran(), await next.hd('ada')], [[], { state: 'missing' }])
    await next.add('ada')
    same([next.ran(), await next.hd('ada')], [['hd.zip'], { state: 'there' }])
  })
}
await check('an HD file that came along damaged, and one that is missing, leave a normal avatar and say what to do', async () => {
  const app = join(temp, 'with bad HD')
  const files = join(app, 'files')
  mkdirSync(files, { recursive: true })
  const bad = Buffer.from(contents['avatar-ada-hd.zip'])
  bad[50] ^= 1
  for (const [name, content] of [['avatar-ada.zip', contents['avatar-ada.zip']], ['avatar-ada-hd.zip', bad], ['avatar-bo.zip', contents['avatar-bo.zip']]]) writeFileSync(join(files, name), content)
  const r = sharp({ app, hasRelease: false })
  await r.add('ada', 'bo')
  same([r.names(), r.ran(), (await r.hd('ada')).error, (await r.hd('bo')).error], [['Ada', 'Bo'], ['film.zip', 'film.zip'],
    'avatar-ada-hd.zip, which came with the app, is damaged. Download the app again.', 'avatar-bo-hd.zip, which comes with the app, is missing. Download the app again.'])
})
await check('the sizes and what is needed on the drive have HD in them, and of an avatar that is there only what it lacks', async () => {
  const r = sharp()
  const { film, hd } = sharpSampleOf('ada')
  const { bytes, diskBytes } = await r.avatar('ada')
  same([bytes, diskBytes], [film.bytes + hd.bytes, film.unpacked + hd.unpacked])
  const making = hd.bytes + hd.bytes + Math.ceil(hd.unpacked * 1.2)
  same(r.samples.roomFor(['ada']), film.unpacked + making)
  const there = sharp({ dir: await older('ada') })
  same(there.samples.roomFor(['ada']), making)
  await there.begin()
  same(there.samples.roomFor(['ada']), 0)
  const large = sharp({ samples: [sharpSampleOf('ada', { hd: { ...hd, unpacked: 1e15 } })] })
  assert(/ GB free, and 120000\d\.\d GB are needed\.$/.test(await refusal(() => large.setup.install([], ['ada']))), 'the sizes')
  same(large.names(), [])
})
await check('without the room for it an avatar that was there before keeps its normal picture, and that is said once', async () => {
  const dir = await older('ada', 'bo')
  const r = sharp({ dir, free: async () => 400_000_000 })
  await r.begin()
  const { state, error } = await r.hd('ada')
  assert(state === 'failed' && /^The drive has 400 MB free, and HD needs 502 MB for Ada\. .*\.$/.test(error), error)
  same([r.ran(), r.downloads(), r.told.filter(line => line.includes('Ada') && line.includes('without HD')).length], [[], [], 1])
  const next = sharp({ dir, free: async () => 400_000_000 })
  await next.begin()
  same([await next.hd('ada'), next.told.filter(line => line.includes('without HD'))], [{ state: 'missing' }, []])
})
await check('stopped, it stays normal until the next start; and one that is deleted while it gets its HD has no fault', async () => {
  const r = sharp()
  r.engine.hd = 'slow'
  await r.setup.install([], ['ada'])
  await until(() => r.engine.runs.length === 2, 'its HD')
  await r.setup.stop()
  same([r.engine.runs[1].isOver, await r.hd('ada'), r.names()], [true, { state: 'missing' }, ['Ada']])
  const next = sharp({ dir: r.dir })
  next.engine.hd = 'slow'
  await next.setup.resume()
  await until(() => next.engine.runs.length === 1, 'its HD')
  const { id } = next.store().samples().get('ada')
  rmSync(join(r.facesDir, id), { recursive: true })
  next.engine.runs[0].stop(1)
  await next.over()
  const { state, error } = await next.avatar('ada')
  same([state, error], ['missing', undefined])
  // Chosen again it comes with its HD.
  next.engine.hd = undefined
  await next.add('ada')
  same([next.names(), await next.hd('ada')], [['Ada'], { state: 'there' }])
})
await check('while the face is installed anew it waits, and an avatar without HD gets that with the face', async () => {
  const r = sharp({ isReal: true })
  await r.setup.install(['face'])
  await r.over()
  same([r.names(), await r.hd('ada')], [['Ada'], { state: 'there' }])
  rmSync(join(r.folder('ada'), 'hd'), { recursive: true })
  await r.setup.remove('face')
  const next = sharp({ dir: r.dir, isReal: true })
  await next.begin()
  same([next.ran(), await next.hd('ada')], [[], { state: 'missing' }])
  await next.setup.install(['face'])
  await next.over()
  same([next.ran(), await next.hd('ada')], [['hd.zip'], { state: 'there' }])
})
await check('the commands wait for HD, bring it for an avatar that lacks it, and say when it is not there', async () => {
  const r = sharp()
  r.engine.hd = 'refuses'
  const failed = await run(r, ['add', 'ada', '--yes'])
  assert(failed.code === 1 && /Ada: it is there, but not in HD\. .*damaged/.test(failed.out), failed.out)
  assert(/there\s+ada\s+Ada: The line of ada\. Not in HD yet\. /.test((await run(r, ['avatars'])).out), 'the list')
  r.engine.hd = undefined
  const added = await run(r, ['add', 'ada', '--yes'])
  assert(added.code === 0 && added.out.includes('It is there, and lacks its HD.') && added.out.endsWith('Ada: it is there.'), added.out)
  same([await r.hd('ada'), (await run(r, ['add', 'ada'])).out], [{ state: 'there' }, 'Everything is there already.'])
})

rmSync(join(temp, 'with samples'), { recursive: true, force: true })
server.close()
await finish()
