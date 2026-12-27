// Checks of `server/voice/voice.ts` and what lies beside it. Every pure export is
// driven offline, and apply() runs against a recording stand-in for the app whose
// routes are driven with made-up requests and responses.
//
// Section 6 loads Kokoro for real through the same KokoroVoice.synthesize() the
// /voice/tts route calls, in the process that starts for it. It is what says that
// kokoro-js and its onnxruntime binding work under this Node. This process stands for
// the app there: its event loop has to stay free meanwhile, and the other one has to go
// with it. Without the model on this PC those checks are skipped: nothing is downloaded.
//
// Section 6 runs BEFORE the route section on purpose. The route section stubs
// globalThis.fetch, and /voice/status and /voice/tts both start a Kokoro load
// by contract; with the model on disk that load issues no request at all, so the stub
// never reaches it. Its 503 checks come ahead of anything that starts a load, and the
// section stops the part at the end, which ends a load still in flight.
//
// /voice/turn itself is checked in verify-voice-turn.mjs.
import { spawn } from 'node:child_process'
import { createServer, get } from 'node:http'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KOKORO_DIR, TURN_MODEL_PATH, VOICE_STATS_PATH } from '../../server/host/places.ts'
import { ffmpeg, kokoro, turnModel } from './fixtures/models.mjs'

// A throwaway file for the statistics, so that no check writes into the real one.
const statsDir = mkdtempSync(join(tmpdir(), 'voice-stats-'))
const statsFile = join(statsDir, 'stats.json')

const SPOKEN = 'The app is listening.'
/** Takes the better part of a second to make. */
const LONG_SENTENCE = 'Everything that was asked for is done, and there is a little more to say about it, so that this takes a while to make.'
const sleep = ms => new Promise((resolve) => { setTimeout(resolve, ms) })

let failures = 0
let passes = 0
let skips = 0
const check = (label, fn) => {
  try {
    fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
const checkAsync = async (label, fn) => {
  try {
    await fn()
    passes += 1
    console.log(`  PASS  ${label}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL  ${label}\n        ${error?.stack ?? error?.message ?? error}`)
  }
}
/** Say that a check cannot run here. */
const skip = async (label) => {
  skips += 1
  console.log(`  SKIP  ${label}`)
}
const assert = (cond, message) => { if (!cond) throw new Error(message) }

// A stub `fetch` for the whisper tests: `responder(url, init)` answers with a
// real `Response`, so `ok`/`status`/`json()` behave exactly as they do
// in use. Each swap restores the original in a finally.
const withStubFetch = async (responder, body) => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return responder(String(url), init)
  }
  try {
    return await body(calls)
  } finally {
    globalThis.fetch = original
  }
}

const stubContext = () => {
  const routes = new Map()
  const disposers = []
  const logs = []
  const ctx = {
    logger: {
      info: (message) => { logs.push(message) },
      warn: (message) => { logs.push(message) },
      error: (message) => { logs.push(message) },
      debug: () => {},
    },
    effect: (factory) => { disposers.push(factory()) },
    webServer: {
      register: (route) => {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
  }
  const dispose = () => { for (const disposer of disposers.reverse()) disposer() }
  return { ctx, routes, logs, dispose }
}

const fakeRequest = (method, url, body, headers = {}) => {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  request.method = method
  request.url = url
  // What Node says of a request from a page of the app on this PC.
  request.headers = { host: '127.0.0.1:8123', ...headers }
  request.socket = { remoteAddress: '127.0.0.1' }
  return request
}

const fakeResponse = () => {
  const chunks = []
  const captured = { status: 0, headers: {}, chunks }
  captured.writeHead = (status, headers) => { captured.status = status; captured.headers = headers ?? {} }
  captured.end = (chunk) => { if (chunk !== undefined) chunks.push(Buffer.from(chunk)) }
  captured.body = () => Buffer.concat(chunks)
  captured.json = () => JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return captured
}

const call = async (routes, path, request) => {
  const route = routes.get(path)
  assert(route !== undefined, `no route registered at ${path}`)
  const response = fakeResponse()
  await route.handler(request, response)
  return response
}

// One second of 16 kHz mono 16-bit PCM silence, the exact format the client
// records in and /voice/stt forwards.
const silentWav = (seconds, sampleRate) => {
  const dataBytes = Math.round(seconds * sampleRate) * 2
  const wav = Buffer.alloc(44 + dataBytes)
  wav.write('RIFF', 0, 'latin1')
  wav.writeUInt32LE(36 + dataBytes, 4)
  wav.write('WAVE', 8, 'latin1')
  wav.write('fmt ', 12, 'latin1')
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36, 'latin1')
  wav.writeUInt32LE(dataBytes, 40)
  return wav
}

/** Settings with every value given; the whisper-server they name is never reached. */
const SETTINGS = {
  whisperUrl: 'http://127.0.0.1:8178',
  kokoroModelDir: 'C:\\Users\\me\\models\\kokoro',
  kokoroVoice: 'af_heart',
  kokoroDtype: 'fp32',
  maxAudioBytes: 8388608,
  maxTextChars: 2000,
  turnModelPath: 'C:\\Users\\me\\models\\turn.onnx',
  ffmpeg: 'C:\\Users\\me\\tools\\ffmpeg.exe',
}

const voice = await import('../../server/voice/voice.ts')
const pitch = await import('../../server/voice/kokoro-pitch.ts')
const { speechThreads } = await import('../../server/voice/kokoro-process.ts')
const { ADPCM_MEDIA_TYPE, compressWav, expandWav } = await import('../../server/voice/adpcm.ts')
const { mp3Of, SAMPLES_HEADER } = await import('../../server/voice/mp3.ts')

console.log('== 1. module shape ==')
check('name, inject, apply, and every documented pure export are present', () => {
  assert(voice.name === 'voice', voice.name)
  assert(JSON.stringify(voice.inject) === JSON.stringify(['webServer']), JSON.stringify(voice.inject))
  for (const exported of [
    'apply', 'whisperBaseUrl', 'whisperInferenceUrl', 'buildWhisperForm', 'requestLanguage',
    'whisperText', 'transcribe', 'probeWhisper', 'voiceStatus', 'ttsBodyCap',
    'recordTts', 'recordStt', 'recordTurn', 'turnHandler', 'buildVoiceStatsResponse', 'pruneRollup', 'loadRollup', 'writeRollup',
  ]) {
    assert(typeof voice[exported] === 'function', `${exported} is ${typeof voice[exported]}`)
  }
  assert(voice.MOOD_TINTS instanceof Map, 'MOOD_TINTS')
  assert(typeof voice.KokoroVoice === 'function', `KokoroVoice is ${typeof voice.KokoroVoice}`)
  assert(voice.KOKORO_MODEL_ID === 'onnx-community/Kokoro-82M-v1.0-ONNX', voice.KOKORO_MODEL_ID)
  assert(voice.WHISPER_PROBE_TIMEOUT_MS === 1000, voice.WHISPER_PROBE_TIMEOUT_MS)
  assert(voice.WAV_MEDIA_TYPE === 'audio/wav', voice.WAV_MEDIA_TYPE)
})
check('the stats defaults are exported', () => {
  assert(voice.VOICE_DEFAULT_RETENTION_DAYS === 366, voice.VOICE_DEFAULT_RETENTION_DAYS)
  assert(voice.VOICE_DEFAULT_HISTORY_DAYS === 7, voice.VOICE_DEFAULT_HISTORY_DAYS)
})

console.log('== 2. the settings, through new Config() ==')
check('every value that is given survives validation unchanged', () => {
  const validated = new voice.Config(SETTINGS)
  for (const [key, value] of Object.entries(SETTINGS)) assert(validated[key] === value, `${key}: ${validated[key]}`)
})
check('an omitted block falls back to the documented defaults', () => {
  const validated = new voice.Config({})
  assert(validated.whisperUrl === voice.VOICE_DEFAULT_WHISPER_URL, validated.whisperUrl)
  assert(validated.kokoroModelDir === KOKORO_DIR, validated.kokoroModelDir)
  assert(validated.kokoroVoice === voice.VOICE_DEFAULT_VOICE, validated.kokoroVoice)
  assert(validated.kokoroDtype === voice.VOICE_DEFAULT_DTYPE, validated.kokoroDtype)
  assert(validated.maxAudioBytes === voice.VOICE_DEFAULT_MAX_AUDIO_BYTES, validated.maxAudioBytes)
  assert(validated.maxTextChars === voice.VOICE_DEFAULT_MAX_TEXT_CHARS, validated.maxTextChars)
  assert(validated.turnModelPath === TURN_MODEL_PATH, validated.turnModelPath)
  assert(validated.ffmpeg === '', validated.ffmpeg)
  assert(validated.statsPath === VOICE_STATS_PATH, validated.statsPath)
  assert(validated.retentionDays === voice.VOICE_DEFAULT_RETENTION_DAYS, validated.retentionDays)
  assert(validated.historyDays === voice.VOICE_DEFAULT_HISTORY_DAYS, validated.historyDays)
})
check('a zero or out-of-range retentionDays is refused at the schema layer', () => {
  for (const bad of [0, 3661]) {
    let thrown
    try { new voice.Config({ retentionDays: bad }) } catch (error) { thrown = error }
    assert(thrown !== undefined, `expected retentionDays=${bad} to be refused`)
  }
})
check('the defaults are the documented values', () => {
  assert(voice.VOICE_DEFAULT_WHISPER_URL === 'http://127.0.0.1:8178', voice.VOICE_DEFAULT_WHISPER_URL)
  assert(voice.VOICE_DEFAULT_VOICE === 'af_heart', voice.VOICE_DEFAULT_VOICE)
  assert(voice.VOICE_DEFAULT_DTYPE === 'fp32', voice.VOICE_DEFAULT_DTYPE)
  assert(voice.VOICE_DEFAULT_MAX_AUDIO_BYTES === 8 * 1024 * 1024, voice.VOICE_DEFAULT_MAX_AUDIO_BYTES)
  assert(voice.VOICE_DEFAULT_MAX_TEXT_CHARS === 2000, voice.VOICE_DEFAULT_MAX_TEXT_CHARS)
})
check('an unknown dtype is refused at the schema layer, naming the field', () => {
  let thrown
  try { new voice.Config({ kokoroDtype: 'int3' }) } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
  assert(/\$\.kokoroDtype/.test(String(thrown.message)), String(thrown.message))
})
check('an empty turnModelPath is let through, which switches the turn model off, and so is an empty ffmpeg', () => {
  assert(new voice.Config({ turnModelPath: '' }).turnModelPath === '')
  assert(new voice.Config({ ffmpeg: '' }).ffmpeg === '')
})
check('a zero cap is refused at the schema layer', () => {
  let thrown
  try { new voice.Config({ maxTextChars: 0 }) } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
})

console.log('== 3. URL derivation, multipart body, and the pure request helpers ==')
check('the inference URL hangs off the origin whether or not it ends in a slash', () => {
  assert(voice.whisperInferenceUrl('http://127.0.0.1:8178') === 'http://127.0.0.1:8178/inference')
  assert(voice.whisperInferenceUrl('http://127.0.0.1:8178/') === 'http://127.0.0.1:8178/inference')
})
check('a path prefix on the origin is kept rather than dropped', () => {
  assert(voice.whisperInferenceUrl('http://box:8178/whisper') === 'http://box:8178/whisper/inference')
})
check('the probe base always ends in a slash', () => {
  assert(voice.whisperBaseUrl('http://127.0.0.1:8178') === 'http://127.0.0.1:8178/')
})
check('a non-http origin is refused loudly, naming the field', () => {
  let thrown
  try { voice.whisperBaseUrl('ws://127.0.0.1:8178') } catch (error) { thrown = error }
  assert(thrown !== undefined, 'expected a throw')
  assert(/config\.whisperUrl/.test(String(thrown.message)), String(thrown.message))
})
await checkAsync('the multipart body carries file/response_format/temperature and no language by default', async () => {
  const audio = silentWav(0.1, 16000)
  const form = voice.buildWhisperForm(audio)
  const file = form.get('file')
  assert(file.name === 'audio.wav', file.name)
  assert(file.type === 'audio/wav', file.type)
  assert(file.size === audio.length, `${file.size} vs ${audio.length}`)
  assert(new Uint8Array(await file.arrayBuffer())[0] === 0x52, 'the file part must be the bytes handed in')
  assert(form.get('response_format') === 'verbose_json', String(form.get('response_format')))
  assert(form.get('temperature') === '0.0', String(form.get('temperature')))
  assert(form.get('language') === null, String(form.get('language')))
})
check('a language tag is appended when one is given', () => {
  assert(voice.buildWhisperForm(silentWav(0.1, 16000), 'en').get('language') === 'en')
})
check('the lang query parameter is read, and junk is ignored so whisper auto-detects', () => {
  assert(voice.requestLanguage('/voice/stt?lang=en') === 'en')
  assert(voice.requestLanguage('/voice/stt?lang=pt-BR') === 'pt-BR')
  assert(voice.requestLanguage('/voice/stt') === undefined)
  assert(voice.requestLanguage(undefined) === undefined)
  assert(voice.requestLanguage('/voice/stt?lang=') === undefined)
  assert(voice.requestLanguage('/voice/stt?lang=../../etc') === undefined)
})
check('the transcript is trimmed, and a missing or non-string text is undefined', () => {
  assert(voice.whisperText({ text: '  The app is listening. ' }) === 'The app is listening.')
  assert(voice.whisperText({ text: 42 }) === undefined)
  assert(voice.whisperText({}) === undefined)
  assert(voice.whisperText(null) === undefined)
  assert(voice.whisperText('a string') === undefined)
})
check('what whisper makes of silence and noise is no transcript, and speech is left alone', () => {
  const heard = (text, avg_logprob) => voice.whisperText({ text, segments: [{ text, avg_logprob }] })
  // The first four are what large-v3-turbo really answered, with its own numbers.
  for (const [text, logprob] of [[' Thank you.\n', -0.278], [' .\n', -0.008], [' *gunshot*\n', -0.158], [' Zzzz.\n', -0.194],
    [' [BLANK_AUDIO]', -0.01], [' (coughing)', -0.01], [' *cough* (sighs).', -0.01], ['', -0.01]]) {
    assert(heard(text, logprob) === '', `${text} -> ${heard(text, logprob)}`)
  }
  for (const text of ['Yes.', 'Stop.', 'No, wait.', 'Thank you.', 'You']) assert(heard(text, -0.07) === text, text)
  assert(heard('Yes.', -0.9) === 'Yes.', 'only stock phrases are doubted')
  assert(heard('Thank you, now run the tests.', -0.4) === 'Thank you, now run the tests.')
  assert(heard('*cough* Run the tests (all of them)\n and report.', -0.1) === 'Run the tests (all of them) and report.')
  assert(heard(' because I mis\nheard it, in the folder\n, and\n then more.\n', -0.1) === 'because I misheard it, in the folder, and then more.')
  assert(voice.whisperText({ text: 'Thank you.' }) === 'Thank you.', 'without segments a phrase is believed')
})
check('the tts body cap leaves room for worst-case UTF-8 plus the JSON envelope', () => {
  assert(voice.ttsBodyCap(2000) === 2000 * 4 + 1024, voice.ttsBodyCap(2000))
  assert(voice.ttsBodyCap(1) > 4, voice.ttsBodyCap(1))
})
check('the status body reports tts only when the model is ready, and hides a stale roster', () => {
  assert(
    JSON.stringify(voice.voiceStatus(true, { state: 'ready', voices: ['af_heart'] }, 'af_heart', true))
    === JSON.stringify({ stt: true, tts: true, voices: ['af_heart'], ttsVoice: 'af_heart', turn: true, adpcm: true, missing: [] }),
  )
  for (const state of ['idle', 'loading', 'failed']) {
    const status = voice.voiceStatus(false, { state, voices: ['af_heart'] }, 'af_heart', false)
    assert(status.tts === false, `${state} must not report tts: true`)
    assert(status.voices.length === 0, `${state} must not publish a roster`)
    assert(status.ttsVoice === 'af_heart', status.ttsVoice)
    assert(status.turn === false, 'turn is passed on as it is')
  }
})

// A tone that has moved is found again as the sine that fits it best, and what is left without that
// one is everything the resampler put there itself, over the whole range the samples can hold.
const SAMPLE_RATE = 24_000
const toneOf = (hertz, seconds = 1) => Float32Array.from({ length: SAMPLE_RATE * seconds }, (_, at) => 0.5 * Math.sin(2 * Math.PI * hertz * at / SAMPLE_RATE))
/** The sine of `hertz` in some samples, as a phase and a size. */
const sineIn = (samples, hertz) => {
  let re = 0
  let im = 0
  samples.forEach((sample, at) => {
    // A window, so that the ends of the stretch do not count.
    const share = sample * (1 - Math.cos(2 * Math.PI * at / samples.length))
    re += share * Math.cos(2 * Math.PI * hertz * at / SAMPLE_RATE)
    im += share * Math.sin(2 * Math.PI * hertz * at / SAMPLE_RATE)
  })
  return { phase: Math.atan2(re, im), size: 2 * Math.hypot(re, im) / samples.length }
}
const hertzOf = (samples, guess) => {
  const half = Math.floor(samples.length / 2)
  const turned = sineIn(samples.subarray(half, 2 * half), guess).phase - sineIn(samples.subarray(0, half), guess).phase - 2 * Math.PI * guess * half / SAMPLE_RATE
  return guess + (turned - 2 * Math.PI * Math.round(turned / (2 * Math.PI))) / (2 * Math.PI) * SAMPLE_RATE / half
}
for (const { cents } of voice.MOOD_TINTS.values()) {
  check(`a tone read for ${cents} cents moves by as much, stays as loud and gets no other tone beside it`, () => {
    const factor = pitch.pitchFactor(cents)
    const whole = pitch.resample(toneOf(1000), factor)
    assert(whole.length === Math.round(SAMPLE_RATE / factor), whole.length)
    const inner = whole.subarray(500, -500)
    const hertz = hertzOf(inner, 1000 * factor)
    const moved = 1200 * Math.log2(hertz / 1000)
    const { phase, size } = sineIn(inner, hertz)
    const rest = inner.map((sample, at) => sample - size * Math.sin(2 * Math.PI * hertz * at / SAMPLE_RATE + phase))
    const decibel = 20 * Math.log10(Math.sqrt(rest.reduce((sum, one) => sum + one * one, 0) / rest.length) / (size / Math.SQRT2))
    const top = pitch.resample(toneOf(9000), factor).subarray(500, -500)
    const loudness = 20 * Math.log10(sineIn(top, 9000 * factor).size / 0.5)
    console.log(`        ${moved.toFixed(3)} cents, all else at ${decibel.toFixed(1)} dB, a tone of 9 kHz at ${loudness.toFixed(3)} dB`)
    assert(Math.abs(moved - cents) < 3, moved)
    assert(decibel < -50, decibel)
    assert(Math.abs(20 * Math.log10(size / 0.5)) < 0.1 && Math.abs(loudness) < 0.5, `${size} ${loudness}`)
  })
}
check('a tone that would go beyond the top end is left out and not folded back', () => {
  const folded = pitch.resample(toneOf(11_950), pitch.pitchFactor(40)).subarray(500, -500)
  const decibel = 20 * Math.log10(Math.sqrt(folded.reduce((sum, one) => sum + one * one, 0) / folded.length) / (0.5 / Math.SQRT2))
  assert(decibel < -50, decibel)
})

console.log('== 4. transcribe() and probeWhisper() against a stubbed fetch ==')
await checkAsync('a whisper { text } envelope becomes an ok result carrying the trimmed transcript', async () => {
  await withStubFetch(
    () => new Response(JSON.stringify({ text: ' The app is listening. ' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }),
    async (calls) => {
      const result = await voice.transcribe({
        inferenceUrl: 'http://127.0.0.1:8178/inference', audio: silentWav(0.1, 16000), lang: 'en',
      })
      assert(result.ok === true, JSON.stringify(result))
      assert(result.text === 'The app is listening.', result.text)
      assert(calls.length === 1, JSON.stringify(calls.map(entry => entry.url)))
      assert(calls[0].url === 'http://127.0.0.1:8178/inference', calls[0].url)
      assert(calls[0].init.method === 'POST', calls[0].init.method)
      assert(calls[0].init.body instanceof FormData, String(calls[0].init.body))
    },
  )
})
await checkAsync('an unreachable whisper-server is a 502 that says so, never a throw, and keeps its address to itself, which is a secret', async () => {
  await withStubFetch(
    () => { throw new TypeError('fetch failed') },
    async () => {
      const result = await voice.transcribe({
        inferenceUrl: 'http://127.0.0.1:8178/inference', audio: silentWav(0.1, 16000), lang: undefined,
      })
      assert(result.ok === false, JSON.stringify(result))
      assert(result.status === 502, result.status)
      assert(result.error.includes('unreachable') && !result.error.includes('127.0.0.1'), result.error)
    },
  )
})
await checkAsync('a non-2xx answer is a 502 carrying the status and an excerpt of the body', async () => {
  await withStubFetch(
    () => new Response('model not loaded', { status: 500 }),
    async () => {
      const result = await voice.transcribe({
        inferenceUrl: 'http://127.0.0.1:8178/inference', audio: silentWav(0.1, 16000), lang: undefined,
      })
      assert(result.ok === false, JSON.stringify(result))
      assert(result.status === 502, result.status)
      assert(result.error.includes('HTTP 500'), result.error)
      assert(result.error.includes('model not loaded'), result.error)
    },
  )
})
await checkAsync('an answer without a text field is a 502 rather than an empty transcript', async () => {
  await withStubFetch(
    () => new Response(JSON.stringify({ error: 'bad wav' }), { status: 200 }),
    async () => {
      const result = await voice.transcribe({
        inferenceUrl: 'http://127.0.0.1:8178/inference', audio: silentWav(0.1, 16000), lang: undefined,
      })
      assert(result.ok === false, JSON.stringify(result))
      assert(result.status === 502, result.status)
      assert(result.error.includes('without a text field'), result.error)
    },
  )
})
await checkAsync('unparsable JSON is a 502 rather than a crash', async () => {
  await withStubFetch(
    () => new Response('<html>not json</html>', { status: 200 }),
    async () => {
      const result = await voice.transcribe({
        inferenceUrl: 'http://127.0.0.1:8178/inference', audio: silentWav(0.1, 16000), lang: undefined,
      })
      assert(result.ok === false && result.status === 502, JSON.stringify(result))
    },
  )
})
await checkAsync('any HTTP answer means the probe is up, including a 404', async () => {
  await withStubFetch(
    () => new Response('nope', { status: 404 }),
    async (calls) => {
      assert(await voice.probeWhisper('http://127.0.0.1:8178', 1000) === true)
      assert(calls[0].url === 'http://127.0.0.1:8178/', calls[0].url)
    },
  )
})
await checkAsync('a connect error and a timeout both mean the probe is down', async () => {
  await withStubFetch(() => { throw new TypeError('fetch failed') }, async () => {
    assert(await voice.probeWhisper('http://127.0.0.1:8178', 1000) === false)
  })
  await withStubFetch(() => { throw new DOMException('timed out', 'TimeoutError') }, async () => {
    assert(await voice.probeWhisper('http://127.0.0.1:8178', 1000) === false)
  })
})

console.log('== 5. the daily voice stats: pure fold, windowing, and persistence ==')
check('recordTts/recordStt/recordTurn fold successes and failures into their day cell', () => {
  const rollup = {}
  voice.recordTts(rollup, '2024-01-01', { ok: true, textChars: 10, wavBytes: 48000 })
  voice.recordTts(rollup, '2024-01-01', { ok: true, textChars: 5, wavBytes: 24000 })
  voice.recordTts(rollup, '2024-01-01', { ok: false, textChars: 3, wavBytes: 0 })
  voice.recordStt(rollup, '2024-01-01', { ok: true, audioBytes: 32000, transcriptChars: 7 })
  voice.recordStt(rollup, '2024-01-01', { ok: false, audioBytes: 32000, transcriptChars: 0 })
  voice.recordTurn(rollup, '2024-01-01', { ok: true, ms: 40 })
  voice.recordTurn(rollup, '2024-01-01', { ok: true, ms: 35 })
  voice.recordTurn(rollup, '2024-01-01', { ok: false, ms: 0 })
  const cell = rollup['2024-01-01']
  assert(JSON.stringify(cell.turn) === JSON.stringify({ requests: 2, ms: 75, errors: 1 }), JSON.stringify(cell.turn))
  assert(JSON.stringify(cell.tts) === JSON.stringify({ requests: 2, textChars: 15, wavBytes: 72000, errors: 1 }), JSON.stringify(cell.tts))
  assert(JSON.stringify(cell.stt) === JSON.stringify({ requests: 1, audioBytes: 32000, transcriptChars: 7, errors: 1 }), JSON.stringify(cell.stt))
})
check('buildVoiceStatsResponse zero-fills the window and sums the totals', () => {
  const rollup = { '2024-01-02': { day: '2024-01-02', tts: { requests: 1, textChars: 4, wavBytes: 4000, errors: 0 }, stt: { requests: 2, audioBytes: 64000, transcriptChars: 9, errors: 1 }, turn: { requests: 3, ms: 120, errors: 1 } } }
  const range = { from: '2024-01-01', to: '2024-01-03', days: 3 }
  const body = voice.buildVoiceStatsResponse(rollup, range, 1234)
  assert(body.generatedAt === 1234, body.generatedAt)
  assert(JSON.stringify(body.days.map(day => day.day)) === JSON.stringify(['2024-01-01', '2024-01-02', '2024-01-03']), JSON.stringify(body.days))
  assert(body.days[0].tts.requests === 0 && body.days[0].stt.requests === 0, 'an unseen day reads as empty')
  assert(JSON.stringify(body.totals.tts) === JSON.stringify({ requests: 1, textChars: 4, wavBytes: 4000, errors: 0 }), JSON.stringify(body.totals.tts))
  assert(JSON.stringify(body.totals.stt) === JSON.stringify({ requests: 2, audioBytes: 64000, transcriptChars: 9, errors: 1 }), JSON.stringify(body.totals.stt))
  assert(JSON.stringify(body.totals.turn) === JSON.stringify({ requests: 3, ms: 120, errors: 1 }), JSON.stringify(body.totals.turn))
})
check('pruneRollup drops cells older than the retention window and keeps the rest', () => {
  const rollup = { '2023-12-01': {}, '2023-12-30': {}, '2024-01-01': {} }
  // now = 2024-01-01, retention 365 keeps everything within the last 365 local days.
  voice.pruneRollup(rollup, 365, Date.UTC(2024, 0, 1, 12))
  assert(Object.keys(rollup).includes('2024-01-01'), JSON.stringify(Object.keys(rollup)))
  // A 1-day retention keeps only the current local day.
  const tight = { '2023-12-01': {}, '2024-01-01': {} }
  voice.pruneRollup(tight, 1, Date.UTC(2024, 0, 1, 12))
  assert(JSON.stringify(Object.keys(tight)) === JSON.stringify(['2024-01-01']), JSON.stringify(Object.keys(tight)))
})
check('writeRollup/loadRollup round-trips a rollup through the stats file', () => {
  const rollup = { '2024-01-01': { day: '2024-01-01', tts: { requests: 1, textChars: 4, wavBytes: 4000, errors: 0 }, stt: { requests: 0, audioBytes: 0, transcriptChars: 0, errors: 2 }, turn: { requests: 1, ms: 30, errors: 0 } } }
  voice.writeRollup(statsFile, rollup)
  const loaded = voice.loadRollup(statsFile)
  assert(JSON.stringify(loaded) === JSON.stringify(rollup), JSON.stringify(loaded))
})
check('loadRollup reads a corrupt or absent file as an empty rollup, never throws', () => {
  assert(JSON.stringify(voice.loadRollup(join(statsDir, 'never-written.json'))) === '{}', 'absent file')
  writeFileSync(statsFile, '{not json')
  assert(JSON.stringify(voice.loadRollup(statsFile)) === '{}', 'corrupt file')
  writeFileSync(statsFile, JSON.stringify({ '2024-01-01': { tts: { requests: 'x' } }, 'junk-day': { tts: { requests: 5 } } }))
  const loaded = voice.loadRollup(statsFile)
  assert(loaded['junk-day'] === undefined, 'a non-YYYY-MM-DD key is dropped: ' + JSON.stringify(loaded))
  assert(JSON.stringify(loaded['2024-01-01'].turn) === JSON.stringify({ requests: 0, ms: 0, errors: 0 }), 'a day written without turn counters reads as none')
  assert(loaded['2024-01-01'].tts.requests === 0, 'a malformed counter reads as 0: ' + JSON.stringify(loaded['2024-01-01'].tts))
})

console.log('== 5b. the page and the server read the same small form ==')
check('the page has the very codec of the server', () => {
  const [own, pages] = [
    new URL('../../server/voice/adpcm.ts', import.meta.url),
    new URL('../../page/voice-adpcm.ts', import.meta.url),
  ].map(file => readFileSync(file, 'utf8'))
  assert(own === pages, 'server/voice/adpcm.ts and page/voice-adpcm.ts have come apart; copy one over the other')
})
check('the page asks for the forms, and reads the header, by the names the server has', () => {
  const page = readFileSync(new URL('../../page/voice-mp3.ts', import.meta.url), 'utf8')
  assert(page.includes(`'${SAMPLES_HEADER.toLowerCase()}'`) && page.includes("'audio/mpeg'"), 'voice-mp3.ts has other names')
})

console.log('== 6. a real Kokoro load and synthesis, the same call /voice/tts makes ==')
if (kokoro === undefined) console.log(`        skipped for the most part: there is no voice model in ${KOKORO_DIR}`)
/** A check that speaks, for which the model has to be there. */
const checkSpeech = kokoro === undefined ? skip : checkAsync
const loadLog = []
const kokoroOptions = { modelDir: KOKORO_DIR, dtype: voice.VOICE_DEFAULT_DTYPE, defaultVoice: 'af_heart', ...kokoro }
const engine = new voice.KokoroVoice({
  ...kokoroOptions,
  warn: (message) => { loadLog.push(message); console.log(`        ${message}`) },
})
check('a sentence leaves half of the processor to the page and the face, and is made on 2 threads at least and 16 at most', () => {
  const wanted = { 1: 2, 2: 2, 4: 2, 6: 3, 8: 4, 12: 6, 16: 8, 20: 10, 24: 12, 28: 14, 32: 16, 64: 16 }
  for (const [processors, threads] of Object.entries(wanted)) assert(speechThreads(Number(processors)) === threads, `${processors}: ${speechThreads(Number(processors))}`)
})
/** The process of a synthesizer that has loaded. */
const speechPid = one => one.instance.child.pid
const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** Wait for something to come about, for ten seconds at most. */
const until = async (isSo, problem) => {
  for (const began = performance.now(); !isSo(); await sleep(50)) assert(performance.now() - began < 10_000, problem)
}
/** The middle pitch of the voiced parts of a WAV file, in hertz: for each stretch the delay at which it is most like itself. */
const pitchOfVoice = (wav) => {
  const samples = new Float32Array(Uint8Array.from(wav.subarray(44)).buffer)
  const found = []
  for (let from = 0; from + 1600 < samples.length; from += 240) {
    const like = (delay) => {
      let [sum, one, other] = [0, 1e-9, 1e-9]
      for (let at = from; at < from + 1200; at += 1) {
        sum += samples[at] * samples[at + delay]
        one += samples[at] ** 2
        other += samples[at + delay] ** 2
      }
      return one < 0.5 ? 0 : sum / Math.sqrt(one * other)
    }
    const scores = Array.from({ length: 300 }, (_, at) => like(at + 70))
    const best = Math.max(...scores)
    // The first delay that is nearly as good, not one twice as long.
    const at = scores.findIndex((score, index) => score > 0.95 * best && score >= (scores[index - 1] ?? 1) && score >= (scores[index + 1] ?? 1))
    if (best < 0.9 || at < 1) continue
    const [before, here, after] = scores.slice(at - 1, at + 2)
    found.push(SAMPLE_RATE / (at + 70 + (before - after) / (2 * (before - 2 * here + after))))
  }
  return found.sort((one, two) => one - two)[Math.floor(found.length / 2)]
}
check('a fresh synthesizer reports idle with no roster', () => {
  const snapshot = engine.snapshot()
  assert(snapshot.state === 'idle', snapshot.state)
  assert(snapshot.voices.length === 0, JSON.stringify(snapshot.voices))
})
await checkSpeech('three concurrent first calls share ONE load', async () => {
  const started = Date.now()
  await Promise.all([engine.load(), engine.load(), engine.load()])
  console.log(`        load wall clock: ${Date.now() - started}ms`)
  const ready = loadLog.filter(message => message.startsWith('Kokoro ready'))
  assert(ready.length === 1, `expected exactly one load, got ${loadLog.length} log lines: ${JSON.stringify(loadLog)}`)
})
await checkSpeech('a loaded synthesizer is ready and publishes its voice roster', async () => {
  await engine.load()
  const snapshot = engine.snapshot()
  assert(snapshot.state === 'ready', `${snapshot.state} — ${snapshot.error ?? 'no error recorded'}`)
  assert(snapshot.voices.length > 0, 'expected a voice roster')
  assert(snapshot.voices.includes(kokoroOptions.defaultVoice), JSON.stringify(snapshot.voices))
  console.log(`        ${snapshot.voices.length} voices, default ${kokoroOptions.defaultVoice}`)
})
await checkSpeech(`synthesize("${SPOKEN}") returns a RIFF/WAVE file over 10 KB`, async () => {
  const started = Date.now()
  const result = await engine.synthesize(SPOKEN)
  assert(result.ok === true, JSON.stringify(result))
  const wav = result.wav
  console.log(`        ${wav.length} bytes in ${Date.now() - started}ms`)
  assert(wav.subarray(0, 4).toString('latin1') === 'RIFF', wav.subarray(0, 4).toString('latin1'))
  assert(wav.subarray(8, 12).toString('latin1') === 'WAVE', wav.subarray(8, 12).toString('latin1'))
  assert(wav.length > 10 * 1024, `only ${wav.length} bytes`)
})
await checkSpeech('a named voice from the roster works and one outside it is a 400', async () => {
  const named = await engine.synthesize('Short line.', engine.snapshot().voices[0])
  assert(named.ok === true, JSON.stringify(named))
  const unknown = await engine.synthesize('Short line.', 'not_a_voice')
  assert(unknown.ok === false, JSON.stringify(unknown))
  assert(unknown.status === 400, unknown.status)
  assert(unknown.error.includes('not_a_voice'), unknown.error)
})
await checkSpeech('a mood changes speed and pitch of the voice, and neutral, none or one nobody knows not a byte', async () => {
  const say = async (mood) => {
    const made = await engine.synthesize(LONG_SENTENCE, undefined, mood)
    assert(made.ok === true, JSON.stringify(made))
    return made.wav
  }
  const plain = await say()
  for (const mood of ['neutral', 'thinking', 'furious', 'constructor', '']) assert(plain.equals(await say(mood)), `${mood} is not the voice as it is`)
  const seconds = wav => (wav.length - 44) / 4 / SAMPLE_RATE
  const usual = pitchOfVoice(plain)
  for (const [mood, { speed, cents }] of voice.MOOD_TINTS) {
    const wav = await say(mood)
    const share = seconds(wav) / seconds(plain)
    const moved = 1200 * Math.log2(pitchOfVoice(wav) / usual)
    console.log(`        ${mood}: ${share.toFixed(3)} of the length, wanted ${(1 / speed).toFixed(3)}; ${moved.toFixed(0)} cents in the voice, wanted ${cents}`)
    assert(Math.abs(share * speed - 1) < 0.04, share)
    // A voice that speaks faster also rises a little by itself, and one that slows down sinks.
    assert(Math.abs(moved - cents) < 30, moved)
  }
})
/** The samples of a WAV file as whole numbers of 16 bits, from those or from Kokoro's of 32. */
const wholeSamples = (wav) => {
  const bytes = Uint8Array.from(wav.subarray(44)).buffer
  return wav[34] === 16 ? new Int16Array(bytes) : Float32Array.from(new Float32Array(bytes), sample => sample * 32767)
}
/** How far the sound lies above what was changed of it, in decibels. */
const clearness = (wanted, got, late = 0) => {
  let [sound, lost] = [0, 0]
  for (let at = 0; at < wanted.length; at += 1) {
    sound += wanted[at] ** 2
    lost += (wanted[at] - got[at + late]) ** 2
  }
  return 10 * Math.log10(sound / lost)
}
await checkSpeech('a real sentence goes small and comes back with every sample in its place', async () => {
  const { wav } = await engine.synthesize(LONG_SENTENCE)
  const began = performance.now()
  const small = compressWav(wav)
  const made = performance.now() - began
  const [wanted, got] = [wholeSamples(wav), wholeSamples(expandWav(small))]
  const decibels = clearness(wanted, got)
  console.log(`        ${(wanted.length / SAMPLE_RATE).toFixed(1)}s: ${wav.length} bytes to ${small.length} in ${made.toFixed(0)}ms, ${decibels.toFixed(1)} dB above what it lost`)
  assert(got.length === wanted.length, `${got.length} samples of ${wanted.length}`)
  assert(small.length < wav.length / 7.9, small.length)
  assert(decibels > 22, decibels)
})
await (ffmpeg === undefined ? skip : checkSpeech)('ffmpeg makes an MP3 of a real sentence that begins 1105 samples late, as the page takes it to', async () => {
  const { wav } = await engine.synthesize(LONG_SENTENCE)
  const began = performance.now()
  const { bytes, samples } = await mp3Of(ffmpeg, wav)
  const made = performance.now() - began
  const wanted = wholeSamples(wav)
  assert(samples === wanted.length, `${samples} samples of ${wanted.length}`)
  const raw = await new Promise((resolve, reject) => {
    const reader = spawn(ffmpeg, ['-loglevel', 'error', '-f', 'mp3', '-i', 'pipe:0', '-f', 's16le', 'pipe:1'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    const chunks = []
    reader.stdout.on('data', (chunk) => { chunks.push(chunk) })
    reader.on('error', reject)
    reader.on('close', () => { resolve(new Int16Array(Uint8Array.from(Buffer.concat(chunks)).buffer)) })
    reader.stdin.end(bytes)
  })
  const places = Array.from({ length: 81 }, (_, at) => 1065 + at)
  const late = places.reduce((best, place) => clearness(wanted, raw, place) > clearness(wanted, raw, best) ? place : best)
  console.log(`        ${wav.length} bytes to ${bytes.length} in ${made.toFixed(0)}ms, beginning ${late} samples late, ${raw.length - samples} more than there were`)
  assert(Math.abs(late - 1105) <= 1, late)
  assert(bytes.length < wav.length / 18, bytes.length)
  assert(made < 1000, made)
})
// What the talking face needs: its pictures go through the server while the next
// sentence is made. Made on the server's own event loop, this sentence would hold every
// one of them back until it is done.
await checkSpeech('pictures pass through the server while a long sentence is made', async () => {
  const picture = Buffer.alloc(40_000, 1)
  const relay = createServer((_request, response) => { response.end(picture) })
  await new Promise((resolve) => { relay.listen(0, '127.0.0.1', resolve) })
  const pass = () => new Promise((resolve, reject) => {
    const began = performance.now()
    get({ host: '127.0.0.1', port: relay.address().port }, (response) => {
      response.resume()
      response.on('end', () => { resolve(performance.now() - began) })
    }).on('error', reject)
  })
  try {
    await pass()
    const began = performance.now()
    let made
    const making = engine.synthesize(LONG_SENTENCE).then((result) => { made = performance.now() - began; return result })
    const times = []
    do {
      times.push(await pass())
      await sleep(20)
    } while (made === undefined)
    const longest = Math.max(...times)
    console.log(`        ${times.length} pictures in the ${Math.round(made)}ms it took, the longest ${Math.round(longest)}ms on its way`)
    assert((await making).ok === true, 'the sentence was not made')
    assert(made > 300, 'too short a sentence to tell anything')
    assert(longest < 100, `a picture was held back for ${Math.round(longest)}ms`)
  } finally {
    relay.close()
  }
})
// The page keeps two syntheses in flight, so this is the shape of every reply
// it speaks: both calls are made before the first generation returns. `generate`
// is wrapped in place — it is a KokoroProcess prototype method, so deleting the own
// property restores it — and records entry and exit around the real call.
await checkSpeech('two concurrent syntheses run generate one after the other, never overlapping', async () => {
  const instance = engine.instance
  assert(instance !== undefined, 'the loaded instance is needed to wrap generate')
  const real = instance.generate
  const trace = []
  let inFlight = 0
  instance.generate = async function counted(...args) {
    inFlight += 1
    trace.push(`enter:${inFlight}`)
    try {
      return await real.apply(this, args)
    } finally {
      trace.push(`exit:${inFlight}`)
      inFlight -= 1
    }
  }
  try {
    const results = await Promise.all([
      engine.synthesize('The first sentence.'),
      engine.synthesize('The second sentence.'),
    ])
    assert(results.every(entry => entry.ok === true), JSON.stringify(results))
    assert(results.every(entry => entry.wav.subarray(0, 4).toString('latin1') === 'RIFF'), 'both must return audio')
    assert(
      JSON.stringify(trace) === JSON.stringify(['enter:1', 'exit:1', 'enter:1', 'exit:1']),
      `generate was re-entered: ${JSON.stringify(trace)}`,
    )
  } finally {
    delete instance.generate
  }
})
// A stub instance, so the generation can be held open for as long as the check
// needs; the 503 path must answer from in front of the queue, never behind it.
await checkAsync('a 503 for an unloaded model answers ahead of a synthesis still in the queue', async () => {
  const gated = new voice.KokoroVoice({ ...kokoroOptions, warn: () => {} })
  let release
  const held = new Promise((resolve) => { release = resolve })
  gated.instance = {
    voices: [kokoroOptions.defaultVoice],
    generate: async () => { await held; return Buffer.alloc(8) },
    dispose: async () => {},
  }
  let heldSettled = false
  const busy = gated.synthesize('Held sentence.').then((result) => { heldSettled = true; return result })
  await gated.dispose()
  const refused = await gated.synthesize('Second sentence.')
  assert(refused.ok === false, JSON.stringify(refused))
  assert(refused.status === 503, refused.status)
  assert(heldSettled === false, 'the 503 waited for the queued synthesis')
  release()
  const first = await busy
  assert(first.ok === true, JSON.stringify(first))
})
await checkSpeech('a speech process that dies fails the sentence it was at and is started again by the next one', async () => {
  const before = speechPid(engine)
  const cut = engine.synthesize(LONG_SENTENCE)
  await sleep(100)
  process.kill(before)
  const failed = await cut
  assert(failed.ok === false && failed.status === 500, JSON.stringify(failed))
  assert(failed.error.includes('the speech process ended'), failed.error)
  assert(engine.snapshot().state === 'failed', engine.snapshot().state)
  assert(engine.snapshot().voices.length === 0, 'a roster is published without a model')
  const next = await engine.synthesize('Short line.')
  assert(next.ok === false && next.status === 503, JSON.stringify(next))
  await engine.load()
  assert(speechPid(engine) !== before, 'it is still the old process')
  assert((await engine.synthesize('Short line.')).ok === true, 'the new one makes nothing')
})
await checkSpeech('dispose() ends the process, also in the middle of a sentence, and leaves later synthesis refusing with 503', async () => {
  const pid = speechPid(engine)
  const cut = engine.synthesize(LONG_SENTENCE)
  await sleep(100)
  await engine.dispose()
  assert(!isRunning(pid), 'the process is still there')
  const failed = await cut
  assert(failed.ok === false && failed.status === 500, JSON.stringify(failed))
  const result = await engine.synthesize('Short line.')
  assert(result.ok === false, JSON.stringify(result))
  assert(result.status === 503, result.status)
})
await checkSpeech('dispose() ends a process that still loads, and says nothing of a failure', async () => {
  const said = []
  const loading = new voice.KokoroVoice({ ...kokoroOptions, warn: (message) => { said.push(message) } })
  const load = loading.load()
  const pid = loading.starting.child.pid
  assert(isRunning(pid), 'it was not started')
  await loading.dispose()
  await load
  assert(!isRunning(pid), 'the process is still there')
  assert(loading.snapshot().state === 'idle' && said.length === 0, JSON.stringify([loading.snapshot(), said]))
})
await checkSpeech('a model that cannot be loaded is a failed load with its reason, and leaves no process', async () => {
  const said = []
  const lost = new voice.KokoroVoice({ ...kokoroOptions, dtype: 'none', warn: (message) => { said.push(message) } })
  const load = lost.load()
  const pid = lost.starting.child.pid
  await load
  const { state, error } = lost.snapshot()
  assert(state === 'failed' && error.length > 10, JSON.stringify(lost.snapshot()))
  assert(said.length === 1 && said[0].startsWith('Kokoro load failed'), JSON.stringify(said))
  await until(() => !isRunning(pid), 'the process is still there')
})
// The app may be killed, and then nothing of it runs any more that could end the other process.
for (const [when, stage] of [['with a sentence under way', 'speaking'], ['while the model loads', 'loading']]) {
  await checkSpeech(`the speech process ends with an app that is killed ${when}`, async () => {
    const app = spawn(process.execPath, [fileURLToPath(new URL('fixtures/speech-host.mjs', import.meta.url)), stage, kokoroOptions.modelDir, kokoroOptions.dtype], {
      stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
    })
    const late = setTimeout(() => { app.kill() }, 30_000)
    try {
      const pid = Number(await new Promise((resolve, reject) => {
        app.stdout.once('data', (chunk) => { resolve(chunk.toString('utf8')) })
        app.once('exit', (code) => { reject(new Error(`the stand-in for the app ended with ${code}`)) })
      }))
      assert(pid > 0 && isRunning(pid), `no speech process ${pid}`)
      app.kill()
      const killed = performance.now()
      await until(() => !isRunning(pid), 'the process outlived the app')
      console.log(`        gone ${Math.round(performance.now() - killed)}ms after the app`)
    } finally {
      clearTimeout(late)
      app.kill()
    }
  })
}

console.log('== 7. apply() registers the routes and maps every failure ==')
/** The settings with what is really on this PC. */
const HERE = { ...SETTINGS, kokoroModelDir: kokoroOptions.modelDir, kokoroDtype: kokoroOptions.dtype, turnModelPath: turnModel ?? '', ffmpeg: ffmpeg ?? '' }
const applied = stubContext()
voice.apply(applied.ctx, new voice.Config({ ...HERE, maxAudioBytes: 128, maxTextChars: 12, statsPath: statsFile }))
check('exactly the five contract routes are registered as exact paths', () => {
  assert(applied.routes.size === 5, `${applied.routes.size} routes: ${[...applied.routes.keys()].join(', ')}`)
  for (const path of ['/voice/status', '/voice/stt', '/voice/tts', '/voice/turn', '/voice/stats']) {
    assert(applied.routes.has(path), `no route at ${path}`)
    assert(applied.routes.get(path).kind === 'exact', applied.routes.get(path).kind)
  }
})
await checkAsync('the wrong method on each route is a 405 naming the right one', async () => {
  const status = await call(applied.routes, '/voice/status', fakeRequest('POST', '/voice/status'))
  assert(status.status === 405, status.status)
  assert(status.json().error.includes('GET /voice/status'), status.json().error)
  // /voice/stt, /voice/tts and /voice/turn are POST-only (so a GET is the wrong method);
  // /voice/stats is GET-only (so a POST is the wrong method).
  for (const [path, method, expected] of [
    ['/voice/stt', 'GET', 'POST /voice/stt'],
    ['/voice/tts', 'GET', 'POST /voice/tts'],
    ['/voice/turn', 'GET', 'POST /voice/turn'],
    ['/voice/stats', 'POST', 'GET /voice/stats'],
  ]) {
    const response = await call(applied.routes, path, fakeRequest(method, path))
    assert(response.status === 405, `${path}: ${response.status}`)
    assert(response.json().error.includes(expected), response.json().error)
  }
})
await checkAsync('a request that another site sent, or that came through a proxy, is a 403 on each route, and nothing is loaded for it', async () => {
  for (const [path, method] of [['/voice/status', 'GET'], ['/voice/stt', 'POST'], ['/voice/tts', 'POST'], ['/voice/turn', 'POST'], ['/voice/stats', 'GET']]) {
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'http://elsewhere.example' }, { host: 'elsewhere.example' }, { 'x-forwarded-for': '10.0.0.7' }]) {
      const response = await call(applied.routes, path, fakeRequest(method, path, method === 'GET' ? undefined : '{"text":"hello"}', headers))
      assert(response.status === 403, `${path} ${JSON.stringify(headers)}: ${response.status}`)
    }
    const far = fakeRequest(method, path)
    far.socket = { remoteAddress: '192.168.1.20' }
    assert((await call(applied.routes, path, far)).status === 403, `${path} from another computer`)
  }
  assert(!applied.logs.some(line => /ready|failed/.test(line)), JSON.stringify(applied.logs))
})
await checkAsync('/voice/tts refuses a missing text with 400 and an over-long one with 413', async () => {
  const empty = await call(applied.routes, '/voice/tts', fakeRequest('POST', '/voice/tts', JSON.stringify({ voice: 'af_heart' })))
  assert(empty.status === 400, empty.status)
  assert(empty.json().error.includes('text'), empty.json().error)
  const long = await call(applied.routes, '/voice/tts', fakeRequest('POST', '/voice/tts', JSON.stringify({ text: 'x'.repeat(13) })))
  assert(long.status === 413, long.status)
  assert(long.json().error.includes('12'), long.json().error)
})
await checkAsync('/voice/tts hands the voice and the mood on, and takes a body without them or with another type', async () => {
  const real = voice.KokoroVoice.prototype.synthesize
  const asked = []
  voice.KokoroVoice.prototype.synthesize = async (...args) => { asked.push(args); return { ok: true, wav: Buffer.alloc(4) } }
  try {
    for (const body of [{ text: 'hello', voice: 'af_heart', mood: 'smile' }, { text: 'hello' }, { text: 'hello', mood: 7 }]) {
      const response = await call(applied.routes, '/voice/tts', fakeRequest('POST', '/voice/tts', JSON.stringify(body)))
      assert(response.status === 200, response.status)
    }
  } finally {
    voice.KokoroVoice.prototype.synthesize = real
  }
  assert(JSON.stringify(asked) === JSON.stringify([['hello', 'af_heart', 'smile'], ['hello', undefined, undefined], ['hello', undefined, undefined]]), JSON.stringify(asked))
})
// This is the first handler that reaches the synthesizer, so it is also the
// first that starts a load; every check below tolerates one running underneath.
await checkAsync('/voice/tts answers 503 { error } while the model is absent or loading', async () => {
  const response = await call(applied.routes, '/voice/tts', fakeRequest('POST', '/voice/tts', JSON.stringify({ text: 'hello' })))
  assert(response.status === 503, response.status)
  assert(response.json().error.includes('Kokoro'), response.json().error)
})
await checkAsync('/voice/status answers the contract body, reporting stt from the probe', async () => {
  await withStubFetch(() => new Response('whisper.cpp', { status: 200 }), async () => {
    const response = await call(applied.routes, '/voice/status', fakeRequest('GET', '/voice/status'))
    assert(response.status === 200, response.status)
    assert(response.headers['Content-Type'] === 'application/json', JSON.stringify(response.headers))
    const body = response.json()
    assert(JSON.stringify(Object.keys(body)) === JSON.stringify(['stt', 'tts', 'voices', 'ttsVoice', 'turn', 'adpcm', 'missing']), JSON.stringify(body))
    assert(body.stt === true, JSON.stringify(body))
    assert(typeof body.tts === 'boolean' && typeof body.turn === 'boolean', JSON.stringify(body))
    assert(body.tts === (body.voices.length > 0), 'a roster is published exactly when tts is true')
    assert(body.ttsVoice === 'af_heart', body.ttsVoice)
  })
  await withStubFetch(() => { throw new TypeError('fetch failed') }, async () => {
    const response = await call(applied.routes, '/voice/status', fakeRequest('GET', '/voice/status'))
    assert(response.json().stt === false, JSON.stringify(response.json()))
  })
})
await checkAsync('/voice/stt over maxAudioBytes is a 413 naming the cap, and never reaches whisper', async () => {
  await withStubFetch(() => { throw new Error('whisper must not be called for an oversized body') }, async (calls) => {
    const response = await call(applied.routes, '/voice/stt', fakeRequest('POST', '/voice/stt', Buffer.alloc(129)))
    assert(response.status === 413, response.status)
    assert(response.json().error.includes('128'), response.json().error)
    assert(calls.length === 0, JSON.stringify(calls.map(entry => entry.url)))
  })
})
await checkAsync('/voice/stt forwards the body and the lang parameter, answering 200 { text }', async () => {
  await withStubFetch(
    () => new Response(JSON.stringify({ text: ' hello there ' }), { status: 200 }),
    async (calls) => {
      const request = fakeRequest('POST', '/voice/stt?lang=en', silentWav(0.001, 16000))
      const response = await call(applied.routes, '/voice/stt', request)
      assert(response.status === 200, response.status)
      assert(JSON.stringify(response.json()) === JSON.stringify({ text: 'hello there' }), JSON.stringify(response.json()))
      assert(calls[0].url === 'http://127.0.0.1:8178/inference', calls[0].url)
      assert(calls[0].init.body.get('language') === 'en', String(calls[0].init.body.get('language')))
    },
  )
})
await checkAsync('/voice/stt answers 502 { error } when whisper-server is unreachable', async () => {
  await withStubFetch(() => { throw new TypeError('fetch failed') }, async () => {
    const response = await call(applied.routes, '/voice/stt', fakeRequest('POST', '/voice/stt', silentWav(0.001, 16000)))
    assert(response.status === 502, response.status)
    assert(typeof response.json().error === 'string', JSON.stringify(response.json()))
  })
})
await checkAsync('GET /voice/stats answers the default window from the live rollup', async () => {
  // Section 7 already drove one STT success (200), one STT failure (502), and
  // one TTS 503, all on today's local day — the default 7-day window covers it.
  const response = await call(applied.routes, '/voice/stats', fakeRequest('GET', '/voice/stats'))
  assert(response.status === 200, response.status)
  assert(response.headers['Content-Type'] === 'application/json', JSON.stringify(response.headers))
  const body = response.json()
  assert(body.days.length === voice.VOICE_DEFAULT_HISTORY_DAYS, `default window spans ${body.days.length} days`)
  const sttRequests = body.days.reduce((sum, day) => sum + day.stt.requests, 0)
  const sttErrors = body.days.reduce((sum, day) => sum + day.stt.errors, 0)
  const ttsErrors = body.days.reduce((sum, day) => sum + day.tts.errors, 0)
  assert(sttRequests === 1, `expected one recorded STT success, got ${sttRequests}`)
  assert(sttErrors === 1, `expected one recorded STT failure, got ${sttErrors}`)
  assert(ttsErrors === 1, `expected one recorded TTS failure, got ${ttsErrors}`)
})
await checkAsync('GET /voice/stats zero-fills a quiet window and refuses a malformed one with 400', async () => {
  const empty = await call(applied.routes, '/voice/stats', fakeRequest('GET', '/voice/stats?from=2020-01-01&to=2020-01-03'))
  assert(empty.status === 200, empty.status)
  const body = empty.json()
  assert(body.days.length === 3, JSON.stringify(body.days))
  assert(body.days.every(day => day.tts.requests === 0 && day.stt.requests === 0 && day.tts.errors === 0 && day.stt.errors === 0), JSON.stringify(body.days))
  const partial = await call(applied.routes, '/voice/stats', fakeRequest('GET', '/voice/stats?from=2020-01-01'))
  assert(partial.status === 400, partial.status)
  const reversed = await call(applied.routes, '/voice/stats', fakeRequest('GET', '/voice/stats?from=2020-01-03&to=2020-01-01'))
  assert(reversed.status === 400, reversed.status)
  const bogus = await call(applied.routes, '/voice/stats', fakeRequest('GET', '/voice/stats?from=not-a-day&to=2020-01-01'))
  assert(bogus.status === 400, bogus.status)
})
check('stopping it takes every route off again', () => {
  applied.dispose()
  assert(applied.routes.size === 0, [...applied.routes.keys()].join(', '))
})
check('disposal flushed the rollup to the stats file with the section-7 traffic', () => {
  const onDisk = voice.loadRollup(statsFile)
  const cells = Object.values(onDisk)
  const sttRequests = cells.reduce((sum, cell) => sum + cell.stt.requests, 0)
  const sttErrors = cells.reduce((sum, cell) => sum + cell.stt.errors, 0)
  const ttsErrors = cells.reduce((sum, cell) => sum + cell.tts.errors, 0)
  assert(sttRequests === 1, `expected one persisted STT success, got ${sttRequests} (disk: ${JSON.stringify(onDisk)})`)
  assert(sttErrors === 1, `expected one persisted STT failure, got ${sttErrors} (disk: ${JSON.stringify(onDisk)})`)
  assert(ttsErrors === 1, `expected one persisted TTS failure, got ${ttsErrors} (disk: ${JSON.stringify(onDisk)})`)
})

console.log('== 7b. small forms for the page that asks for them, and for no other ==')
/** Kokoro's kind of file: 24 kHz with samples of 32 bits. */
const spokenWav = Buffer.alloc(44 + 4 * 24_000)
silentWav(0, SAMPLE_RATE).copy(spokenWav)
spokenWav.writeUInt32LE(spokenWav.length - 8, 4)
spokenWav.writeUInt16LE(3, 20)
spokenWav.writeUInt32LE(SAMPLE_RATE * 4, 28)
spokenWav.writeUInt16LE(4, 32)
spokenWav.writeUInt16LE(32, 34)
spokenWav.writeUInt32LE(4 * 24_000, 40)
new Float32Array(spokenWav.buffer, spokenWav.byteOffset + 44, 24_000).set(toneOf(440))
/** Run a check against the routes with a synthesizer that has this sentence ready. */
const withSpeech = async (config, body) => {
  const real = voice.KokoroVoice.prototype.synthesize
  voice.KokoroVoice.prototype.synthesize = async () => ({ ok: true, wav: spokenWav })
  const app = stubContext()
  voice.apply(app.ctx, new voice.Config({ ...HERE, turnModelPath: '', statsPath: statsFile, ...config }))
  const speak = headers => call(app.routes, '/voice/tts', fakeRequest('POST', '/voice/tts', JSON.stringify({ text: 'hello' }), headers))
  const hear = (recording, headers) => call(app.routes, '/voice/stt', fakeRequest('POST', '/voice/stt', recording, headers))
  try {
    await body({ speak, hear, logs: app.logs })
  } finally {
    app.dispose()
    voice.KokoroVoice.prototype.synthesize = real
  }
}
const LIGHT = { accept: `audio/mpeg, ${ADPCM_MEDIA_TYPE}, audio/wav` }
const isPlain = ({ status, headers, body }) => {
  assert(status === 200 && body().equals(spokenWav), `${status}, ${body().length} bytes`)
  assert(JSON.stringify(headers) === JSON.stringify({ 'Content-Type': 'audio/wav', 'Content-Length': spokenWav.length, 'Cache-Control': 'no-store' }), JSON.stringify(headers))
}
await (ffmpeg === undefined ? skip : checkAsync)('a page that does not ask gets the sentence byte for byte as before, also right after and during one for a page that does', async () => {
  await withSpeech({}, async ({ speak }) => {
    for (const headers of [{}, { accept: '*/*' }, { accept: 'audio/wav' }]) isPlain(await speak(headers))
    const [small, plain] = await Promise.all([speak(LIGHT), speak({ accept: '*/*' })])
    assert(small.headers['Content-Type'] === 'audio/mpeg', JSON.stringify(small.headers))
    isPlain(plain)
    isPlain(await speak({ accept: '*/*' }))
  })
})
await (ffmpeg === undefined ? skip : checkAsync)('a page that asks gets an MP3 with the number of its samples, or the other small form when it reads no MP3', async () => {
  await withSpeech({}, async ({ speak, logs }) => {
    const mp3 = await speak(LIGHT)
    assert(mp3.headers['Content-Type'] === 'audio/mpeg' && mp3.headers[SAMPLES_HEADER] === 24_000, JSON.stringify(mp3.headers))
    assert(mp3.headers['Content-Length'] === mp3.body().length && mp3.body().length < 6_000, mp3.body().length)
    // The first bytes are those of a sound frame: no tag, and no frame that only describes the others.
    assert(mp3.body()[0] === 0xff && (mp3.body()[1] & 0xe0) === 0xe0 && !/Info|Xing|LAME3/.test(mp3.body().subarray(0, 60).toString('latin1')), mp3.body().subarray(0, 60).toString('hex'))
    const small = await speak({ accept: `${ADPCM_MEDIA_TYPE}, audio/wav` })
    assert(small.headers['Content-Type'] === ADPCM_MEDIA_TYPE && !(SAMPLES_HEADER in small.headers), JSON.stringify(small.headers))
    assert(small.headers['Content-Length'] === small.body().length && small.body().length < 12_200, small.body().length)
    assert(expandWav(small.body()).length === 44 + 2 * 24_000, 'its length has changed')
    assert(!logs.some(line => line.includes('no MP3')), JSON.stringify(logs))
  })
})
for (const [what, ffmpeg, lines] of [['is not there', 'C:\\nowhere\\ffmpeg.exe', 1], ['is no ffmpeg', process.execPath, 1], ['is switched off', '', 0]]) {
  await checkAsync(`an ffmpeg that ${what} costs only the MP3, and is told ${lines} times`, async () => {
    await withSpeech({ ffmpeg }, async ({ speak, logs }) => {
      for (let nth = 0; nth < 2; nth += 1) {
        const small = await speak(LIGHT)
        assert(small.status === 200 && small.headers['Content-Type'] === ADPCM_MEDIA_TYPE, JSON.stringify(small.headers))
      }
      const told = logs.filter(line => line.includes('no MP3'))
      assert(told.length === lines, JSON.stringify(told))
    })
  })
}
await checkAsync('Whisper is given a plain recording either way, and one that is not small byte for byte as it came', async () => {
  const wav = silentWav(1, 16_000)
  Buffer.from(Int16Array.from(toneOf(300).subarray(0, 16_000), sample => sample * 32_767).buffer).copy(wav, 44)
  await withSpeech({}, async ({ hear }) => {
    await withStubFetch(() => new Response(JSON.stringify({ text: 'hello' })), async (calls) => {
      const given = async (nth) => Buffer.from(await calls[nth].init.body.get('file').arrayBuffer())
      for (const headers of [{ 'content-type': 'audio/wav' }, {}]) assert((await hear(wav, headers)).json().text === 'hello')
      assert((await given(0)).equals(wav) && (await given(1)).equals(wav), 'a plain recording was changed')
      const small = await hear(compressWav(wav), { 'content-type': ADPCM_MEDIA_TYPE })
      assert(small.status === 200 && small.json().text === 'hello', JSON.stringify(small.json()))
      const back = await given(2)
      assert(back.subarray(0, 44).equals(wav.subarray(0, 44)) && back.length === wav.length, 'its header or length has changed')
      assert(clearness(wholeSamples(wav), wholeSamples(back)) > 22, 'too much was lost')
    })
  })
})
await checkAsync('a small recording that cannot be read is a 400, and one that holds more than the cap a 413; Whisper hears of neither', async () => {
  await withSpeech({ maxAudioBytes: 20_000 }, async ({ hear }) => {
    await withStubFetch(() => { throw new Error('whisper must not be called') }, async (calls) => {
      const type = { 'content-type': ADPCM_MEDIA_TYPE }
      for (const broken of [Buffer.alloc(0), Buffer.from('not a recording'), silentWav(0.1, 16_000)]) assert((await hear(broken, type)).status === 400)
      const small = compressWav(silentWav(1, 16_000))
      assert(small.length < 20_000, small.length)
      const large = await hear(small, type)
      assert(large.status === 413 && large.json().error.includes('20000'), JSON.stringify(large.json()))
      assert(calls.length === 0, calls.length)
    })
  })
})
rmSync(statsDir, { recursive: true, force: true })

console.log(`\n${passes} passed, ${failures} failed${skips === 0 ? '' : `, ${skips} skipped`}`)
if (failures > 0) {
  console.log('CHECKS FAILED')
  process.exit(1)
}
console.log('ALL CHECKS PASSED')
