// Brown noise is the local loop totem-home generates and plays through its two scripts
// (stack/homeassistant/packages/totem_brown_noise.yaml there), never a music service:
// a Music Assistant search for it streamed a Spotify track through the owner's account.
import { DEFAULT_BROWN_MEDIA } from './alarms/compile.ts'
import { BROWN_NOISE_NAME } from './alarms/spec.ts'

export const BROWN_NOISE_ON = 'script.totem_brown_noise_on'
export const BROWN_NOISE_OFF = 'script.totem_brown_noise_off'

const LOCAL_MEDIA = /^media-source:\/\/media_source\/local\//

/** Whether `text` asks for brown noise by name. */
export const isNoiseRequest = (text) => typeof text === 'string' && BROWN_NOISE_NAME.test(text.slice(0, 500))

const strings = (...vs) => vs.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((s) => typeof s === 'string')

/** What a play call searches for: each name it gives, and Music Assistant's artist and album with the name. */
function searched(domain, data) {
  if (domain === 'media_player') return strings(data.media_content_id, data.media?.media_content_id)
  if (domain !== 'music_assistant') return []
  const ids = strings(data.media_id)
  const by = strings(data.artist, data.album)
  return [...ids, ...by, ...ids.flatMap((id) => by.map((b) => `${b} ${id}`))]
}

/**
 * Why a play call is refused, or null: a search by name for brown noise, which a music
 * service would answer with a streamed track. A file in HA's media folder passes, so the
 * loop itself is never refused. A name an automation's template fills in at run time is
 * not seen here.
 */
export function noiseSearchRefusal(domain, service, data) {
  if (service !== 'play_media' || !data || typeof data !== 'object') return null
  const named = searched(domain, data).filter((s) => !LOCAL_MEDIA.test(s) && isNoiseRequest(s))
  if (!named.length) return null
  return `Brown noise plays from the local loop, never a music service: turn on ${BROWN_NOISE_ON} (agents: totem_home_brown_noise), or play ${DEFAULT_BROWN_MEDIA} on a speaker. "${named[0].slice(0, 60)}" would stream a track through the owner's Spotify.`
}

/**
 * Start or stop brown noise through totem-home's scripts, through the home service so the
 * allowlist and the audit apply. HA starts a script without waiting for it, so `started`
 * says the script was started, not that the speaker is playing.
 */
export async function brownNoise(home, { on }, ctx) {
  const script = on ? BROWN_NOISE_ON : BROWN_NOISE_OFF
  if (!await home.getState(script)) return { ok: false, error: `Brown noise is not set up in Home Assistant: ${script} is missing (totem-home installs it).` }
  await home.callService({ domain: 'script', service: 'turn_on', target: { entity_id: [script] } }, ctx)
  return { ok: true, started: script }
}
