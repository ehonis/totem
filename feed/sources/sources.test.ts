// Run with: node --test feed/sources/*.test.ts
//
// The Feed's own sources (#471): each behind its own switch and off on a fresh
// install; the newsletter digest reads and archives and can never send; the same
// story from two sources is one card; the slow sources are read on the job tick,
// never while an edition opens; the once-a-day cards (trending, the digest) come
// once a Feed day; and the news decision is recorded once.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile as readText, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { openFeedDatabase } from '../db.ts'
import { createFeedService } from '../service.ts'
import { FEED_SOURCES } from '../sources.ts'
import type { FeedSource } from '../sources.ts'
import { TZ, at, fakeCurator, fakeFetch } from '../testing.ts'
import { DEFAULT_SOURCES_CONFIG, SOURCE_IDS, createSourcesConfig, mergeConfig } from './config.ts'
import { findRepeat, sameTake, withAlsoOn } from './dedupe.ts'
import { feedSources } from './index.ts'
import { isNewsletter, looksTransactional, MAX_ARCHIVE_TRIES, newsletterSource, senderName } from './newsletters.ts'
import { rssSource } from './rss.ts'
import { trendingSource } from './trending.ts'
import { xSource } from './x.ts'
import { createXReader } from '../../x/reader.ts'
import { captionUrl, createYoutube, isoSeconds, jsonArrayAt, transcriptText, youtubeApiError, youtubeText } from './youtube.ts'
import { digestSummary } from '../cards/digest.ts'
import { createFeedSourcesHttpHandler } from './http.ts'
import { guardedText } from './net.ts'
import { createDrive } from '../../drive/index.ts'
import { createGmail } from '../../gmail/index.ts'
import { googleGrantShared } from '../../google/accounts.ts'

const DAY = '2026-12-11'

function service({ sources, onSourceRun = undefined, cur = fakeCurator(), taste = undefined }: { sources: () => FeedSource[]; onSourceRun?: (run: any) => void; cur?: ReturnType<typeof fakeCurator>; taste?: any }) {
  let now = at(DAY)
  const clock = () => now
  const db = openFeedDatabase({ file: ':memory:' })
  const log = []
  const ready = []
  const svc = createFeedService({
    db, tz: TZ, now: clock, fetchImpl: fakeFetch(clock) as any, curator: cur.curator,
    actionLog: { record: (e) => log.push(e) },
    readerFetch: async (url) => ({ title: 'T', site: 'example.com', url, blocks: [], minutes: 1 }),
    sources,
    onEditionReady: (e) => ready.push(e),
    ...(onSourceRun ? { onSourceRun } : {}),
    ...(taste ? { taste } : {}),
  })
  return { db, svc, log, ready, clock, advance: (ms: number) => { now += ms } }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

/** A full Gmail stand-in: the Feed must only ever call search and archive on what it is handed. */
function fakeGmail(messages) {
  const calls = { search: [], modify: [], send: 0 }
  const full = {
    accountLabels: () => ['me'],
    search: async (args) => { calls.search.push(args); return { messages } },
    modify: async (args) => { calls.modify.push(args); return { ok: true } },
    send: async () => { calls.send += 1; throw new Error('the Feed must never send') },
    createDraft: async () => { calls.send += 1; throw new Error('nor draft') },
  }
  // The narrow handle bridge.ts builds: search and archive, nothing else.
  const handle = { accounts: () => full.accountLabels(), search: ({ query, max }) => full.search({ query, max }), archive: (ids) => full.modify({ ids, remove: ['INBOX'] }) }
  return { full, handle, calls }
}

const newsletter = (id, from, subject, extra = {}) => ({ id: `me:${id}`, threadId: `me:${id}t0000`, account: 'me', from, subject, date: new Date(at(DAY) - 3_600_000).toUTCString(), snippet: `About ${subject}`, inInbox: true, hasListHeader: true, labels: ['INBOX', 'CATEGORY_PROMOTIONS'], ...extra })

// ---- switches -----------------------------------------------------------------

test('every new source is off on a fresh install, and an off source is not read', () => {
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  const c = config.get()
  for (const id of SOURCE_IDS) assert.equal(c[id].on, false, id)
  assert.equal(c.editionPush, false)
  assert.deepEqual(c, DEFAULT_SOURCES_CONFIG)
  const reads = []
  const deps = {
    config,
    youtube: { source: () => { reads.push('youtube'); return { id: 'youtube' } as any } },
    gmail: fakeGmail([]).handle,
    xReader: { profile: async () => { reads.push('x'); return { posts: [] } } },
    getText: async () => { reads.push('rss'); return '' },
  }
  assert.deepEqual(feedSources(deps).map((s) => s.id), FEED_SOURCES.map((s) => s.id))
  assert.deepEqual(reads, [])
  // Each switch adds exactly its own source.
  config.update({ youtube: { on: true }, rss: { on: true, feeds: ['https://blog.example.com/feed.xml'] }, trending: { on: true }, newsletters: { on: true }, x: { on: true, profiles: ['@theo'] } })
  assert.deepEqual(feedSources(deps).map((s) => s.id).slice(FEED_SOURCES.length), ['youtube', 'rss', 'trending', 'newsletters', 'x'])
})

test('source settings are checked whole before anything is saved', () => {
  const c = DEFAULT_SOURCES_CONFIG
  assert.throws(() => mergeConfig(c, { newsletters: { query: 'from:boss' } }), /in:inbox/)
  // A feed on this machine or the home network is refused when saved (#476 N5).
  for (const bad of ['http://127.0.0.1/feed', 'https://[::1]/feed', 'http://192.168.1.10/rss', 'http://router.local/rss', 'https://localhost./feed', 'http://169.254.169.254/latest']) {
    assert.throws(() => mergeConfig(c, { rss: { feeds: [bad] } }), /public internet/, bad)
  }
  assert.equal(mergeConfig(c, { rss: { feeds: ['https://93.184.215.14/feed.xml'] } }).rss.feeds.length, 1)
  assert.throws(() => mergeConfig(c, { rss: { feeds: ['javascript:alert(1)'] } }))
  assert.throws(() => mergeConfig(c, { rss: { feeds: ['https://me:pw@blog.example.com/feed'] } }), /sign-in/)
  assert.throws(() => mergeConfig(c, { x: { profiles: ['home'] } }))
  assert.throws(() => mergeConfig(c, { x: { profiles: Array.from({ length: 9 }, (_, i) => `user${i}`) } }))
  assert.throws(() => mergeConfig(c, { trending: { minStars: 1 } }))
  assert.throws(() => mergeConfig(c, { mystery: { on: true } }), /mystery/)
  assert.deepEqual(mergeConfig(c, { x: { profiles: ['@Theo', 'https://x.com/simonw'] } }).x.profiles, ['Theo', 'simonw'])
})

// ---- the news decision --------------------------------------------------------

test('whether news pushes become cards is decided once, at the first boot', () => {
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  // A fresh install (the Feed off at first boot): on, so turning the Feed on moves them.
  const first = config.ensureNewsDecision({ feedOn: false })
  assert.equal(first.on, true)
  assert.equal(first.by, 'install')
  assert.equal(config.newsToFeed(false), false, 'with the Feed off, every push goes out as before')
  assert.equal(config.newsToFeed(true), true)
  // Never decided again, whatever the Feed's state at a later boot.
  assert.deepEqual(config.ensureNewsDecision({ feedOn: true }), first)
  // An install that already had the Feed on keeps its pushes.
  const other = createSourcesConfig({ db: openFeedDatabase({ file: ':memory:' }) })
  assert.equal(other.ensureNewsDecision({ feedOn: true }).on, false)
  assert.equal(other.newsToFeed(true), false)
  // The owner's own choice is kept, and audited once.
  const log = []
  const owned = createSourcesConfig({ db: openFeedDatabase({ file: ':memory:' }), actionLog: { record: (e) => log.push(e) } })
  owned.ensureNewsDecision({ feedOn: false })
  owned.update({ newsToFeed: false })
  assert.equal(owned.newsToFeed(true), false)
  assert.equal(owned.newsDecision().by, 'owner')
  assert.equal(log.length, 1)
  assert.match(log[0].summary, /stay pushes/)
})

// ---- newsletters ----------------------------------------------------------------

test('the newsletter digest is one card, archives what it showed, and never sends', async () => {
  const gmail = fakeGmail([newsletter('a1', 'The Pragmatic Engineer <pe@substack.com>', 'Issue 1'), newsletter('a2', '"Stratechery" <ben@stratechery.com>', 'Update'), newsletter('a3', 'TLDR <dan@tldr.tech>', 'TLDR AI')])
  const h = service({ sources: () => [newsletterSource({ gmail: gmail.handle, query: DEFAULT_SOURCES_CONFIG.newsletters.query })] })
  h.svc.updateSettings({ enabled: true })
  const state = await h.svc.openEdition()
  const digests = state.editions[0].cards.filter((c) => c.type === 'digest')
  assert.equal(digests.length, 1)
  assert.equal(digests[0].data.lines.length, 3)
  assert.equal(digests[0].summary, '3 newsletters: Issue 1 (The Pragmatic Engineer); Update (Stratechery); and 1 more.')
  // The card itself says it takes the mail out of the inbox (#476 r4 U1).
  assert.equal(digests[0].data.archives, true)
  assert.equal(digests[0].reason, null, 'from the card data, not a made-up reason')
  assert.equal(gmail.calls.search[0].query, DEFAULT_SOURCES_CONFIG.newsletters.query)
  // Written into an edition is not shown: nothing leaves the inbox before he sees the card.
  await flush()
  assert.deepEqual(gmail.calls.modify, [])
  // Folded, the card shows two of its three lines: seen is not enough (#476 r3 F13).
  h.svc.signal(digests[0].id, 'seen')
  await flush()
  assert.deepEqual(gmail.calls.modify, [])
  h.svc.signal(digests[0].id, 'opened')
  await flush()
  assert.deepEqual(gmail.calls.modify, [{ ids: ['me:a1', 'me:a2', 'me:a3'], remove: ['INBOX'] }])
  // Opened again: archived once.
  h.svc.signal(digests[0].id, 'opened')
  await flush()
  assert.equal(gmail.calls.modify.length, 1)
  assert.equal(gmail.calls.send, 0)
  assert.ok(h.log.some((e) => e.action === 'feed.source.after' && /archived 3 newsletters/.test(e.summary)))
  // Once a Feed day: a refresh brings no second digest even with new mail.
  gmail.full.search = async () => ({ messages: [newsletter('b1', 'Another <x@y.com>', 'Later')] })
  h.advance(31 * 60_000)
  const after = await h.svc.refresh().catch((e) => { assert.match(String(e.message), /Nothing new/); return h.svc.state() })
  assert.equal(after.editions.flatMap((e) => e.cards).filter((c) => c.type === 'digest').length, 1)
})

test('a digest of two lines shows them all, so seen archives it (#476 r3 F13)', async () => {
  const gmail = fakeGmail([newsletter('t1', 'The Pragmatic Engineer <pe@substack.com>', 'Issue 1'), newsletter('t2', 'TLDR <dan@tldr.tech>', 'TLDR AI')])
  const h = service({ sources: () => [newsletterSource({ gmail: gmail.handle, query: 'in:inbox' })] })
  h.svc.updateSettings({ enabled: true })
  const state = await h.svc.openEdition()
  const digest = state.editions[0].cards.find((c) => c.type === 'digest')
  assert.equal(digest.data.lines.length, 2)
  h.svc.signal(digest.id, 'seen')
  await flush()
  assert.deepEqual(gmail.calls.modify, [{ ids: ['me:t1', 'me:t2'], remove: ['INBOX'] }])
  h.svc.signal(digest.id, 'opened')
  await flush()
  assert.equal(gmail.calls.modify.length, 1)
})

test('with archiving off the digest leaves the inbox alone', async () => {
  const gmail = fakeGmail([newsletter('c1', 'A <a@a.com>', 'One')])
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  config.update({ newsletters: { on: true, archive: false } })
  const [source] = feedSources({ config, gmail: gmail.handle, getText: async () => '' }).filter((s) => s.id === 'newsletters')
  assert.equal(source.afterShown, undefined)
  const h = service({ sources: () => [source] })
  h.svc.updateSettings({ enabled: true })
  const state = await h.svc.openEdition()
  const digest = state.editions[0].cards.find((c) => c.type === 'digest')
  assert.equal(digest.data.archives, false, 'and says nothing about leaving the inbox (#476 r4 U1)')
  assert.equal(digest.data.lines[0].archivable, false)
  for (const c of state.editions[0].cards) h.svc.signal(c.id, 'seen')
  await flush()
  assert.deepEqual(gmail.calls.modify, [])
  assert.equal(gmail.calls.send, 0)
})

test('switching the digest off stops its archiving, even with archive left on (#476 r5 F12)', async () => {
  const gmail = fakeGmail([newsletter('d1', 'A <a@a.com>', 'One')])
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  config.update({ newsletters: { on: true, archive: true } })
  const [source] = feedSources({ config, gmail: gmail.handle, getText: async () => '' }).filter((s) => s.id === 'newsletters')
  const h = service({ sources: () => [source] })
  h.svc.updateSettings({ enabled: true })
  const state = await h.svc.openEdition()
  const digest = state.editions[0].cards.find((c) => c.type === 'digest')
  assert.equal(digest.data.lines[0].archivable, true)
  config.update({ newsletters: { on: false } })
  assert.equal(config.get().newsletters.archive, true, 'the archive switch itself is left on')
  h.svc.signal(digest.id, 'seen')
  await flush()
  assert.deepEqual(gmail.calls.modify, [])
})

test('a digest dealt before archiving was switched off stops saying it archives (#476 r5 N3)', async () => {
  const gmail = fakeGmail([newsletter('e1', 'A <a@a.com>', 'One')])
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  config.update({ newsletters: { on: true, archive: true } })
  const sources = () => feedSources({ config, gmail: gmail.handle, getText: async () => '' }).filter((s) => s.id === 'newsletters')
  const h = service({ sources })
  h.svc.updateSettings({ enabled: true })
  const digestOf = (st) => st.editions[0].cards.find((c) => c.type === 'digest')
  assert.equal(digestOf(await h.svc.openEdition()).data.archives, true)
  config.update({ newsletters: { archive: false } })
  assert.equal(digestOf(h.svc.state()).data.archives, false)
})

test("a taste card's second slot goes before the first bundled card, trending included (#476 r5 N5)", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ items: [{ html_url: 'https://github.com/acme/fast', full_name: 'acme/fast', description: 'A faster linker', stargazers_count: 900, language: 'Rust', created_at: new Date(at(DAY)).toISOString() }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  const trending = trendingSource({ languages: ['Rust'], minStars: 100, fetchImpl: fetchImpl as any, now: () => at(DAY) })
  const draft = (n) => ({ type: 'design', itemId: null, reason: null, summary: null, data: { n } })
  const taste = { draftsFor: () => [draft(1), draft(2)], curatorStep: async () => '' }
  const h = service({ sources: () => [trending], taste })
  h.svc.updateSettings({ enabled: true })
  const types = (await h.svc.openEdition()).editions[0].cards.map((c) => `${c.type}${c.data?.n ?? ''}`)
  assert.ok(types.includes('trending'), types.join(' '))
  assert.ok(types.indexOf('design2') < types.indexOf('trending'), types.join(' '))
})

test('only list mail that is not about his accounts is a newsletter, so only that is shown or archived (#476 F13)', async () => {
  const list = (id, from, subject, extra = {}) => newsletter(id, from, subject, extra)
  // Each of these reached the r2 reviewers' fake inbox with "unsubscribe" in it.
  const excluded = [
    list('g1', 'Some One <notifications@github.com>', '[org/repo] Fix the flaky test (PR #42)'),
    list('g2', 'GitHub <noreply@github.com>', '[org/repo] Run failed: CI - main (abc123)'),
    list('c1', 'CircleCI <builds@circleci.com>', 'Build failed: main'),
    list('aws', 'AWS Notifications <no-reply@sns.amazonaws.com>', 'ALARM: "high-cpu" in US East'),
    list('awsb', 'AWS Budgets <budgets@costalerts.amazonaws.com>', 'AWS Budgets: monthly budget has exceeded your alert threshold'),
    list('cf', 'Cloudflare <noreply@notify.cloudflare.com>', 'Your domain example.dev is due for renewal'),
    list('oai', 'OpenAI <noreply@tm.openai.com>', 'Your API credit balance is running low'),
    list('ant', 'Anthropic <billing@mail.anthropic.com>', 'Usage notice for your organization'),
    list('chase', 'Chase <no.reply.alerts@chase.com>', 'Your statement is ready'),
    list('amex', 'American Express <AmericanExpress@welcome.americanexpress.com>', 'Your card was used'),
    list('merc', 'Mercury <hello@mercury.com>', 'Incoming wire received'),
    list('fid', 'Fidelity <Fidelity.Alerts@fidelity.com>', 'Trade confirmation'),
    list('ups', 'UPS <mcinfo@ups.com>', 'Your UPS package is out for delivery'),
    list('fedex', 'FedEx <TrackingUpdates@fedex.com>', 'Delivery update: arriving today'),
    list('ds', 'DocuSign <dse@docusign.net>', 'Please sign: Consulting agreement'),
    list('uber', 'Uber Receipts <noreply@uber.com>', 'Your Thursday evening trip'),
    list('slack', 'Slack <feedback@slack.com>', 'Jordan mentioned you in #general'),
    list('figma', 'Figma <no-reply@figma.com>', 'Sam invited you to a file'),
    list('otp', 'Acme <hello@acme.example>', 'Your one-time passcode is 482910'),
    list('magic', 'Acme <hello@acme.example>', 'Your magic link to sign in'),
    list('r1', 'Stripe <receipts+acct@stripe.com>', 'Your receipt from Acme #1234'),
    list('r2', 'Shop <receipts+orders@shop.example>', 'Thanks for shopping'),
    list('r3', 'Shop <orders@shop.example>', 'Your order has shipped'),
    list('s1', 'Bank <alerts@bank.example>', 'A new sign-in to your account'),
    list('s2', 'Service <hello@service.example>', 'Verify your email address'),
    list('bk', 'Buildkite <noreply@buildkite.com>', '✅ Passed: totem / main #1234'),
    list('expo', 'Expo <no-reply@expo.dev>', 'Your iOS build finished with errors'),
    list('up', 'Better Stack <hello@betterstack.com>', 'Monitor down: app.example.com'),
    list('ci2', 'Acme CI <ci@acme.example>', 'Failed: deploy to production'),
    list('re', 'A Friend <friend@example.com>', 'Re: that newsletter you sent (unsubscribe link inside)'),
    list('fwd', 'A Friend <friend@example.com>', 'Fwd: Issue 12 of The Weekly'),
    list('pers', 'The Weekly <hi@weekly.example>', 'Issue 13', { labels: ['INBOX', 'CATEGORY_PERSONAL'] }),
    list('nolist', 'Colleague <me@work.example>', 'Notes from today, see the unsubscribe bit at the end', { hasListHeader: false }),
    list('nohdr', 'Someone <a@b.example>', 'Hello', { hasListHeader: undefined }),
    // r3: discussion lists, separators, and account, money, contract and trip mail.
    list('forum', 'A Relative <relative@example.com>', 'Christmas dinner at our place this year', { labels: ['INBOX', 'CATEGORY_FORUMS'] }),
    list('hy', 'Acme <alerts-noreply@acme.example>', 'Weekly digest'),
    list('us', 'Acme <billing_notices@acme.example>', 'December summary'),
    list('sig', 'Contracts <hello@contracts.example>', 'Waiting for your signature: Lease 2027'),
    list('login', 'Acme <hello@acme.example>', 'New login to your account from Chrome on Mac'),
    list('tf', 'Acme <hello@acme.example>', 'Two-factor authentication turned off'),
    list('lock', 'Acme <hello@acme.example>', 'Your account has been locked'),
    list('dd', 'Payroll <hello@payroll.example>', 'Your direct deposit is on its way'),
    list('tax', 'Brokerage <hello@broker.example>', 'Your 1099 tax form is ready'),
    list('decl', 'Card <hello@card.example>', 'Your card was declined'),
    list('fly', 'Airline <hello@airline.example>', 'Flight check-in is open for SFO'),
    list('gate', 'Airline <hello@airline.example>', 'Gate change: now B12'),
    list('code', 'Acme <hello@acme.example>', 'Your code is 551204'),
    // r4: trials, renewals, cancellations, cards, statements, keys, appointments, tickets, deliveries, rides, results, stays.
    ...[
      'Your free trial ends in 3 days', 'Your subscription will renew on Jan 3', 'Your subscription has been canceled', 'Your card on file is expiring soon',
      'Update your payment method', 'Your quarterly account summary is ready', 'Auto-renew failed for example.com', 'Your API key expires in 3 days',
      'Appointment reminder: Dr. Lee tomorrow at 9', 'Your appointment is confirmed', 'Your tickets for Saturday are ready', 'Your account has been deactivated',
      'ticket #4521 has been updated', 'Your package arrives today', 'Thanks for riding with Rides', 'You have a new test result', 'Upcoming stay: Check-in starts tomorrow',
    ].map((subject, i) => list(`r4-${i}`, 'Acme <hello@acme.example>', subject)),
  ]
  // Real newsletters that talk about CI, bills, security and PRs stay.
  const kept = [
    list('n1', 'The Pragmatic Engineer <pe@substack.com>', 'The state of AI coding tools'),
    list('n2', '"Money Stuff" <noreply@bloomberg.net>', 'Matt Levine: bond math'),
    list('n3', 'TLDR <dan@tldr.tech>', 'How Stripe runs CI at scale'),
    list('n4', 'Platformer <casey@platformer.news>', 'The new AI bill, explained'),
    list('n5', 'tl;dr sec <clint@tldrsec.com>', 'tl;dr sec 300: Browser security, cloud IAM'),
    list('n6', 'Changelog <editors@changelog.com>', 'The PR that rewrote the scheduler'),
    list('n7', 'Bytes <tyler@bytes.dev>', 'What we shipped this week'),
    list('n8', 'Axios Markets <markets@axios.example>', 'Why the market is down this week'),
    list('n9', 'Bytes <tyler@bytes.dev>', 'Claude Code is changing how teams build tools'),
    list('n10', 'Bytes <tyler@bytes.dev>', 'TypeScript 6.0 has shipped'),
    list('n11', 'Postgres Weekly <pw@cooperpress.example>', 'How the Postgres wire protocol handles pipelines'),
    list('n12', 'Import AI <jack@importai.example>', 'An alarming trend in AI benchmarks'),
    list('n13', 'The Pragmatic Engineer <pe@substack.com>', "Inside Cloudflare's outage"),
    list('n14', 'SRE Weekly <lex@sreweekly.example>', 'SRE Weekly Issue #450: incident response'),
    list('n15', 'Stratechery <email@stratechery.example>', 'The quota system for chips'),
    list('n16', 'TLDR <dan@tldr.tech>', "Apple's new password manager"),
    list('n17', 'Changelog <editors@changelog.com>', 'Merge queues and the pull request bottleneck'),
    list('n18', 'Morning Brew <crew@morningbrew.example>', 'Stocks rise, refund season, and more'),
    list('n19', 'Lenny <lenny@substack.com>', 'How to design your billing page'),
    list('n20', 'LeadDev <hello@leaddev.example>', 'How we cut pull request review latency in half'),
    list('n21', 'Canary Media <news@canary.example>', 'Renewable energy weekly'),
    list('n22', 'Lenny <lenny@substack.com>', 'The free trial trap: why onboarding fails'),
    list('n23', 'TLDR <dan@tldr.tech>', 'The API key mistake everyone makes'),
    list('n24', 'Axios <news@axios.example>', 'Ticket prices are rising everywhere'),
    list('n25', 'Stat <news@stat.example>', 'Lab results: what a new study found'),
    list('n26', 'Fintech Weekly <hi@fintech.example>', 'Payment methods are changing in Europe'),
  ]
  const gmail = fakeGmail([...excluded, ...kept])
  const state = { pending: new Map<string, number>() }
  const source = newsletterSource({ gmail: gmail.handle, query: DEFAULT_SOURCES_CONFIG.newsletters.query, state })
  const items = await source.read()
  assert.deepEqual(items.map((i) => i.externalId), kept.map((m) => m.id))
  for (const m of excluded) assert.equal(isNewsletter(m), false, m.subject)
  // Only a line that passed is archived, even when a card names others.
  const n = await source.afterShown([{ type: 'digest', data: { lines: [
    { messageId: 'me:n1', subject: 'The state of AI coding tools', archivable: true },
    { messageId: 'me:otp', subject: 'Your one-time passcode is 482910', archivable: true },
    { messageId: 'me:old', subject: 'Matched by an older check' },
  ] } }])
  assert.equal(n, 1)
  assert.deepEqual(gmail.calls.modify, [{ ids: ['me:n1'], remove: ['INBOX'] }])
  // Gmail's own search leaves most of it out first, within its length.
  const q = DEFAULT_SOURCES_CONFIG.newsletters.query
  for (const part of ['-from:(github.com', '-subject:(receipt', 'invoice', 'password', '-category:social', '-category:personal', '-category:forums']) assert.ok(q.includes(part), part)
  // A newsletter about security news is not left out by the search either.
  assert.doesNotMatch(q, /\bsecurity\b/)
  assert.ok(q.length <= 300)
})

test('a Gmail that fails for every account is a failed read; a failed archive is tried again, but never once archiving is off (#476 F12)', async () => {
  const gmail = fakeGmail([])
  gmail.full.search = async () => ({ messages: [], errors: ['me: invalid_grant'] })
  await assert.rejects(newsletterSource({ gmail: gmail.handle, query: 'in:inbox' }).read(), /invalid_grant/)
  const line = { type: 'digest', data: { lines: [{ messageId: 'me:d1', subject: 'One', archivable: true }] } }
  const flaky = () => {
    const ok = fakeGmail([newsletter('d1', 'A <a@a.example>', 'One')])
    const box = { fail: true }
    const handle = { ...ok.handle, archive: async (ids) => { if (box.fail) throw new Error('503'); return ok.handle.archive(ids) } }
    return { ok, box, handle }
  }
  // Archive fails once: the id waits in this Feed's state, and goes with the next read.
  const a = flaky()
  const state = { pending: new Map<string, number>() }
  await assert.rejects(newsletterSource({ gmail: a.handle, query: 'in:inbox', state }).afterShown([line]), /503/)
  assert.deepEqual(a.ok.calls.modify, [])
  a.box.fail = false
  await newsletterSource({ gmail: a.handle, query: 'in:inbox', state }).read()
  assert.deepEqual(a.ok.calls.modify, [{ ids: ['me:d1'], remove: ['INBOX'] }])
  await newsletterSource({ gmail: a.handle, query: 'in:inbox', state }).read()
  assert.equal(a.ok.calls.modify.length, 1, 'and only once')
  // Archive fails, then he switches archiving off: the next read archives nothing.
  const b = flaky()
  const stateB = { pending: new Map<string, number>() }
  await assert.rejects(newsletterSource({ gmail: b.handle, query: 'in:inbox', state: stateB }).afterShown([line]), /503/)
  b.box.fail = false
  const off = newsletterSource({ gmail: b.handle, query: 'in:inbox', archive: false, state: stateB })
  assert.equal(off.afterShown, undefined)
  await off.read()
  assert.deepEqual(b.ok.calls.modify, [])
  assert.equal(stateB.pending.size, 0)
  // Two Feeds never share a retry list.
  const c = flaky()
  c.box.fail = false
  await newsletterSource({ gmail: c.handle, query: 'in:inbox' }).read()
  assert.deepEqual(c.ok.calls.modify, [])
})

test('one message Gmail always refuses never holds back the next digest, and is dropped (#476 r3 F12)', async () => {
  const ok = fakeGmail([newsletter('p2', 'A <a@a.example>', 'Two')])
  const accounts = ['me', 'work']
  const refused = new Set(['me:gone'])
  const tries = []
  const handle = {
    ...ok.handle,
    accounts: () => accounts.slice(),
    archive: async (ids) => {
      tries.push(ids.slice())
      if (ids.some((id) => refused.has(id) || id.startsWith('work:'))) throw new Error('404 not found')
      return ok.handle.archive(ids)
    },
  }
  const state = { pending: new Map<string, number>() }
  const lines = (...ids) => [{ type: 'digest', data: { lines: ids.map((id) => ({ messageId: id, subject: id, archivable: true })) } }]
  const src = (archive = true) => newsletterSource({ gmail: handle, query: 'in:inbox', archive, state })
  // A digest holding a deleted message fails as a whole; both wait, each on its own.
  await assert.rejects(src().afterShown(lines('me:gone', 'me:p1')), /404/)
  await assert.rejects(src().afterShown(lines('work:w1')), /404/)
  assert.deepEqual([...state.pending.keys()].sort(), ['me:gone', 'me:p1', 'work:w1'])
  // The next read archives the good one alone; the next digest is not held back.
  await src().read()
  assert.ok(ok.calls.modify.some((m) => m.ids.length === 1 && m.ids[0] === 'me:p1'))
  assert.equal(await src().afterShown(lines('me:p2')), 1)
  assert.ok(ok.calls.modify.some((m) => m.ids.length === 1 && m.ids[0] === 'me:p2'))
  // Its account removed, a waiting message is dropped without asking Gmail.
  accounts.splice(accounts.indexOf('work'), 1)
  const before = tries.length
  await src().read()
  assert.ok(!state.pending.has('work:w1'))
  assert.ok(!tries.slice(before).some((ids) => ids.includes('work:w1')))
  // The one Gmail always refuses is tried at most three times in all, then left alone.
  await src().read()
  await src().read()
  assert.equal(state.pending.size, 0)
  assert.equal(tries.filter((ids) => ids.includes('me:gone')).length, MAX_ARCHIVE_TRIES)
  // Switched off while a read is under way: nothing waiting is archived after it.
  let on = true
  state.pending.set('me:p3', 1)
  const slow = newsletterSource({ gmail: { ...handle, search: async () => { on = false; return { messages: [] } } }, query: 'in:inbox', archiveOn: () => on, state })
  const n = tries.length
  await slow.read()
  assert.equal(tries.length, n)
  assert.equal(state.pending.size, 0)
})

test('a digest across two Gmail accounts archives one account at a time, stops when switched off, and keeps only what failed (#476 r4 F12)', async () => {
  const lines = [{ type: 'digest', data: { lines: ['me:a1', 'me:a2', 'work:b1'].map((id) => ({ messageId: id, subject: id, archivable: true })) } }]
  const make = (archive: (ids: string[], ctl: { on: boolean }) => Promise<void>) => {
    const ctl = { on: true }
    const calls: string[][] = []
    const state = { pending: new Map<string, number>() }
    const handle = { accounts: () => ['me', 'work'], search: async () => ({ messages: [] }), archive: async (ids) => { calls.push(ids.slice()); return archive(ids, ctl) } }
    return { ctl, calls, state, src: newsletterSource({ gmail: handle, query: 'in:inbox', archiveOn: () => ctl.on, state }) }
  }
  // Switched off while the first account is archived: the second is never asked.
  const off = make(async (_ids, ctl) => { ctl.on = false })
  assert.equal(await off.src.afterShown(lines), 2)
  assert.deepEqual(off.calls, [['me:a1', 'me:a2']])
  assert.equal(off.state.pending.size, 0)
  // The second account fails: only its message waits, and the first is not tried again.
  const partial = make(async (ids) => { if (ids[0].startsWith('work:')) throw new Error('503') })
  await assert.rejects(partial.src.afterShown(lines), /503/)
  assert.deepEqual(partial.calls, [['me:a1', 'me:a2'], ['work:b1']])
  assert.deepEqual([...partial.state.pending.keys()], ['work:b1'])
  // Failing after he switched archiving off: nothing is kept to retry.
  const late = make(async (_ids, ctl) => { ctl.on = false; throw new Error('503') })
  await assert.rejects(late.src.afterShown(lines), /503/)
  assert.deepEqual(late.calls, [['me:a1', 'me:a2']])
  assert.equal(late.state.pending.size, 0)
})

test('a sender reads as its name; the digest summary counts', () => {
  assert.equal(senderName('"Money Stuff" <noreply@bloomberg.net>'), 'Money Stuff')
  assert.equal(senderName('<only@address.com>'), 'only@address.com')
  assert.equal(digestSummary([{ from: 'A', subject: 'One' }]), '1 newsletter: One (A).')
  assert.equal(digestSummary([{ from: 'A', subject: 'One' }, { from: 'B', subject: '' }]), '2 newsletters: One (A); B.')
  assert.equal(digestSummary([{ from: 'A', subject: 'One' }, { from: 'B', subject: 'Two' }, { from: 'C', subject: 'Three' }]), '3 newsletters: One (A); Two (B); and 1 more.')
})

// ---- repeats across sources ----------------------------------------------------

test('the same take on X and YouTube is one card, linking the other', async () => {
  const story = 'Claude Fable ships agent teams for long coding tasks'
  const xPost: FeedSource = {
    id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 60, maxAgeDays: 2, credit: false, raw: null,
    read: async () => [{ sourceId: 'x', externalId: 'x:1', kind: 'post', title: story, summary: null, url: 'https://x.com/theo/status/1', author: '@theo', topics: [], minutes: null, data: { text: `${story}. Thread below.`, handle: '@theo', platform: 'X' }, publishedAt: at(DAY) - 7_200_000 }],
  }
  const video: FeedSource = {
    id: 'youtube', label: 'YouTube', kind: 'custom', itemKind: 'video', topics: [], salience: 55, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [
      { sourceId: 'youtube', externalId: 'yt:AAAAAAAAAA1', kind: 'video', title: `${story} (my take)`, summary: null, url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1', author: 'Theo', topics: [], minutes: null, data: { videoId: 'AAAAAAAAAA1' }, publishedAt: at(DAY) - 3_600_000 },
      { sourceId: 'youtube', externalId: 'yt:BBBBBBBBBB2', kind: 'video', title: 'Gardening robots harvest tomatoes at night', summary: null, url: 'https://www.youtube.com/watch?v=BBBBBBBBBB2', author: 'Farm', topics: [], minutes: null, data: { videoId: 'BBBBBBBBBB2' }, publishedAt: at(DAY) - 3_600_000 },
    ],
  }
  const h = service({ sources: () => [xPost, video] })
  h.svc.updateSettings({ enabled: true })
  const cards = (await h.svc.openEdition()).editions[0].cards
  const about = cards.filter((c) => /Fable/.test(JSON.stringify(c.data)))
  assert.equal(about.length, 1, 'one card for one story')
  assert.equal(about[0].type, 'post')
  assert.deepEqual(about[0].data.alsoOn, [{ platform: 'YouTube', url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1' }])
  assert.ok(cards.some((c) => c.type === 'video' && /tomatoes/.test(c.data.title || JSON.stringify(c))), 'a different story still has its card')
})

test('a repeat that arrives after its card was dealt shows on the card, and the Curator’s notes keep it (#476 F7)', async () => {
  const story = 'Claude Fable ships agent teams for long coding tasks'
  let videos = []
  const xPost: FeedSource = {
    id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 60, maxAgeDays: 2, credit: false, raw: null,
    read: async () => [{ sourceId: 'x', externalId: 'x:1', kind: 'post', title: story, summary: null, url: 'https://x.com/theo/status/1', author: '@theo', topics: [], minutes: null, data: { text: story, handle: '@theo', platform: 'X' }, publishedAt: at(DAY) - 7_200_000 }],
  }
  const video: FeedSource = { id: 'youtube', label: 'YouTube', kind: 'custom', itemKind: 'video', topics: [], salience: 55, maxAgeDays: 3, credit: false, raw: null, read: async () => videos }
  const cur = fakeCurator({ on: true })
  const h = service({ sources: () => [xPost, video], cur })
  h.svc.updateSettings({ enabled: true })
  const first = (await h.svc.openEdition()).editions[0].cards.find((c) => c.type === 'post')
  assert.equal(first.data.alsoOn, undefined)
  videos = [{ sourceId: 'youtube', externalId: 'yt:AAAAAAAAAA1', kind: 'video', title: `${story} (my take)`, summary: null, url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1', author: 'Theo', topics: [], minutes: null, data: { videoId: 'AAAAAAAAAA1' }, publishedAt: at(DAY) - 3_600_000 }]
  await h.svc.ingest({ force: true })
  const later = h.svc.state().editions[0].cards.find((c) => c.id === first.id)
  assert.deepEqual(later.data.alsoOn, [{ platform: 'YouTube', url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1' }])
  // The 4am Curator writes its notes onto the edition he already opened: the link stays.
  cur.setReply(() => JSON.stringify({ cards: [{ id: first.id, reason: 'You follow agent tooling.' }] }))
  await h.svc.curatorRun()
  const noted = h.svc.state().editions[0].cards.find((c) => c.id === first.id)
  assert.equal(noted.reason, 'You follow agent tooling.')
  assert.deepEqual(noted.data.alsoOn, [{ platform: 'YouTube', url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1' }])
  const stored = JSON.parse(String(h.db.prepare('SELECT data FROM cards WHERE id = ?').get(first.id).data))
  assert.equal(stored.alsoOn.length, 1, 'the card itself keeps the link through the notes')
})

test('a long post sharing a few words with an unrelated video is not merged into it (#476 F8)', () => {
  const longPost = {
    sourceId: 'x', kind: 'post', title: 'Spent the weekend rebuilding my home lab',
    data: { text: `Spent the weekend rebuilding my home lab. ${'Kubernetes cluster storage networking backups monitoring dashboards cameras garden robots tomatoes night harvest '.repeat(10)}` },
  }
  const video = { sourceId: 'youtube', kind: 'video', title: 'Gardening robots harvest tomatoes at night' }
  assert.equal(findRepeat(video, [longPost]), null, 'the post’s body is not its title')
  assert.equal(findRepeat({ sourceId: 'rss', kind: 'read', title: 'Robots harvest tomatoes' }, [{ sourceId: 'youtube', kind: 'video', title: 'Robots harvest tomatoes at night in a huge Dutch greenhouse with new lidar arms' }]), null, 'a short title is not a repeat of a long one that contains it')
  assert.equal(findRepeat({ sourceId: 'x', kind: 'post', title: 'Apple Watch battery drains during hikes' }, [{ sourceId: 'rss', kind: 'read', title: 'Apple Watch battery replacement program' }]), null, 'sharing a product name is not the same story')
  assert.ok(findRepeat({ sourceId: 'x', kind: 'post', title: 'Gardening robots now harvest tomatoes at night' }, [video]), 'the same take still merges')
})

test('a launch and its outage, a release and its delay, and two versions are different stories (#476 r2 F8)', () => {
  const pairs = [
    ['OpenAI releases GPT-6.3 with a new reasoning mode', 'OpenAI delays GPT-6.3 reasoning mode'],
    ['Anthropic launches Claude Opus 5.5', 'Anthropic Claude Opus 5.5 outage'],
    ['GPT-6.2 is here: everything new today', 'GPT-6.3 is here: everything new today'],
  ]
  for (const [a, b] of pairs) {
    assert.equal(sameTake(a, b), false, `${a} / ${b}`)
    assert.equal(sameTake(b, a), false, `${b} / ${a}`)
    assert.equal(findRepeat({ sourceId: 'x', kind: 'post', title: a }, [{ sourceId: 'youtube', kind: 'video', title: b }]), null)
  }
  // The same story told twice still merges.
  assert.equal(sameTake('Anthropic launches Claude Opus 5.5', 'Anthropic launches Claude Opus 5.5 today'), true)
  assert.equal(sameTake('OpenAI releases GPT-6.3 with a new reasoning mode', 'OpenAI releases GPT-6.3 with new reasoning mode'), true)
})

test('repeats: only another source, only posts, videos and reads, and one link per platform', () => {
  const base = { sourceId: 'x', kind: 'post', title: 'Rust compilers get faster linkers today', data: { text: 'Rust compilers get faster linkers today' } }
  assert.equal(findRepeat({ ...base, sourceId: 'x' }, [base]), null, 'the same source is not a repeat of itself')
  assert.equal(findRepeat({ ...base, kind: 'headline', sourceId: 'world' }, [base]), null)
  assert.ok(findRepeat({ sourceId: 'rss', kind: 'read', title: 'Rust compilers get faster linkers', url: 'https://blog.example.com/a' }, [base]))
  assert.equal(findRepeat({ sourceId: 'rss', kind: 'read', title: 'Rust is fun' }, [base]), null)
  const once = withAlsoOn({}, { sourceId: 'youtube', kind: 'video', title: 't', url: 'https://www.youtube.com/watch?v=AAAAAAAAAA1' })
  assert.equal(withAlsoOn(once, { sourceId: 'theo', kind: 'video', title: 't', url: 'https://www.youtube.com/watch?v=CCCCCCCCCC3' }), once)
  assert.equal(withAlsoOn({}, { sourceId: 'x', kind: 'post', title: 't', url: 'javascript:alert(1)' }).alsoOn, undefined)
})

// ---- the job tick ---------------------------------------------------------------

test('the slow sources are read on the job tick, never while an edition opens, and not while the Feed is off', async () => {
  let reads = 0
  const slow: FeedSource = {
    id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 60, maxAgeDays: 2, credit: false, raw: null, tick: true, everyMs: 8 * 3_600_000,
    read: async () => { reads += 1; return [] },
  }
  const h = service({ sources: () => [...FEED_SOURCES, slow] })
  assert.deepEqual(await h.svc.ingestTick(), { added: 0 })
  assert.equal(reads, 0, 'the Feed is off')
  h.svc.updateSettings({ enabled: true })
  await h.svc.openEdition()
  assert.equal(reads, 0, 'opening never waits on a slow source')
  await Promise.all([h.svc.ingestTick(), h.svc.ingestTick()])
  assert.equal(reads, 1, 'two ticks at once read once')
  h.advance(3_600_000)
  await h.svc.ingestTick()
  assert.equal(reads, 1, 'and not again inside its interval')
  h.advance(8 * 3_600_000)
  await h.svc.ingestTick()
  assert.equal(reads, 2)
  assert.equal(h.svc.sourceRuns(['x']).x.ok, true)
})

test('an X that answers 429 all day is asked a few times, not every two minutes (#476 F4)', async () => {
  let loads = 0
  const reader = { profile: async () => { loads += 1; throw Object.assign(new Error('X answered 429'), { status: 429 }) } }
  const x = xSource({ reader: reader as any, profiles: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] })
  assert.ok(x, 'the X source is built')
  const h = service({ sources: () => [...FEED_SOURCES, x] })
  h.svc.updateSettings({ enabled: true })
  for (let i = 0; i < 144; i++) { await h.svc.ingestTick(); h.advance(600_000) }
  assert.ok(loads <= 4, `X pages loaded in a day of 429s: ${loads}`)
})

test('a 429 from X through the real reader keeps the whole-schedule backoff (#476 r5 F4)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-429-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x-tokens.json')
  const far = Math.floor(Date.now() / 1000) + 86_400 * 365
  const state = { cookies: [{ name: 'auth_token', value: 'test-auth-token', domain: '.x.com', path: '/', expires: far, httpOnly: true, secure: true, sameSite: 'None' }], origins: [] }
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: 'now', state }))
  let loads = 0
  const browser = {
    available: () => true,
    readPage: async (o) => { loads += 1; return { url: o.url, status: 429, title: '', upstreamFailed: 0, data: null, responses: [], storageState: o.storageState, blocked: [] } },
  }
  const reader = createXReader({ ...browser, file, pause: async () => {}, maxPagesPerHour: 1000 } as any)
  await assert.rejects(reader.profile('theo'), (e: any) => e.code === 'X_BLOCKED' && e.status === 429)
  loads = 0
  const x = xSource({ reader, profiles: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] })
  const h = service({ sources: () => [...FEED_SOURCES, x] })
  h.svc.updateSettings({ enabled: true })
  for (let i = 0; i < 144; i++) { await h.svc.ingestTick(); h.advance(600_000) }
  assert.ok(loads <= 4, `X pages loaded in a day of 429s: ${loads}`)
})

test('X refusing its own timeline behind a 200 page is a 429, not an empty profile, and stops the read at profile 1 (#476 r6 F21)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-x-shell-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'x-tokens.json')
  const far = Math.floor(Date.now() / 1000) + 86_400 * 365
  const state = { cookies: [{ name: 'auth_token', value: 'test-auth-token', domain: '.x.com', path: '/', expires: far, httpOnly: true, secure: true, sameSite: 'None' }], origins: [] }
  await writeFile(file, JSON.stringify({ version: 1, signedInAt: 'now', state }))
  let loads = 0
  let refusedAs = 429
  const reader = createXReader({
    available: () => true,
    readPage: async (o) => { loads += 1; return { url: o.url, status: 200, title: 'Theo (@theo) / X', upstreamFailed: 0, data: { posts: [] }, responses: [], captureRefused: refusedAs, storageState: o.storageState, blocked: [] } },
    file, pause: async () => {}, maxPagesPerHour: 1000,
  } as any)
  await assert.rejects(reader.profile('theo'), (e: any) => e.code === 'X_BLOCKED' && e.status === 429 && /HTTP 429 on its timeline/.test(e.message))
  assert.equal((await reader.status()).lastReadAt, null, 'not recorded as a good read')
  loads = 0
  await assert.rejects(xSource({ reader, profiles: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }).read(), (e: any) => e.status === 429)
  assert.equal(loads, 1, 'the read stopped at the first profile')
  refusedAs = 403
  await assert.rejects(reader.profile('theo'), (e: any) => e.code === 'X_BLOCKED' && e.status === 502)
})

test('a slow source that keeps failing backs off from 15 minutes to its own schedule (#476 F4)', async () => {
  let reads = 0
  const slow: FeedSource = {
    id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 60, maxAgeDays: 2, credit: false, raw: null, tick: true, everyMs: 8 * 3_600_000,
    read: async () => { reads += 1; throw Object.assign(new Error('bad gateway'), { status: 502 }) },
  }
  const h = service({ sources: () => [...FEED_SOURCES, slow] })
  h.svc.updateSettings({ enabled: true })
  for (let i = 0; i < 144; i++) { await h.svc.ingestTick(); h.advance(600_000) }
  // 15m, 30m, 1h, 2h, 4h, then every 8h: about eight reads in the day, not one on each of the 144 ticks.
  assert.ok(reads >= 5 && reads <= 10, `reads in a day of failures: ${reads}`)
})

test('a source switched on before it is connected is reported as not set up, and not retried every two minutes (#476 F4)', async () => {
  const runs = []
  let reads = 0
  const youtube: FeedSource = {
    id: 'youtube', label: 'YouTube', kind: 'custom', itemKind: 'video', topics: [], salience: 60, maxAgeDays: 3, credit: false, raw: null, tick: true, everyMs: 2 * 3_600_000,
    read: async () => { reads += 1; throw Object.assign(new Error('YouTube is not connected'), { status: 409 }) },
  }
  const h = service({ sources: () => [...FEED_SOURCES, youtube], onSourceRun: (r) => runs.push(r) })
  h.svc.updateSettings({ enabled: true })
  for (let i = 0; i < 240; i++) { await h.svc.ingestTick(); h.advance(30_000) }
  assert.ok(reads <= 3, `reads in two hours: ${reads}`)
  assert.equal(runs[0].status, 409)
  // The bridge turns a 409 into "not set up" rather than a failure (no outage push).
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../../bridge.ts', import.meta.url), 'utf8'))
  assert.match(src, /status === 409\) sourceRuns\.markUnconfigured\(`feed:\$\{source\}`/)
})

test('the X source stops at a sign-out and reads posts as post items', async () => {
  const asked = []
  const reader = {
    profile: async (handle) => {
      asked.push(handle)
      if (handle === 'second') throw Object.assign(new Error('signed out'), { code: 'X_SIGNED_OUT' })
      return { posts: [{ id: '9', handle, name: 'Theo', text: 'First line\nsecond line', url: `https://x.com/${handle}/status/9`, at: 1, likes: 4 }] }
    },
  }
  const items = await xSource({ reader, profiles: ['first', 'second', 'third'] }).read()
  assert.deepEqual(asked, ['first', 'second'], 'nothing more is read after X signs Totem out')
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'post')
  assert.equal(items[0].title, 'First line')
  assert.equal(items[0].data.platform, 'X')
  await assert.rejects(xSource({ reader, profiles: ['second'] }).read(), /signed out/)
})

// ---- trending, RSS, YouTube ----------------------------------------------------

test('GitHub trending is at most one card a day, of repositories over the owner’s star floor', async () => {
  const urls = []
  const fetchImpl = (async (url) => {
    urls.push(String(url))
    return new Response(JSON.stringify({ items: [
      { id: 1, full_name: 'acme/fast-thing', html_url: 'https://github.com/acme/fast-thing', description: 'Fast', stargazers_count: 900, language: 'TypeScript', created_at: new Date(at(DAY) - 86_400_000).toISOString(), owner: { login: 'acme' } },
      { id: 2, full_name: 'evil/x', html_url: 'https://evil.example/x', stargazers_count: 5000, created_at: new Date(at(DAY)).toISOString() },
      { id: 3, full_name: 'acme/huge', html_url: 'https://github.com/acme/huge', stargazers_count: 4000, language: 'TypeScript', created_at: new Date(at(DAY) - 2 * 86_400_000).toISOString() },
    ] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as any
  const source = trendingSource({ languages: ['TypeScript'], minStars: 250, fetchImpl, now: () => at(DAY) })
  const h = service({ sources: () => [source] })
  h.svc.updateSettings({ enabled: true })
  const cards = (await h.svc.openEdition()).editions[0].cards.filter((c) => c.type === 'trending')
  assert.equal(new URL(urls[0]).searchParams.get('q'), 'created:>2026-12-04 stars:>=250 language:"TypeScript"')
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0].data.lines.map((l) => l.name), ['acme/huge', 'acme/fast-thing'], 'GitHub links only, most stars first')
  h.advance(31 * 60_000)
  const later = await h.svc.refresh().catch(() => h.svc.state())
  assert.equal(later.editions.flatMap((e) => e.cards).filter((c) => c.type === 'trending').length, 1)
})

test('an RSS feed is fetched only from a public address, every redirect checked', async () => {
  const resolve = (async (host) => [{ address: host === 'inside.example.com' ? '10.0.0.5' : '93.184.216.34', family: 4 }]) as any
  const hops = []
  const fetchImpl = (async (url) => {
    hops.push(url)
    if (url.includes('moved')) return new Response(null, { status: 302, headers: { location: 'https://inside.example.com/feed' } })
    return new Response('<rss/>', { status: 200 })
  }) as any
  await assert.rejects(guardedText('http://10.0.0.1/feed', { fetchImpl, resolve }), /public/)
  await assert.rejects(guardedText('http://localhost:8787/feed', { fetchImpl, resolve }), /public/)
  await assert.rejects(guardedText('https://inside.example.com/feed', { fetchImpl, resolve }), /public/)
  await assert.rejects(guardedText('https://blog.example.com/moved', { fetchImpl, resolve }), /public/)
  assert.deepEqual(hops, ['https://blog.example.com/moved'], 'the private hop is never requested')
  assert.equal(await guardedText('https://blog.example.com/feed', { fetchImpl, resolve }), '<rss/>')
})

test('an RSS feed’s entries are short reads, through the guarded fetch it is given', async () => {
  const asked = []
  const xml = '<rss><channel><item><title>A small post</title><guid>1</guid><link>https://blog.example.com/a</link><pubDate>Thu, 10 Dec 2026 10:00:00 GMT</pubDate><description>Short.</description></item></channel></rss>'
  const items = await rssSource({ feeds: ['https://blog.example.com/feed.xml'], getText: async (url) => { asked.push(url); return xml } }).read()
  assert.deepEqual(asked, ['https://blog.example.com/feed.xml'])
  assert.equal(items[0].kind, 'read')
  assert.equal(items[0].url, 'https://blog.example.com/a')
})

test('a YouTube transcript is timed text, and only YouTube’s own caption URL is fetched', () => {
  assert.equal(isoSeconds('PT1H2M3S'), 3723)
  assert.equal(isoSeconds('PT45S'), 45)
  const t = transcriptText({ events: [{ tStartMs: 0, segs: [{ utf8: 'Hello' }, { utf8: ' there' }] }, { tStartMs: 35_000, segs: [{ utf8: 'later' }] }, { tStartMs: 50_000, segs: [{ utf8: 'more' }] }] })
  assert.equal(t, '[0:00] Hello there later\n[0:50] more')
  const page = (u) => `var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"${u}","languageCode":"en"}]}}};`
  assert.match(captionUrl(page('https://www.youtube.com/api/timedtext?v=x\\u0026lang=en')), /^https:\/\/www\.youtube\.com\/api\/timedtext\?v=x&lang=en.*fmt=json3/)
  assert.equal(captionUrl(page('https://evil.example/timedtext')), null)
  assert.equal(captionUrl('<html>no captions</html>'), null)
})

test('a real watch page’s caption tracks, with their nested runs, are read (#476 F10)', () => {
  const tracks = [
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=en&kind=asr', name: { runs: [{ text: 'English (auto-generated)' }] }, languageCode: 'en', kind: 'asr' },
    { baseUrl: 'https://www.youtube.com/api/timedtext?v=x&lang=en', name: { runs: [{ text: 'English' }] }, vssId: '.en', languageCode: 'en', isTranslatable: true, note: 'a "quoted ] bracket" inside' },
  ]
  const page = `var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":${JSON.stringify(tracks)},"audioTracks":[{"x":1}]}}};`
  const url = captionUrl(page)
  assert.ok(url, 'parsed past the nested arrays')
  assert.match(url, /lang=en&fmt=json3$/, 'the hand-made English track, not the auto one')
  assert.equal(jsonArrayAt('[1,[2,3],"]"]tail', 0), '[1,[2,3],"]"]')
  assert.equal(jsonArrayAt('[1,2', 0), null, 'an array that does not close is nothing')
  assert.equal(jsonArrayAt(`[${'1,'.repeat(50_001)}1]`, 0), null, 'nor one past the cap')
  assert.ok(jsonArrayAt(`[${'1,'.repeat(30_000)}1]`, 0), 'a long track list (many languages) still fits (#476 r2 N2)')
})

test('YouTube’s public pages: a redirect off youtube.com is not followed, and a body is read only to its cap (#476 F10)', async () => {
  const asked = []
  const fetchImpl = (async (url, opts) => {
    asked.push(String(url))
    assert.equal(opts.redirect, 'manual')
    if (String(url).includes('off')) return new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } })
    if (String(url).includes('hop')) return new Response(null, { status: 302, headers: { location: '/watch?v=ok' } })
    if (String(url).includes('big')) return new Response('x'.repeat(5000))
    return new Response('fine')
  }) as any
  assert.equal(await youtubeText(fetchImpl, 'https://www.youtube.com/watch?v=off'), null)
  assert.ok(!asked.some((u) => u.includes('evil')), 'the other host is never asked')
  assert.equal(await youtubeText(fetchImpl, 'https://www.youtube.com/watch?v=hop'), 'fine')
  assert.equal((await youtubeText(fetchImpl, 'https://www.youtube.com/big', { max: 1000 })).length, 1000)
  assert.equal(await youtubeText(fetchImpl, 'http://www.youtube.com/watch?v=x'), null, 'plain http is not YouTube')
})

test('a disabled YouTube Data API is a setup step with the fix, and the phone can finish the sign-in (#476 M2)', async () => {
  const off = youtubeApiError('/subscriptions', 403, 'YouTube Data API v3 has not been used in project 123 before or it is disabled.')
  assert.match(off.message, /YouTube Data API v3 is not enabled/)
  assert.equal((off as any).status, 409, 'not set up, not failing')
  assert.equal((youtubeApiError('/videos', 403, 'quota exceeded') as any).status, 403)
  assert.equal((youtubeApiError('/videos', 503, '') as any).status, 502)
  // The iPhone's paste-back takes the YouTube callback like Gmail's and Drive's.
  const { readFile } = await import('node:fs/promises')
  const shared = await readFile(new URL('../../mobile/src/lib/connections/callback.ts', import.meta.url), 'utf8')
  const list = JSON.parse(/const CALLBACKS = (\[[^\]]+\])/.exec(shared)[1].replace(/'/g, '"'))
  assert.ok(list.includes('/youtube-oauth/callback'))
  const bridge = await readFile(new URL('../../bridge.ts', import.meta.url), 'utf8')
  assert.match(bridge, /redirectUri: \(\) => googleRedirect\('youtube'\)/)
})

test('two RSS feeds that both number an entry 42 give two cards (#476 F14)', async () => {
  const xml = (site) => `<rss><channel><item><title>Post on ${site} about compilers</title><guid isPermaLink="false">42</guid><link>https://${site}/a</link><pubDate>Thu, 10 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>`
  const source = rssSource({ feeds: ['https://one.example.com/feed.xml', 'https://two.example.org/feed.xml'], getText: async (url) => xml(new URL(url).hostname) })
  const items = await source.read()
  assert.equal(new Set(items.map((i) => i.externalId)).size, 2)
  const h = service({ sources: () => [source] })
  h.svc.updateSettings({ enabled: true })
  const cards = (await h.svc.openEdition()).editions[0].cards.filter((c) => c.source?.id === 'rss')
  assert.equal(cards.length, 2)
})

test('a source switched off brings no more cards, even what it had already read (#476 F15)', async () => {
  let on = true
  const story = (n) => ({ sourceId: 'rss', externalId: `r${n}`, kind: 'read', title: `Distinct essay number ${n} on quiet databases ${n}x`, summary: null, url: `https://blog.example.com/${n}`, author: 'blog.example.com', topics: [], minutes: null, data: { site: 'blog.example.com' }, publishedAt: at(DAY) - 3_600_000 })
  const rss: FeedSource = { id: 'rss', label: 'RSS', kind: 'custom', itemKind: 'read', topics: [], salience: 50, maxAgeDays: 3, credit: false, raw: null, read: async () => [1, 2, 3, 4, 5].map(story) }
  // Only this source, so nothing else can fill the edition ahead of it and pass the test by accident.
  const h = service({ sources: () => (on ? [rss] : []) })
  h.svc.updateSettings({ enabled: true })
  await h.svc.ingest({ force: true })
  on = false
  const state = await h.svc.openEdition().catch(() => h.svc.state())
  assert.equal(state.editions.flatMap((e) => e.cards).filter((c) => c.source?.id === 'rss').length, 0)
})

test('a waiting item from a source switched off does not swallow the same story from one that is on (#476 r2 F15)', async () => {
  let xOn = true
  const take = 'Small teams ship faster with fewer weekly meetings'
  const x: FeedSource = { id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 50, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [{ sourceId: 'x', externalId: 'x1', kind: 'post', title: take, summary: null, url: 'https://x.com/someone/status/1', author: 'Someone', topics: [], minutes: null, data: { text: take, platform: 'X' }, publishedAt: at(DAY) - 3_600_000 }] }
  const rss: FeedSource = { id: 'rss', label: 'RSS', kind: 'custom', itemKind: 'read', topics: [], salience: 50, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [{ sourceId: 'rss', externalId: 'r1', kind: 'read', title: take, summary: null, url: 'https://blog.example.com/teams', author: 'blog.example.com', topics: [], minutes: null, data: { site: 'blog.example.com' }, publishedAt: at(DAY) - 3_600_000 }] }
  const h = service({ sources: () => (xOn ? [x] : [rss]) })
  h.svc.updateSettings({ enabled: true })
  await h.svc.ingest({ force: true })
  xOn = false
  await h.svc.ingest({ force: true })
  const cards = (await h.svc.openEdition()).editions[0].cards
  assert.deepEqual(cards.map((c) => c.source?.id), ['rss'], 'the story is still dealt, from the source that is on')
})

test('the same link waiting from a source switched off does not swallow it from one that is on; one already dealt does (#476 r3 F15)', async () => {
  const url = 'https://www.youtube.com/watch?v=abcdefghijk'
  const src = (id, title): FeedSource => ({ id, label: id, kind: 'custom', itemKind: 'read', topics: [], salience: 50, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [{ sourceId: id, externalId: `${id}1`, kind: 'read', title, summary: null, url, author: 'example', topics: [], minutes: null, data: { site: 'example.com' }, publishedAt: at(DAY) - 3_600_000 }] })
  const urlRows = (h) => h.db.prepare('SELECT source_id FROM items WHERE url = ? ORDER BY source_id').all(url).map((r) => r.source_id)
  // Waiting, never dealt, its source switched off: the source that is on still gets it.
  let first = true
  const a = service({ sources: () => (first ? [src('rss', 'A talk about small teams')] : [src('yt', 'A talk about small teams')]) })
  a.svc.updateSettings({ enabled: true })
  await a.svc.ingest({ force: true })
  first = false
  await a.svc.ingest({ force: true })
  assert.deepEqual(urlRows(a), ['rss', 'yt'])
  assert.deepEqual((await a.svc.openEdition()).editions[0].cards.map((c) => c.source?.id), ['yt'])
  // Already on a card: the same link from another source is that item, not a second card.
  first = true
  const b = service({ sources: () => (first ? [src('rss', 'A talk about small teams')] : [src('yt', 'A talk about small teams')]) })
  b.svc.updateSettings({ enabled: true })
  assert.deepEqual((await b.svc.openEdition()).editions[0].cards.map((c) => c.source?.id), ['rss'])
  first = false
  await b.svc.ingest({ force: true })
  assert.deepEqual(urlRows(b), ['rss'])
})

test('a prompt that finds a link a source already brought in still deals it (#476 r4 F16)', async () => {
  const url = 'https://example.com/ai-breakthrough-2026'
  const rss: FeedSource = { id: 'rss', label: 'RSS', kind: 'custom', itemKind: 'read', topics: ['ai'], salience: 50, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [{ sourceId: 'rss', externalId: 'rss-1', kind: 'read', title: 'AI Breakthrough 2026', summary: 'A major breakthrough.', url, author: 'Blog', topics: ['ai'], minutes: 4, data: { site: 'example.com' }, publishedAt: at(DAY) - 3_600_000 }] }
  const curator = {
    enabled: () => true,
    run: async (_prompt: string, opts: { web?: boolean } = {}) => (opts.web
      ? JSON.stringify({ cards: [{ type: 'read', title: 'AI Breakthrough 2026', url, source: 'example.com', author: 'Blog', summary: 'Found by the search.', reason: 'Matches your prompt.', topics: ['ai'], minutes: 4 }] })
      : JSON.stringify({ picks: [] })),
  }
  const h = service({ sources: () => [rss], cur: { curator } as any })
  h.svc.updateSettings({ enabled: true })
  await h.svc.ingest({ force: true })
  const st = await h.svc.refresh({ prompt: 'AI breakthroughs this week' })
  const prompted = st.editions.find((e) => e.kind === 'prompt')
  assert.deepEqual(prompted?.cards.map((c) => c.title), ['AI Breakthrough 2026'], 'the item the source brought in, not NOTHING_NEW')
  assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM items WHERE url = ?').get(url).n, 1, 'and no second item for it')
})

test('a card dealt from a source since switched off still names it (#476 r2 N1)', async () => {
  let xOn = true
  const x: FeedSource = { id: 'x', label: 'X', kind: 'custom', itemKind: 'post', topics: [], salience: 50, maxAgeDays: 3, credit: false, raw: null,
    read: async () => [{ sourceId: 'x', externalId: 'x1', kind: 'post', title: 'A post worth reading today', summary: null, url: 'https://x.com/someone/status/1', author: 'Someone', topics: [], minutes: null, data: { text: 'A post worth reading today', platform: 'X' }, publishedAt: at(DAY) - 3_600_000 }] }
  const h = service({ sources: () => (xOn ? [x] : []) })
  h.svc.updateSettings({ enabled: true })
  await h.svc.ingest({ force: true })
  const first = (await h.svc.openEdition()).editions[0].cards.find((c) => c.source?.id === 'x')
  assert.equal(first?.source?.label, 'X')
  xOn = false
  const again = h.svc.state().editions[0].cards.find((c) => c.source?.id === 'x')
  assert.equal(again?.source?.label, 'X', 'the platform, not the bare id')
})

test('removing YouTube, Drive or Gmail never revokes the Google grant another sign-in shares (#476 r2/r3 M4)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'totem-yt-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const tokensFile = join(dir, 'youtube-tokens.json')
  const posts = []
  const fetchImpl = (async (url, init) => { posts.push(String(url)); return new Response('{}', { status: 200 }) }) as any
  const make = (grantInUse) => createYoutube({ tokensFile, loadClient: () => ({ installed: { client_id: 'c', client_secret: 's' } }), redirectUri: () => 'http://localhost:8787/youtube-oauth/callback', fetchImpl, grantInUse } as any)
  await writeFile(tokensFile, JSON.stringify({ youtube: { refresh_token: 'rt-yt', access_token: 'at', expiry_date: Date.now() + 3_600_000 } }))
  await make(() => true).removeAccount({ label: 'youtube' })
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(JSON.parse(await readText(tokensFile, 'utf8')), {}, 'forgotten here')
  assert.equal(posts.filter((u) => u.includes('oauth2.googleapis.com/revoke')).length, 0, 'and not revoked at Google')
  // With nothing else on the client, Remove revokes as before.
  await writeFile(tokensFile, JSON.stringify({ youtube: { refresh_token: 'rt-yt', access_token: 'at', expiry_date: Date.now() + 3_600_000 } }))
  await make(() => false).removeAccount({ label: 'youtube' })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(posts.filter((u) => u.includes('oauth2.googleapis.com/revoke')).length, 1)
  // Removing Drive or Gmail is held to the same rule: their tokens are on that client too (#476 r3 M4).
  const client = () => ({ installed: { client_id: 'c', client_secret: 's' } })
  for (const [name, create] of [['drive', createDrive], ['gmail', createGmail]] as const) {
    const file = join(dir, `${name}-tokens.json`)
    const before = posts.length
    const write = () => writeFile(file, JSON.stringify({ work: { refresh_token: `rt-${name}`, email: 'Work@Example.com', access_token: 'at', expiry_date: Date.now() + 3_600_000 } }))
    await write()
    const asked = []
    await (create as any)({ tokensFile: file, loadClient: client, redirectUri: () => 'http://localhost:8787/cb', fetchImpl, grantInUse: (rt, email) => { asked.push([rt, email]); return true } }).removeAccount({ label: 'work' })
    assert.deepEqual(asked, [[`rt-${name}`, 'Work@Example.com']], 'asked with the removed account\'s token and address (#476 r4 N1)')
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(posts.slice(before).filter((u) => u.includes('oauth2.googleapis.com/revoke')).length, 0, `removing ${name} leaves YouTube's grant alone`)
    await write()
    await (create as any)({ tokensFile: file, loadClient: client, redirectUri: () => 'http://localhost:8787/cb', fetchImpl, grantInUse: () => false }).removeAccount({ label: 'work' })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(posts.slice(before).filter((u) => u.includes('oauth2.googleapis.com/revoke')).length, 1, `${name} alone on the client still revokes`)
  }
  // bridge.ts hands all three one check over every Google sign-in, Calendar's included.
  const bridge = await readText(join(import.meta.dirname, '..', '..', 'bridge.ts'), 'utf8')
  const helper = bridge.slice(bridge.indexOf('function googleGrantInUse('), bridge.indexOf('function googleGrantInUse(') + 700)
  for (const part of ['of(gmail)', 'of(drive)', 'of(feedYoutube)', 'readGcalTokens() || {}', 'googleGrantShared(email, refreshToken,']) assert.ok(helper.includes(part), part)
  // Only the same Google account shares a grant; one whose address is not known might (#476 r4 N1).
  assert.equal(googleGrantShared('work@example.com', 'rt1', [{ email: 'me@example.com' }]), false, 'another account: revoked')
  assert.equal(googleGrantShared('work@example.com', 'rt1', [{ email: 'WORK@example.com' }]), true, 'the same account elsewhere')
  assert.equal(googleGrantShared('work@example.com', 'rt1', [{ email: '' }]), true, 'an address not known')
  assert.equal(googleGrantShared('work@example.com', 'rt1', [{ email: 'me@example.com', refreshToken: 'rt1' }]), true, 'the same token')
  assert.equal(googleGrantShared('', 'rt1', [{ email: 'me@example.com' }]), true, 'its own address not known')
  assert.equal(googleGrantShared('work@example.com', 'rt1', []), false, 'nothing else signed in')
  for (const make of ['const gmail = createGmail({', 'const drive = createDrive({', 'const feedYoutube = createYoutube({']) {
    const at = bridge.indexOf(make)
    assert.match(bridge.slice(at, bridge.indexOf('} as any)', at)), /grantInUse: googleGrantInUse,/, make)
  }
})

// ---- the Settings routes --------------------------------------------------------

test('the sources routes read and change only the sources, and refuse a bad setting', async () => {
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  config.ensureNewsDecision({ feedOn: false })
  const handler = createFeedSourcesHttpHandler({ config, feedOn: () => true, runs: () => ({}), gmailAccounts: () => [] })
  const call = async (method, path, body = null) => {
    const req: any = (async function* () { if (body) yield Buffer.from(JSON.stringify(body)) })()
    req.method = method
    req.url = path
    let status = 0
    let out = ''
    const res: any = { writeHead: (s) => { status = s }, end: (b) => { out = b } }
    const handled = await handler(req, res)
    return { handled, status, body: out ? JSON.parse(out) : null }
  }
  assert.equal((await call('GET', '/api/feed/other')).handled, false)
  const got = await call('GET', '/api/feed/sources')
  assert.equal(got.status, 200)
  assert.equal(got.body.sources.youtube.on, false)
  assert.equal(got.body.news.toFeed, true)
  const put = await call('PUT', '/api/feed/sources', { trending: { on: true }, editionPush: true })
  assert.equal(put.body.sources.trending.on, true)
  assert.equal(put.body.sources.editionPush, true)
  assert.equal((await call('PUT', '/api/feed/sources', { newsletters: { query: 'from:me' } })).status, 400)
  assert.equal((await call('POST', '/api/feed/sources/youtube/auth', {})).status, 409)
})

test('the YouTube sign-in route returns the address to open, where Google sends him back, and lists accounts only when asked (#476 F1, N4)', async () => {
  const db = openFeedDatabase({ file: ':memory:' })
  const config = createSourcesConfig({ db })
  let listed = 0
  const youtube = {
    configured: () => true,
    listAccounts: async () => { listed += 1; return { accounts: [{ label: 'youtube', channel: 'Me', status: 'ok' }] } },
    startAuth: ({ label }) => ({ ok: true, label, authUrl: `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent('http://localhost:8787/youtube-oauth/callback')}&scope=youtube.readonly`, redirectHost: 'localhost', redirectPort: '8787' }),
    removeAccount: async () => ({ ok: true }),
  }
  const handler = createFeedSourcesHttpHandler({ config, feedOn: () => true, runs: () => ({}), youtube } as any)
  const call = async (method, path, body = null) => {
    const req: any = (async function* () { if (body) yield Buffer.from(JSON.stringify(body)) })()
    req.method = method
    req.url = path
    let status = 0
    let out = ''
    await handler(req, { writeHead: (st) => { status = st }, end: (b) => { out = b } } as any)
    return { status, body: out ? JSON.parse(out) : null }
  }
  const started = await call('POST', '/api/feed/sources/youtube/auth', { label: 'youtube' })
  assert.equal(started.status, 200)
  assert.equal(typeof started.body.authUrl, 'string')
  assert.match(started.body.authUrl, /^https:\/\/accounts\.google\.com\//)
  assert.equal(started.body.redirectHost, 'localhost')
  assert.equal(started.body.redirectPort, '8787')
  // Both clients read `authUrl` (the byte-shared sourcesApi.ts) and never a `url`.
  const { readFile } = await import('node:fs/promises')
  for (const f of ['../../web/src/components/settings/FeedSourcesSection.tsx', '../../mobile/src/features/settings/panes/FeedSourcesSection.tsx']) {
    const src = await readFile(new URL(f, import.meta.url), 'utf8')
    assert.match(src, /authUrl/, f)
    assert.doesNotMatch(src, /const \{ url \} = await startYoutubeAuth/, f)
  }
  await call('GET', '/api/feed/sources')
  await call('PUT', '/api/feed/sources', { rss: { on: true } })
  await call('PUT', '/api/feed/sources', { trending: { on: true } })
  assert.equal(listed, 1, 'toggling other sources does not ask Google again')
  assert.equal((await call('GET', '/api/feed/sources')).body.youtube.accounts[0].channel, 'Me')
  assert.equal(listed, 2)
})
