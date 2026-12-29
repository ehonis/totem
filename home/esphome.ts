// home/esphome.ts — the backup ringer: rings the voice satellite (a Voice PE)
// directly over the ESPHome native API, with Home Assistant left out entirely.
//
// Used only when an armed alarm's time has passed with no `totem_alarm_ringing` from
// HA (home/alarms/engine.ts). The satellite's own media player is told to play a URL
// as an announcement at full volume; the URL is Totem's built-in alarm tone, served by
// this bridge on the address the satellite reaches it at (home/alarms/tone.ts), so the
// ring needs neither HA nor its media folder. It replays until stopped or `maxMs`.
//
// The protocol (Noise-encrypted frames, protobuf messages) comes from
// @2colors/esphome-native-api, loaded only when a ring or check needs it. Tests inject
// `connect` (a fake satellite); the library is never loaded under test.
//
// HOME_SATELLITE_KEY is the device's API encryption key: a secret, kept out of
// process.env like the HA token (home/settings.ts) and scrubbed from every error.
import { createSocket } from 'node:dgram'

export const ESPHOME_PORT = 6053

/** The real transport: the library's connection, narrowed to what the ringer uses. */
export async function libraryConnect({ host, port = ESPHOME_PORT, encryptionKey, timeoutMs = 10_000 }) {
  const lib = await import('@2colors/esphome-native-api')
  const { pb } = await import('@2colors/esphome-native-api/lib/utils/messages.js').then((m) => m.default || m)
  const Connection = lib.Connection || lib.default?.Connection
  // The library's types leave out what is used below (frameHelper, sendCommandMessage, objectId).
  const conn: any = new Connection({ host, port, encryptionKey: encryptionKey || '', reconnect: false, clientInfo: 'Totem alarm backup', pingInterval: 10_000 })
  // Always listened to, from before the first byte: an EventEmitter 'error' with no
  // listener throws, and a socket that resets after a timed-out handshake would take
  // the whole bridge down with it.
  let lastError = null
  conn.on('error', (e) => { lastError = e })
  // The library's disconnect() removes every listener, its own included, and its
  // handshake can still emit an error after that: keep a listener on both emitters.
  const quiet = () => {}
  const shut = () => {
    try { conn.disconnect() } catch {}
    try { conn.frameHelper?.destroy?.() } catch {}
    conn.on('error', quiet)
    conn.frameHelper?.on?.('error', quiet)
  }
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(`the satellite did not answer within ${Math.round(timeoutMs / 1000)} s`)) }, timeoutMs)
      const ok = () => { cleanup(); resolve() }
      const fail = (e) => { cleanup(); reject(e instanceof Error ? e : new Error(String(e))) }
      function cleanup() { clearTimeout(timer); conn.off('authorized', ok); conn.off('error', fail) }
      conn.on('authorized', ok)
      conn.on('error', fail)
      conn.connect()
    })
  } catch (e) {
    shut()
    throw e
  }
  return {
    async listMediaPlayers() {
      const list = await conn.listEntitiesService()
      return list.filter((e) => e.component === 'MediaPlayer').map((e) => ({ key: e.entity.key, name: e.entity.name, objectId: e.entity.objectId }))
    },
    readVolume(key: number) {
      return new Promise<number | undefined>((resolve) => {
        const event = 'message.MediaPlayerStateResponse'
        const timer = setTimeout(() => finish(), 300)
        function finish(volume?: number) {
          clearTimeout(timer)
          conn.off(event, onState)
          resolve(volume)
        }
        function onState(state) {
          if (state.key === key) finish(state.volume)
        }
        conn.on(event, onState)
        try { conn.subscribeStatesService() } catch { finish() }
      })
    },
    mediaCommand({ key, command, volume, mediaUrl, announcement }: { key: number; command?: number; volume?: number; mediaUrl?: string; announcement?: boolean }) {
      const m = new pb.MediaPlayerCommandRequest()
      m.setKey(key)
      if (command !== undefined) { m.setHasCommand(true); m.setCommand(command) }
      if (volume !== undefined) { m.setHasVolume(true); m.setVolume(volume) }
      if (mediaUrl !== undefined) { m.setHasMediaUrl(true); m.setMediaUrl(mediaUrl) }
      if (announcement !== undefined) { m.setHasAnnouncement(true); m.setAnnouncement(announcement) }
      conn.sendCommandMessage(m)
    },
    connected: () => Boolean(conn.connected && conn.authorized),
    lastError: () => lastError,
    close: shut,
  }
}

// MediaPlayerCommand values in ESPHome's api.proto.
export const MEDIA_COMMAND = Object.freeze({ play: 0, pause: 1, stop: 2 })

/**
 * The address this machine uses to reach `host`: a UDP socket "connected" to it,
 * which sends nothing, reports the local address the route picks.
 */
export function localAddressFor(host, port = ESPHOME_PORT) {
  return new Promise((resolve, reject) => {
    const sock = createSocket(host.includes(':') ? 'udp6' : 'udp4')
    sock.on('error', (e) => { sock.close(); reject(e) })
    sock.connect(port, host, () => {
      const { address } = sock.address()
      sock.close()
      resolve(address)
    })
  })
}

export function createSatelliteRinger({
  host = () => '',
  key = () => '',
  port = ESPHOME_PORT,
  connect = libraryConnect,
  log = () => {},
  timeoutMs = 10_000,
  repeatMs = 30_000,
  maxMs = 15 * 60_000,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}: {
  host?: () => string
  key?: () => string
  port?: number
  connect?: (opts: any) => Promise<any>
  log?: (msg: string) => void
  timeoutMs?: number
  repeatMs?: number
  maxMs?: number
  setTimer?: (fn: () => void, ms: number) => any
  clearTimer?: (timer: any) => void
} = {}) {
  let active = null

  const configured = () => Boolean(String(host() || '').trim())
  /** Errors from the device or the network, with the key taken out. */
  const scrub = (text) => {
    const k = String(key() || '')
    let out = String(text ?? '')
    if (k.length >= 8) out = out.split(k).join('[redacted]')
    return out.slice(0, 300)
  }

  async function open() {
    const h = String(host() || '').trim()
    if (!h) throw new Error('HOME_SATELLITE_HOST is not set')
    try {
      return await connect({ host: h, port, encryptionKey: String(key() || '').trim(), timeoutMs })
    } catch (e) {
      throw new Error(`could not reach the satellite: ${scrub(e?.message || e)}`)
    }
  }

  async function mediaPlayerOf(conn) {
    const players = await conn.listMediaPlayers()
    if (!players.length) throw new Error('the satellite has no media player')
    return players[0]
  }

  /**
   * Ring: full volume, the URL as an announcement, again every `repeatMs` until
   * stop() or `maxMs`. Resolves once the first play was sent: { ok, player }, or
   * { ok: false, unwanted } when `wanted` says no by the time the satellite is ready.
   */
  async function ring({ url, volume = 1, wanted = () => true }: { url: string; volume?: number; wanted?: () => boolean }) {
    if (active) return { ok: true, player: active.player, already: true }
    const conn = await open()
    let previousVolume
    let player
    try {
      player = await mediaPlayerOf(conn)
      try { previousVolume = await conn.readVolume(player.key) } catch {}
      if (!wanted()) { conn.close(); return { ok: false, unwanted: true } }
      const play = () => {
        conn.mediaCommand({ key: player.key, volume })
        conn.mediaCommand({ key: player.key, mediaUrl: url, announcement: true })
      }
      play()
      const state = { conn, key: player.key, previousVolume, player: player.name || player.objectId || 'media player', stopAt: Date.now() + maxMs, timer: null }
      const again = () => {
        if (active !== state) return
        if (Date.now() >= state.stopAt) { stop(); return }
        try { play() } catch (e) { log(`home alarm backup: replay failed: ${scrub(e?.message || e)}`) }
        state.timer = setTimer(again, repeatMs)
        state.timer?.unref?.()
      }
      state.timer = setTimer(again, repeatMs)
      state.timer?.unref?.()
      active = state
      return { ok: true, player: state.player }
    } catch (e) {
      restoreVolume(conn, player?.key, previousVolume)
      conn.close()
      throw new Error(scrub(e?.message || e))
    }
  }

  function restoreVolume(conn, key, volume) {
    if (Number.isFinite(volume) && volume >= 0 && volume <= 1) {
      try { conn.mediaCommand({ key, volume }) } catch {}
    }
  }

  /** An untagged stop on Voice PE stops the underlying media instead of the announcement. */
  function stop() {
    const state = active
    if (!state) return false
    active = null
    clearTimer(state.timer)
    restoreVolume(state.conn, state.key, state.previousVolume)
    try { state.conn.mediaCommand({ key: state.key, command: MEDIA_COMMAND.stop, announcement: true }) } catch {}
    state.conn.close()
    return true
  }

  /** Reachable and holding a media player: { ok, detail }. Opens and closes a connection. */
  async function check() {
    if (!configured()) return { ok: false, detail: 'HOME_SATELLITE_HOST is not set' }
    let conn
    try {
      conn = await open()
      const player = await mediaPlayerOf(conn)
      return { ok: true, detail: `${player.name || 'media player'} reachable directly` }
    } catch (e) {
      return { ok: false, detail: scrub(e?.message || e) }
    } finally {
      conn?.close()
    }
  }

  return { configured, ring, stop, check, ringing: () => Boolean(active), scrub }
}
