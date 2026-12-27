/**
 * Looks what this PC has, and says what that means for the app. It only looks: nothing is changed, and no Linux is started.
 *
 * - The graphics card is asked for with `nvidia-smi.exe`, which comes with NVIDIA's driver. Where that is missing there is no NVIDIA card, or
 *   no driver, and either way nothing can compute on one.
 * - What there is of WSL, `linux.ts` reads from where Windows notes it.
 *
 * Each program has a time limit, and none of this throws: what cannot be told is `undefined`, and the page is told `unknown`.
 * @module setup/pc
 */

import { execFile } from 'node:child_process'
import { arch, availableParallelism, homedir, release, totalmem } from 'node:os'
import { join } from 'node:path'
import { scrubbedParentEnv } from '../host/platform.ts'
import { sizeText } from '../voice/model-fetch.ts'
import { hasOurName, lookAtWsl, whyNoLinux, wslProblem } from './linux.ts'
import type { Registered, Wsl } from './linux.ts'
import type { Check, Profile } from './state.ts'

/** A graphics card of NVIDIA. */
export interface Card {
  name: string
  /** As it is sold: 8 for one that has 8188 MiB. */
  gigabytes: number
  /** The version of its driver, such as `551.61`. */
  driver: string
}

/** The Linux of a user: its name, and in which WSL it runs. */
export type Linux = Pick<Registered, 'name' | 'version'>

/** What this PC has. What could not be told is undefined. */
export interface Pc {
  /** The build of Windows, such as 26100; 0 when this is no Windows. */
  build: number
  /** The processor is made for ARM, and runs programs for x64 by translating them. */
  isArm: boolean
  memoryBytes: number
  /** The logical ones, of which a core has one or two. */
  processors: number
  /** The one with the most memory; null when there is none, or no driver for it. */
  card: Card | null | undefined
  /** Those of the user, without the app's own and those that other programs keep for themselves. */
  linux: readonly Linux[] | undefined
  wsl: Wsl | undefined
}

/**
 * Runs a program that only tells something.
 * @returns what it printed; null when it is not there or ended with a fault, undefined when it did not answer in time.
 */
export type Ask = (file: string, args: readonly string[]) => Promise<string | null | undefined>

/** How long each program may take. */
const ASK_MS = 5000
/** The first Windows with the terminal that Claude Code is shown in: version 1809 of Windows 10. */
const FIRST_BUILD = 17_763
const FIRST_WINDOWS_11 = 22_000
/** From this one on the driver has what the program for a card is made with, CUDA 12.4. */
const CUDA_DRIVER = '551.61'
/** What the large model needs on the card, in GB. */
const LARGE_CARD_GB = 4
/** What the face needs: the first Windows whose WSL can use the card, version 21H2 of Windows 10, and the driver for CUDA 12.8. */
const FACE = { cardGb: 8, build: 19_044, driver: '572.61' } as const
/** Under these the user is told, in GB of memory. */
const [TALK_MEMORY_GB, FACE_MEMORY_GB] = [8, 16]
/**
 * From what on the app may take all it can. These are estimates (`docs/hardware.md`).
 *
 * - The card: three avatars and the large model for listening take up to 6.5 GB of it, Windows, the browser and a game want theirs beside that, and
 *   those with 12 GB or more are as a rule the faster ones.
 * - The processors: the voice is computed there while the page is drawn, and on the laptop that was tried they were what ran short.
 * - The memory: a face takes up to 6.2 GB, in a Linux that gets half of what the PC has, and Windows, the browser and a game want theirs beside it.
 */
const FULL = { cardGb: 12, processors: 16, memoryGb: 32 } as const
/** What other programs keep for themselves in WSL. */
const NO_LINUX = /^(?:docker|rancher|podman)-/i

/** The Linuxes of the user: neither the app's own nor those that other programs keep for themselves. */
const usersOwn = ({ linuxes }: Wsl): Registered[] => linuxes.filter(one => !NO_LINUX.test(one.name) && !hasOurName(one))

/**
 * The Linuxes in which Claude Code can be looked for: those of the user, as for {@link nameLinux} only of WSL 2.
 * @param wsl - what there is.
 * @returns their names, that of the one that WSL starts by itself first. None without the package of WSL, also when Windows still knows some:
 *   the `wsl.exe` that it has then offers to install it.
 */
export function linuxesForClaude(wsl: Wsl): string[] {
  if (wsl.isForbidden || wsl.version === undefined) return []
  return usersOwn(wsl).filter(({ version }) => version === 2).sort((a, b) => Number(b.id === wsl.usual) - Number(a.id === wsl.usual)).map(({ name }) => name)
}

const ask: Ask = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: ASK_MS, env: scrubbedParentEnv() }, (error, stdout) => {
    resolve(error === null ? stdout : error.killed === true ? undefined : null)
  })
})

/** Read the list of cards, one to a line: name, memory in MiB, driver. */
function bestCard(text: string): Card | null | undefined {
  const cards = text.split(/\r?\n/).flatMap((line) => {
    const [, name, memory, driver] = /^(.+?),\s*(\d+),\s*([\d.]+)\s*$/.exec(line) ?? []
    return name === undefined || driver === undefined ? [] : [{ name: name.trim(), gigabytes: Math.round(Number(memory) / 1024), driver }]
  })
  const [best] = cards.sort((a, b) => b.gigabytes - a.gigabytes)
  // Something was said that is not understood here.
  return best ?? (text.trim() === '' ? null : undefined)
}

async function lookForCard(run: Ask): Promise<Card | null | undefined> {
  const args = ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits']
  const system = await run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'), args)
  // Where older drivers have it.
  const text = system === null ? await run(join(process.env.ProgramW6432 ?? 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'), args) : system
  return typeof text === 'string' ? bestCard(text) : text
}

/**
 * Look what this PC has.
 * @param run - runs the programs that tell of the card; the tests have one of their own.
 * @param lookAtLinux - looks at WSL.
 * @returns all of it, after a few seconds at the most.
 */
export async function lookAtPc(run: Ask = ask, lookAtLinux: () => Promise<Wsl | undefined> = () => lookAtWsl(homedir())): Promise<Pc> {
  const [card, wsl] = await Promise.all([lookForCard(run), lookAtLinux()])
  return {
    build: process.platform === 'win32' ? Number(release().split('.')[2]) : 0,
    isArm: arch() === 'arm64' || /ARM/i.test(process.env.PROCESSOR_IDENTIFIER ?? ''),
    memoryBytes: totalmem(),
    processors: availableParallelism(),
    card,
    linux: wsl && usersOwn(wsl).map(({ name, version }) => ({ name, version })),
    wsl,
  }
}

/**
 * Fill in the Linux that Claude Code runs in, when the settings only say that it runs in one: the user's, where they have exactly one of WSL 2.
 * Otherwise it stays empty, and whoever would start Claude Code says that it has to be named (`../talk/place-wsl.ts`). The default of WSL does
 * not count, because that can be the app's own Linux.
 * @param config - the settings of the talk, which are changed.
 * @param look - looks at WSL.
 */
export async function nameLinux(config: { claudeOn: string; distro: string }, look: () => Promise<Wsl | undefined> = () => lookAtWsl(homedir())): Promise<void> {
  if (config.claudeOn !== 'wsl' || config.distro !== '') return
  const wsl = await look()
  const [one, ...more] = wsl === undefined ? [] : usersOwn(wsl).filter(({ version }) => version === 2)
  if (one !== undefined && more.length === 0) config.distro = one.name
}

/** Whether a version is the other one or a later one. */
function isFrom(version: string, first: string): boolean {
  const [a, b] = [version, first].map(text => text.split('.').map(Number)) as [number[], number[]]
  const at = b.findIndex((part, index) => part !== (a[index] ?? 0))
  return at === -1 || (a[at] ?? 0) > (b[at] as number)
}

/**
 * Say why the large model for listening cannot run here.
 * @param pc - what the PC has.
 * @returns sentences; undefined when it can.
 */
export function whyNoLargeModel({ card }: Pc): string | undefined {
  if (card === undefined) return 'It needs an NVIDIA card, and which card this PC has could not be found out just now.'
  if (card === null) return `It needs an NVIDIA card with at least ${LARGE_CARD_GB} GB of memory and its driver, and none was found.`
  if (card.gigabytes < LARGE_CARD_GB) return `It needs an NVIDIA card with at least ${LARGE_CARD_GB} GB of memory. The ${card.name} has ${card.gigabytes} GB.`
  if (!isFrom(card.driver, CUDA_DRIVER)) return `It needs version ${CUDA_DRIVER} or later of NVIDIA's driver, and this PC has ${card.driver}. NVIDIA's website has a newer one.`
  return undefined
}

/** Memory in GB, as it is said. */
const inGb = (bytes: number): number => Math.round(bytes / 2 ** 30)

/**
 * Tell how much the app should do on this PC.
 * @param pc - what the PC has.
 * @returns the proposal, and what it follows from.
 */
export function profileFor({ card, processors, memoryBytes }: Pc): Profile {
  const memory = inGb(memoryBytes)
  const lacks = [
    card ? '' : 'its graphics card is not known',
    card && card.gigabytes < FULL.cardGb ? `its graphics card has ${card.gigabytes} GB instead of ${FULL.cardGb}` : '',
    processors < FULL.processors ? `its processor has ${processors} threads instead of ${FULL.processors}` : '',
    // Windows does not count what it keeps for the graphics.
    memory < FULL.memoryGb - 2 ? `it has ${memory} GB of memory instead of ${FULL.memoryGb}` : '',
  ].filter(lack => lack !== '')
  if (lacks.length === 0) return { best: 'full', says: 'This PC should be strong enough for Full.' }
  return { best: 'balanced', says: `Balanced fits this PC better than Full: ${lacks.join(', ')}.` }
}

/** Whether the face can be drawn on a card. Every one that is called RTX is of the 20 series or newer. */
const isCardForFace = ({ name, gigabytes }: Card): boolean => /\bRTX\b/i.test(name) && gigabytes >= FACE.cardGb

/**
 * Say why the face cannot be drawn here. What could not be found out does not count, and what an administrator can mend is said by `linux.ts`.
 * @param pc - what the PC has.
 * @param free - bytes on the drive; undefined when that is not known.
 * @param room - how much of that the face needs.
 * @returns sentences, all reasons there are; undefined when there is none.
 */
export function whyNoFace({ build, card, wsl }: Pc, free: number | undefined, room: number): string | undefined {
  const wanted = `It needs an NVIDIA RTX card, of the 20 series or newer, with at least ${FACE.cardGb} GB of memory`
  const reasons = [
    build < FACE.build ? 'It needs Windows 11, or Windows 10 from version 21H2 on.' : '',
    card === null ? `${wanted}, and none with its driver was found. Graphics of AMD or Intel cannot draw the avatars.` : '',
    card && !isCardForFace(card) ? `${wanted}. This PC has the ${card.name} with ${card.gigabytes} GB.` : '',
    card && !isFrom(card.driver, FACE.driver) ? `It needs version ${FACE.driver} or later of NVIDIA's driver, and this PC has ${card.driver}. NVIDIA's website has a newer one.` : '',
    ...wsl === undefined ? [] : whyNoLinux(wsl),
    free !== undefined && free < room ? `It needs ${sizeText(room)} free on the drive, and there are ${sizeText(free)}.` : '',
  ].filter(reason => reason !== '')
  return reasons.length === 0 ? undefined : reasons.join(' ')
}

/** Room on the drive, and what is to go there. */
export interface Room {
  /** The drive, such as `C:`. */
  drive: string
  /** Undefined when that is not known. */
  free: number | undefined
  /** What the talk still needs. */
  forTalk: number
  /** What all parts still need that this PC can have. */
  forAll: number
}

type Finding = Pick<Check, 'state' | 'says'>

function aboutWindows({ build, isArm }: Pc): Finding {
  if (Number.isNaN(build)) return { state: 'unknown', says: 'Which Windows this is could not be found out.' }
  if (build === 0) return { state: 'no', says: 'The app runs on Windows only.' }
  if (build < FIRST_BUILD) return { state: 'no', says: 'This Windows is too old. The app needs Windows 10 from version 1809 on, or Windows 11.' }
  const name = build < FIRST_WINDOWS_11 ? 'Windows 10' : 'Windows 11'
  if (isArm) return { state: 'warn', says: `${name} on an ARM processor. The app is made for x64 processors, and was not tried on this one.` }
  return { state: 'ok', says: `${name}, 64 bit.` }
}

function aboutMemory({ memoryBytes }: Pc): Finding {
  const memory = inGb(memoryBytes)
  // Windows does not count what it keeps for the graphics.
  if (memory < TALK_MEMORY_GB - 1) return { state: 'warn', says: `${memory} GB. Less than ${TALK_MEMORY_GB} GB may be too little for talking.` }
  if (memory < FACE_MEMORY_GB - 2) return { state: 'ok', says: `${memory} GB. That should do for talking; the face needs about ${FACE_MEMORY_GB} GB.` }
  return { state: 'ok', says: `${memory} GB.` }
}

function aboutDrive({ drive, free, forTalk, forAll }: Room): Finding {
  if (free === undefined) return { state: 'unknown', says: `How much is free on ${drive} could not be found out.` }
  const says = `${sizeText(free)} free on ${drive}.`
  if (free < forTalk) return { state: 'no', says: `${says} Talking needs ${sizeText(forTalk)}.` }
  if (free < forAll) return { state: 'warn', says: `${says} That is not enough for every part.` }
  return { state: 'ok', says }
}

function aboutCard(pc: Pc): Finding {
  const { card } = pc
  if (card === undefined) return { state: 'unknown', says: 'Which card this PC has could not be found out.' }
  if (card === null) return { state: 'warn', says: 'No NVIDIA card with its driver was found. Talking works without one, the avatars do not.' }
  const says = `${card.name} with ${card.gigabytes} GB, driver ${card.driver}.`
  const isForFace = isCardForFace(card) && isFrom(card.driver, FACE.driver)
  const lacks = [isForFace ? '' : 'the avatars', whyNoLargeModel(pc) === undefined ? '' : 'the large listening model'].filter(lack => lack !== '')
  if (lacks.length > 0) return { state: 'warn', says: `${says} That is not enough for ${lacks.join(' and ')}. Talking works.` }
  return { state: 'ok', says }
}

function aboutLinux({ linux, wsl }: Pc): Finding {
  if (linux === undefined || wsl === undefined) return { state: 'unknown', says: 'Whether it is there could not be found out. Only the face needs it.' }
  const right = linux.find(({ version }) => version === 2)
  const problem = wslProblem(wsl, false)
  if (problem === undefined) return { state: 'ok', says: right === undefined ? 'It is there.' : `It is there, with ${right.name}.` }
  if (problem.state === 'impossible') return { state: 'warn', says: `Only the face needs it. ${problem.why}` }
  if (right !== undefined) return { state: 'warn', says: 'It is an older one, or waits for a restart of Windows. Only the face needs more.' }
  if (linux.length > 0) return { state: 'warn', says: 'There is only WSL 1. Only the face needs WSL 2.' }
  return { state: 'warn', says: 'It is not set up. Only the face needs it.' }
}

/**
 * Say of each thing how it stands.
 * @param pc - what the PC has.
 * @param room - on the drive of the app's folder.
 * @returns the checks, in the order of the page.
 */
export function checksOf(pc: Pc, room: Room): Check[] {
  return [
    { id: 'windows', title: 'Windows', ...aboutWindows(pc) },
    { id: 'memory', title: 'Memory', ...aboutMemory(pc) },
    { id: 'drive', title: 'Free space', ...aboutDrive(room) },
    { id: 'card', title: 'Graphics card', ...aboutCard(pc) },
    { id: 'wsl', title: 'Linux inside Windows (WSL 2)', ...aboutLinux(pc) },
  ]
}
