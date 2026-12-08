// The microphone for the Voice test, as 16 kHz 16-bit PCM chunks (pcm.ts). The app's
// one shared microphone (chat/recorder.ts openMic: echo cancellation, noise
// suppression and gain on, as the Voice PE's own front end does), read through an
// AudioWorklet in the overlay's AudioContext, which also plays the answers.
import { closeMic, openMic } from '../../chat/recorder'
import { HA_SAMPLE_RATE, Resampler, level } from './pcm'

// The worklet's whole source: hand each 128-frame block to the page.
const WORKLET = `class TotemVoiceCapture extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch && ch.length) this.port.postMessage(ch.slice(0)); return true }
}
registerProcessor('totem-voice-capture', TotemVoiceCapture)`

const CHUNK_SAMPLES = HA_SAMPLE_RATE / 20 // 50 ms

export type Capture = { stop: () => void }

/** Why the mic failed, in words for the overlay. */
export function micProblem(e: unknown): { denied: boolean; message: string } {
  const name = (e as { name?: string })?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return { denied: true, message: 'Totem isn\'t allowed to use the microphone. Allow it in System Settings → Privacy & Security → Microphone, then try again.' }
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { denied: false, message: 'No microphone found on this Mac.' }
  if (name === 'NotReadableError') return { denied: false, message: 'The microphone is in use by another app.' }
  if (typeof window !== 'undefined' && !window.isSecureContext) return { denied: false, message: 'The microphone needs HTTPS. Open Totem at its https:// address.' }
  return { denied: false, message: (e as Error)?.message || 'The microphone could not be opened.' }
}

/** Open the mic into `ctx`; `onChunk` gets 50 ms of 16 kHz PCM and its level. */
export async function startCapture(ctx: AudioContext, onChunk: (pcm: Int16Array, level: number) => void): Promise<Capture> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('This window has no microphone access.'), { name: 'NotFoundError' })
  const stream = await openMic()
  try {
    return await wire(ctx, stream, onChunk)
  } catch (e) {
    // A context closed meanwhile, a worklet that would not load: the mic is let go, never left on.
    closeMic(stream)
    throw e
  }
}

async function wire(ctx: AudioContext, stream: MediaStream, onChunk: (pcm: Int16Array, level: number) => void): Promise<Capture> {
  const source = ctx.createMediaStreamSource(stream)
  const resampler = new Resampler(ctx.sampleRate)
  let pending: Int16Array[] = []
  let pendingSize = 0
  let peak = 0
  const take = (block: Float32Array) => {
    peak = Math.max(peak, level(block))
    const out = resampler.push(block)
    if (!out.length) return
    pending.push(out)
    pendingSize += out.length
    if (pendingSize < CHUNK_SAMPLES) return
    const chunk = new Int16Array(pendingSize)
    let at = 0
    for (const p of pending) { chunk.set(p, at); at += p.length }
    pending = []
    pendingSize = 0
    onChunk(chunk, peak)
    peak = 0
  }
  // Silent, but connected: a node off the graph is not pulled in every engine.
  const sink = ctx.createGain()
  sink.gain.value = 0
  sink.connect(ctx.destination)
  let node: AudioNode
  let url: string | null = null
  if (ctx.audioWorklet) {
    url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }))
    await ctx.audioWorklet.addModule(url)
    const worklet = new AudioWorkletNode(ctx, 'totem-voice-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 })
    worklet.port.onmessage = (ev) => take(ev.data as Float32Array)
    node = worklet
  } else {
    // An engine without worklets (older WebKit): the deprecated processor still works.
    const proc = ctx.createScriptProcessor(2048, 1, 1)
    proc.onaudioprocess = (ev) => take(new Float32Array(ev.inputBuffer.getChannelData(0)))
    node = proc
  }
  source.connect(node)
  node.connect(sink)
  return {
    stop() {
      try { source.disconnect(); node.disconnect(); sink.disconnect() } catch { /* already gone */ }
      if (node instanceof AudioWorkletNode) node.port.onmessage = null
      if (url) URL.revokeObjectURL(url)
      closeMic(stream)
    },
  }
}
