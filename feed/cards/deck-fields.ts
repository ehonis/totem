// The fields the deck's card types share (docs/feed.md → The deck). A game's answer is
// in its item under `secret`, and nothing here copies it: a card carries it only once
// he has answered (feed/deck/service.ts adds the result as the card is read).
import { clip, safeUrl } from './registry.ts'
import type { FeedItem } from './registry.ts'

const source = (s: any, hidden: boolean) => ({
  label: clip(s?.label || 'Source', 60),
  url: hidden ? null : safeUrl(s?.url),
  license: s?.license ? clip(s.license, 40) : null,
  ...(s?.adapted ? { adapted: true } : {}),
})
const picture = (p: any, hidden: boolean) => (p && p.width > 0 && p.height > 0
  ? { width: p.width, height: p.height, alt: clip(p.alt, 160), creditUrl: hidden ? null : safeUrl(p.creditUrl) }
  : null)

export const factData = (item: FeedItem) => {
  const c = item.data.card
  return { text: clip(c.text, 700), site: clip(c.site, 60), story: c.story ? clip(c.story, 700) : null, source: source(c.source, false), picture: picture(c.picture, false) }
}

export const gameData = (item: FeedItem) => {
  const c = item.data.card
  return {
    text: clip(c.text, 700), site: clip(c.site, 60), question: clip(c.question, 240), prompt: c.prompt ? clip(c.prompt, 400) : null,
    ...(c.learnedOn ? { learnedOn: c.learnedOn } : {}),
    source: source(c.source, true), picture: picture(c.picture, true), result: null,
  }
}

/** A question whose answer the bridge holds. */
export const isGameItem = (item: FeedItem) => Boolean(item.data.card?.question) && Boolean(item.data.secret?.why)
  && (Number.isInteger(item.data.secret.choice) || Number.isFinite(item.data.secret.value))

export const optionList = (item: FeedItem): string[] | null => {
  const o = item.data.card?.options
  return Array.isArray(o) && o.length >= 3 && o.length <= 4 ? o.map((x) => clip(x, 160)) : null
}
