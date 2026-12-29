// Run with: node --test home/esphome.test.ts
// The backup ringer over a faked ESPHome connection (the library is never loaded), and
// the tone it points the satellite at.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import net from 'node:net'
import { MEDIA_COMMAND, createSatelliteRinger, libraryConnect } from './esphome.ts'
import { TONE_PATH, alarmToneWav, createToneHandler, createToneSigner } from './alarms/tone.ts'

// A 32-byte key in base64, as ESPHome expects; built here so it never reads as a real one.
const KEY = Buffer.from('satellite-encryption-key-32-byte').toString('base64')

function fakeSatellite({ players = [{ key: 41, name: 'Totem Voice', objectId: 'totem_voice' }], fail = null, volume = undefined } = {}) {
  const sat: Record<string, any> = { opened: [], commands: [], closed: 0 }
  sat.connect = async (opts) => {
    sat.opened.push(opts)
    if (fail) throw new Error(fail)
    return {
      listMediaPlayers: async () => players,
      readVolume: async (key) => key === 41 ? volume : undefined,
      mediaCommand: (cmd) => sat.commands.push(cmd),
      close: () => { sat.closed += 1 },
    }
  }
  return sat
}

function manualTimers() {
  const timers = []
  return {
    timers,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: (t) => { if (t) t.cleared = true },
    fire: () => { const t = timers.filter((x) => !x.cleared).at(-1); t.cleared = true; t.fn() },
  }
}

test('a backup ring replays at full volume, restores the original volume and stops only the announcement', async () => {
  const sat = fakeSatellite({ volume: 0.35 })
  const clock = manualTimers()
  const ringer = createSatelliteRinger({ host: () => 'totem-voice.local', key: () => KEY, connect: sat.connect, ...clock })
  assert.equal(ringer.configured(), true)
  const out = await ringer.ring({ url: 'http://10.0.0.2:8787/tone.wav' })
  assert.deepEqual(out, { ok: true, player: 'Totem Voice' })
  assert.deepEqual(sat.opened, [{ host: 'totem-voice.local', port: 6053, encryptionKey: KEY, timeoutMs: 10_000 }])
  assert.deepEqual(sat.commands, [
    { key: 41, volume: 1 },
    { key: 41, mediaUrl: 'http://10.0.0.2:8787/tone.wav', announcement: true },
  ])
  // A second ring while one is going is the same ring.
  assert.equal((await ringer.ring({ url: 'x' })).already, true)
  assert.equal(sat.opened.length, 1)
  clock.fire()
  assert.equal(sat.commands.length, 4, 'played again on the timer')
  assert.equal(ringer.ringing(), true)
  assert.equal(ringer.stop(), true)
  assert.deepEqual(sat.commands.slice(4), [
    { key: 41, volume: 0.35 },
    { key: 41, command: MEDIA_COMMAND.stop, announcement: true },
  ])
  assert.equal(sat.closed, 1)
  assert.equal(ringer.ringing(), false)
  assert.equal(ringer.stop(), false)
})

test('the ringer restores even zero volume when it gives up after maxMs', async () => {
  const sat = fakeSatellite({ volume: 0 })
  const clock = manualTimers()
  const ringer = createSatelliteRinger({ host: () => 'h', key: () => KEY, connect: sat.connect, maxMs: -1, ...clock })
  await ringer.ring({ url: 'u' })
  clock.fire()
  assert.deepEqual(sat.commands.slice(2), [
    { key: 41, volume: 0 },
    { key: 41, command: MEDIA_COMMAND.stop, announcement: true },
  ])
  assert.equal(ringer.ringing(), false)
  assert.equal(sat.closed, 1)
})

test('missing volume does not prevent a backup ring or cause a guessed volume restore', async () => {
  const sat = fakeSatellite()
  const ringer = createSatelliteRinger({ host: () => 'h', connect: sat.connect })
  await ringer.ring({ url: 'u' })
  ringer.stop()
  assert.deepEqual(sat.commands, [
    { key: 41, volume: 1 },
    { key: 41, mediaUrl: 'u', announcement: true },
    { key: 41, command: MEDIA_COMMAND.stop, announcement: true },
  ])
})

test('the encryption key never appears in an error, and a satellite with no player is an error', async () => {
  const leaky = fakeSatellite({ fail: `handshake failed for key ${KEY}` })
  const ringer = createSatelliteRinger({ host: () => 'h', key: () => KEY, connect: leaky.connect })
  await assert.rejects(ringer.ring({ url: 'u' }), (e: any) => !e.message.includes(KEY) && /\[redacted\]/.test(e.message))
  const check = await ringer.check()
  assert.equal(check.ok, false)
  assert.ok(!check.detail.includes(KEY))
  const empty = fakeSatellite({ players: [] })
  const r2 = createSatelliteRinger({ host: () => 'h', key: () => KEY, connect: empty.connect })
  await assert.rejects(r2.ring({ url: 'u' }), /no media player/)
  assert.equal(empty.closed, 1, 'the connection is closed after a failure')
  assert.equal(createSatelliteRinger({ host: () => '' }).configured(), false)
})

test('the tone is a WAV served only on a fresh signature', async () => {
  const wav = alarmToneWav({ seconds: 2 })
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
  assert.equal(wav.readUInt32LE(24), 16_000)
  let now = 1_000_000
  const signer = createToneSigner({ now: () => now, ttlMs: 60_000 })
  const handler = createToneHandler({ signer, tone: () => wav })
  const server = createServer((req, res) => { if (!handler(req, res)) { res.writeHead(418); res.end() } })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`
  try {
    const url = signer.url(base)
    assert.ok(url.startsWith(`${base}${TONE_PATH}?exp=`))
    const ok = await fetch(url)
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('content-type'), 'audio/wav')
    assert.equal(Buffer.from(await ok.arrayBuffer()).length, wav.length)
    assert.equal((await fetch(`${base}${TONE_PATH}`)).status, 404, 'no signature')
    assert.equal((await fetch(url.replace(/sig=.{4}/, 'sig=AAAA'))).status, 404, 'a wrong one')
    now += 61_000
    assert.equal((await fetch(url)).status, 404, 'an expired one')
    assert.equal((await fetch(`${base}/other`)).status, 418, 'other paths are not its business')
    // A path with a leading `//` is not the tone, whatever URL parsing would make of it.
    const raw = await new Promise<string>((resolve) => {
      const sock = net.connect((server.address() as import('node:net').AddressInfo).port, '127.0.0.1', () => sock.write(`GET //x${TONE_PATH}?${url.split('?')[1]} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`))
      let out = ''
      sock.on('data', (d) => { out += d })
      sock.on('end', () => resolve(out))
    })
    assert.match(raw, /^HTTP\/1\.1 418/)
  } finally {
    server.close()
  }
})

test('a satellite that times out the handshake and then resets cannot take the process down', async () => {
  // The real library, against a loopback "satellite" that accepts, never answers, and
  // resets the socket after Totem has given up: no unhandled error may escape.
  const escaped = []
  const onError = (e) => escaped.push(e)
  process.on('uncaughtException', onError)
  process.on('unhandledRejection', onError)
  const sockets = []
  const server = net.createServer((sock) => { sockets.push(sock); setTimeout(() => sock.resetAndDestroy(), 700) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    const ringer = createSatelliteRinger({ host: () => '127.0.0.1', key: () => '', port: (server.address() as import('node:net').AddressInfo).port, timeoutMs: 300, connect: libraryConnect })
    await assert.rejects(ringer.ring({ url: 'http://127.0.0.1:1/x.wav' }), /did not answer/)
    // Past the reset and past the library's own 5 s hello timeout.
    await new Promise((r) => setTimeout(r, 6_000))
    assert.deepEqual(escaped.map((e) => e?.message || String(e)), [])
  } finally {
    process.off('uncaughtException', onError)
    process.off('unhandledRejection', onError)
    for (const s of sockets) s.destroy()
    server.close()
  }
})

test('a backup ring no longer wanted once the satellite answers plays nothing', async () => {
  const sat = fakeSatellite({ volume: 0.35 })
  const ringer = createSatelliteRinger({ host: () => 'totem-voice.local', key: () => KEY, connect: sat.connect })
  assert.deepEqual(await ringer.ring({ url: 'http://10.0.0.2:8787/tone.wav', wanted: () => false }), { ok: false, unwanted: true })
  assert.deepEqual([sat.commands, sat.closed, ringer.ringing()], [[], 1, false])
})
