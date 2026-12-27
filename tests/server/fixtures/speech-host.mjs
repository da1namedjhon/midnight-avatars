// Stands for the app in verify-voice.mjs, which kills it: starts Kokoro, prints the process id of
// that, and is then in the middle of loading it or of a sentence.
// Arguments: loading or speaking, the model's directory, its precision.
import { KokoroVoice } from '../../../server/voice/voice.ts'

// Should nobody kill it.
setTimeout(() => { process.exit(1) }, 30_000)
const [stage, modelDir, dtype] = process.argv.slice(2)
const voice = new KokoroVoice({ modelDir, dtype, defaultVoice: 'af_heart', warn: () => {} })
const load = voice.load()
const { pid } = voice.starting.child
if (stage === 'speaking') {
  await load
  void voice.synthesize('Nobody will ever hear this sentence, because what asked for it is gone long before it is done.')
  // By then the other process is computing, and hears nothing until it has finished.
  await new Promise((resolve) => { setTimeout(resolve, 200) })
}
console.log(pid)
