/**
 * All that the setup knows of WSL, which is Linux inside Windows: what is there, what stands in the way, and the app's own Linux in it, in which the
 * avatars are drawn.
 *
 * What is there is read from where Windows notes it. `wsl.exe` is only started once that says that WSL is set up, because otherwise it offers to install
 * it and waits for a key. It is started with a time limit and with the name of the app's own Linux, and never with anything that touches another one:
 * no `--shutdown`, no `--set-default`, and `.wslconfig`, which is for all of them, is only read. Where the user has no other Linux, WSL makes
 * this one its default by itself. Then whoever starts `wsl.exe` without a name lands in here, so a program that wants the user's
 * Linux has to name it, or look with `pc.ts`, which leaves this one out.
 *
 * Whether a Linux with that name is the app's own is not decided here, but in `face.ts`, from its note.
 * @module setup/linux
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import { join, parse } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { linuxPath } from '../avatar/process.ts'
import { ENGINE_DIR, isOwnLinux, LINUX_NAME } from '../host/places.ts'
import { scrubbedParentEnv } from '../host/platform.ts'
import { shellQuote } from '../talk/wsl-command.ts'
import { folderThere } from '../voice/model-fetch.ts'

/** The user in there. An ordinary one, without a password. */
const USER = 'avatar'

const GIB = 2 ** 30
/** What WSL has to have for the engines to be made: memory, and that with what it may swap. A PC with 16 GB gives it a little less than 8, and 2. */
const [LEAST_MEMORY, LEAST_WITH_SWAP] = [7 * GIB, 9 * GIB]
/** How much of the memory that WSL gives a Linux it sees at the least. Its kernel keeps the rest: 2 % of 31 GB, and a larger share of less. */
const SEEN = 15 / 16
/** How long things may take, in ms. */
const [LOOK_MS, SHORT_MS, IMPORT_MS, WINDOW_MS] = [15_000, 60_000, 600_000, 3_600_000]
/** How long a program that is broken off has to end by itself, because its input has ended. */
const GRACE_MS = 3000
/** How long a look at WSL holds: it takes a second, and the page may ask as often. */
const LOOK_KEEP_MS = 60_000
/** How much is kept of what a program says. */
const KEPT = 64 * 1024
/** And how much of its end, in letters, goes into the log with a fault. */
const FOR_THE_LOG = 2000
/** What `wsl.exe` ends with when it is itself what failed: -1, as Node has it. */
const WSL_FAILED = 0xFFFFFFFF
/** What `install.sh` ends with when its last line is a sentence for the user. */
const FOR_THE_USER = 3
/** What the script that asks for an administrator ends with when the user says no. */
const SAID_NO = 77

const system = (...names: string[]): string => join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...names)
const POWERSHELL = system('WindowsPowerShell', 'v1.0', 'powershell.exe')
const WSL = system('wsl.exe')

/** Something of WSL or of the Linux in it does not go, with a sentence for the user. The cause has what was said of it, for the log. */
export class LinuxError extends Error {}

/** How to run a program. */
export interface RunOptions {
  /** All of its input. Without it the input stays open until the program is to end. */
  input?: string
  env?: Readonly<Record<string, string>>
  /** How long it may take. */
  ms: number
  signal?: AbortSignal | undefined
  /** Hears each line that it prints. */
  onLine?: ((line: string) => void) | undefined
}

/** How a program has ended. */
export interface Ran {
  /** Undefined when it could not be started, took too long, or was broken off. */
  code: number | undefined
  /** The last of what it has printed, and of its faults. */
  out: string
  err: string
}

/** Runs a program without a window. It does not throw. */
export type RunProgram = (file: string, args: readonly string[], options: RunOptions) => Promise<Ran>

/** `wsl.exe` itself speaks UTF-16 when it does not know the variable that asks for UTF-8, and Linux programs always speak UTF-8. */
const textOf = (bytes: Buffer): string => bytes.toString(bytes.includes(0) ? 'utf16le' : 'utf8').replaceAll('\uFEFF', '')

/** The one that really does. */
export const runProgram: RunProgram = (file, args, { input, env, ms, signal, onLine }) => new Promise((resolve) => {
  const child = spawn(file, args, { windowsHide: true, stdio: 'pipe', env: { ...scrubbedParentEnv(), WSL_UTF8: '1', ...env } })
  const kept = { out: Buffer.alloc(0), err: Buffer.alloc(0) }
  let isBroken = false
  let killer: NodeJS.Timeout | undefined
  const breakOff = (): void => {
    isBroken = true
    // What runs in Linux ends when its input does. `wsl.exe` alone would leave it running.
    child.stdin.end()
    killer ??= setTimeout(() => { child.kill() }, GRACE_MS)
  }
  const timer = setTimeout(breakOff, ms)
  const over = (code: number | undefined): void => {
    clearTimeout(timer)
    clearTimeout(killer)
    signal?.removeEventListener('abort', breakOff)
    resolve({ code, out: textOf(kept.out), err: textOf(kept.err) })
  }
  for (const name of ['out', 'err'] as const) {
    child[name === 'out' ? 'stdout' : 'stderr'].on('data', (chunk: Buffer) => { kept[name] = Buffer.concat([kept[name], chunk]).subarray(-KEPT) })
  }
  if (onLine !== undefined) {
    const [decoder, rest] = [new StringDecoder('utf8'), { text: '' }]
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (rest.text + decoder.write(chunk)).split(/\r?\n/)
      rest.text = lines.pop() ?? ''
      for (const line of lines) onLine(line)
    })
  }
  // It may end before it has read everything.
  child.stdin.on('error', () => {})
  child.on('error', () => { over(undefined) })
  child.on('close', (code) => { over(isBroken ? undefined : code ?? undefined) })
  if (input !== undefined) child.stdin.end(input)
  if (signal?.aborted === true) breakOff()
  else signal?.addEventListener('abort', breakOff, { once: true })
})

/** A Linux as Windows notes it. */
export interface Registered {
  /** The name of its key, a GUID in braces. */
  id: string
  name: string
  /** Where its disk lies. */
  folder: string
  /** In which WSL it runs, 1 or 2. */
  version: number
}

/** How much of the PC WSL may use. */
export interface WslLimits {
  memoryBytes: number
  swapBytes: number
  /** The user has set that themselves, or something else in the same file. */
  isSet: boolean
  /** The user has taken the graphics card away from it. */
  hasNoCard: boolean
}

/** What this PC has of WSL, and what matters for a Linux in the folder of the app's data. */
export interface Wsl {
  /** The version of the package; undefined when it is not there. */
  version: string | undefined
  /** Whoever manages this PC has forbidden it. */
  isForbidden: boolean
  /** The part of Windows for running another system beside it is switched on. */
  hasPlatform: boolean
  /** And that part runs, which it does not when virtualisation is switched off in the BIOS. */
  isVirtual: boolean
  /** WSL waits for Windows to be started again. */
  isRestartDue: boolean
  linuxes: readonly Registered[]
  /** The {@link Registered.id} of the one that WSL starts when none is named; empty when there is none. */
  usual?: string
  limits: WslLimits
  /** The drive is one inside the PC, and has the file system of Windows. */
  isDriveFit: boolean
  /** Windows keeps the folder compressed or encrypted. */
  isFolderPacked: boolean
}

/** What a `.wslconfig` says of a size, in bytes. */
function sizeIn(text: string | undefined): number | undefined {
  const [, amount, unit = ''] = /^(\d+(?:\.\d+)?)\s*([kmgt]?)b?$/i.exec(text ?? '') ?? []
  return amount === undefined ? undefined : Number(amount) * 1024 ** ' kmgt'.indexOf(unit.toLowerCase() || ' ')
}

/**
 * Work out how much of the PC WSL may use.
 * @param config - the text of `.wslconfig`; empty without one.
 * @param memoryBytes - what the PC has.
 * @returns the limits.
 */
export function limitsFrom(config: string, memoryBytes: number): WslLimits {
  const section = config.split(/^\s*(?=\[)/m).find(part => /^\[wsl2\]/i.test(part)) ?? ''
  const values = new Map(section.split(/\r?\n/).flatMap((line) => {
    const [, key, value] = /^\s*(\w+)\s*=\s*"?([^"#]*?)"?\s*(?:#.*)?$/.exec(line) ?? []
    return key === undefined || value === undefined ? [] : [[key.toLowerCase(), value]]
  }))
  const [setMemory, setSwap] = [sizeIn(values.get('memory')), sizeIn(values.get('swap'))]
  // What WSL takes by itself: half of the memory of the PC, and to swap a quarter of what it has itself, in whole GB.
  const own = setMemory ?? memoryBytes / 2
  return {
    memoryBytes: own,
    swapBytes: setSwap ?? Math.ceil(own / 4 / GIB) * GIB,
    isSet: setMemory !== undefined || setSwap !== undefined,
    hasNoCard: values.get('gpusupport')?.toLowerCase() === 'false',
  }
}

/** Where the user keeps the limits for every Linux in WSL. */
const configPath = (): string => join(homedir(), '.wslconfig')

function readConfig(): string {
  try {
    return readFileSync(configPath(), 'utf8')
  } catch {
    // Most users have none.
    return ''
  }
}

/**
 * What PowerShell is asked. It reads the registry, because `reg.exe` spoils every letter that English does not have, and a folder of a user can have
 * some. There is no double quote in it, so that nothing between here and there can take one for its own.
 */
const LOOK = [
  '$ErrorActionPreference = \'SilentlyContinue\'',
  '[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false',
  '$linuxes = @(Get-ChildItem -LiteralPath \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\' | Where-Object { $_.GetValue(\'DistributionName\') } | ForEach-Object { @{ '
  + 'id = $_.PSChildName; name = $_.GetValue(\'DistributionName\'); folder = [string]$_.GetValue(\'BasePath\'); version = [int]$_.GetValue(\'Version\', 1) } })',
  '$drive = Get-CimInstance Win32_LogicalDisk -Filter (\'DeviceID=\'\'\' + $env:LOOK_DRIVE + \'\'\'\')',
  'ConvertTo-Json -Compress -Depth 4 @{ linuxes = $linuxes; '
  + 'usual = [string](Get-ItemProperty -LiteralPath \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\').DefaultDistribution; '
  + 'version = [string](Get-ItemProperty -LiteralPath \'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss\\MSI\').Version; '
  + 'isForbidden = (Get-ItemProperty -LiteralPath \'HKLM:\\Software\\Policies\\WSL\').AllowWSL -eq 0; '
  // The service that runs other systems comes with that part of Windows.
  + 'hasPlatform = Test-Path -LiteralPath \'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\vmcompute\'; '
  + 'isVirtual = (Get-CimInstance Win32_ComputerSystem).HypervisorPresent -eq $true; '
  // WSL makes this key when it waits for a restart, and Windows forgets it with that.
  + 'isRestartDue = Test-Path -LiteralPath \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\InstallStatus\'; '
  + 'isDriveFit = $drive.DriveType -eq 3 -and $drive.FileSystem -eq \'NTFS\'; '
  + 'isFolderPacked = ([int](Get-Item -LiteralPath $env:LOOK_FOLDER -Force).Attributes -band 0x4800) -ne 0 }',
].join('; ')

/** A folder as two of them can be compared. Windows puts `\\?\` before some. */
const plain = (folder: string): string => folder.replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '').replaceAll('/', '\\').toLowerCase()

/** Whether two paths are the same folder. */
export const isSameFolder = (one: string, other: string): boolean => plain(one) === plain(other)

/** Whether a Linux has the name of the app's own, as WSL compares names. */
export const hasOurName = ({ name }: Pick<Registered, 'name'>): boolean => isOwnLinux(name)

/**
 * Look what this PC has of WSL. Nothing is changed, and no Linux is started.
 * @param folder - where the app's own is to lie; it need not be there.
 * @param run - runs the program that is asked.
 * @param memoryBytes - what the PC has.
 * @param config - the text of the user's `.wslconfig`.
 * @returns it; undefined when that could not be found out.
 */
export async function lookAtWsl(folder: string, run: RunProgram = runProgram, memoryBytes = totalmem(), config = readConfig()): Promise<Wsl | undefined> {
  const env = { LOOK_DRIVE: parse(folder).root.replace(/[\\/]+$/, ''), LOOK_FOLDER: folderThere(join(folder, 'x')) }
  const { code, out } = await run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', LOOK], { input: '', env, ms: LOOK_MS })
  if (code !== 0) return undefined
  try {
    const { version, ...found } = JSON.parse(out) as Omit<Wsl, 'limits' | 'version'> & { version: string }
    return { ...found, version: version === '' ? undefined : version, limits: limitsFrom(config, memoryBytes) }
  } catch {
    return undefined
  }
}

/** What has to be done before there can be a Linux, or why there never can. */
export interface WslProblem {
  state: 'impossible' | 'needs-admin' | 'needs-restart'
  /** Sentences for the user. */
  why: string
}

/**
 * Say what stands between this PC and a Linux.
 * @param wsl - what it has.
 * @param isPrepared - WSL was set up since Windows was started last.
 * @returns the first thing; undefined when nothing does.
 */
export function wslProblem({ version, isForbidden, hasPlatform, isVirtual, isRestartDue }: Wsl, isPrepared: boolean): WslProblem | undefined {
  if (isForbidden) return { state: 'impossible', why: 'The face needs WSL, which is Linux inside Windows, and whoever manages this PC has switched that off. Only they can allow it.' }
  if (version !== undefined && hasPlatform && isVirtual) return undefined
  if (isRestartDue || isPrepared) {
    return { state: 'needs-restart', why: 'Windows has to be restarted before this can go on. Choose Restart, because Shut down is not enough. Then start the app again, and install the face once more.' }
  }
  if (version === undefined || !hasPlatform) {
    return { state: 'needs-admin', why: 'The face needs WSL 2, which is Linux inside Windows, and that is not set up. Windows asks for an administrator to do that, and has to be restarted afterwards.' }
  }
  return {
    state: 'impossible',
    why: 'It needs virtualisation, and that is switched off on this PC. It is switched on in the BIOS, where it is called Intel VT-x, AMD-V or SVM. '
      + 'If it is on there, enter "bcdedit /set hypervisorlaunchtype Auto" in a terminal as an administrator, and restart Windows.',
  }
}

const gigabytes = (bytes: number): string => `${Math.round(bytes / GIB)} GB`

/**
 * Say why the app's own Linux would not do on this PC, although WSL is there.
 * @param wsl - what it has.
 * @returns sentences, one for each reason.
 */
export function whyNoLinux({ limits: { memoryBytes, swapBytes, isSet, hasNoCard }, isDriveFit, isFolderPacked }: Wsl): string[] {
  const isTooSmall = memoryBytes < LEAST_MEMORY || memoryBytes + swapBytes < LEAST_WITH_SWAP
  return [
    isTooSmall && isSet
      ? `Your file ${configPath()} gives Linux ${gigabytes(memoryBytes)} of memory and ${gigabytes(swapBytes)} of swap, and the face needs 8 and 2. Raise "memory" and "swap" there, and restart Windows.`
      : isTooSmall ? `It needs a PC with 16 GB of memory, of which Linux gets 8, and 2 of swap. Here it gets ${gigabytes(memoryBytes)} and ${gigabytes(swapBytes)}.` : '',
    hasNoCard ? `Your file ${configPath()} takes the graphics card away from Linux. Take the line "gpuSupport" out of it, and restart Windows.` : '',
    isDriveFit ? '' : 'The folder of the app has to be on a drive inside this PC that has the file system NTFS.',
    isFolderPacked ? 'Windows compresses or encrypts the folder of the app, and a Linux cannot lie in such a one. Switch that off in its properties.' : '',
  ].filter(reason => reason !== '')
}

/** What the last part of a code of WSL means to the user, in the order in which they are looked for. */
const MEANINGS: readonly (readonly [RegExp, string])[] = [
  [/HYPERV|VIRTUAL_MACHINE|VM_|0x80370102|HCS_E_SERVICE/i, 'Windows could not start the virtual machine for Linux. Virtualisation may be switched off in the BIOS, or Windows waits for a restart.'],
  [/ACCESSDENIED|0x80070005/i, 'Windows did not let WSL write the disk of the Linux. A program that looks for viruses can be in the way.'],
  [/DISK_FULL|0x80070070/i, 'The drive is full.'],
  [/ALREADY_EXISTS|0x800700b7/i, `There is a Linux called ${LINUX_NAME} already, or something in its folder.`],
  [/DISABLED|POLICY/i, 'Whoever manages this PC has switched WSL off.'],
]

const lastLine = (text: string): string => text.trim().split(/\r?\n/).at(-1)?.trim() ?? ''

/** Make a fault out of how a program has ended. `what` begins the sentence, such as `The import of the Linux`. */
function faultOf(what: string, { code, out, err }: Ran): LinuxError {
  const cause = `it ended with ${String(code)} and said: ${err.trim().slice(-FOR_THE_LOG)} ${out.trim().slice(-FOR_THE_LOG)}`
  // Only the code is the same in every language: `Wsl/Service/RegisterDistro/E_ACCESSDENIED`.
  const known = /\bWsl(?:\/\w+)*\/(\w+)/i.exec(out + err)?.[1]
  if (code === WSL_FAILED || code === -1) {
    const meaning = MEANINGS.find(([codes]) => codes.test(known ?? ''))?.[1]
    return new LinuxError(meaning ?? `${what} has failed, and WSL gives ${known === undefined ? 'no reason' : `the reason ${known}`}. Restarting Windows may help.`, { cause })
  }
  if (code === FOR_THE_USER && lastLine(err) !== '') return new LinuxError(lastLine(err), { cause })
  if (code === undefined) return new LinuxError(`${what} took too long, or could not be begun.`, { cause })
  return new LinuxError(`${what} has failed. The last that was said about it: ${lastLine(err) || lastLine(out) || `error ${code}`}`, { cause })
}

/** What was found inside the app's own Linux. */
export interface Inside {
  /** The name of the card as Linux sees it; undefined when it does not see one. */
  card: string | undefined
  /** What WSL has given it, reckoned from the little less that it sees. So this look refuses nothing that the one from outside has let through. */
  memoryBytes: number
  swapBytes: number
}

/** A path in the table of mounts, where blanks end a word and a backslash begins the number of a character. */
const inTable = (text: string): string => text.replace(/[\s\\#]/g, one => `\\${one.charCodeAt(0).toString(8).padStart(3, '0')}`)

/** Whether a folder can be shown to it. One of the network has no letter, and so no place in there. */
export const canBeSeen = (folder: string): boolean => linuxPath(folder) !== folder

/** A folder of Windows that the app's own Linux sees, in the place it would have there with all of the drives. */
export interface Shown {
  folder: string
  /** It may be written to as well. What lies in such a one must never be started or trusted by Windows. */
  isWritable: boolean
}

/**
 * What makes a fresh Linux ready, for the root in it: the user, and that it sees nothing of Windows but these folders, and starts nothing of it.
 * @param shown - the folders.
 * @returns the script. It can be run again, and then sees to other folders.
 */
function readyScript(shown: readonly Shown[]): string {
  // One that holds another one comes first, because it would cover it otherwise.
  const mounts = shown.map(({ folder, isWritable }) => ({ folder, place: linuxPath(folder), mode: isWritable ? 'rw' : 'ro' })).sort((a, b) => a.place.length - b.place.length)
  const table = mounts.map(({ folder, place, mode }) => `${inTable(folder)} ${inTable(place)} drvfs ${mode},noatime,uid=UID,gid=GID,umask=22 0 0`)
  const settings = [
    '[user]', `default=${USER}`,
    '[interop]', 'enabled=false', 'appendWindowsPath=false',
    '[boot]', 'systemd=false',
    '[automount]', 'enabled=false', 'mountFsTab=true',
  ]
  return [
    'set -eu',
    `id -u ${USER} > /dev/null 2>&1 || useradd --create-home --shell /bin/bash ${USER}`,
    `uid=$(id -u ${USER}) gid=$(id -g ${USER})`,
    `printf '%s\\n' ${settings.map(shellQuote).join(' ')} > /etc/wsl.conf`,
    // The numbers of the user are only known in there.
    `printf '%s\\n' ${table.map(shellQuote).join(' ')} | sed "s/uid=UID,gid=GID/uid=$uid,gid=$gid/" > /etc/fstab`,
    // The places for the folders. The first time the drives are mounted over them, so they are made below that.
    'below=$(mktemp -d)',
    'mount --bind / "$below"',
    ...mounts.map(({ place }) => `mkdir -p "$below"${shellQuote(place)}`),
    'umount "$below"',
    'rmdir "$below"',
    '',
  ].join('\n')
}

/**
 * Say what makes a Linux ready that is to see these folders. One that was made ready with something else has to be made ready anew.
 * @param shown - the folders.
 * @returns a checksum of all that is done for it.
 */
export const readyMark = (shown: readonly Shown[]): string => createHash('sha256').update(readyScript(shown)).digest('hex')

/** What is asked in there. Each answer is a line. */
const insideScript = (shown: readonly Shown[]): string => [
  'echo "user=$(id -un)"',
  // Without its mount there is only an empty folder in the place.
  ...shown.map(({ folder, isWritable }, index) => {
    const place = shellQuote(linuxPath(folder))
    return `mountpoint -q ${place} && [ -${isWritable ? 'w' : 'r'} ${place} ] && echo "sees=${index}"`
  }),
  'while read -r name size _; do case $name in MemTotal:) echo "memory=$size" ;; SwapTotal:) echo "swap=$size" ;; esac; done < /proc/meminfo',
  // It comes with the driver for Windows, which WSL lends to every Linux.
  'echo "card=$(timeout 30 /usr/lib/wsl/lib/nvidia-smi --query-gpu=name --format=csv,noheader 2> /dev/null | head -n 1)"',
  'exit 0',
  '',
].join('\n')

/** The app's own Linux. */
export class OwnLinux {
  /** The folder of its disk. */
  readonly folder: string
  private readonly run: RunProgram
  private readonly lookNow: () => Promise<Wsl | undefined>
  private seen: { wsl: Promise<Wsl | undefined>; until: number } | undefined

  /**
   * @param folder - where its disk lies, or is to lie.
   * @param run - runs the programs of Windows; the checks have one of their own.
   * @param look - looks at WSL.
   */
  constructor(folder: string, run: RunProgram = runProgram, look: () => Promise<Wsl | undefined> = () => lookAtWsl(folder, run)) {
    this.folder = folder
    this.run = run
    this.lookNow = look
  }

  /** The file of its disk. */
  get disk(): string {
    return join(this.folder, 'ext4.vhdx')
  }

  /**
   * Look what this PC has of WSL.
   * @param isAnew - not from the last minute.
   * @returns it; undefined when that could not be found out.
   */
  async look(isAnew = false): Promise<Wsl | undefined> {
    if (isAnew || this.seen === undefined || Date.now() > this.seen.until) this.seen = { wsl: this.lookNow(), until: Date.now() + LOOK_KEEP_MS }
    const wsl = await this.seen.wsl
    if (wsl === undefined) this.seen = undefined
    return wsl
  }

  /**
   * Bring it in. Its name and its folder must be free.
   * @param archive - all of its files, as Canonical gives them.
   * @param signal - breaks it off. What is there then is not whole.
   */
  async bringIn(archive: string, signal?: AbortSignal): Promise<void> {
    await this.wsl('The import of the Linux', ['--import', LINUX_NAME, this.folder, archive, '--version', '2'], { input: '', ms: IMPORT_MS, signal })
  }

  /**
   * Make it ready: its user, what it sees of the drives, and that it starts nothing of Windows. It is ended then, because it reads that when it begins.
   * @param shown - the folders it sees. They have to be there whenever it begins.
   * @param signal - breaks it off.
   */
  async makeReady(shown: readonly Shown[], signal?: AbortSignal): Promise<void> {
    await this.wsl('Preparing the Linux', ['-d', LINUX_NAME, '-u', 'root', '--cd', '/', '-e', 'bash', '-s'], { input: readyScript(shown), ms: SHORT_MS, signal })
    await this.end()
  }

  /**
   * Look what there is inside.
   * @param shown - the folders it was made ready for.
   * @param signal - breaks it off.
   * @returns the card and the memory.
   * @throws {LinuxError} when it does not see one of the folders, or is not as it was made ready.
   */
  async lookInside(shown: readonly Shown[], signal?: AbortSignal): Promise<Inside> {
    const { out } = await this.wsl('The look into the Linux', ['-d', LINUX_NAME, '--cd', '/', '-e', 'bash', '-s'], { input: insideScript(shown), ms: SHORT_MS, signal })
    const lines = out.split(/\r?\n/)
    const said = new Map(lines.map(line => [line.split('=', 1)[0] ?? '', line.slice(line.indexOf('=') + 1).trim()]))
    if (said.get('user') !== USER) throw new LinuxError('The Linux of the app did not take its settings. Remove the face and install it again.', { cause: out })
    const hidden = shown.filter((_, index) => !lines.includes(`sees=${index}`)).map(({ folder }) => folder)
    if (hidden.length > 0) throw new LinuxError(`The Linux of the app cannot use the folder ${hidden.join(' and the folder ')}.`, { cause: out })
    const bytesOf = (name: string): number => Number(said.get(name) ?? 0) * 1024
    return { card: said.get('card') || undefined, memoryBytes: bytesOf('memory') / SEEN, swapBytes: bytesOf('swap') }
  }

  /**
   * Run a step of `avatar-engine/install.sh` in there.
   * @param app - the app's folder.
   * @param words - the step and what it needs, with paths as Linux sees them.
   * @param how - what the step is called in a sentence, how long it may take, and who hears its lines.
   * @returns what it printed.
   */
  async step(app: string, words: readonly string[], { what, ...how }: Pick<RunOptions, 'ms' | 'signal' | 'onLine'> & { what: string }): Promise<string> {
    const script = linuxPath(join(app, 'avatar-engine', 'install.sh'))
    return (await this.wsl(what, ['-d', LINUX_NAME, '--cd', '/', '-e', 'bash', script, ENGINE_DIR, ...words], how)).out
  }

  /** End all that runs in it. The Linuxes of the user go on. */
  async end(): Promise<void> {
    await this.run(WSL, ['--terminate', LINUX_NAME], { input: '', ms: SHORT_MS })
  }

  /** Remove it with everything in it. Whoever calls this has made sure that it is the app's. */
  async takeOut(): Promise<void> {
    await this.end()
    await this.wsl('Removing the Linux', ['--unregister', LINUX_NAME], { input: '', ms: IMPORT_MS })
  }

  /**
   * Have Windows set WSL up, in a window of its own, for which it asks for an administrator.
   * @returns false when the user has said no to that.
   */
  async prepareWindows(): Promise<boolean> {
    const start = `try { $done = Start-Process -FilePath $env:LOOK_WSL -ArgumentList '--install', '--no-distribution' -Verb RunAs -PassThru -Wait -ErrorAction Stop; exit $done.ExitCode } catch { exit ${SAID_NO} }`
    const ran = await this.run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', start], { input: '', env: { LOOK_WSL: WSL }, ms: WINDOW_MS })
    this.seen = undefined
    if (ran.code === SAID_NO) return false
    // It ends with 0 also when a restart is needed.
    if (ran.code !== 0) throw new LinuxError('Windows could not set up WSL. It needs an internet connection for that, and Windows Update has to work.', { cause: `${String(ran.code)}: ${ran.err}` })
    return true
  }

  private async wsl(what: string, args: readonly string[], options: RunOptions): Promise<Ran> {
    const ran = await this.run(WSL, args, options)
    options.signal?.throwIfAborted()
    if (ran.code !== 0) throw faultOf(what, ran)
    return ran
  }
}
