// Run with: node --test dev/shipped-between.test.ts
//
// Merged PRs between two days, for Analytics: each fortnight asked for once, and days GitHub
// refused said so.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fakeGh } from './fixtures.ts'
import { createDevGithub } from './github.ts'
import { createDevService } from './service.ts'

const NOW = Date.parse('2026-06-10T19:00:00Z')

function fixture() {
  const clock = { t: NOW }
  const state = { refuse: '', first: '2026-04-20T10:00:00Z' as string | null }
  const asked: string[] = []
  const { run } = fakeGh((key: string) => {
    const query = decodeURIComponent(/q=([^&]+)/.exec(key)![1])
    if (key.includes('sort=created')) {
      asked.push('first')
      // The oldest opened is listed first, however late it was merged.
      return { items: state.first ? [{ created_at: state.first, pull_request: { merged_at: '2026-06-01T10:00:00Z' } }] : [] }
    }
    const days = query.split('merged:')[1]
    asked.push(days)
    if (state.refuse && days.startsWith(state.refuse)) return new Error('gh: API rate limit exceeded (HTTP 403)')
    const from = days.slice(0, 10)
    return { items: [{ number: 1, title: from, html_url: `https://github.com/o/r/pull/${from}`, repository_url: 'https://api.github.com/repos/o/r', created_at: `${from}T08:00:00Z`, pull_request: { merged_at: `${from}T10:00:00Z` } }] }
  })
  return { service: createDevService({ configFile: '/nowhere/dev.json', github: createDevGithub({ run }), now: () => clock.t }), asked, clock, state }
}

test('a period and the one before it share their fortnights, each asked for once', async () => {
  const { service, asked, clock } = fixture()
  const out = await service.shippedBetween('2026-05-20', '2026-06-10')
  const spans = asked.filter((a) => a !== 'first').sort()
  for (const s of spans) assert.match(s, /^\d{4}-\d\d-\d\d\.\.\d{4}-\d\d-\d\d$/)
  // Fourteen days each, one after the other, over every day asked about and one either side.
  for (const [i, s] of spans.entries()) {
    const [a, b] = s.split('..').map(Date.parse)
    assert.equal((b - a) / 86_400_000, 13)
    if (i) assert.equal(a - Date.parse(spans[i - 1].slice(12)), 86_400_000)
  }
  assert.ok(spans[0].slice(0, 10) <= '2026-05-19' && spans.at(-1)!.slice(12) >= '2026-06-10')
  assert.deepEqual([out.first, out.failed, out.pulls.length], ['2026-04-20T10:00:00Z', [], spans.length])
  assert.equal(out.pulls[0].createdAt, `${spans[0].slice(0, 10)}T08:00:00Z`)

  const before = asked.length
  await service.shippedBetween('2026-05-20', '2026-06-10')
  assert.equal(asked.length, before, 'all remembered')
  clock.t += 11 * 60_000
  await service.shippedBetween('2026-05-20', '2026-06-10')
  assert.deepEqual(asked.slice(before), [spans.at(-1)], 'only the one still running is asked for again')
})

test('nothing is asked for from before the oldest pull request was opened, even one merged long after others', async () => {
  const { service, asked } = fixture()
  await service.shippedBetween('2025-06-10', '2026-06-10')
  const spans = asked.filter((a) => a !== 'first').sort()
  assert.ok(spans[0].slice(12) >= '2026-04-19' && spans[0].slice(0, 10) <= '2026-04-20', spans.join())
})

test('days GitHub refused are named, the rest is not asked for, and it is asked again next time', async () => {
  const { service, asked, state } = fixture()
  await service.shippedBetween('2026-06-09', '2026-06-10')
  const [newest] = asked.filter((a) => a !== 'first')
  state.refuse = new Date(Date.parse(newest.slice(0, 10)) - 28 * 86_400_000).toISOString().slice(0, 10)
  const out = await service.shippedBetween('2026-04-21', '2026-06-10')
  assert.ok(out.pulls.some((p: any) => p.title === newest.slice(0, 10)), 'what was answered is kept')
  assert.ok(out.failed.some((f) => f.from <= state.refuse && f.to > state.refuse))
  state.refuse = ''
  assert.deepEqual((await service.shippedBetween('2026-04-21', '2026-06-10')).failed, [])
})

test('an account with nothing merged has no first day', async () => {
  const { service, state } = fixture()
  state.first = null
  assert.equal((await service.shippedBetween('2030-01-01', '2030-01-02')).first, null)
})
