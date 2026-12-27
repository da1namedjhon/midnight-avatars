// The settings file: what is read, what is refused and in what words, and what is written.
//   node tests/app/verify-settings.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { folderProblem, insideLinux, Settings, typedFolder } from '../../server/app/settings.ts'
import * as voice from '../../server/voice/voice.ts'
import { assert, check, finish, same, temp, thrownBy } from './fixtures/checks.mjs'

const file = join(temp, 'data', 'settings.json')
const work = join(temp, 'my work')
mkdirSync(join(temp, 'data'))
mkdirSync(work)
let warnings = []
const settingsWith = (content) => {
  if (content !== undefined) writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  warnings = []
  return new Settings(file, { voice: voice.Config }, (message) => { warnings.push(message) })
}

await check('without a file nothing is chosen, everything has its default, and no file is made', () => {
  const settings = settingsWith()
  same([settings.port, settings.choices], [4800, { workFolder: '', listening: 'whisper', workerMode: 'auto', approveByVoice: true, useOwnKey: false, trustedFolder: '' }])
  same([settings.part('voice').kokoroDtype, settings.isSet('voice', 'kokoroDtype'), existsSync(file)], ['fp32', false, false])
})
await check('what is in the file counts, over the defaults of its part', () => {
  const settings = settingsWith({ port: 5000, listening: 'browser', parts: { voice: { kokoroVoice: 'bf_emma' } } })
  same([settings.port, settings.choices.listening, settings.part('voice').kokoroVoice, settings.part('voice').maxTextChars], [5000, 'browser', 'bf_emma', 2000])
  same([settings.isSet('voice', 'kokoroVoice'), warnings], [true, []])
})
await check('the mark that some editors put in front does not matter', () => { same(settingsWith('\uFEFF{ "port": 5001 }').port, 5001) })
await check('a wrong value, a wrong part, and what is not JSON are refused with the file and the reason', async () => {
  for (const [content, words] of [
    [{ port: 'x' }, 'port'], [{ port: 70_000 }, 'port'], [{ listening: 'me' }, 'listening'], [{ approveByVoice: 'no' }, 'approveByVoice'], [{ useOwnKey: 'yes' }, 'useOwnKey'],
    [{ parts: { voice: { maxTextChars: -1 } } }, 'maxTextChars'], ['{ "port": 1', 'not valid JSON'], ['[]', 'JSON object'],
  ]) {
    const { message, constructor } = await thrownBy(() => settingsWith(content))
    assert(constructor.name === 'SettingsError' && message.includes(file) && message.includes(words), message)
  }
})
await check('a name that means nothing is told, and does not stop the app', () => {
  settingsWith({ prot: 1, parts: { voice: { kokoroVoise: 'x' }, vioce: {} } })
  same(warnings.length, 1)
  for (const name of ['prot', 'parts.voice.kokoroVoise', 'parts.vioce']) assert(warnings[0].includes(name), warnings[0])
})
await check('a change is kept, writes no defaults, leaves the rest of the file as it was, and no other file behind', () => {
  const settings = settingsWith({ mine: 1, parts: { voice: { kokoroVoice: 'bf_emma' } } })
  settings.change({ workFolder: ` "${work}\\" `, port: 9, parts: {} })
  same(settings.choices.workFolder, work)
  same(JSON.parse(readFileSync(file, 'utf8')), { mine: 1, parts: { voice: { kokoroVoice: 'bf_emma' } }, workFolder: work })
  same(settingsWith().choices.workFolder, work)
  same(readdirSync(join(temp, 'data')), ['settings.json'])
})
await check('a change that cannot be used changes nothing, and says why in a sentence', async () => {
  const settings = settingsWith({ workFolder: work })
  for (const [change, words] of [
    [{ workFolder: join(temp, 'none') }, 'There is no folder'], [{ workFolder: 'projects' }, 'whole path'], [{ workFolder: '/home/me' }, 'whole path'], [{ workFolder: '' }, 'No folder'],
    [{ workFolder: file }, 'is a file'], [{ workFolder: 5 }, 'has to be a path'], [{ listening: 'me' }, 'listening'], ...['bypassPermissions', 'dontAsk', 'plan', 'manual', 'Auto', ''].map(workerMode => [{ workerMode }, 'workerMode']),
    ...['false', 'true', '', 0, 1, null, [], {}].flatMap(not => [[{ approveByVoice: not }, 'Allow by voice has to be on or off.'], [{ useOwnKey: not }, 'Use my own key has to be on or off.']]),
  ]) assert((await thrownBy(() => { settings.change(change) })).message.includes(words), JSON.stringify(change))
  same([settings.choices.workFolder, JSON.parse(readFileSync(file, 'utf8'))], [work, { workFolder: work }])
})
await check('how much Claude Code may do is one of three, is kept, and is told apart from what nobody has chosen', () => {
  const settings = settingsWith({})
  same([settings.choices.workerMode, settings.isChosen('workerMode')], ['auto', false])
  for (const workerMode of ['acceptEdits', 'default', 'auto']) {
    settings.change({ workerMode })
    same([settings.choices.workerMode, settings.isChosen('workerMode'), settingsWith().choices.workerMode, JSON.parse(readFileSync(file, 'utf8'))], [workerMode, true, workerMode, { workerMode }])
  }
})
await check('a spoken yes counts until the user turns that off, which is kept and told apart from what nobody has chosen', () => {
  const settings = settingsWith({})
  same([settings.choices.approveByVoice, settings.isChosen('approveByVoice')], [true, false])
  for (const approveByVoice of [false, true]) {
    settings.change({ approveByVoice })
    same([settings.choices.approveByVoice, settings.isChosen('approveByVoice')], [approveByVoice, true])
    same([settingsWith().choices.approveByVoice, JSON.parse(readFileSync(file, 'utf8'))], [approveByVoice, { approveByVoice }])
  }
})
await check('a key of the user\'s own is used only once they have chosen that, which is kept as yes or no and nothing else', () => {
  const settings = settingsWith({})
  same([settings.choices.useOwnKey, settings.isChosen('useOwnKey')], [false, false])
  for (const useOwnKey of [true, false]) {
    settings.change({ useOwnKey })
    same([settings.choices.useOwnKey, settings.isChosen('useOwnKey')], [useOwnKey, true])
    same([settingsWith().choices.useOwnKey, JSON.parse(readFileSync(file, 'utf8'))], [useOwnKey, { useOwnKey }])
  }
})
await check('a file with a mode that asks less is refused as a whole, so nothing starts with it', async () => {
  const { message } = await thrownBy(() => settingsWith({ workerMode: 'bypassPermissions' }))
  assert(message.includes(file) && message.includes('workerMode'), message)
})
await check('that the user trusts the folder is kept for that one: another one asks again, and so does the first one after that', async () => {
  const other = join(temp, 'another')
  mkdirSync(other)
  const settings = settingsWith({ workFolder: work })
  same([settings.isTrusted, settings.choices.trustedFolder], [false, ''])
  settings.change({ trustedFolder: ` "${work}\\" ` })
  same([settings.isTrusted, settings.choices.trustedFolder, settingsWith().isTrusted], [true, work, true])
  // Neither the same folder again nor another choice changes that.
  settings.change({ workFolder: work, workerMode: 'default' })
  same(settings.isTrusted, true)
  settings.change({ workFolder: other })
  same([settings.isTrusted, settings.choices.trustedFolder], [false, ''])
  settings.change({ workFolder: work })
  same(settings.isTrusted, false)
  settings.change({ workFolder: other, trustedFolder: other })
  same([settings.isTrusted, settingsWith().isTrusted], [true, true])
  settings.change({ trustedFolder: '' })
  same([settings.isTrusted, settingsWith().isTrusted], [false, false])
})
await check('it can only be said of the folder that is chosen, and a file with two different ones counts as not said', async () => {
  const settings = settingsWith({ workFolder: work })
  for (const trustedFolder of [temp, join(work, 'in it'), work.toUpperCase(), 'x', 5, true, null, [work]]) {
    assert((await thrownBy(() => { settings.change({ trustedFolder }) })).message.includes('trust the folder'), JSON.stringify(trustedFolder))
  }
  same([settings.isTrusted, JSON.parse(readFileSync(file, 'utf8'))], [false, { workFolder: work }])
  assert((await thrownBy(() => { settingsWith({}).change({ trustedFolder: work }) })).message.includes('trust the folder'))
  same([settingsWith({ workFolder: work, trustedFolder: temp }).isTrusted, settingsWith({ trustedFolder: '' }).isTrusted], [false, false])
})
await check('a path to a device is no folder, and what Windows cannot open is said with a sentence', async () => {
  for (const folder of ['\\\\.\\C:\\', '\\\\?\\C:\\', '\\\\?\\UNC\\pc\\share', '//./C:/', '\\\\.\\PhysicalDrive0', '\\\\\\pc']) assert(folderProblem(folder)?.startsWith('Give the whole path'), folder)
  assert(folderProblem('C:\\a\0b').startsWith('Windows cannot open'), folderProblem('C:\\a\0b'))
  const settings = settingsWith({ workFolder: work })
  for (const workFolder of ['\\\\.\\C:\\', '//?/C:/', 'C:\\a\0b']) same((await thrownBy(() => { settings.change({ workFolder }) })).name, 'Error', workFolder)
  same(settings.choices.workFolder, work)
})
await check('where Claude Code runs in Linux, a folder has to be on a drive or in that very Linux; without its name none of its folders is taken', () => {
  const at = distro => ({ claudeOn: 'wsl', distro })
  same(folderProblem(work, at('')), undefined)
  for (const start of ['\\\\wsl.localhost\\', '\\\\wsl$\\', '//WSL.localhost/']) {
    const folder = `${start}None-of-this-name\\home\\me`
    same(insideLinux(folder), { linux: 'None-of-this-name', path: '/home/me' })
    assert(folderProblem(folder, at('Ubuntu')).endsWith('is in the Linux called None-of-this-name, but Claude Code runs in the one called Ubuntu.'), folder)
    assert(folderProblem(folder, at('')).includes('do not say in which one Claude Code runs'), folder)
    // The right one, which is looked up then.
    assert(/^(There is no folder|Windows cannot open the folder)/.test(folderProblem(folder, at('none-of-THIS-name'))), folderProblem(folder, at('none-of-THIS-name')))
  }
  same([insideLinux('\\\\wsl.localhost\\A'), insideLinux('C:\\a')], [{ linux: 'A', path: '/' }, undefined])
  assert(folderProblem('\\\\none.invalid\\share', at('Ubuntu')).includes('Choose a folder on a drive'))
})
await check('a path is taken as people type and paste it', () => {
  same(['  C:\\a\\b\\  ', '"C:\\a b"', 'C:/a/b', 'C:\\', '""', '\\\\pc\\share\\x\\'].map(typedFolder), ['C:\\a\\b', 'C:\\a b', 'C:\\a\\b', 'C:\\', '', '\\\\pc\\share\\x'])
  same(folderProblem(work), undefined)
})
await finish()
