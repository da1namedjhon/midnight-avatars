/**
 * Text with markdown in it, drawn. It is what Claude wrote: headings, paragraphs, lists, tables, quotes and code, with bold,
 * italic, struck-out text, code and links in them. What is not known stays as it was written.
 *
 * Every piece of the text goes into the page as text of a React element. No HTML is made of it at any point, so markup in it
 * is shown and never obeyed, and a link leads to the web or to a mail address and nowhere else. A picture is a link to it: it
 * would be fetched from wherever the text says.
 */

import { Fragment, memo, useEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'

/** How deep quotes and lists are followed into one another; what is deeper is a paragraph. */
const MAX_DEPTH = 8
/** For how long a copied block says so, in milliseconds. */
const COPIED_MS = 1_500

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const QUOTE = /^ {0,3}> ?/
const ITEM = /^( {0,3})([-*+]|(\d{1,9})[.)])(?:([ \t]+)(.*)|[ \t]*)$/
const DIVIDER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
/** Where a link may lead. */
const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i

/**
 * What stands within a line, the first that begins earliest. Emphasis with `_` is only at the edge of a word, because names
 * in code have it inside.
 */
const INLINE = new RegExp([
  String.raw`\\(?<escaped>[!-/:-@[-\x60{-~])`,
  String.raw`(?<ticks>\x60+)(?<code>(?:(?!\k<ticks>)[^])*?[^\x60])\k<ticks>(?!\x60)`,
  String.raw`!?\[(?<label>(?:\\.|[^\]\\])*)\]\((?<target><[^>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\)`,
  String.raw`<(?<auto>(?:https?:\/\/|mailto:)[^\s<>]+)>`,
  String.raw`(?<bare>https?:\/\/[^\s<>\x60]*[^\s<>\x60.,:;!?'")\]*_])`,
  String.raw`\*\*(?<strong>(?=\S)[^]*?\S)\*\*(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])__(?<strong2>(?=\S)[^]*?\S)__(?![\p{L}\p{N}_])`,
  String.raw`\*(?<em>(?=[^\s*])[^]*?[^\s*])\*(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])_(?<em2>(?=[^\s_])[^]*?[^\s_])_(?![\p{L}\p{N}_])`,
  String.raw`\*(?<single>[^\s*])\*(?!\*)`,
  String.raw`~~(?<gone>(?=\S)[^]*?\S)~~`,
].join('|'), 'gu')

/** Take the backslashes away that only kept a sign from meaning something. */
const unescaped = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, '$1')

/** Text without any markup, with its line breaks. */
function plain(text: string): ReactNode {
  // Two spaces or a backslash at the end of a line break it; any other line goes on in the next.
  const lines = text.split(/(?: {2,}|\\)\n/)
  return lines.length === 1 ? text : lines.map((line, at) => <Fragment key={at}>{at > 0 && <br />}{line}</Fragment>)
}

/** A link, or only its words where it leads somewhere a page should not go. */
function link(words: ReactNode, to: string): ReactNode {
  return SAFE_LINK.test(to) ? <a href={to} target="_blank" rel="noreferrer noopener">{words}</a> : words
}

/**
 * Draw what stands within a paragraph, a heading, or a cell.
 * @param text - the text.
 * @param depth - how deep it is within other markup.
 * @returns the pieces.
 */
function inline(text: string, depth = 0): ReactNode {
  if (depth > MAX_DEPTH) return text
  const pieces: ReactNode[] = []
  let from = 0
  for (const found of text.matchAll(INLINE)) {
    const { escaped, code, label, target, auto, bare, strong, strong2, em, em2, single, gone } = found.groups ?? {}
    if (found.index > from) pieces.push(plain(text.slice(from, found.index)))
    from = found.index + found[0].length
    const [bold, italic] = [strong ?? strong2, em ?? em2 ?? single]
    if (escaped !== undefined) pieces.push(escaped)
    else if (code !== undefined) pieces.push(<code>{code.replace(/\n/g, ' ').replace(/^ ([^]*[^ ][^]*) $/, '$1')}</code>)
    else if (label !== undefined) {
      const to = unescaped((target ?? '').replace(/^<([^]*)>$/, '$1'))
      pieces.push(link(label === '' ? to : inline(label, depth + 1), to))
    } else if (auto !== undefined) pieces.push(link(auto.replace(/^mailto:/i, ''), auto))
    else if (bare !== undefined) pieces.push(link(bare, bare))
    else if (bold !== undefined) pieces.push(<strong>{inline(bold, depth + 1)}</strong>)
    else if (italic !== undefined) pieces.push(<em>{inline(italic, depth + 1)}</em>)
    else if (gone !== undefined) pieces.push(<del>{inline(gone, depth + 1)}</del>)
  }
  if (from === 0) return plain(text)
  if (from < text.length) pieces.push(plain(text.slice(from)))
  return pieces.map((piece, at) => <Fragment key={at}>{piece}</Fragment>)
}

/** The cells of one line of a table. */
function cellsOf(line: string): string[] {
  const inside = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return inside.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))
}

/**
 * A block of code, with a button that copies it.
 * @param props.code - the code.
 * @param props.language - what it is written in, as the text says; '' for nothing.
 * @returns the block.
 */
function CodeBlock({ code, language }: { code: string; language: string }): ReactElement {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => { clearTimeout(timer.current) }, [])
  // Absent on a page that is not secure, whatever the types say.
  const clipboard = (navigator as { clipboard?: Clipboard }).clipboard
  return (
    <div className="cc-md-code">
      <div className="cc-md-code-head">
        <span>{language}</span>
        {clipboard !== undefined && (
          <button
            type="button"
            onClick={() => {
              void clipboard.writeText(code).then(() => {
                setCopied(true)
                clearTimeout(timer.current)
                timer.current = setTimeout(() => { setCopied(false) }, COPIED_MS)
              }, () => undefined)
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
      <pre><code>{code}</code></pre>
    </div>
  )
}

/** The lines of a list item, or of the paragraph that goes on in it. */
interface Item {
  readonly lines: string[]
  /** Whether an empty line is within it or before it, which sets the items apart. */
  isLoose: boolean
}

/** Whether a line begins something else than the paragraph it stands under. */
const isBlock = (line: string): boolean => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line)
const indentOf = (line: string): number => line.length - line.trimStart().length

/**
 * Draw lines.
 * @param lines - the lines.
 * @param depth - how deep they are within lists and quotes.
 * @param isTight - whether a paragraph among them is only its words, as in a list whose items stand close together.
 * @returns the blocks.
 */
function blocks(lines: readonly string[], depth: number, isTight = false): ReactNode {
  const drawn: ReactNode[] = []
  let at = 0
  const line = (): string => lines[at] ?? ''

  while (at < lines.length) {
    if (line().trim() === '') {
      at += 1
      continue
    }
    const fence = FENCE.exec(line())
    if (fence !== null) {
      const [, indent = '', marks = '', language = ''] = fence
      const code: string[] = []
      at += 1
      const isEnd = (one: string): boolean => /^ {0,3}(`+|~+)[ \t]*$/.exec(one)?.[1]?.startsWith(marks) === true
      while (at < lines.length && !isEnd(line())) {
        code.push(line().replace(new RegExp(`^ {0,${indent.length}}`), ''))
        at += 1
      }
      at += 1
      drawn.push(<CodeBlock code={code.join('\n')} language={language} />)
      continue
    }
    const heading = HEADING.exec(line())
    if (heading !== null) {
      const Heading = `h${heading[1]?.length ?? 1}` as 'h1'
      drawn.push(<Heading>{inline(heading[2] ?? '')}</Heading>)
      at += 1
      continue
    }
    if (RULE.test(line())) {
      drawn.push(<hr />)
      at += 1
      continue
    }
    if (QUOTE.test(line()) && depth < MAX_DEPTH) {
      const quoted: string[] = []
      while (at < lines.length && line().trim() !== '' && (QUOTE.test(line()) || !isBlock(line()))) {
        quoted.push(line().replace(QUOTE, ''))
        at += 1
      }
      drawn.push(<blockquote>{blocks(quoted, depth + 1)}</blockquote>)
      continue
    }
    const first = ITEM.exec(line())
    if (first !== null && depth < MAX_DEPTH) {
      const isOrdered = first[3] !== undefined
      const mark = (first[2] ?? '').slice(-1)
      const items: Item[] = []
      /** How far the lines of the current item stand in. */
      let inset = 0
      let wasEmpty = false
      while (at < lines.length) {
        if (line().trim() === '') {
          wasEmpty = true
          items.at(-1)?.lines.push('')
          at += 1
          continue
        }
        const next = indentOf(line()) < inset || items.length === 0 ? ITEM.exec(line()) : null
        const current = items.at(-1)
        if (next !== null && !RULE.test(line())) {
          if ((next[2] ?? '').slice(-1) !== mark) break
          const [, indent = '', sign = '', , gap = ' ', rest = ''] = next
          // More than four spaces after the sign are the item's own.
          const space = gap.length > 4 ? 1 : gap.length
          inset = indent.length + sign.length + space
          items.push({ lines: [gap.slice(space) + rest], isLoose: false })
          if (wasEmpty && current !== undefined) current.isLoose = true
        } else if (current !== undefined && indentOf(line()) >= inset) {
          if (wasEmpty) current.isLoose = true
          current.lines.push(line().slice(inset))
        } else if (current !== undefined && !wasEmpty && next === null && !isBlock(line())) current.lines.push(line().trimStart())
        else break
        wasEmpty = false
        at += 1
      }
      const isLoose = items.some(item => item.isLoose)
      const rows = items.map((item, row) => <li key={row}>{blocks(item.lines, depth + 1, !isLoose)}</li>)
      drawn.push(isOrdered ? <ol start={Number(first[3])}>{rows}</ol> : <ul>{rows}</ul>)
      continue
    }
    const divider = lines[at + 1] ?? ''
    if (line().includes('|') && DIVIDER.test(divider) && cellsOf(line()).length === cellsOf(divider).length) {
      const head = cellsOf(line())
      const sides = cellsOf(divider).map(cell => cell.endsWith(':') ? cell.startsWith(':') ? 'center' as const : 'right' as const : undefined)
      const rows: string[][] = []
      at += 2
      while (at < lines.length && line().trim() !== '' && !isBlock(line())) {
        const cells = cellsOf(line())
        rows.push(head.map((_, column) => cells[column] ?? ''))
        at += 1
      }
      drawn.push(
        <div className="cc-md-table">
          <table>
            <thead><tr>{head.map((cell, column) => <th key={column} style={{ textAlign: sides[column] }}>{inline(cell)}</th>)}</tr></thead>
            <tbody>
              {rows.map((cells, row) => <tr key={row}>{cells.map((cell, column) => <td key={column} style={{ textAlign: sides[column] }}>{inline(cell)}</td>)}</tr>)}
            </tbody>
          </table>
        </div>,
      )
      continue
    }
    const words = [line().trimStart()]
    at += 1
    while (at < lines.length && line().trim() !== '' && !isBlock(line()) && !(ITEM.test(line()) && /^ {0,3}(?:[-*+]|1[.)])[ \t]+\S/.test(line()))) {
      words.push(line().trimStart())
      at += 1
    }
    const text = inline(words.join('\n').trimEnd())
    drawn.push(isTight ? text : <p>{text}</p>)
  }
  return drawn.map((block, key) => <Fragment key={key}>{block}</Fragment>)
}

/**
 * Render the text.
 * @param props.text - the text, as it was written.
 * @returns it, drawn anew only when it changes.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }): ReactElement {
  return <div className="cc-md">{blocks(text.replace(/\r\n?/g, '\n').replaceAll('\t', '    ').split('\n'), 0)}</div>
})
