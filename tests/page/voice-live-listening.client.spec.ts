// Which words only show that somebody listens, in the ways recognizers write them.
import { describe, expect, it } from 'vitest'
import { isListening, mayBeListening, wantsAnswer, withoutMurmurs } from '../../page/voice-live-listening.ts'

describe('listening words', () => {
  it('are taken in every form a recognizer has for them, one or two at a time', () => {
    for (const text of [
      'Mm-hmm.', 'mm-hm', 'Mhm.', 'mhmm', 'Mm.', 'Hmm...', 'hm', 'Uh-huh.', 'uh huh', 'uhhuh', 'M-hm.',
      'Okay.', 'OK', 'O.K.', 'ok', 'Yeah.', 'yeah, yeah', 'Right.', 'right, right', 'I see.', 'Got it.', 'Gotcha',
      'Ah.', 'Aha!', 'Oh.', 'Ohh', 'Nice.', 'Cool!', 'Great.', 'Wow.', 'Haha.', 'Ha ha ha!', 'hehe', '(laughs)', '[Laughter]',
      'Oh, okay.', 'Ah, I see.', 'okay got it', 'Oh wow', 'Mm-hmm, right.', 'uh-huh uh-huh',
    ]) expect(isListening(text), text).toBe(true)
  })

  it('never have among them what may mean stop or something to say', () => {
    for (const text of [
      '', '...', 'No.', 'Stop.', 'Wait.', 'Hold on.', 'Hang on.', 'What?', 'What', 'But', 'Yes.', 'Yep', 'yes please',
      'Okay, stop.', 'okay but', 'Right, no.', 'Oh no', 'Yeah, go ahead.', 'I see a problem', 'Got it wrong', 'okay okay okay',
      'Right?', 'Oh?', 'Really?', 'uh', 'um', 'he', 'hi', 'I', 'nice work', 'Sure.', 'sure', 'Oh, sure.', 'sure thing', 'a', 'home', 'ham',
    ]) expect(isListening(text), text).toBe(false)
  })

  it('may still come of nothing and of the first half of one, and of nothing else', () => {
    for (const text of ['', ' ', 'uh', 'I', 'got', 'okay', 'oh I', 'mm']) expect(mayBeListening(text), text).toBe(true)
    for (const text of ['stop', 'no', 'okay st', 'I s', 'uh no', 'wait', 'what', 'okay okay oh I']) expect(mayBeListening(text), text).toBe(false)
  })
})

describe('what the voice says', () => {
  it.each([
    'Shall I look it up?', 'Really?”', 'If you like, I can have it looked at.', 'If you’d like, just say so.', 'Tell me if you want it changed.',
    'I can put it on the list.', 'I could try the other one.', 'Want me to go on.', 'Shall I.', 'Or should I leave it.', 'Let me know.',
    'Just say the word.', 'if you would like that',
  ])('wants an answer when it asks or offers something: %j', (text) => { expect(wantsAnswer(text)).toBe(true) })

  it.each([
    '', 'The moon pulls at the sea.', 'I can’t see that from here.', 'I can\'t.', 'I cannot.', 'I couldn’t find it.', 'You can go now.',
    'You should sleep.', 'Alibi can wait.', 'It is a question of time.', 'What a day.',
  ])('wants none otherwise: %j', (text) => { expect(wantsAnswer(text)).toBe(false) })
})

describe('the murmur of the avatar', () => {
  it.each([
    ['And then we left. Mm-hmm. It was late.', 'And then we left. It was late.'],
    ['And then, mhm, we left', 'And then, we left'],
    ['We left. Uh-huh.', 'We left.'],
    ['Hmm. Mmm, uh huh', ''],
    ['mm hm we left', 'we left'],
    // Words, and a measure, are none.
    ['A 5 mm screw, hm, I said uh, oh, I hum.', 'A 5 mm screw, hm, I said uh, oh, I hum.'],
    ['', ''],
  ])('is taken out of %j', (text, left) => {
    expect(withoutMurmurs(text)).toBe(left)
  })
})
