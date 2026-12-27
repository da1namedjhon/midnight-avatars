// @vitest-environment jsdom
// What Claude wrote, drawn: which markdown is known, that everything else is shown as it was written, that no markup in the
// text ever becomes markup of the page, and where a link may lead.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from '../../page/markdown.tsx'

/** Draw a text. @returns the markup that came of it. */
const drawn = (text: string): string => render(<Markdown text={text} />).container.firstElementChild?.innerHTML ?? ''

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('within a line', () => {
  it.each([
    ['bold and italic', '**a** __b__ *c* _d_ *e f*', '<p><strong>a</strong> <strong>b</strong> <em>c</em> <em>d</em> <em>e f</em></p>'],
    ['one in the other', '**a *b* c**', '<p><strong>a <em>b</em> c</strong></p>'],
    ['struck-out text', '~~gone~~', '<p><del>gone</del></p>'],
    ['code, with nothing drawn in it', '`**a**` and ``b`c``', '<p><code>**a**</code> and <code>b`c</code></p>'],
    ['names with underscores', 'some_long_name and a__b__c', '<p>some_long_name and a__b__c</p>'],
    ['signs that stand alone', '2 * 3 * 4, a ** b, 5 ~ 6', '<p>2 * 3 * 4, a ** b, 5 ~ 6</p>'],
    ['signs with a backslash', String.raw`\*a\* and \[b\]`, '<p>*a* and [b]</p>'],
    ['a line break that is meant', 'a  \nb\nc', '<p>a<br>b\nc</p>'],
  ])('knows %s', (_, text, markup) => {
    expect(drawn(text)).toBe(markup)
  })
})

describe('blocks', () => {
  it.each([
    ['headings', '# A\n### B ###', '<h1>A</h1><h3>B</h3>'],
    ['paragraphs', 'a\nb\n\nc', '<p>a\nb</p><p>c</p>'],
    ['a line across', 'a\n\n---\n\nb', '<p>a</p><hr><p>b</p>'],
    ['a list', '- a\n- b', '<ul><li>a</li><li>b</li></ul>'],
    ['a list with numbers, from the first one on', '3. a\n4. b', '<ol start="3"><li>a</li><li>b</li></ol>'],
    ['a list in a list', '- a\n  - b\n- c', '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>'],
    ['a list with room between its items', '- a\n\n- b', '<ul><li><p>a</p></li><li><p>b</p></li></ul>'],
    ['a list right under a sentence', 'So:\n- a', '<p>So:</p><ul><li>a</li></ul>'],
    ['a quote', '> a\n> - b', '<blockquote><p>a</p><ul><li>b</li></ul></blockquote>'],
  ])('has %s', (_, text, markup) => {
    expect(drawn(text)).toBe(markup)
  })

  it('has a table, whose rows are as long as its head', () => {
    drawn('| a | b |\n|---|--:|\n| 1 | 2 | 3 |\n| `x \\| y` |')
    expect(screen.getAllByRole('columnheader').map(cell => [cell.textContent, cell.style.textAlign])).toEqual([['a', ''], ['b', 'right']])
    expect(screen.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '2', 'x | y', ''])
  })

  it('has code as it is, also when its end is still missing', () => {
    drawn('```ts\nconst a = "<b>"\n\n  # no heading\n```\nafter')
    expect(document.querySelector('pre')?.textContent).toBe('const a = "<b>"\n\n  # no heading')
    expect(document.querySelector('.cc-md > p')?.textContent).toBe('after')
    cleanup()
    drawn('~~~\nstill being written')
    expect(document.querySelector('pre')?.textContent).toBe('still being written')
  })

  it('copies a block of code, and says so for a moment; not where the browser has no clipboard for the page', async () => {
    drawn('```\na\n```')
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    drawn('```\na\nb\n```')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy' })) })
    expect(writeText).toHaveBeenCalledWith('a\nb')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })
})

describe('a text that is no friend', () => {
  it('has its markup shown and never obeyed', () => {
    const text = '<img src=x onerror=alert(1)> <script>alert(2)</script>\n\n<iframe src="https://example.com"></iframe> **<b>a</b>** `<i>`'
    drawn(text)
    expect(document.querySelector('.cc-md')?.textContent).toBe(text.replaceAll(/\*\*|`|\n\n/g, ''))
    expect(document.querySelectorAll('img, script, iframe, b, i')).toHaveLength(0)
  })

  it('has links to the web and to a mail address, which open beside the page, and no others', () => {
    drawn('[a](https://example.com/x_(y)) <mailto:ada@example.com> https://example.com/z. ![p](https://example.com/p.png)')
    const links = screen.getAllByRole<HTMLAnchorElement>('link')
    expect(links.map(one => [one.textContent, one.getAttribute('href')])).toEqual([
      ['a', 'https://example.com/x_(y)'], ['ada@example.com', 'mailto:ada@example.com'],
      ['https://example.com/z', 'https://example.com/z'], ['p', 'https://example.com/p.png'],
    ])
    expect(links.every(one => one.target === '_blank' && one.rel === 'noreferrer noopener')).toBe(true)
    cleanup()
    drawn('[a](javascript:alert(1)) [b]( data:text/html,x) [c](file:///c:/x) [d](//example.com) [e](JaVaScRiPt:alert(1)) <javascript:alert(1)>')
    expect(screen.queryAllByRole('link')).toEqual([])
  })

  it.each([
    ['stars', '*'], ['words with a star', '*a '], ['words with two', '**a '], ['words with an underscore', '_a '], ['brackets', '['],
    ['the beginnings of links', '[a]('], ['ticks', '` '], ['quotes', '> '], ['tildes', '~~a '], ['backslashes', '\\'], ['rows', '|-'],
    ['items', '- '], ['line breaks', '\n- a\n\n> '],
  ])('of a long run of %s does not hold the page up', (_, piece) => {
    const began = performance.now()
    drawn(piece.repeat(Math.ceil(8_000 / piece.length)))
    expect(performance.now() - began).toBeLessThan(2_000)
  })
})
