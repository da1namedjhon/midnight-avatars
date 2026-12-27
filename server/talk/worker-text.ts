/**
 * The words the user reads about a tool call, a request or a question, and the
 * reading of an answer. Both workers use them, so a call is described the same
 * way whichever of them reports it.
 *
 * @module talk/worker-text
 */

import { clipLine, clipMiddle, utteranceWords } from './prompt.ts'

/** Longest activity label. */
export const ACTIVITY_CAP = 80
/** Longest detail of a request sent to the client. */
const DETAIL_CAP = 2000
/**
 * What shows nothing, or changes how the rest of a line looks: control characters but the line break and the tab, spaces that are no space,
 * what has no width, and what turns the reading direction.
 */
const UNSEEN = /(?![\n\t ])[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu

/**
 * Read a value as a plain object.
 * @param value - anything.
 * @returns the object, or an empty one for anything else.
 */
export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/**
 * Read a value as a non-empty string.
 * @param value - anything.
 * @returns the string, or undefined for anything else.
 */
export function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** The last segment of a path. */
function baseName(path: string | undefined): string {
  return path?.split(/[\\/]/).filter(part => part !== '').at(-1) ?? 'a file'
}

/** The host name of a URL. */
function hostName(url: string | undefined): string {
  return url === undefined || !URL.canParse(url) ? 'a web page' : new URL(url).hostname
}

/** `mcp__server__tool` as words, any other tool name unchanged. */
function toolLabel(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  return mcp === null ? tool : `${String(mcp[1])} ${String(mcp[2])}`.replaceAll('_', ' ')
}

/**
 * Describe a tool call in a few words. File contents never appear in it.
 * @param tool - the tool's name.
 * @param input - the call's input.
 * @returns the label.
 */
export function activityLabel(tool: string, input: Record<string, unknown>): string {
  const label = ((): string => {
    switch (tool) {
      case 'Bash': case 'PowerShell': return text(input['description']) ?? 'Running a command'
      case 'Read': return `Reading ${baseName(text(input['file_path']))}`
      case 'Write': return `Writing ${baseName(text(input['file_path']))}`
      case 'Edit': case 'MultiEdit': return `Editing ${baseName(text(input['file_path']))}`
      case 'NotebookEdit': return `Editing ${baseName(text(input['notebook_path']))}`
      case 'Grep': case 'Glob': return 'Searching the files'
      case 'WebSearch': return `Searching the web: ${text(input['query']) ?? ''}`
      case 'WebFetch': return `Reading ${hostName(text(input['url']))}`
      case 'Task': case 'Agent': return `Helper: ${text(input['description']) ?? 'working'}`
      case 'AskUserQuestion': return 'Asking a question'
      default: return `Using ${toolLabel(tool)}`
    }
  })()
  return clipLine(label, ACTIVITY_CAP)
}

/** A text with everything in it to be seen: what cannot be is there as its code, such as `[U+202E]`. */
function shown(raw: string): string {
  return raw.replace(UNSEEN, one => `[U+${(one.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`)
}

/**
 * Name and describe a permission request for the user.
 * @param request - the tool's name as `tool_name`, its `input`, and why it is asked as `decision_reason`.
 * @returns the title and the exact thing being asked for. What is in there and cannot be seen is written as its code. Of a file being written or
 *   changed this is only its path, and the card says so: it goes by the title (`VoiceTalk.tsx` in the page).
 */
export function permissionText(request: Record<string, unknown>): { title: string; detail: string } {
  const tool = text(request['tool_name']) ?? 'a tool'
  const input = record(request['input'])
  const reason = text(request['decision_reason'])
  const [title, detail] = ((): [string, string] => {
    const path = text(input['file_path']) ?? text(input['notebook_path']) ?? ''
    switch (tool) {
      case 'Bash': case 'PowerShell':
        return [`Run a command${(input['dangerouslyDisableSandbox'] ?? false) === false ? '' : ' without its sandbox'}`, text(input['command']) ?? '']
      case 'Read': return ['Read a file', path]
      case 'Write': return ['Write a file', path]
      case 'Edit': case 'MultiEdit': case 'NotebookEdit': return ['Edit a file', path]
      case 'WebFetch': return ['Read a web page', text(input['url']) ?? '']
      case 'WebSearch': return ['Search the web', text(input['query']) ?? '']
      case 'ExitPlanMode': return ['Carry out this plan', text(input['plan']) ?? '']
      default: return [`Use ${toolLabel(tool)}`, JSON.stringify(input)]
    }
  })()
  return { title: shown(title), detail: clipMiddle(shown(reason === undefined ? detail : `${detail}\n${reason}`), DETAIL_CAP) }
}

/**
 * What a tool call acts on, for the log. Of a file being written this is its
 * path, never its contents.
 * @param tool - the tool's name.
 * @param input - the call's input.
 * @returns the command, path, address, query or question; '' when the call has no input.
 */
export function toolDetail(tool: string, input: Record<string, unknown>): string {
  if (tool === 'AskUserQuestion') return questionsOf(input).map(({ question }) => question).join('\n')
  return Object.keys(input).length === 0 ? '' : permissionText({ tool_name: tool, input }).detail
}

/**
 * Read the text of a tool's result.
 * @param content - the result's content, as text or as blocks.
 * @returns the text; anything else in it, such as an image, is only named.
 */
export function resultOutput(content: unknown): string {
  if (typeof content === 'string') return content
  return (Array.isArray(content) ? content : []).map((raw) => {
    const block = record(raw)
    return text(block['text']) ?? `[${text(block['type']) ?? 'unknown'}]`
  }).join('\n')
}

/**
 * Read the questions of an `AskUserQuestion` call.
 * @param input - the call's input.
 * @returns each question's text, heading and option labels; empty when the input holds none.
 */
export function questionsOf(input: Record<string, unknown>): { question: string; header: string; options: string[] }[] {
  const questions = Array.isArray(input['questions']) ? input['questions'] : []
  return questions.flatMap((raw) => {
    const entry = record(raw)
    const question = text(entry['question'])
    if (question === undefined) return []
    const options = (Array.isArray(entry['options']) ? entry['options'] : []).flatMap(option => text(record(option)['label']) ?? [])
    return [{ question, header: text(entry['header']) ?? 'Question', options }]
  })
}

/**
 * Turn what the client or the front model gave as an answer into the text for one question.
 * @param answers - a string, a list, or a map keyed by question text; list and map values may be lists.
 * @param question - the question being answered.
 * @param options - its option labels; an answer matching one in other letter case takes the label.
 * @returns the answer, or undefined when there is none.
 */
export function answerFor(answers: unknown, question: string, options: readonly string[]): string | undefined {
  const flat = (value: unknown): string | undefined => Array.isArray(value)
    ? text(value.filter(item => typeof item === 'string').join(', '))
    : text(typeof value === 'string' ? value.trim() : undefined)
  let value = flat(answers)
  if (value === undefined && !Array.isArray(answers)) {
    const map = record(answers)
    const values = Object.values(map)
    value = flat(map[question]) ?? (values.length === 1 ? flat(values[0]) : undefined)
  }
  if (value === undefined) return undefined
  const words = utteranceWords(value)
  return options.find(option => utteranceWords(option) === words) ?? value
}
