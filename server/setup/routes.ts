/**
 * The setup, for the page:
 *
 * - `GET /setup/state` -> {@link SetupState}. The page asks every second while something is under way.
 * - `GET /setup/picture?avatar=` -> the picture of an avatar that comes with the app, for choosing.
 * - `POST /setup/install` `{ parts, avatars }` begins to fetch them, or goes on after a break. One of the two can be left out.
 * - `POST /setup/stop` stops that. What has come stays.
 * - `POST /setup/remove` `{ part }` removes one, but never `talk`.
 * - `POST /setup/prepare-windows` has Windows set up WSL for the face, after it has asked for an administrator.
 * - `POST /setup/claude/look` has Claude Code looked for in WSL as well, and does not wait for that; `POST /setup/claude/use` `{ on }` uses the one on
 *   `windows` or in `wsl` from then on.
 * - `POST /setup/claude/window` opens Claude Code in a window of its own, `POST /setup/claude/install` one with Anthropic's own installer, and
 *   `POST /setup/claude/try` has its terminal tried.
 * - `POST /setup/done` `{ isDone }` keeps that the user has gone through it.
 *
 * Each `POST` answers as the `GET`, or `400` or `409` `{ error }` with a sentence for the user.
 * @module setup/routes
 */

import { createReadStream } from 'node:fs'
import { readObject, sendJson } from '../app/json.ts'
import type { WebRoute } from '../host/platform.ts'
import type { ClaudeSetup } from './claude.ts'
import { Refusal } from './refusal.ts'
import type { Setup } from './setup.ts'
import { PART_IDS } from './state.ts'
import type { PartId } from './state.ts'

/** Take the names of parts from a request. */
function partsIn(names: unknown): PartId[] {
  if (!Array.isArray(names)) throw new Refusal(400, 'No part was named.')
  return names.map((name) => {
    const part = PART_IDS.find(id => id === name)
    if (part === undefined) throw new Refusal(400, `There is no part called ${JSON.stringify(name)}.`)
    return part
  })
}

/** Take from a request what is to be installed. */
function wantedIn({ parts = [], avatars = [] }: Record<string, unknown>, setup: Setup): Parameters<Setup['install']> {
  if (!Array.isArray(avatars)) throw new Refusal(400, 'No avatar was named.')
  const unknown = avatars.find(id => typeof id !== 'string' || setup.samples.picture(id) === undefined)
  if (unknown !== undefined) throw new Refusal(400, `There is no avatar called ${JSON.stringify(unknown)}.`)
  const ids = partsIn(parts)
  if (ids.length === 0 && avatars.length === 0) throw new Refusal(400, 'Nothing was named that is to be installed.')
  return [ids, avatars as string[]]
}

/**
 * Put the routes on the server.
 * @param setup - what they speak to.
 * @param claude - the same for Claude Code.
 * @param route - registers one that only answers pages of this app on this PC.
 */
export function setupRoutes(setup: Setup, claude: ClaudeSetup, route: (path: string, handler: WebRoute['handler']) => void): void {
  route('/setup/state', async (req, res) => {
    if (req.method === 'GET') sendJson(res, 200, await setup.state())
    else sendJson(res, 405, { error: 'use GET /setup/state' })
  })
  route('/setup/picture', (req, res) => {
    const path = setup.samples.picture(new URL(req.url ?? '/', 'http://x').searchParams.get('avatar') ?? '')
    if (path === undefined || req.method !== 'GET') {
      sendJson(res, path === undefined ? 404 : 405, { error: path === undefined ? 'There is no such avatar.' : 'use GET /setup/picture' })
      return
    }
    // It is part of this version of the app, and there can be another one tomorrow.
    res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' })
    createReadStream(path).on('error', () => { res.destroy() }).pipe(res)
  })
  const work: Record<string, (body: Record<string, unknown>) => void | Promise<void>> = {
    '/setup/install': body => setup.install(...wantedIn(body, setup)),
    '/setup/stop': () => setup.stop(),
    '/setup/remove': ({ part }) => setup.remove(partsIn([part])[0] as PartId),
    '/setup/prepare-windows': () => setup.prepareWindows(),
    '/setup/claude/look': () => { void claude.look() },
    '/setup/claude/use': ({ on }) => {
      if (on !== 'windows' && on !== 'wsl') throw new Refusal(400, 'Which Claude Code is to be used has to be said with "windows" or "wsl".')
      claude.use(on)
    },
    '/setup/claude/window': () => { claude.openWindow() },
    '/setup/claude/install': () => { claude.install() },
    '/setup/claude/try': () => { claude.try() },
    '/setup/done': ({ isDone }) => {
      if (typeof isDone !== 'boolean') throw new Refusal(400, 'Whether the setup is done has to be said with true or false.')
      setup.setDone(isDone)
    },
  }
  for (const [path, act] of Object.entries(work)) {
    route(path, async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: `use POST ${path}` })
        return
      }
      try {
        await act(await readObject(req) ?? {})
      } catch (error) {
        if (!(error instanceof Refusal)) throw error
        sendJson(res, error.status, { error: error.message })
        return
      }
      sendJson(res, 200, await setup.state())
    })
  }
}
