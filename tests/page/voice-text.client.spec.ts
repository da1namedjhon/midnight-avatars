// What part of a reply is worth speaking, how it is cut into utterances that Chrome does
// not truncate, and how long a pause has to run before what was heard counts as finished.
import { describe, expect, it } from 'vitest'
import { endsSentence, isFigure, pauseWindowMs, speakableString, splitUtterances } from '../../page/voice-text.ts'

describe('markdown as it is spoken', () => {
  it('drops fenced code entirely and keeps the prose around it', () => {
    expect(speakableString('Run this:\n```bash\nnpm run build\n```\nThen reload.')).toBe('Run this: Then reload.')
  })

  it('reduces a markdown link to its label and removes inline backticks', () => {
    expect(speakableString('See [the spec](https://example.com/a) and `voice-text.ts`.')).toBe('See the spec and voice-text.ts.')
  })

  it('strips heading, quote, and list markers at the start of a line', () => {
    expect(speakableString('## Result\n> quoted\n- first\n* second')).toBe('Result quoted first second')
  })

  it('strips star and underscore emphasis without eating the words', () => {
    expect(speakableString('**Bold** and *italic* and __strong__ and _soft_.')).toBe('Bold and italic and strong and soft.')
  })

  it('drops a closed think block and keeps the answer around it', () => {
    expect(speakableString('<think>weighing it up</think>The answer is four.')).toBe('The answer is four.')
  })

  it('drops an unclosed think block to the end of the text', () => {
    expect(speakableString('Here it is.\n<think>still reasoning about')).toBe('Here it is.')
  })

  it('drops everything up to and including a stray closing think tag', () => {
    expect(speakableString('half a thought</think>The answer is four.')).toBe('The answer is four.')
  })

  it('removes a thematic break on a line of its own', () => {
    expect(speakableString('One.\n\n---\n\nTwo.\n***\nThree.\n___\nFour.')).toBe('One. Two. Three. Four.')
  })

  it('removes ordered-list markers at the start of a line', () => {
    expect(speakableString('1. First step\n2) Second step')).toBe('First step Second step')
  })

  it('reads a table as its cells and drops the alignment row', () => {
    expect(speakableString('| Name | Age |\n|---|:--:|\n| Ada | 36 |')).toBe('Name Age Ada 36')
  })

  it('says nothing when the reduction leaves neither a letter nor a digit', () => {
    expect(speakableString('---\n\n|   |   |\n')).toBe('')
    expect(speakableString('**...**')).toBe('')
  })
})

describe('speakableString', () => {
  it('reduces emphasis and code to the words', () => {
    expect(speakableString('**Done.** See `voice-speak.ts` for the rest.'))
      .toBe('Done. See voice-speak.ts for the rest.')
  })

  it('collapses the newlines a recovered block is joined with', () => {
    expect(speakableString('First paragraph.\n\n  Second paragraph.')).toBe('First paragraph. Second paragraph.')
  })

  it('says nothing for text with neither a letter nor a digit left in it', () => {
    expect(speakableString('')).toBe('')
    expect(speakableString('  ---  ')).toBe('')
  })

  it('turns a decorative dash into a pause instead of spelling it out', () => {
    expect(speakableString('pause — the rest')).toBe('pause the rest')
    expect(speakableString('word—word')).toBe('word word')
  })

  it('drops a tilde instead of reading it out as "tilde"', () => {
    expect(speakableString('about ~13k tokens')).toBe('about 13k tokens')
    expect(speakableString('~6s')).toBe('6s')
  })

  it('drops arrows, drawn or typed, instead of reading them out as "right arrow"', () => {
    expect(speakableString('listen → send → speak')).toBe('listen send speak')
    expect(speakableString('A -> B, C => D, E <- F')).toBe('A B, C D, E F')
  })

  it('flattens curly quotes to ASCII so a contraction survives', () => {
    expect(speakableString('it’s “fine”')).toBe('it\'s "fine"')
    expect(speakableString('‘quoted’')).toBe("'quoted'")
  })

  it('drops emoji and check marks, and says nothing for a line that was only emoji', () => {
    expect(speakableString('✅ done 🚀')).toBe('done')
    expect(speakableString('👍')).toBe('')
  })

  it('drops the glyphs a terminal draws its output with', () => {
    expect(speakableString('⏺ ok │ ─ └ ├ ✻')).toBe('ok')
  })

  it('removes zero-width characters without splitting the word around them', () => {
    expect(speakableString('a\u200Bb ok\uFE0F')).toBe('ab ok')
  })

  it('keeps the symbols a voice does have a word for', () => {
    expect(speakableString('50% of $5 + 2 = 7 and/or me@host')).toBe('50% of $5 + 2 = 7 and/or me@host')
  })

  it('drops the punctuation of code without eating the words', () => {
    expect(speakableString('5 * 3, snake_case, a ^ b, {x} [y] <z> a|b #42'))
      .toBe('5 3, snake case, a b, x y z a b 42')
  })

  it('drops the math symbols eSpeak would spell out', () => {
    expect(speakableString('x ≈ 5 ± 1 °C')).toBe('x 5 1 C')
  })

  it('keeps CJK sentence punctuation so the utterance split still finds it', () => {
    expect(speakableString('안녕。좋아！')).toBe('안녕。좋아！')
  })

  it('reads a web address as one word instead of spelling the whole thing out', () => {
    expect(speakableString('Verified at http://127.0.0.1:4000/chart.png now.')).toBe('Verified at link now.')
    expect(speakableString('See https://api.example.com/v3/items?days=30.')).toBe('See link.')
    expect(speakableString('<https://example.com>')).toBe('link')
    expect(speakableString('go to www.example.com/x')).toBe('go to link')
  })

  it('reads a schemeless host as one word when a path or a port makes it an address', () => {
    expect(speakableString('dashboard on localhost:4000/status')).toBe('dashboard on link')
    expect(speakableString('the server at 127.0.0.1:1234')).toBe('the server at link')
  })

  it('keeps a markdown link as its label, so only a bare address becomes "link"', () => {
    expect(speakableString('[the dashboard](http://127.0.0.1:4000/status) is up'))
      .toBe('the dashboard is up')
  })

  it('leaves a dotted filename and an address-shaped word that is neither', () => {
    expect(speakableString('see voice-speak.ts and and/or me@host')).toBe('see voice-speak.ts and and/or me@host')
  })
})

describe('splitUtterances', () => {
  it('returns nothing for blank text', () => {
    expect(splitUtterances('', 40)).toEqual([])
    expect(splitUtterances('   ', 40)).toEqual([])
  })

  it('keeps a short reply as one utterance', () => {
    expect(splitUtterances('One. Two.', 40)).toEqual(['One. Two.'])
  })

  it('packs whole sentences up to the ceiling and breaks between them', () => {
    const chunks = splitUtterances('Alpha beta. Gamma delta. Epsilon zeta.', 24)
    expect(chunks).toEqual(['Alpha beta. Gamma delta.', 'Epsilon zeta.'])
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(24)
  })

  it('breaks a single over-long sentence at word boundaries', () => {
    const chunks = splitUtterances('one two three four five six seven', 12)
    expect(chunks).toEqual(['one two', 'three four', 'five six', 'seven'])
  })

  it('leaves a single word longer than the ceiling in one chunk', () => {
    expect(splitUtterances('supercalifragilistic go', 8)).toEqual(['supercalifragilistic', 'go'])
  })

  it('splits on question and exclamation marks too', () => {
    expect(splitUtterances('Ready? Go! Now.', 10)).toEqual(['Ready? Go!', 'Now.'])
  })
})

describe('pauseWindowMs', () => {
  const NORMAL = 1200

  it('gives the preset back for a transcript with nothing to read', () => {
    expect(pauseWindowMs('', NORMAL)).toBe(NORMAL)
    expect(pauseWindowMs('   ', NORMAL)).toBe(NORMAL)
  })

  it('reads the last token of a transcript that ends in whitespace', () => {
    expect(pauseWindowMs('tell me about the  ', NORMAL)).toBe(2100)
  })

  it('halves the window after a finished sentence', () => {
    expect(pauseWindowMs('that is all i wanted.', NORMAL)).toBe(600)
    expect(pauseWindowMs('is that right?', NORMAL)).toBe(600)
    expect(pauseWindowMs('stop!', NORMAL)).toBe(600)
    expect(pauseWindowMs('go on…', NORMAL)).toBe(600)
  })

  it('never halves below the floor', () => {
    expect(pauseWindowMs('done.', 600)).toBe(400)
  })

  it('waits half again after a clause break', () => {
    expect(pauseWindowMs('first,', NORMAL)).toBe(1800)
    expect(pauseWindowMs('two things;', NORMAL)).toBe(1800)
    expect(pauseWindowMs('like this:', NORMAL)).toBe(1800)
  })

  it('waits half again on a bare figure', () => {
    expect(pauseWindowMs('port 4000', NORMAL)).toBe(1800)
    expect(pauseWindowMs('about 3.5', NORMAL)).toBe(1800)
    expect(pauseWindowMs('about 3,5', NORMAL)).toBe(1800)
  })

  it('waits half again on a spoken figure', () => {
    expect(pauseWindowMs('add twenty', NORMAL)).toBe(1800)
    expect(pauseWindowMs('nineteen point', NORMAL)).toBe(1800)
    expect(pauseWindowMs('fifty percent', NORMAL)).toBe(1800)
  })

  it('waits longest on a hanging word or a filler', () => {
    expect(pauseWindowMs('read the file and', NORMAL)).toBe(2100)
    expect(pauseWindowMs('i think that', NORMAL)).toBe(2100)
    expect(pauseWindowMs('so it is um', NORMAL)).toBe(2100)
    expect(pauseWindowMs('what i mean is', NORMAL)).toBe(2100)
  })

  it.each(['tell me when', 'ask it whether', 'put it into', 'longer than', 'on our'])('waits longest after "%s"', (text) => {
    expect(pauseWindowMs(text, NORMAL)).toBe(2100)
  })

  it.each(['where is it from', 'what is that about', 'turn it on'])('does not wait longer after "%s", which may be all', (text) => {
    expect(pauseWindowMs(text, NORMAL)).toBe(NORMAL)
  })

  it('reads a hanging word through the punctuation around it', () => {
    expect(pauseWindowMs('the answer is "and', NORMAL)).toBe(2100)
  })

  it('gives the preset back for an ordinary word', () => {
    expect(pauseWindowMs('restart the server', NORMAL)).toBe(NORMAL)
  })

  it('rounds to whole milliseconds', () => {
    expect(pauseWindowMs('first,', 601)).toBe(902)
  })

  it('clamps however unfinished the tail looks', () => {
    expect(pauseWindowMs('and', 2400)).toBe(3500)
  })
})

describe('endsSentence', () => {
  it('is only a text with the mark of a finished sentence at its end', () => {
    expect(['Stop.', 'is it? ', 'go on…', 'yes!'].map(endsSentence)).toEqual([true, true, true, true])
    expect(['', 'stop', 'first,', 'version 3.5', 'Stop. And'].map(endsSentence)).toEqual([false, false, false, false, false])
  })
})

describe('isFigure', () => {
  it('is a number in digits or in words, and no unit', () => {
    expect(['25', '4,000', '3.5', 'twenty', 'point'].map(isFigure)).toEqual([true, true, true, true, true])
    expect(['', 'build', 'percent', 'dollars'].map(isFigure)).toEqual([false, false, false, false])
  })
})
