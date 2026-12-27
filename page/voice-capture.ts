/**
 * The microphone of the live voice session, which stays open for as long as that runs:
 * getUserMedia, and an AudioWorklet that hands on mono Float32 frames at 16 kHz.
 * Every line here drives real Web Audio and MediaStream objects, which a test does not
 * have; the decisions are in `voice-local.ts` and `voice-vad.ts` instead. No React.
 */

import type { MicHealth } from './voice-live-mic-watch.ts'
import { createReframer, VAD_FRAME_SAMPLES } from './voice-vad.ts'

const TARGET_SAMPLE_RATE = 16000
const FRAME_SECONDS = 0.032

/**
 * The worklet processor, as text, so that it needs no file of its own on the server. It
 * accumulates 128-sample render quanta into one ~32 ms frame, posts a copy,
 * and writes nothing to its outputs, so the connection that keeps it pulled
 * by the graph stays silent.
 */
const WORKLET_SOURCE = `
class PcmFrameProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Float32Array(Math.round(sampleRate * ${FRAME_SECONDS}))
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let index = 0; index < channel.length; index += 1) {
      this.frame[this.filled] = channel[index]
      this.filled += 1
      if (this.filled === this.frame.length) {
        this.port.postMessage(this.frame.slice(0))
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-frame', PcmFrameProcessor)
`

/**
 * Linear resample down to 16 kHz for the case where the AudioContext refused
 * the requested rate. Each frame is resampled on its own; the sub-sample
 * phase error at a frame edge is inaudible to whisper.
 * @param frame - one captured frame at `sourceRate`.
 * @param sourceRate - the rate the AudioContext actually runs at.
 * @returns the frame at 16 kHz.
 */
function resampleTo16k(frame: Float32Array, sourceRate: number): Float32Array {
  const ratio = sourceRate / TARGET_SAMPLE_RATE
  const resampled = new Float32Array(Math.floor(frame.length / ratio))
  for (let index = 0; index < resampled.length; index += 1) {
    const position = index * ratio
    const left = Math.floor(position)
    const right = Math.min(left + 1, frame.length - 1)
    const weight = position - left
    resampled[index] = (frame[left] ?? 0) * (1 - weight) + (frame[right] ?? 0) * weight
  }
  return resampled
}

interface PcmCapture {
  readonly sampleRate: number
  /** Tears down the tracks, the nodes and the context; frames stop arriving. */
  stop(): void
}

/**
 * Run the frame worklet over an open microphone stream. The stream is owned
 * from here on: a failure releases it before rethrowing, and
 * {@link PcmCapture.stop} releases it at the end.
 * @param stream - the microphone.
 * @param onFrame - called with each frame, already at 16 kHz.
 * @returns the live capture handle, with the context that reads the stream.
 */
async function captureFrames(
  stream: MediaStream, onFrame: (frame: Float32Array) => void,
): Promise<PcmCapture & { readonly context: AudioContext }> {
  let opened: AudioContext | undefined
  try {
    const context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
    opened = context
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }))
    await context.audioWorklet.addModule(moduleUrl)
    URL.revokeObjectURL(moduleUrl)
    await context.resume()

    const source = context.createMediaStreamSource(stream)
    const worklet = new AudioWorkletNode(context, 'pcm-frame')
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
      onFrame(context.sampleRate === TARGET_SAMPLE_RATE
        ? event.data
        : resampleTo16k(event.data, context.sampleRate))
    }
    source.connect(worklet)
    worklet.connect(context.destination)

    let stopped = false
    return {
      sampleRate: TARGET_SAMPLE_RATE,
      context,
      stop(): void {
        // A context can be closed only once.
        if (stopped) return
        stopped = true
        worklet.port.onmessage = null
        source.disconnect()
        worklet.disconnect()
        for (const track of stream.getTracks()) track.stop()
        void context.close()
      },
    }
  } catch (error) {
    for (const track of stream.getTracks()) track.stop()
    void opened?.close()
    throw error
  }
}

export interface LiveMic {
  /** The microphone's own track, already echo-cancelled, for a recognizer that takes one. */
  readonly track: MediaStreamTrack
  /** What opens this one again: the chosen microphone, or undefined for the default one. */
  readonly deviceId: string | undefined
  /** Whether the chosen microphone was missing and the default one was opened instead. */
  readonly fellBack: boolean
  /**
   * Silence the microphone without closing it; frames keep arriving, as zeros.
   * @param on - true to silence.
   */
  setMuted(on: boolean): void
  /**
   * Ask the browser how it stands.
   * @returns that; {@link setMuted} does not show in it.
   */
  health(): MicHealth
  /** Have a microphone go on whose audio context the browser has stopped. It does so once the browser lets it. */
  resume(): void
  /** Releases the microphone. A second time does nothing. */
  stop(): void
}

/**
 * Whether opening failed because that one device is not there, which the
 * default microphone may well survive.
 * @param error - the getUserMedia rejection.
 * @returns true for a missing device.
 */
function deviceMissing(error: unknown): boolean {
  return error instanceof Error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
}

/**
 * Open the live session's microphone once, for as long as the session runs.
 * Echo cancellation is what lets it stay open while a reply plays. Rejects with
 * the getUserMedia error untouched, so that callers can tell a refusal by its name.
 * @param deviceId - the chosen microphone, or undefined for the default one.
 * @param onFrame - called with each frame of exactly {@link VAD_FRAME_SAMPLES} samples at 16 kHz.
 * @param onEnded - called when the device goes away under the session.
 * @returns the open microphone.
 */
export async function openLiveMic(
  deviceId: string | undefined,
  onFrame: (frame: Float32Array) => void,
  onEnded: () => void,
): Promise<LiveMic> {
  const open = (device: MediaTrackConstraints): Promise<MediaStream> => navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...device },
  })
  let fellBack = false
  let openedFor = deviceId
  const stream = deviceId === undefined
    ? await open({})
    : await open({ deviceId: { exact: deviceId } }).catch(async (error: unknown) => {
      if (!deviceMissing(error)) throw error
      fellBack = true
      openedFor = undefined
      return await open({})
    })
  const track = stream.getAudioTracks()[0]
  if (track === undefined) throw new Error('the microphone has no audio track')
  // Fires only when the device goes away, never for our own `stop()`.
  track.addEventListener('ended', onEnded)
  const reframer = createReframer(VAD_FRAME_SAMPLES)
  const capture = await captureFrames(stream, (samples) => {
    for (const frame of reframer.push(samples)) onFrame(frame)
  })
  return {
    track,
    deviceId: openedFor,
    fellBack,
    setMuted(on: boolean): void { track.enabled = !on },
    health: () => ({ muted: track.muted, running: capture.context.state === 'running' }),
    // A refusal shows in the state that `health` tells.
    resume(): void { capture.context.resume().catch(() => undefined) },
    stop(): void { capture.stop() },
  }
}
