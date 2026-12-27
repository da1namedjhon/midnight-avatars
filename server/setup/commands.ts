/**
 * The setup as commands, for people and for agents: the same as the page does, apart from opening Claude Code.
 *
 * `cli.ts` runs this. What it works with comes from there, so that the checks can have a setup of their own.
 * @module setup/commands
 */

import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { sizeText } from '../voice/model-fetch.ts'
import { Refusal } from './refusal.ts'
import type { Setup } from './setup.ts'
import { PART_IDS } from './state.ts'
import type { Avatar, Part, PartId, PartStep, SetupState } from './state.ts'

/** What a command works with. */
export interface CommandLine {
  /** Prints a line of the answer. */
  say: (line: string) => void
  /** Prints what went wrong. */
  warn: (line: string) => void
  /** Shows how far it is, in the place of what was shown before where the window can do that. */
  show: (line: string) => void
  /** Asks for a yes. @returns undefined when nobody is there to answer. */
  ask: (question: string) => Promise<boolean | undefined>
  setup: Setup
  /** Why nothing but looking is possible, as a sentence. */
  problem: string | undefined
  /** The address of the app, when it runs. */
  runningAt: () => Promise<string | undefined>
  /** Fires when the user breaks it off. */
  signal: AbortSignal
}

export const HELP = `The setup of Midnight Avatars

  node server/setup/cli.ts check [--json]             say what this PC has, and how each part stands
  node server/setup/cli.ts install <part>... [--yes]  fetch parts, or go on after a break; --yes agrees to the licences
  node server/setup/cli.ts remove <part>              remove a part again
  node server/setup/cli.ts avatars [--json]           say which avatars come with the app, and which of them are there
  node server/setup/cli.ts add <avatar>... [--yes]    fetch avatars, or go on after a break; they need the face
  node server/setup/cli.ts prepare-windows [--yes]    have Windows set up WSL for the face; it asks for an administrator

With --verbose all that is noted on the way is printed, for finding a fault.

The parts: ${PART_IDS.join(', ')}. The first avatar comes with the face. Every avatar is in HD.
It ends with 0 when all went well, and otherwise with 1; check also when something is lacking that the talk needs.`

/** How long to wait between two looks at how far it is. */
const LOOK_MS = 500

const COMMANDS = ['check', 'install', 'remove', 'avatars', 'add', 'prepare-windows'] as const

/** What a command was called with. */
export interface Command {
  name: typeof COMMANDS[number] | 'help'
  parts: PartId[]
  /** Which avatars, by the names of their folders. */
  avatars: string[]
  isJson: boolean
  isAgreed: boolean
  /** Print also what is noted for finding a fault. */
  isVerbose: boolean
}

/**
 * Read what was typed.
 * @param args - the words behind the program.
 * @returns the command.
 * @throws an error whose message says what is wrong.
 */
export function readCommand(args: readonly string[]): Command {
  const options = { json: { type: 'boolean' }, yes: { type: 'boolean' }, help: { type: 'boolean' }, verbose: { type: 'boolean' } } as const
  const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, options })
  const [said, ...names] = positionals
  const command = { parts: [], avatars: [], isJson: values.json === true, isAgreed: values.yes === true, isVerbose: values.verbose === true }
  if (values.help === true) return { ...command, name: 'help' }
  const name = COMMANDS.find(one => one === said)
  if (name === undefined) throw new Error(said === undefined ? 'Say what is to be done.' : `There is no command ${said}.`)
  if (name === 'avatars' && names.length > 0) throw new Error('avatars lists all of them, and takes no names.')
  if (name === 'add') {
    if (names.length === 0) throw new Error('Say which avatars are to be added.')
    return { ...command, name, avatars: names.map(one => one.toLowerCase()) }
  }
  const parts = names.map((one) => {
    const part = PART_IDS.find(id => id === one)
    if (part === undefined) throw new Error(`There is no part called ${one}.`)
    return part
  })
  if (name === 'check' && parts.length > 0) throw new Error('check looks at everything, and takes no parts.')
  if (name === 'prepare-windows' && parts.length > 0) throw new Error('prepare-windows takes no parts.')
  if (name === 'install' && parts.length === 0) throw new Error('Say which parts are to be installed.')
  if (name === 'remove' && parts.length !== 1) throw new Error('Say which part is to be removed, one at a time.')
  return { ...command, name, parts }
}

/**
 * Carry out a command.
 * @param command - which.
 * @param line - what it works with.
 * @returns the exit code.
 */
export async function runCommand(command: Command, line: CommandLine): Promise<0 | 1> {
  try {
    if (command.name === 'help') {
      line.say(HELP)
      return 0
    }
    if (command.name === 'check') return await check(command, line)
    if (command.name === 'avatars') return await list(command, line)
    if (line.problem !== undefined) throw new Refusal(409, line.problem)
    const address = await line.runningAt()
    if (address !== undefined) throw new Refusal(409, `Midnight Avatars is running at ${address}. Use the setup on its page, or end it first.`)
    if (command.name === 'install' || command.name === 'add') return await install(command, line)
    if (command.name === 'prepare-windows') return await prepareWindows(command, line)
    const [part = 'talk'] = command.parts
    await line.setup.remove(part)
    line.say('It is removed.')
    return 0
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    line.warn(error.message)
    return 1
  }
}

async function check({ isJson }: Command, { say, warn, setup, problem }: CommandLine): Promise<0 | 1> {
  const state = await setup.state()
  if (isJson) say(JSON.stringify(state, null, 2))
  else for (const row of describe(state)) say(row)
  if (problem !== undefined) warn(problem)
  const { checks, parts, claude } = state
  const isInPlace = checks.every(one => one.state !== 'no') && parts.every(part => !part.isNeeded || part.state === 'there')
  const canTalk = isInPlace && claude.program === 'there' && claude.signedIn !== 'no'
  return canTalk && problem === undefined ? 0 : 1
}

async function list({ isJson }: Command, { say, warn, setup, problem }: CommandLine): Promise<0 | 1> {
  const { avatars } = await setup.state()
  if (isJson) say(JSON.stringify(avatars, null, 2))
  else for (const avatar of avatars.list) {
    const { id, name, line, state, why, error, bytes, got } = avatar
    const more = state === 'there' ? isWhole(avatar) ? '' : `Not in HD yet. ${avatar.hd?.error ?? ''}` : why ?? error ?? (got === 0 ? `${sizeText(bytes)} to fetch` : howFar(got, bytes))
    say(`  ${state.padEnd(10)} ${id.padEnd(12)} ${name}: ${line} ${more}`.trimEnd())
  }
  const lacking = problem ?? avatars.why
  if (lacking !== '') warn(lacking)
  return problem === undefined ? 0 : 1
}

/** All of it as lines for a person. */
function describe({ app, checks, parts, claude }: SetupState): string[] {
  const row = (state: string, title: string, says: string): string => `  ${state.padEnd(13)} ${title}: ${says}`
  return [
    `Midnight Avatars ${app.version}, in ${app.folder}`,
    `What it keeps is in ${app.dataFolder}`,
    '',
    'This PC',
    ...checks.map(({ state, title, says }) => row(state, title, says)),
    '',
    'Parts',
    ...parts.map(part => row(part.state, `${part.title} (${part.id})`, aboutPart(part))),
    '',
    'Claude Code',
    row(claude.program, claude.version ?? 'Version not known', claude.says),
    ...claude.used === undefined ? [] : [row('', 'Where', `${claude.used}.${claude.other === undefined ? '' : ` There is one ${claude.other.where} as well. The setup page has a button to use that one.`}`)],
  ]
}

/** How much of all steps is done, in hundredths. */
function percentOf(steps: readonly PartStep[]): number {
  const all = steps.reduce((sum, { share }) => sum + share, 0)
  return Math.floor(100 * steps.reduce((sum, { share, done }) => sum + share * done, 0) / all)
}

/** What a part is at, while it is on its way. */
function underWay({ title, state, got, bytes, steps = [] }: Part): string {
  if (state === 'unpacking') return `${title}: unpacking`
  if (state !== 'installing') return `${title}: ${howFar(got, bytes)}`
  return `${title}: ${steps.find(({ done }) => done < 1)?.title ?? ''}, ${percentOf(steps)} %`
}

const howFar = (got: number, bytes: number): string => `${sizeText(got)} of ${sizeText(bytes)}, ${Math.floor(100 * got / bytes)} %`

function aboutPart({ state, why, error, bytes, got }: Part): string {
  if (state === 'there') return sizeText(bytes)
  return why ?? error ?? (got === 0 ? `${sizeText(bytes)} to fetch` : howFar(got, bytes))
}

/** Whether all of an avatar is there, with its HD when one comes with it. */
const isWhole = ({ state, hd }: Avatar): boolean => state === 'there' && (hd === undefined || hd.state === 'there')

/** An avatar as it is while its HD is on its way, which counts as a part of it here. */
const withHd = (avatar: Avatar): Avatar => {
  const { name, state, hd } = avatar
  return state !== 'there' || hd === undefined || hd.state === 'there' ? avatar : { ...avatar, name: `${name}, HD`, state: hd.state, percent: hd.percent ?? 0 }
}

/** What an avatar is at, while it is on its way. */
function onItsWay({ name, state, got, bytes, percent = 0 }: Avatar): string {
  if (state === 'installing') return `${name}: unpacking, ${percent} %`
  return state === 'waiting' ? `${name}: waiting` : `${name}: ${howFar(got, bytes)}`
}

/** What has become of an avatar. */
function outcomeOf(avatar: Avatar): string {
  const { state, error, hd } = avatar
  if (state !== 'there') return error ?? 'it is not there.'
  return isWhole(avatar) ? 'it is there.' : `it is there, but not in HD. ${hd?.error ?? ''}`.trimEnd()
}

/** What is at work now, or else what waits for that; undefined when neither is. */
const busiest = <One extends Pick<Part | Avatar, 'state'>>(all: readonly One[]): One | undefined => (
  all.find(({ state }) => state === 'fetching' || state === 'unpacking' || state === 'installing') ?? all.find(({ state }) => state === 'waiting')
)

/** Bring parts, avatars, or both. */
async function install({ parts: ids, avatars: names, isAgreed }: Command, { say, show, ask, setup, signal }: CommandLine): Promise<0 | 1> {
  const now = async (which: readonly string[]): Promise<{ parts: Part[]; avatars: Avatar[]; withFace: string | undefined }> => {
    const { parts, avatars } = await setup.state()
    return { parts: parts.filter(({ id }) => ids.includes(id)), avatars: avatars.list.filter(({ id }) => which.includes(id)), withFace: avatars.withFace }
  }
  const before = await now(names)
  const unknown = names.find(name => !before.avatars.some(({ id }) => id === name))
  if (unknown !== undefined) throw new Refusal(400, `There is no avatar called ${unknown}. "node server/setup/cli.ts avatars" lists them.`)
  const parts = before.parts.filter(({ state }) => state !== 'there')
  // The first one comes with the face by itself.
  const chosen = parts.some(({ id }) => id === 'face') && before.withFace !== undefined ? [before.withFace, ...names] : names
  const avatars = (await now(chosen)).avatars.filter(one => !isWhole(one))
  if (parts.length === 0 && avatars.length === 0) {
    say('Everything is there already.')
    return 0
  }
  const impossible = parts.find(({ why }) => why !== undefined)
  if (impossible !== undefined) {
    const how = impossible.state === 'needs-admin' ? ' "node server/setup/cli.ts prepare-windows" begins that.' : ''
    throw new Refusal(409, `${impossible.title}: ${impossible.why ?? ''}${how}`)
  }

  const sizes = (bytes: number, got: number, diskBytes: number): string => `${sizeText(bytes - got)} to fetch, ${sizeText(diskBytes)} on the drive afterwards`
  for (const { title, does, needs, bytes, got, diskBytes, licences } of parts) {
    say(`${title}: ${does}`)
    if (needs !== undefined) say(`  ${needs}`)
    say(`  ${sizes(bytes, got, diskBytes)}`)
    for (const { name, licence, url } of licences) say(`  ${name}: ${licence}, ${url}`)
  }
  for (const { name, line, state, bytes, got, diskBytes } of avatars) {
    say(`${name}: ${line}`)
    say(`  ${state === 'there' ? 'It is there, and lacks its HD.' : sizes(bytes, got, diskBytes)}`)
  }
  const answer = isAgreed || await ask(parts.length > 0 ? 'Do you agree to these licences, and is this to be fetched?' : 'Is this to be fetched?')
  if (answer === undefined) throw new Refusal(409, parts.length > 0 ? 'Nobody is there to answer. Say --yes to agree to the licences.' : 'Nobody is there to answer. Say --yes to begin.')
  if (!answer) {
    say('Nothing was fetched.')
    return 1
  }

  await setup.install(ids, names)
  for (;;) {
    const under = await now(chosen)
    const [part, avatar] = [busiest(under.parts), busiest(under.avatars.map(withHd))]
    if (part === undefined && avatar === undefined) break
    // An avatar waits for the face.
    show(part !== undefined ? underWay(part) : onItsWay(avatar as Avatar))
    await sleep(LOOK_MS, undefined, { signal }).catch(() => undefined)
    if (signal.aborted) {
      await setup.stop(true)
      show('')
      say('Stopped. What has come stays, and the same command goes on from there.')
      return 1
    }
  }
  show('')
  const over = await now(chosen)
  for (const { title, state, error } of over.parts) say(`${title}: ${state === 'there' ? 'it is there.' : error ?? 'it is not there.'}`)
  for (const avatar of over.avatars) say(`${avatar.name}: ${outcomeOf(avatar)}`)
  return over.parts.every(({ state }) => state === 'there') && over.avatars.every(isWhole) ? 0 : 1
}

async function prepareWindows({ isAgreed }: Command, { say, ask, setup }: CommandLine): Promise<0 | 1> {
  const faceNow = async (): Promise<Part | undefined> => (await setup.state()).parts.find(({ id }) => id === 'face')
  const answer = isAgreed || await ask('Windows sets up WSL, which is Linux inside Windows. It asks for an administrator, and has to be restarted afterwards. Is it to begin?')
  if (answer === undefined) throw new Refusal(409, 'Nobody is there to answer. Say --yes to begin.')
  if (!answer) {
    say('Nothing was changed.')
    return 1
  }
  await setup.prepareWindows()
  say('Windows does this in a window of its own.')
  await setup.windowsPrepared()
  const face = await faceNow()
  say(face?.why ?? 'WSL is set up.')
  return face?.state === 'needs-admin' || face?.state === 'impossible' ? 1 : 0
}
