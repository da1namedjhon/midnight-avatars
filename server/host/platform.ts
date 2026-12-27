/**
 * What the parts of the app need from the program that runs them: a web server to put their routes on, a way to start other
 * programs, a log, and a place to say what has to be undone at the end. Nothing else of the surroundings is used, so the parts
 * can run in any program that supplies a {@link Context}, and in tests with a made-up one.
 *
 * Each part is a module with `inject` (the services it cannot do without), `Config` (its settings, see `schema.ts`) and
 * `apply(ctx, config)`, which starts it.
 * @module host/platform
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex, Readable, Writable } from 'node:stream'
import { APP_NAME } from './places.ts'

/** What a part gets when it is started. */
export interface Context {
  readonly logger: Logger
  readonly webServer: WebServer
  readonly subprocess: SubprocessRuntime
  /**
   * Start something that has to be undone. `start` runs at once; what it returns runs when the part is stopped, in the reverse
   * order of starting, and a promise it returns is waited for.
   * @param start - starts it and returns how to undo it.
   * @param label - what it is, for messages.
   */
  effect(start: () => () => void | Promise<void>, label?: string): void
}

/** The program's log. */
export interface Logger {
  info(message: string): void
  warn(message: string): void
}

/** One route of the web server. */
export interface WebRoute {
  /** `exact` answers this path alone; `prefix` answers it and everything below it. */
  kind: 'exact' | 'prefix'
  /** Absolute path, no slash at the end. */
  path: string
  /** Answers the request, and may keep the answer open, as an event stream does. */
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

/** One path whose connection is upgraded, to a WebSocket for example. */
export interface WebUpgradeRoute {
  /** Absolute path, no slash at the end. */
  path: string
  /** Agrees on the protocol and has the socket from then on. */
  handler: (req: IncomingMessage, socket: Duplex, head: Buffer) => void | Promise<void>
}

/**
 * The web server. It must listen on this PC only (127.0.0.1), and give a route no request that has not shown the key of the page
 * (`../app/page-key.ts`): several routes start programs and work on the user's files, and what those ask themselves (`local-request.ts`)
 * keeps out other sites, but not another user of this PC.
 */
export interface WebServer {
  /**
   * Put a route on the server. A path that is taken already is a fault and throws.
   * @returns how to take it off again.
   */
  register(route: WebRoute): () => void
  /** The same for a path whose connection is upgraded. Left out by a server that cannot do it; the page then does without. */
  registerUpgrade?(route: WebUpgradeRoute): () => void
}

/** Starts other programs. */
export interface SubprocessRuntime {
  /**
   * Start a program and return at once. Nothing is added to what `spec` says, apart from the environment, see there.
   * @param spec - program, folder, streams, patience and environment.
   * @returns the running program. That it could not be started arrives through {@link SubprocessHandle.done}.
   * @throws when no program may be started any more, because the app is ending.
   */
  spawn(spec: SubprocessSpec): SubprocessHandle
}

/** What to start, and how. */
export interface SubprocessSpec {
  /** The program and its arguments, passed as they are: no shell reads them. */
  argv: readonly string[]
  /** The folder it runs in. */
  cwd: string
  stdio: {
    /** Nothing, a stream to write to, or this text and then the end. */
    stdin: 'ignore' | 'pipe' | { readonly data: string }
    stdout: OutputMode
    stderr: OutputMode
  }
  /** How long to go on reading what is left in its raw or kept streams once it has ended, in ms; what it started may hold them open. */
  graceMs: number
  /** Ends the program, as `terminate()` does, when it fires. */
  signal?: AbortSignal
  /** Added to {@link scrubbedParentEnv}; `undefined` takes a name out. */
  env?: NodeJS.ProcessEnv
}

/** A raw stream, or the last `maxBytes` of what was written, kept to be read afterwards. */
export type OutputMode = 'pipe' | { readonly maxBytes: number }

/** A program that was started, with everything it started itself. */
export interface SubprocessHandle {
  /** Its process id; -1 when it could not be started. */
  readonly pid: number
  /** There when started with `stdin: 'pipe'`. */
  readonly stdin: Writable | undefined
  /** There when started with `stdout: 'pipe'`. */
  readonly stdout: Readable | undefined
  /** There when started with `stderr: 'pipe'`. */
  readonly stderr: Readable | undefined
  /** What was kept of the streams that are not raw. Can be read while it runs and afterwards. */
  readonly collected: { readonly stdout?: CollectedOutput; readonly stderr?: CollectedOutput }
  /** Resolves when it has ended and its streams are closed; rejects only when it could not be started. */
  readonly done: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
  /**
   * End it and what it started, except what the user can see: a browser or an editor that it has opened stays, with all that
   * came from that. Windows has no way to ask a program without a window, so whoever wants to ask does it before, by closing its
   * input for example. It takes about a second, `done` tells when it has ended. Does nothing when that is so already.
   */
  terminate(): void
}

/** What was kept of one stream. */
export interface CollectedOutput {
  /**
   * @param fromByte - counted from the start of the stream; 0 for all of it.
   * @returns the text from there on, or all that is still there when the start was dropped.
   */
  readFrom(fromByte: number): { readonly text: string }
}

/** Names that look like a key or a password. */
const SECRET_NAME = /KEY|PASSWORD|SECRET|TOKEN/i

/** Names the app sets for itself. */
const OWN_NAME = `${APP_NAME.replaceAll('-', '_')}_`.toUpperCase()

/**
 * Where this is set, whatever to, Node, Windows and its command line do not look in the current folder for a program that is named without
 * a path. The app sets it for itself, with its own name as the value (`own-code.ts`).
 */
export const NO_CURRENT_FOLDER = 'NoDefaultCurrentDirectoryInExePath'

/**
 * The environment every program is started with: that of the app, without names that look like a key or a password and without
 * the app's own. So a key that lies in the environment does not reach every program that is started; one that is needed is
 * named by whoever starts it, as {@link claudeSignInEnv} does for Claude Code. `PATH`, the home folder and the language stay, so programs run as usual. Upper and lower case
 * are the same here, as they are to Windows.
 *
 * Adapted from an MIT-licensed project, see NOTICE.md.
 * @returns a new object that the caller may change.
 */
export function scrubbedParentEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !SECRET_NAME.test(name) && !name.toUpperCase().startsWith(OWN_NAME)) env[name] = value
  }
  if (env[NO_CURRENT_FOLDER] === APP_NAME) delete env[NO_CURRENT_FOLDER]
  return env
}

/**
 * The variables by which Claude Code can be signed in, of those that {@link scrubbedParentEnv} takes out. Each is named here, so nothing else
 * that looks like a key gets through with them.
 */
export const CLAUDE_SIGN_IN: readonly string[] = [
  // https://code.claude.com/docs/en/env-vars
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_AWS_API_KEY', 'ANTHROPIC_FOUNDRY_API_KEY', 'ANTHROPIC_FOUNDRY_AUTH_TOKEN',
  'AWS_BEARER_TOKEN_BEDROCK', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_CLIENT_KEY', 'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  // https://code.claude.com/docs/en/authentication, "Anthropic profiles and federation credentials"
  'ANTHROPIC_IDENTITY_TOKEN', 'ANTHROPIC_IDENTITY_TOKEN_FILE',
  // Amazon's own names, which Claude Code takes for Bedrock and for the Claude Platform on AWS
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN', 'AWS_WEB_IDENTITY_TOKEN_FILE',
  'AWS_CONTAINER_AUTHORIZATION_TOKEN', 'AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE',
  // Microsoft's, for Foundry. Google's `GOOGLE_APPLICATION_CREDENTIALS` is the path of a file, and is not taken out.
  'AZURE_CLIENT_SECRET', 'AZURE_CLIENT_CERTIFICATE_PASSWORD', 'AZURE_FEDERATED_TOKEN_FILE', 'AZURE_PASSWORD',
]

/**
 * What the user can sign Claude Code in with from the environment of the app: a key of their own, for example. It is for Claude Code alone, and only
 * when the user has chosen that in the settings (`useOwnKey`). It goes into the environment of that one program as it is, and nowhere else: into no
 * command line, file, log or answer. Upper and lower case are the same here too.
 * @returns the variables of {@link CLAUDE_SIGN_IN} that are set, under the names they have there.
 */
export function claudeSignInEnv(): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && CLAUDE_SIGN_IN.includes(entry[0].toUpperCase())))
}

/**
 * Those of {@link CLAUDE_SIGN_IN} that sign Claude Code in as soon as they are there. The others are for other programs too, such as Amazon's own, and count
 * for it only when it is set up for such a provider ({@link OTHER_PROVIDERS}).
 */
export const CLAUDE_KEYS: readonly string[] = CLAUDE_SIGN_IN.filter(name => /^(?:ANTHROPIC|CLAUDE_CODE_OAUTH)_/.test(name))

/** The variables with which a user sets Claude Code up for Amazon, Google or Microsoft. */
export const OTHER_PROVIDERS: readonly string[] = ['BEDROCK', 'MANTLE', 'VERTEX', 'FOUNDRY', 'ANTHROPIC_AWS', 'ANTHROPIC_GOOGLE_CLOUD'].map(name => `CLAUDE_CODE_USE_${name}`)

/** The names of those that have something in them and would count, in capital letters. They are all that is ever said of them. */
export function claudeSignInNames(): string[] {
  const hasOther = Object.entries(process.env).some(([name, value]) => OTHER_PROVIDERS.includes(name.toUpperCase()) && value !== undefined && value !== '')
  return Object.entries(claudeSignInEnv()).filter(([, value]) => value !== '').map(([name]) => name.toUpperCase())
    .filter(name => hasOther || CLAUDE_KEYS.includes(name))
}
