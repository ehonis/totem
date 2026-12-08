// The microphone's samples as HA's pipeline takes them: 16 kHz, mono, 16-bit
// little-endian PCM. The capture runs at the device's own rate (an AudioContext
// asked for 16 kHz is not honoured everywhere), so each chunk is resampled here,
// carrying the fractional position from one chunk to the next so nothing drifts.

export const HA_SAMPLE_RATE = 16_000

const toInt16 = (v: number) => {
  const c = Math.max(-1, Math.min(1, v))
  return Math.round(c < 0 ? c * 0x8000 : c * 0x7fff)
}

/** Streams float samples at `inRate` into 16-bit samples at `outRate`, averaging each output sample's span. */
export class Resampler {
  readonly ratio: number
  private buf: Float32Array = new Float32Array(0)
  private offset = 0

  constructor(readonly inRate: number, readonly outRate = HA_SAMPLE_RATE) {
    if (!(inRate > 0) || !(outRate > 0)) throw new Error('sample rates must be positive')
    this.ratio = inRate / outRate
  }

  push(chunk: Float32Array): Int16Array {
    const buf = new Float32Array(this.buf.length + chunk.length)
    buf.set(this.buf)
    buf.set(chunk, this.buf.length)
    const out: number[] = []
    let start = this.offset
    while (start + this.ratio <= buf.length + 1e-9) {
      const end = start + this.ratio
      const a = Math.floor(start)
      const b = Math.max(a + 1, Math.min(buf.length, Math.ceil(end - 1e-9)))
      let sum = 0
      for (let k = a; k < b; k++) sum += buf[k]
      out.push(toInt16(sum / (b - a)))
      start = end
    }
    const keep = Math.min(buf.length, Math.floor(start))
    this.buf = buf.slice(keep)
    this.offset = start - keep
    return Int16Array.from(out)
  }
}

/** Root-mean-square level of a chunk, 0..1, for the orb. */
export function level(samples: Float32Array): number {
  if (!samples.length) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.min(1, Math.sqrt(sum / samples.length) * 4)
}

/** Keeps the newest `max` samples, so the first syllable said as the button goes down is not lost. */
export class PreRoll {
  private chunks: Int16Array[] = []
  private size = 0
  constructor(readonly max: number) {}
  push(chunk: Int16Array) {
    this.chunks.push(chunk)
    this.size += chunk.length
    while (this.chunks.length > 1 && this.size - this.chunks[0].length >= this.max) this.size -= this.chunks.shift()!.length
  }
  take(): Int16Array[] {
    const out = this.chunks
    this.chunks = []
    this.size = 0
    return out
  }
}
