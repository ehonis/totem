// The optional "Today's Feed is ready" push (Settings → Feed › Sources). The Curator
// builds the edition at about 4am, inside quiet hours, so the push is dated to the
// end of them as its category says (`quietHours: 'defer'`): the queue's drain sends
// what is due and does not judge quiet hours itself.
import { CATEGORIES } from './categories.ts'
import { applyQuietHours, normalizePlanSettings } from './schedule.ts'

export function feedEditionPush({ day, cards, now = Date.now(), tz, quietHours = normalizePlanSettings({}).quietHours }: { day: string; cards: number; now?: number; tz: string; quietHours?: unknown }) {
  const { deliverAt } = applyQuietHours(now, CATEGORIES['feed.edition'].quietHours, quietHours, tz)
  return {
    category: 'feed.edition',
    title: 'Today\'s Feed is ready',
    body: `${cards} cards, then it ends.`,
    url: '/feed',
    dedupeKey: `feed:edition:${day}`,
    source: { kind: 'feed', id: 'edition' },
    deliverAt,
  }
}
