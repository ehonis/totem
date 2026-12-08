// home/alarms/tone.ts — the backup ringer's sound, served by the bridge itself.
//
// When HA misses an alarm the satellite is rung over the ESPHome API (home/esphome.ts)
// with a URL to play. The sound cannot come from HA (HA is what failed), so Totem makes
// one: a WAV of beeps generated here, no binary in the repository, served at
// `/api/home/alarms/ringer-tone.wav?exp=&sig=`. The satellite cannot sign in, so the
// route is matched before the auth gate and answers only a signature made in this
// process (a random key per process) that has not expired. The sound is no secret; the
// signature only keeps a bare unauthenticated route from being one more open door.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const TONE_PATH = '/api/home/alarms/ringer-tone.wav'
const RATE = 16_000

/** 30 s of an alarm pattern: three rising beeps, a pause, again. 16 kHz mono PCM WAV. */
export function alarmToneWav({ seconds = 30 } = {}) {
  const samples = RATE * seconds
  const buf = Buffer.alloc(44 + samples * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVE', 8)
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(samples * 2, 40)
  const period = 1.6 // seconds: three beeps of 0.18 s, 0.08 s apart, then quiet
  const beeps = [[0, 880], [0.26, 1175], [0.52, 1568]]
  for (let i = 0; i < samples; i++) {
    const t = (i / RATE) % period
    let v = 0
    for (const [start, freq] of beeps) {
      const local = t - start
      if (local >= 0 && local < 0.18) {
        const env = Math.min(1, local / 0.01, (0.18 - local) / 0.01) // 10 ms ramps: no clicks
        v = Math.sin(2 * Math.PI * freq * (i / RATE)) * env * 0.8
      }
    }
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2)
  }
  return buf
}

/** Signs and checks tone URLs with a key that lives only in this process. */
export function createToneSigner({ key = randomBytes(32), now = () => Date.now(), ttlMs = 30 * 60_000 } = {}) {
  const mac = (exp) => createHmac('sha256', key).update(`ringer-tone:${exp}`).digest('base64url')
  return {
    /** `base` is where the satellite reaches this bridge, e.g. http://totem.local:8787 */
    url(base) {
      const exp = now() + ttlMs
      return `${String(base).replace(/\/+$/, '')}${TONE_PATH}?exp=${exp}&sig=${mac(exp)}`
    },
    verify(exp, sig) {
      const n = Number(exp)
      if (!Number.isSafeInteger(n) || n < now() || typeof sig !== 'string') return false
      const want = Buffer.from(mac(n))
      const got = Buffer.from(sig)
      return want.length === got.length && timingSafeEqual(want, got)
    },
  }
}

/** The pre-auth handler: true when it answered. */
export function createToneHandler({ signer, tone = () => alarmToneWav() }) {
  let cached = null
  return function toneHandler(req, res) {
    // The raw path first: `new URL('//host/…')` would read a leading `//` as a host.
    if (String(req.url || '').split('?')[0] !== TONE_PATH || !['GET', 'HEAD'].includes(req.method)) return false
    const url = new URL(req.url, 'http://x')
    if (!signer.verify(url.searchParams.get('exp'), url.searchParams.get('sig'))) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('not found')
      return true
    }
    cached ??= tone()
    res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': cached.length, 'cache-control': 'no-store' })
    res.end(req.method === 'HEAD' ? undefined : cached)
    return true
  }
}
