// The page's dates as its route's params, and the swipe that steps them. The words of the params
// are the web address's (lib/analytics/range.ts), so a link to the dashboard carries them. Pure.
import { canGoForward, readView, step, viewQuery, type View } from '../../lib/analytics/range'
import { DATE_PARAMS } from '../../shell/routes.ts'

const one = (value: unknown) => typeof value === 'string' ? value : ''

/** A route's params as a view; anything that is not one is the last 30 days. */
export function paramsView(params: Record<string, unknown>): View {
  const query = new URLSearchParams()
  for (const name of DATE_PARAMS) if (one(params[name])) query.set(name, one(params[name]))
  return readView(`?${query}`)
}

/** Every date param, so that setting them also takes away the ones a view does not use. */
export function viewParams(view: View): Record<typeof DATE_PARAMS[number], string | undefined> {
  const query = new URLSearchParams(viewQuery(view))
  return Object.fromEntries(DATE_PARAMS.map((name) => [name, query.get(name) ?? undefined])) as Record<typeof DATE_PARAMS[number], string | undefined>
}

/** How far the page is pulled sideways before letting go steps the dates. */
export const PULL = 48

/** The view a swipe leads to: pulled right for the days before, left for the ones after; null when it leads nowhere. */
export function swiped(view: View, offset: number, today: string): View | null {
  if (offset <= -PULL) return step(view, -1, today)
  if (offset >= PULL && canGoForward(view, today)) return step(view, 1, today)
  return null
}
