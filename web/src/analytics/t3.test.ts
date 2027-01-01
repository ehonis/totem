import { expect, it } from 'vitest'
import { comparison, lineOf, refusal, unanswered, uncompared } from './report'
import { TODAY, answer } from './testing'
import { usageView } from './t3'

const report = () => answer('/api/analytics/t3-code?from=2026-06-09&to=2026-06-10&compare=previous')

it('keeps the completed-day change when only today has a gap in cache prices', () => {
  const r = report()
  Object.assign(lineOf(r, 'savings'), { compared: 3, previousTotal: 2 })
  const view = usageView(r, TODAY)
  expect(view.savings.line.previousTotal).toBe(2)
  expect(view.savings.value).toContain('partial')
  expect(view.savings.note).toBeUndefined()
  r.breakdowns.pricedCache = 0
  expect(usageView(r, TODAY).savings.value).toBe('Unknown')
})

it('scales breakdowns to the largest row and keeps unpriced tokens visible', () => {
  const r = report()
  expect(usageView(r, TODAY).breakdown('models')[0].bar).toBe(1)
  lineOf(r, 'cost').total = 0
  lineOf(r, 'priced').values = [0, 0]
  lineOf(r, 'tokens').values = [200, 100]
  r.breakdowns.limitedBefore = TODAY
  const view = usageView(r, TODAY)
  expect(view.warning).toContain('Some computers')
  expect(view.breakdown('days').map(d => [d.value, d.bar])).toEqual([['Unpriced', .5], ['Unpriced', 1]])
})

it('a comparison error prompts a retry without claiming the selected period failed', () => {
  const r = report()
  r.previous = null
  r.coverage.note = 'T3 Code did not answer for the comparison period.'
  r.breakdowns.comparisonFailed = true
  expect(refusal(r)).toBeTruthy()
  expect(unanswered(r)).toBe(r.coverage.note)
  expect(comparison(r, TODAY)).toBe('')
  expect(unanswered(uncompared(r))).toBe('')
})
