import { setTimeout as delay } from 'node:timers/promises'
import { BROWN_NOISE_OFF, SLEEP_SOUNDS, sleepSoundName, sleepSoundOf } from '../brown-noise.ts'

// The loop player installed by totem-home. The music setting can point
// at a different speaker, which cannot tell us whether these scripts worked.
export const LOOP_PLAYER = 'media_player.totem_voice'
export const isLoopScript = (id: string) => id === BROWN_NOISE_OFF || Object.values(SLEEP_SOUNDS).includes(id)

// Match the whole utterance. sleepSoundOf alone is deliberately much broader:
// any mention of brown noise must be kept out of a music search.
export function sleepCommand(heard: string) {
  if (heard.length > 150) return null
  const words = heard.normalize('NFKC').toLowerCase().replace(/[.,!?\s-]+/g, ' ').trim()
    .replace(/^(?:(?:can|could|would) you )?(?:please )?/, '').replace(/ please$/, '')
  const match = /^(?:(play(?:ed)? for|play|start|put on|turn on|switch on|stop|turn off|switch off|no more) )?(?:(?:some|the|my) )?(.+)$/.exec(words)
  if (!match) return null
  const [, verb, name] = match
  if (!verb && heard.endsWith('?')) return null
  if ((!verb || verb.endsWith(' for')) && /^(?:(?:loud|soft|deep|gentle|calming) )?noises?$/.test(name)) return null
  if (/\btrack\b/.test(name)) return null
  const sound = sleepSoundName(name)
  if (!sound) return null
  if (['stop', 'turn off', 'switch off', 'no more'].includes(verb)) return 'stop'
  return sound === 'brown' ? 'brown_noise' : sound
}

export function loopScript(what, query) {
  const sound = what === 'music' ? sleepSoundOf(query) : what === 'brown_noise' ? 'brown' : what
  return typeof sound === 'string' && Object.hasOwn(SLEEP_SOUNDS, sound) ? SLEEP_SOUNDS[sound] : null
}

export const isTransport = (service: string) =>
  ['media_play', 'media_stop', 'media_pause', 'media_play_pause', 'media_next_track', 'media_previous_track'].includes(service)

// A model can request the same script through both tools in one round. Give
// these calls one identity so it runs only once, even across model rounds.
export function playbackKey(call) {
  if (call.name !== 'play' && call.name !== 'home_control') return null
  let args
  try { args = JSON.parse(call.arguments) } catch { return call.name === 'play' ? 'play' : null }
  if (call.name === 'play') return loopScript(args?.what, args?.query) || 'play'
  if (args?.domain === 'media_player' && isTransport(args.service)) return 'media_player'
  if (args?.domain !== 'script') return null
  const ids = Array.isArray(args.entity_id) ? args.entity_id : [args.entity_id]
  return ids.find(isLoopScript) || null
}

// A broader guard for model replies. This can only withhold a confirmation,
// never start playback or interpret a question about a sound as a command.
export function asksForPlayback(heard: string) {
  const request = heard.toLowerCase().replace(/^(?:please[ ,]+)?(?:(?:can|could|would|will) you[ ,]+|i want you to |i'd like you to )?(?:please[ ,]+)?/, '')
  if (/^play (?:a |the )?(?:game|chess|trivia)\b/.test(request)) return false
  if (/^(?:put on|stop|start|turn (?:on|off)) (?:a |an |the |my )?(?:alarm|calendar|schedule|reminder|timer|list|task)\b/.test(request)) return false
  return /^(?:play\b|played for\b|(?:put on|start|resume|pause|stop|turn (?:on|off))\b.*\b(?:music|noise|sounds?|song|track|mix|album|playlist|playback|spotify|waves)\b)/.test(request)
}

const normalized = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const artistName = (text) => normalized(text).replace(/^the /, '')

function musicMatches(attrs, expected) {
  const name = normalized(expected.name)
  const credits = String(attrs.media_artist || '')
  const artists = [credits, ...credits.split(/,\s+|\s+(?:&|feat\.?|featuring|ft\.?)\s+/i)]
  if (expected.kind === 'artist') {
    return !!name && artists.some((artist) => artistName(artist) === artistName(name))
  }
  const rawTitle = String((expected.kind === 'track' ? attrs.media_title : attrs.media_album_name) || '')
  const title = normalized(rawTitle)
  if (!title) return false
  const edition = /\s+(?:[-–—]\s*|[([])(?:\d{4}\s+)?(?:remaster(?:ed)?|live|radio edit|mix|single version|(?:super )?deluxe|feat|featuring|ft)\b.*$/i
  const original = normalized(rawTitle.replace(edition, ''))
  return [title, original].some((work) => {
    if (work === name) return true
    return artists.some((credit) => {
      const artist = normalized(credit)
      return artist && [work + ' by ' + artist, artist + ' ' + work, work + ' ' + artist].includes(name)
    })
  })
}

/** Is the player doing what we asked? A previous track can keep playing while
 * Music Assistant resolves a search. A playlist need not share its track's
 * name, so for that request require a new track or a transition to playing. */
function matches(player, expected, before) {
  const { state, attrs } = player
  if (expected === BROWN_NOISE_OFF || expected === 'media_stop') return ['idle', 'off', 'standby'].includes(state)
  if (expected === 'media_pause') return state === 'paused'
  if (expected === 'media_next_track' || expected === 'media_previous_track') {
    if (state !== 'playing' && !(state === 'paused' && before.state === 'paused')) return false
    const changed = attrs.media_title && (attrs.media_title !== before.attrs.media_title || attrs.media_artist !== before.attrs.media_artist)
    const restarted = before.attrs.media_position > 3 && attrs.media_position != null && attrs.media_position < 3
    return changed || restarted
  }
  if (state !== 'playing' || attrs.is_volume_muted || attrs.volume_level === 0) return false
  if (isLoopScript(expected)) return player.loop === expected
  if (expected === 'media_play') return true
  if (['artist', 'track', 'album'].includes(expected.kind)) return musicMatches(attrs, expected)
  return !!attrs.media_title && (before.state !== 'playing' || attrs.media_title !== before.attrs.media_title || attrs.media_artist !== before.attrs.media_artist)
}

// Poll fresh HA reads, never repeat a write. The lane's signal can end the
// check sooner, including while HA is still accepting the command.
export async function confirmed(home, id, expected, signal, before = null) {
  const until = Date.now() + 4000
  if (expected === 'media_play_pause') expected = before.state === 'playing' ? 'media_pause' : 'media_play'
  while (!signal?.aborted && Date.now() < until) {
    const player = await home.readPlayer(id).catch(() => null)
    if (player && matches(player, expected, before)) return true
    await delay(180, undefined, { signal })
  }
  return false
}
