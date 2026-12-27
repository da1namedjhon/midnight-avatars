// The files to double-click at the top of the app, with a stand-in for the script that it starts: nothing is installed.
//   node tests/setup/verify-double-click.mjs
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assert, check, finish, same, temp } from '../app/fixtures/checks.mjs'

const [START, REMOVE] = ['Start Midnight Avatars.cmd', 'Remove Midnight Avatars.cmd']
const APP = join(import.meta.dirname, '..', '..')

/** Open it as Windows does, with Enter for whatever waits, and in another folder than its own unless one is given. */
function open(folder, name, cwd = temp) {
  const { status, stdout } = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', `""${join(folder, name)}""`], {
    cwd, input: '\r\n', encoding: 'utf8', timeout: 20_000, windowsHide: true, windowsVerbatimArguments: true,
  })
  return { status, stdout }
}

await check('they start the script beside them, one with an entry in the start menu and one to remove, from a folder with any name, and pass on how that ended', () => {
  const folder = join(temp, 'Jörg & (Co) 100% [new]')
  mkdirSync(join(folder, 'setup'), { recursive: true })
  for (const name of [START, REMOVE]) copyFileSync(join(APP, name), join(folder, name))
  writeFileSync(join(folder, 'setup', 'start-app.ps1'), 'param([switch]$Shortcut, [switch]$Remove, [switch]$Wait)\nWrite-Output "at-$($PSScriptRoot.Length) $Shortcut $Remove $Wait"\nexit 7\n')
  for (const [name, isRemoving] of [[START, false], [REMOVE, true]]) {
    const { status, stdout } = open(folder, name)
    // What removes waits by itself at the end, and not only after a failure, so that its last words can be read.
    same([status, stdout.trim().split(/\r?\n/)[0]], [isRemoving ? 1 : 7, `at-${join(folder, 'setup').length} ${isRemoving ? 'False True False' : 'True False True'}`], name)
    same(stdout.trim().split(/\r?\n/).length, isRemoving ? 2 : 1, name)
  }
})
await check('opened inside the zip, where it lies alone, it says to unpack first', () => {
  const folder = join(temp, 'alone')
  mkdirSync(folder)
  for (const name of [START, REMOVE]) {
    copyFileSync(join(APP, name), join(folder, name))
    const { status, stdout } = open(folder, name)
    assert(status === 1 && stdout.includes('Extract All'), `${name}: ${status} ${stdout}`)
  }
})
// The app gets a place of its own when OneDrive keeps the folder, and then says that this one can be deleted.
await check('their folder can be deleted while the script still runs, also when Windows has opened them in it', () => {
  for (const name of [START, REMOVE]) {
    const folder = join(temp, 'to be deleted')
    mkdirSync(join(folder, 'setup'), { recursive: true })
    copyFileSync(join(APP, name), join(folder, name))
    writeFileSync(join(folder, 'setup', 'start-app.ps1'), '[Environment]::CurrentDirectory = $env:SystemRoot\n[IO.Directory]::Delete([IO.Path]::GetDirectoryName($PSScriptRoot), $true)\nWrite-Output "deleted"\nexit 7\n')
    const { status, stdout } = open(folder, name, folder)
    same([status, stdout.trim().split(/\r?\n/)[0], existsSync(folder)], [1, 'deleted', false], name)
  }
})

await finish()
