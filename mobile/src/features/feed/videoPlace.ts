// Where each video got to. A card two or more away from the screen is not drawn at all,
// so this lives outside it: swiping back plays on from here, and a video he watched to
// the end starts over. Pure, tested in videoPlace.test.ts.
import { videoEmbedUrl } from '../../lib/feed/model.ts'
import type { FeedCard } from '../../lib/feed/types.ts'

type Video = Pick<FeedCard, 'id' | 'data'>

const places = new Map<string, number>()
const halves = new Set<string>()

/** The player says where it is, in seconds. True the first time that is past half way. */
export function videoAt(card: Video, at: number, duration: number): boolean {
  const known = Number(card.data.durationSec) || 0
  // An advert before the video plays in the same player: its clock is not the video's.
  if (known > 0 && duration > 0 && Math.abs(duration - known) > 5) return false
  const length = duration > 0 ? duration : known
  if (!Number.isFinite(at) || at <= 0) return false
  if (length > 0 && at >= length - 1) places.delete(card.id)
  else places.set(card.id, at)
  if (halves.has(card.id) || !(length > 0) || at < length / 2) return false
  halves.add(card.id)
  return true
}

/** The player's address as he presses Play. Settled then: a new address would load the video again. */
export const videoStart = (card: Video): string | null =>
  videoEmbedUrl({ videoId: card.data.videoId, worthFrom: places.get(card.id) ?? card.data.worthFrom })

/** Runs in the player's own page: its video says where it is every second. Nothing else is read or sent. */
export const VIDEO_REPORT = `(function () {
  setInterval(function () {
    var v = document.querySelector('video')
    if (v && v.currentTime > 0) window.ReactNativeWebView.postMessage(JSON.stringify({ at: v.currentTime, duration: v.duration }))
  }, 1000)
})(); true;`

/** Either player's report as seconds: the app's own (above), or the embed's messages on the web preview. Null for anything else. */
export function readReport(raw: unknown): { at: number; duration: number } | null {
  let m: any
  try { m = typeof raw === 'string' ? JSON.parse(raw) : raw } catch { return null }
  const at = Number(m?.at ?? m?.info?.currentTime)
  const duration = Number(m?.duration ?? m?.info?.duration)
  return Number.isFinite(at) && at > 0 ? { at, duration: Number.isFinite(duration) && duration > 0 ? duration : 0 } : null
}
