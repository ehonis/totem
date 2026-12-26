// A video: summary plus "worth watching from 4:12", played in an embedded player.
// "Open on YouTube" is a deliberate tap, never the default.
import { registerCardType } from './registry.ts'

/** A YouTube video id: 11 characters of [A-Za-z0-9_-], nothing else reaches an embed. */
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const validId = (v) => (typeof v === 'string' && VIDEO_ID.test(v) ? v : null)

// The id must end there: a longer run is no YouTube id, never its first 11 characters.
export const youtubeId = (url) => {
  const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/)
  return m ? m[1] : null
}

export default registerCardType({
  type: 'video',
  label: 'Video',
  itemKinds: ['video'],
  // A video with no id we can embed is no card (the player is the card).
  admit: (item) => Boolean(validId(item.data.videoId) || youtubeId(item.url)),
  data: (item, notes) => {
    const from = Number(notes?.worthFrom ?? item.data.worthFrom)
    return {
      provider: 'youtube',
      videoId: validId(item.data.videoId) || youtubeId(item.url),
      channel: item.author || null,
      durationSec: Number.isFinite(item.data.durationSec) ? item.data.durationSec : null,
      worthFrom: Number.isFinite(from) && from > 0 ? Math.round(from) : null,
    }
  },
})
