// Brown noise is the local loop totem-home generates and plays through its two scripts
// (stack/homeassistant/packages/totem_brown_noise.yaml there), never a music service:
// a Music Assistant search for it streamed a Spotify track through the owner's account.
import { DEFAULT_BROWN_MEDIA } from './alarms/compile.ts'
import { BROWN_NOISE_NAME } from './alarms/spec.ts'

export const BROWN_NOISE_ON = 'script.totem_brown_noise_on'
export const BROWN_NOISE_OFF = 'script.totem_brown_noise_off'
// Rain and the ocean are loops of their own, generated and played the same way
// (stack/scripts/sleep-sounds.sh in totem-home); the off script stops any of them.
export const SLEEP_SOUNDS = { brown: BROWN_NOISE_ON, rain: 'script.totem_rain_on', ocean: 'script.totem_ocean_on' }
const SOUND_NAMES = { brown: 'Brown noise', rain: 'Rain', ocean: 'Ocean sounds' }

// Music Assistant can report the FLAC tags or the builtin provider's media id.
// Reduce those to the matching script here so a signed URL never leaves Home.
const LOOPS = [
  { script: SLEEP_SOUNDS.brown, title: 'Brown noise (loop)', id: 'builtin://track//media/brown-noise/brown-noise-loop.flac' },
  { script: SLEEP_SOUNDS.rain, title: 'Rain (loop)', id: 'builtin://track//media/sleep-sounds/rain-loop.flac' },
  { script: SLEEP_SOUNDS.ocean, title: 'Ocean waves (loop)', id: 'builtin://track//media/sleep-sounds/ocean-loop.flac' },
]

export function playingLoop(attrs) {
  return LOOPS.find(({ title, id }) => attrs.media_content_id === id ||
    (attrs.media_title === title && attrs.media_artist === 'Totem Home'))?.script
}

const LOCAL_MEDIA = /^media-source:\/\/media_source\/local\//

// A request that is only for a sleep noise ("background noise", "white noise for sleep",
// "the noise machine") also means the loop: there is one noise here, and a music service
// would answer any of them with a streamed track. Unlike brown noise, which is caught
// anywhere in a name, these count only as the whole request, so a song with "noise" in its
// title ("Make Some Noise") is still a song, and so is one asked for with its artist.
const LEAD = /^(?:(?:please|can you|could you|play|put on|start|turn on|switch on|i want|id like|give me|some|the|a|my|me|that|on)\s+)*/
const TAIL = /(?:\s+(?:please|on|for (?:sleep|sleeping|bed|bedtime|the night|babies|a baby|the baby)|to sleep(?: to)?|while i sleep|sleep|again|all night|playlist|mix|(?:for )?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve) hours?))*$/
// Up to two describing words before "noise": "loud white noise", "airplane cabin noise".
const NOISE = new RegExp('^(?:(?:brown(?:ian)?|background|ambient|sleep(?:ing)?|bedtime|night(?:time)?|white|pink|red|gr[ae]y|static|fan|soothing|relaxing|calming|'
  + 'loud|deep|dark|soft|gentle|baby|(?:air|aero)?plane|cabin|jet|flight|airline)\\s+){0,2}noises?(?:\\s+(?:machine|sounds?|track|loop))?$'
  + '|^sleep(?:ing)? sounds?$|^(?:air|aero)?plane (?:cabin )?sounds?$|^(?:airplane |plane )?cabin (?:sounds?|ambien(?:ce|t))$')

// Rain and the ocean, by the same whole-request rule. A bare "rain", "ocean" or "waves" is
// left to music (a song called "Rain"); it takes "sounds", "noise", "rainfall", "ocean waves"
// or "the sound of the rain". Home Assistant's own sentences take "play some rain" first.
const RAIN = /^(?:(?:soft|gentle|light|heavy|steady|calming|relaxing)\s+)?(?:(?:rain|rainfall|rainstorm|raindrops?|rain on (?:a |the )?(?:roof|window|tent))(?:\s+(?:sounds?|noise|ambien(?:ce|t)))?|rain (?:sounds?|noise)|sounds? of (?:the )?rain)$/
const RAIN_WORD = /^(?:(?:soft|gentle|light|heavy|steady|calming|relaxing)\s+)?rain$/
const OCEAN = /^(?:(?:calm|gentle|calming|relaxing|soothing)\s+)?(?:(?:ocean|sea|beach|wave|waves|ocean waves?|sea waves?|crashing waves|waves crashing)\s+(?:sounds?|noise|ambien(?:ce|t))|ocean waves?|sea waves?|crashing waves|waves crashing|sounds? of (?:the )?(?:ocean|sea|waves))$/

/** A request reduced to its words: lower case, no punctuation, fillers off both ends. */
function core(text) {
  const words = text.toLowerCase().normalize('NFKC').replace(/^spotify:search:/, '').replace(/['\u2019]/g, '')
    .replace(/[\p{Pd}_+.]|%20/gu, ' ').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return words.replace(LEAD, '').replace(TAIL, '').trim()
}

/** Which loop a whole, lower-case sound name requests. */
export function sleepSoundName(c: string) {
  if (NOISE.test(c)) return 'brown'
  if (RAIN.test(c) && !RAIN_WORD.test(c)) return 'rain'
  if (OCEAN.test(c)) return 'ocean'
  return null
}

const onlySound = (text) => sleepSoundName(core(text))

/** Which sleep sound `text` asks for: brown noise by name anywhere, or a request that is only a sleep sound. */
export function sleepSoundOf(text) {
  if (typeof text !== 'string') return null
  if (BROWN_NOISE_NAME.test(text.slice(0, 500))) return 'brown'
  return onlySound(text.slice(0, 200))
}

/** Whether `text` asks for brown noise by name, or is only a request for a sleep sound. */
export const isNoiseRequest = (text) => sleepSoundOf(text) !== null

const strings = (...vs) => vs.flatMap((v) => (Array.isArray(v) ? v : [v])).filter((s) => typeof s === 'string')

/**
 * What a play call searches for: each name it gives, and Music Assistant's artist and album
 * with the name. `whole` is true when the name stands alone, with no artist or album beside it.
 */
function searched(domain, data) {
  if (domain === 'media_player') return strings(data.media_content_id, data.media?.media_content_id).map((s) => ({ s, whole: true }))
  if (domain !== 'music_assistant') return []
  const ids = strings(data.media_id)
  const by = strings(data.artist, data.album)
  const whole = !by.length
  return [...ids, ...by, ...ids.flatMap((id) => by.map((b) => `${b} ${id}`))].map((s) => ({ s, whole }))
}

/**
 * Why a play call is refused, or null: a search by name for brown noise, which a music
 * service would answer with a streamed track. A file in HA's media folder passes, so the
 * loop itself is never refused. A name an automation's template fills in at run time is
 * not seen here.
 */
export function noiseSearchRefusal(domain, service, data) {
  if (service !== 'play_media' || !data || typeof data !== 'object') return null
  const named = searched(domain, data)
    .filter(({ s }) => !LOCAL_MEDIA.test(s))
    .map(({ s, whole }) => ({ s, sound: BROWN_NOISE_NAME.test(s.slice(0, 500)) ? 'brown' : whole ? onlySound(s.slice(0, 200)) : null }))
    .filter(({ sound }) => sound)
  if (!named.length) return null
  const { s, sound } = named[0]
  const file = sound === 'brown' ? ` or play ${DEFAULT_BROWN_MEDIA} on a speaker` : ''
  return `Brown noise, rain, ocean sounds and every other sleep noise play from local loops, never a music service: turn on ${SLEEP_SOUNDS[sound]} (agents: the brown noise tool with sound ${sound})${file}. "${s.slice(0, 60)}" would stream a track through the owner's Spotify.`
}

/**
 * Start a sleep sound (brown noise unless `sound` says rain or ocean) or stop the speaker,
 * through totem-home's scripts and the home service so the allowlist and the audit apply.
 * HA starts a script without waiting for it, so `started` says the script was started, not
 * that the speaker is playing.
 */
export async function brownNoise(home, { on, sound = 'brown' }, ctx) {
  const script = !on ? BROWN_NOISE_OFF : Object.hasOwn(SLEEP_SOUNDS, sound) ? SLEEP_SOUNDS[sound] : null
  if (!script) return { ok: false, error: 'sound is brown, rain or ocean' }
  if (!await home.getState(script)) return { ok: false, error: `${on ? SOUND_NAMES[sound] : 'Brown noise'} is not set up in Home Assistant: ${script} is missing (totem-home installs it).` }
  await home.callService({ domain: 'script', service: 'turn_on', target: { entity_id: [script] } }, ctx)
  return { ok: true, started: script }
}
