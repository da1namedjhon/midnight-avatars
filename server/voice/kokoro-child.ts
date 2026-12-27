/**
 * What runs in the process of {@link KokoroProcess}, and nowhere else: it loads the model as soon as
 * it is started, and then makes the sentences it is sent. Nothing imports it.
 *
 * It goes with the app, also when that is killed. If nothing else ends it, it ends by itself when its
 * channel closes, once it has finished what it is computing, because it hears nothing meanwhile; that is
 * a few seconds at most.
 *
 * @module voice/kokoro-child
 */

import '../host/own-code.ts'
import type { GenerateOptions } from 'kokoro-js'
import { pitchFactor, resample } from './kokoro-pitch.ts'
import type { KokoroAnswer, KokoroDtype, KokoroOrder } from './kokoro-process.ts'

const [modelId = '', modelDir = '', dtype, threads] = process.argv.slice(2)

const answer = (what: KokoroAnswer): void => { process.send?.(what) }

// Before anything is loaded: the app may end during that.
process.on('disconnect', () => { process.exit() })
// Without a channel nobody would ever end it.
if (process.send === undefined) process.exit(1)

try {
  const { AutoTokenizer, env, StyleTextToSpeech2Model } = await import('@huggingface/transformers')
  const { KokoroTTS } = await import('kokoro-js')
  env.cacheDir = modelDir
  // What is not there is a fault, and no reason to fetch it unasked.
  env.allowRemoteModels = false
  // What `KokoroTTS.from_pretrained` does, which has no way to say how much of the processor it may take.
  const [model, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(modelId, {
      dtype: dtype as KokoroDtype,
      device: 'cpu',
      session_options: {
        intraOpNumThreads: Number(threads),
        interOpNumThreads: 1,
        // A thread that waits for the others sleeps. Otherwise it keeps a processor busy with waiting until the sentence is done.
        extra: { session: { intra_op: { allow_spinning: '0' } } },
      },
    }),
    AutoTokenizer.from_pretrained(modelId),
  ])
  const kokoro = new KokoroTTS(model, tokenizer)
  process.on('message', ({ text, voice, tint }: KokoroOrder) => {
    const factor = tint === undefined ? 1 : pitchFactor(tint.cents)
    kokoro.generate(text, {
      // The app has checked the voice against the list it was sent.
      voice: voice as NonNullable<GenerateOptions['voice']>,
      ...tint === undefined ? {} : { speed: tint.speed / factor },
    }).then(
      (audio) => {
        if (factor !== 1) audio.audio = resample(audio.audio, factor)
        answer({ type: 'sound', wav: Buffer.from(audio.toWav()) })
      },
      (error: unknown) => { answer({ type: 'error', message: String(error) }) },
    )
  })
  answer({ type: 'ready', voices: Object.keys(kokoro.voices) })
} catch (error: unknown) {
  answer({ type: 'error', message: String(error) })
}
