// Run with: node --test feed/taste/*.test.ts
//
// Taste training behind fakes: no agent, browser, network or real message is
// reached. Every message here is invented.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { openFeedDatabase } from '../db.ts'
import { createFeedService, FeedError } from '../service.ts'
import { TZ, at, fakeCurator, fakeFetch } from '../testing.ts'
import { CARD_TYPE_NAMES } from '../../web/src/feed/types.ts'
import { contextKey } from './contexts.ts'
import { buildTasteFiles, tasteDir, writeTasteFiles } from './files.ts'
import { BLOCK_END, BLOCK_START, acceptedSkillText, applyTasteSection, currentSection, normalizeSkillProposal, sha256 } from './proposal.ts'
import { SECTION_MAX, readDrafts, readSection, writingDraftsPrompt } from './prompts.ts'
import { createTasteService, TasteError } from './service.ts'
import { realSituations } from './situations.ts'
import { inboxApprovalRisk } from '../../auth/approval-routes.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const code = (e: unknown) => (e instanceof FeedError || e instanceof TasteError ? e.code : String(e))

/** A PNG header with a size, enough for sniffing and the card's aspect ratio. */
function png(width = 728, height = 480) {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8)
  b.write('IHDR', 12, 'latin1')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

// An invented message, with a phrase that must never leave the box.
const SECRET_PHRASE = 'purple giraffe lasagna thursday'
const NOW_DAY = '2026-12-11'

function invented(now: number) {
  return [
    { channel: 'imessage' as const, ref: 'msg-guid-1', text: `Hey, can we move ${SECRET_PHRASE} to next week? Let me know when works for you.`, senderName: 'Robin Example', at: now - 3_600_000 },
    { channel: 'email' as const, ref: 'gmail-1', text: 'Thanks so much for sending the quote over, really appreciate it.', senderName: 'Sam Sample', senderAddress: 'sam@client-example.com', at: now - 7_200_000 },
    { channel: 'email' as const, ref: 'gmail-2', text: 'Your receipt for order 1234 is attached, thanks for shopping.', senderName: 'Shop', senderAddress: 'noreply@shop-example.com', at: now - 7_200_000 },
  ]
}

function fakeRun() {
  const runs: { prompt: string; web: boolean; purpose: string }[] = []
  let n = 0
  const fn = async (prompt: string, opts: { web: boolean; purpose: string }) => {
    runs.push({ prompt, ...opts })
    n += 1
    if (opts.purpose === 'taste-design') {
      return JSON.stringify({ examples: [1, 2, 3].map((k) => ({ title: `Invented landing page ${n}-${k}`, pageUrl: `https://design-example.com/p/${n}-${k}`, imageUrl: `https://design-example.com/i/${n}-${k}.png`, site: 'design-example.com', notice: 'the hero type' })) })
    }
    if (opts.purpose === 'taste-variation') return JSON.stringify({ title: 'Tighter grid', changed: 'the spacing', html: '<!doctype html><html><body><div>Made-up product</div><script>alert(1)</script></body></html>' })
    if (opts.purpose === 'taste-writing') {
      const real = prompt.includes('you are not shown it')
      return JSON.stringify({ ...(real ? {} : { scenario: `Made-up situation ${n}`, incoming: `An invented message ${n}.` }), drafts: [`Sounds good, talk soon ${n}.`, `Works for me! Talk soon ${n}.`], differs: 'warmer' })
    }
    if (opts.purpose.startsWith('taste-proposal-')) return JSON.stringify({ section: '## Taste notes from the Feed\n\n- Prefers short replies.', why: 'He picked the shorter draft five times.' })
    return '{}'
  }
  return Object.assign(fn, { runs })
}

function setup({ tasteOn = true, feedOn = true, skillText = '---\nname: write-as-owner\n---\n\nWrite plainly.\n' } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  let now = at(NOW_DAY)
  const clock = () => now
  const db = openFeedDatabase({ file: ':memory:' })
  const run = fakeRun()
  const staged: any[] = []
  const log: any[] = []
  const skills = { design: 'design', writing: 'write-as-owner' }
  const files: Record<string, string> = { design: '---\nname: design\n---\n\nUse a grid.\n', 'write-as-owner': skillText }
  const taste = createTasteService({
    db, dataDir, now: clock, actionLog: { record: (e) => log.push(e) },
    run,
    readMessages: async () => invented(clock()),
    ownerAddresses: async () => ['owner@owner-example.com'],
    skillFile: async (slug) => (files[slug] != null ? { slug, path: `/nowhere/${slug}/SKILL.md`, text: files[slug] } : null),
    skills: async () => skills,
    stage: async (proposal) => { staged.push(proposal); return { id: `P${staged.length}` } },
    fetchImage: async () => ({ bytes: png(), ext: 'png' as const }),
    render: async () => png(728, 900),
  })
  const fetch = fakeFetch(clock)
  const cur = fakeCurator()
  const service = createFeedService({
    db, tz: TZ, now: clock, fetchImpl: fetch as any, curator: cur.curator, actionLog: { record: (e) => log.push(e) },
    readerFetch: async (url) => ({ title: 'T', site: 'example.com', url, blocks: [], minutes: 1 }),
    taste,
  })
  if (feedOn) service.updateSettings({ enabled: true })
  if (tasteOn) taste.setEnabled(true)
  return {
    db, dataDir, taste, service, run, staged, log, files, fetch, cur, clock,
    advance: (ms: number) => { now += ms },
    done: () => rmSync(dataDir, { recursive: true, force: true }),
  }
}

const tasteCards = (state) => state.editions.flatMap((e) => e.cards).filter((c) => c.type === 'design' || c.type === 'writing')

/** `n` made-up taste cards straight into the store, each with its pool item, for rating. */
function seedCards(h, type: 'design' | 'writing', n: number, extra: Record<string, any> = {}) {
  h.db.prepare("INSERT OR IGNORE INTO editions (id, day_key, seq, kind, prompt, curated, created_at) VALUES ('seed', '2000-01-01', 99, 'edition', NULL, 0, 1)").run()
  const ids = []
  for (let i = 0; i < n; i += 1) {
    const id = `seed-${type}-${h.db.prepare('SELECT COUNT(*) AS n FROM cards').get().n}`
    const data: Record<string, any> = type === 'design'
      ? { tasteId: `item-${id}`, origin: 'real', image: '/api/feed/taste/images/00000000-0000-0000-0000-000000000000.png', title: `Invented page ${i}`, site: 'design-example.com', ...extra }
      : { tasteId: `item-${id}`, origin: 'generated', channel: 'email', audience: 'client', situation: 'thanks', scenario: `Made-up ${i}`, incoming: `Invented ${i}.`, drafts: [{ id: 'a', text: `Skill draft ${i}` }, { id: 'b', text: `Variant ${i}` }], differs: 'warmer', ...extra }
    h.db.prepare("INSERT INTO taste_items (id, domain, origin, context, ref, data, status, created_at) VALUES (?, ?, ?, ?, NULL, ?, 'used', 1)")
      .run(`item-${id}`, type, data.origin, type === 'writing' ? contextKey(data.channel, data.audience) : null, JSON.stringify({ ...data, skillDraft: 'a' }))
    h.db.prepare("INSERT INTO cards (id, edition_id, position, type, data, created_at) VALUES (?, 'seed', ?, ?, ?, 1)").run(id, i, type, JSON.stringify(data))
    ids.push(id)
  }
  return ids
}

test('a fresh install has taste training off: nothing read, made, shown or written', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    const db = openFeedDatabase({ file: ':memory:' })
    const run = fakeRun()
    let read = 0
    const taste = createTasteService({ db, dataDir, run, readMessages: async () => { read += 1; return [] }, stage: async () => { throw new Error('never') } })
    assert.deepEqual(taste.settings(), { enabled: false })
    assert.equal(await taste.curatorStep(), '')
    assert.equal(await taste.prepare(), '')
    assert.equal(await taste.propose(), '')
    assert.deepEqual(taste.draftsFor('edition', NOW_DAY), [])
    assert.equal(run.runs.length, 0)
    assert.equal(read, 0, 'no message is read while it is off')
    assert.equal(existsSync(join(dataDir, 'feed-taste')), false)
  } finally { rmSync(dataDir, { recursive: true, force: true }) }
})

test('on, but with the Feed off: still nothing is made', async () => {
  const h = setup({ feedOn: false })
  try {
    assert.equal(await h.taste.curatorStep(), '')
    assert.equal(h.run.runs.length, 0)
    assert.deepEqual(h.taste.draftsFor('edition', NOW_DAY), [])
  } finally { h.done() }
})

test('the 4am step fills the pool; the day\'s edition shows two taste cards, a refresh one, a prompt none', async () => {
  const h = setup()
  try {
    const line = await h.taste.curatorStep()
    assert.match(line, /Taste cards: .*real design.*1 generated design/)
    const pool = h.taste.poolCounts()
    assert.ok(pool.design >= 2 && pool.writing === 3, JSON.stringify(pool))

    const first = await h.service.openEdition()
    assert.equal(tasteCards(first).length, 2)
    assert.deepEqual(tasteCards(first).map((c) => c.type).sort(), ['design', 'writing'])
    const edition = first.editions[0].cards
    assert.ok(edition.findIndex((c) => c.type === 'design' || c.type === 'writing') >= 3, 'not at the top of the edition')
    assert.equal(edition.at(-1).type === 'design' || edition.at(-1).type === 'writing', false)
    // What the skill-following draft was is kept in the pool, never on the card.
    for (const c of tasteCards(first)) assert.equal(c.data.skillDraft, undefined)

    h.fetch.next(); h.advance(31 * 60_000)
    const after = await h.service.refresh()
    assert.equal(tasteCards({ editions: [after.editions.at(-1)] }).length, 1)

  } finally { h.done() }
})

test('taste cards never make an edition: at 0 refreshes nothing more is shown', async () => {
  const h = setup()
  try {
    await h.taste.curatorStep()
    await h.service.openEdition()
    for (let i = 0; i < 5; i += 1) { h.fetch.next(); h.advance(31 * 60_000); await h.service.refresh() }
    await h.taste.curatorStep()
    const before = h.db.prepare("SELECT COUNT(*) AS n FROM cards WHERE type IN ('design', 'writing')").get().n
    const ready = h.taste.poolCounts()
    assert.ok(ready.design + ready.writing > 0, 'cards are waiting in the pool')
    await assert.rejects(h.service.refresh(), (e) => code(e) === 'NO_REFRESHES_LEFT')
    await h.service.openEdition()
    assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM cards WHERE type IN ('design', 'writing')").get().n, before)
    assert.deepEqual(h.taste.poolCounts(), ready, 'nothing was taken from the pool')
  } finally { h.done() }
})

test('a prompt edition carries no taste card', () => {
  const h = setup()
  try {
    h.db.prepare("INSERT INTO taste_items (id, domain, origin, context, ref, data, status, created_at) VALUES ('t1', 'writing', 'generated', 'email-client', NULL, ?, 'ready', 1)")
      .run(JSON.stringify({ channel: 'email', audience: 'client', situation: 'thanks', scenario: 'x', incoming: 'y', drafts: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }] }))
    assert.deepEqual(h.taste.draftsFor('prompt', NOW_DAY), [])
    assert.equal(h.taste.draftsFor('refresh', NOW_DAY).length, 1)
  } finally { h.done() }
})

test('designs are mostly real: a generated one only while generated ones are under 30%', () => {
  const h = setup()
  try {
    const add = (id, origin, status = 'ready') => h.db.prepare("INSERT INTO taste_items (id, domain, origin, context, ref, data, status, created_at, used_at) VALUES (?, 'design', ?, NULL, ?, ?, ?, 1, 1)")
      .run(id, origin, origin === 'real' ? `https://x.example/${id}` : null, JSON.stringify({ image: '/api/feed/taste/images/00000000-0000-0000-0000-000000000000.png', title: id }), status)
    for (let i = 0; i < 8; i += 1) add(`used-real-${i}`, 'real', 'used')
    for (let i = 0; i < 2; i += 1) add(`used-gen-${i}`, 'generated', 'used')
    add('real-ready', 'real')
    add('gen-ready', 'generated')
    // 2 of 10 shown were generated (20%): the generated one goes next.
    const [first] = h.taste.draftsFor('refresh', NOW_DAY).filter((d) => d.type === 'design')
    assert.equal(first.data.origin, 'generated')
    // Now 3 of 11 (27%) still under; add a used generated one to push it over.
    add('used-gen-x', 'generated', 'used')
    add('gen-ready-2', 'generated')
    h.db.prepare("UPDATE taste_items SET used_at = 2 WHERE status = 'used'").run()
    const next = h.taste.draftsFor('refresh', NOW_DAY).filter((d) => d.type === 'design')
    assert.equal(next[0]?.data.origin, 'real')
  } finally { h.done() }
})

test('ratings are checked, kept on the card, logged without the words typed, and rebuild the files', async () => {
  const h = setup()
  try {
    await h.taste.curatorStep()
    const state = await h.service.openEdition()
    const design = tasteCards(state).find((c) => c.type === 'design')
    const writing = tasteCards(state).find((c) => c.type === 'writing')
    assert.throws(() => h.taste.rate(design.id, 'verdict', 'love'), (e) => code(e) === 'INVALID_TASTE')
    assert.throws(() => h.taste.rate(design.id, 'pick', 'a'), (e) => code(e) === 'INVALID_TASTE')
    assert.throws(() => h.taste.rate(writing.id, 'region', { x: 0.5, y: 0.5 }), (e) => code(e) === 'INVALID_TASTE')
    assert.throws(() => h.taste.rate(design.id, 'region', { x: 2, y: 0.5 }), (e) => code(e) === 'INVALID_TASTE')
    assert.throws(() => h.taste.rate(state.editions[0].cards[0].id, 'verdict', 'up'), (e) => code(e) === 'NOT_TASTE')
    assert.throws(() => h.taste.rate('nope', 'verdict', 'up'), (e) => code(e) === 'CARD_NOT_FOUND')

    h.taste.rate(design.id, 'verdict', 'up')
    h.taste.rate(design.id, 'region', { x: 0.25, y: 0.1, note: 'the heading is too thin' })
    h.taste.rate(writing.id, 'pick', 'b')
    const noted = h.taste.rate(writing.id, 'note', 'too many exclamation marks for a client')
    assert.equal(noted.data.taste.pick, 'b')
    assert.equal(noted.data.taste.note, 'too many exclamation marks for a client')
    for (let i = 0; i < 7; i += 1) h.taste.rate(design.id, 'region', { x: 0.1, y: 0.1 })
    assert.throws(() => h.taste.rate(design.id, 'region', { x: 0.1, y: 0.1 }), (e) => code(e) === 'TOO_MANY_REGIONS')
    const rates = h.log.filter((e) => e.action === 'feed.taste.rate')
    assert.ok(rates.length >= 4)
    assert.ok(!JSON.stringify(rates).includes('exclamation'), 'the note text stays out of the action log')
    assert.ok(!JSON.stringify(rates).includes('heading is too thin'))
    const designFile = readFileSync(join(h.dataDir, 'feed-taste', 'design.md'), 'utf8')
    assert.match(designFile, /liked/)
    assert.match(designFile, /tapped 25% across, 10% down: "the heading is too thin"/)
    const writingFiles = readdirSync(join(h.dataDir, 'feed-taste', 'writing'))
    assert.equal(writingFiles.length, 1)
    assert.match(writingFiles[0], /^(imessage|email|teams)-(friend_family|colleague|manager|client)\.md$/)
    assert.equal(statSync(join(h.dataDir, 'feed-taste', 'design.md')).mode & 0o777, 0o600)
  } finally { h.done() }
})

test('taste files land only under the data folder', () => {
  const base = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    assert.equal(tasteDir(base, 'feed-taste'), join(base, 'feed-taste'))
    for (const bad of ['..', '../elsewhere', '/etc', '', '.', 'a/../../b']) assert.throws(() => tasteDir(base, bad), /under the data folder/, bad)
  } finally { rmSync(base, { recursive: true, force: true }) }
})

test('everything the taste service writes is under its data folder', async () => {
  const h = setup()
  try {
    await h.taste.curatorStep()
    const state = await h.service.openEdition()
    for (const c of tasteCards(state)) h.taste.rate(c.id, c.type === 'design' ? 'verdict' : 'pick', c.type === 'design' ? 'down' : 'a')
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]))
    const written = walk(h.dataDir)
    assert.ok(written.length >= 3)
    for (const f of written) assert.ok(relative(join(h.dataDir, 'feed-taste'), f).split('/')[0] !== '..', f)
    // A picture is served only by a name the store made.
    const name = tasteCards(state).find((c) => c.type === 'design').data.image.split('/').pop()
    assert.ok(h.taste.imagePath(name))
    assert.equal(h.taste.imagePath('../../feed.db'), null)
    assert.equal(h.taste.imagePath('x.png'), null)
  } finally { h.done() }
})

test('a received message\'s words never leave the box: not in a prompt, a proposal, the log or a taste file', async () => {
  const h = setup()
  try {
    await h.taste.curatorStep()
    const state = await h.service.openEdition()
    const real = tasteCards(state).find((c) => c.type === 'writing' && c.data.origin === 'real')
    assert.ok(real, 'a real situation became a card')
    // Shown to the owner on his own card, read from his own store.
    assert.match(real.data.incoming, new RegExp(SECRET_PHRASE))
    assert.equal(real.data.channel, 'imessage')
    assert.equal(real.data.audience, 'friend_family')
    assert.equal(real.data.situation, 'scheduling')
    for (let i = 0; i < 3; i += 1) h.taste.rate(real.id, 'pick', i % 2 ? 'a' : 'b')
    // His note under a real message echoes it; it stays on the box too.
    h.taste.rate(real.id, 'note', `say ${SECRET_PHRASE} works better next week`)
    for (const id of seedCards(h, 'writing', 4)) h.taste.rate(id, 'pick', 'b')
    h.advance(8 * 86_400_000)
    await h.taste.propose()
    assert.ok(h.staged.length >= 1, 'a proposal was staged')
    for (const r of h.run.runs) {
      assert.ok(!r.prompt.includes(SECRET_PHRASE), `prompt ${r.purpose} carries the message`)
      assert.ok(!r.prompt.includes('Robin'), `prompt ${r.purpose} carries the sender`)
    }
    assert.ok(!JSON.stringify(h.staged).includes(SECRET_PHRASE))
    assert.ok(!JSON.stringify(h.log).includes(SECRET_PHRASE))
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : [join(dir, d.name)]))
    for (const f of walk(join(h.dataDir, 'feed-taste'))) if (f.endsWith('.md')) assert.ok(!readFileSync(f, 'utf8').includes(SECRET_PHRASE), f)
    // The automated sender was skipped.
    assert.ok(!h.db.prepare("SELECT data FROM taste_items WHERE domain = 'writing'").all().some((r) => String(r.data).includes('receipt')))
  } finally { h.done() }
})

test('the code that handles received messages has no way out: no network module, no fetch', () => {
  const NETWORK = /from ['"](node:)?(http|https|http2|net|tls|dgram|dns|child_process|undici)(\/[^'"]*)?['"]|\bfetch\s*\(|XMLHttpRequest|WebSocket|['"]\.\.\/reader\.ts['"]|['"]\.\/images\.ts['"]/
  for (const file of ['situations.ts', 'files.ts', 'contexts.ts', 'prompts.ts', 'proposal.ts']) {
    const src = readFileSync(join(HERE, file), 'utf8')
    assert.doesNotMatch(src, NETWORK, `${file} can reach the network`)
  }
  // The service reaches out only through what it is handed; images.ts (public
  // pictures from the open web) is imported for its header readers only.
  const service = readFileSync(join(HERE, 'service.ts'), 'utf8')
  assert.doesNotMatch(service, /from ['"](node:)?(http|https|http2|net|tls|dgram|child_process|undici)['"]|\bfetch\s*\(|['"]\.\.\/reader\.ts['"]/)
  assert.match(service, /import \{ imageSize, pngSize \} from '\.\/images\.ts'/)
})

test('a real situation\'s prompt names the context and kind only', () => {
  const now = at(NOW_DAY)
  const [s] = realSituations(invented(now), { now, ownerAddresses: ['owner@owner-example.com'] })
  assert.equal(s.channel, 'imessage')
  const prompt = writingDraftsPrompt({ channel: s.channel, audience: s.audience, situation: s.situation, real: true, skill: 'Write plainly.', notes: '' })
  assert.ok(!prompt.includes(SECRET_PHRASE))
  assert.ok(!prompt.includes('Robin'))
  assert.match(prompt, /iMessage, replying to a friend or family member/)
  const groups = realSituations([{ ...invented(now)[0], group: true }], { now })
  assert.equal(groups.length, 0, 'group chats are skipped')
  const old = realSituations([{ ...invented(now)[0], at: now - 30 * 86_400_000 }], { now })
  assert.equal(old.length, 0, 'old messages are skipped')
  const [client] = realSituations([invented(now)[1]], { now, ownerAddresses: ['owner@owner-example.com'] })
  assert.equal(client.audience, 'client')
  const [colleague] = realSituations([{ ...invented(now)[1], senderAddress: 'pat@owner-example.com' }], { now, ownerAddresses: ['owner@owner-example.com'] })
  assert.equal(colleague.audience, 'colleague')
})

test('a writing context is keyed by its channel and audience, and design and writing are card types', () => {
  assert.equal(contextKey('teams', 'manager'), 'teams-manager')
  assert.ok(CARD_TYPE_NAMES.includes('design' as any) && CARD_TYPE_NAMES.includes('writing' as any))
})

test('Teams, never connected, is covered by made-up situations', async () => {
  const h = setup()
  try {
    for (let i = 0; i < 4; i += 1) {
      await h.taste.prepare()
      h.db.prepare("UPDATE taste_items SET status = 'used' WHERE domain = 'writing'").run()
    }
    const contexts = h.db.prepare("SELECT DISTINCT context FROM taste_items WHERE domain = 'writing' AND origin = 'generated'").all().map((r) => r.context)
    assert.ok(contexts.some((c) => String(c).startsWith('teams-')), contexts.join(','))
    const real = h.db.prepare("SELECT context FROM taste_items WHERE domain = 'writing' AND origin = 'real'").all().map((r) => r.context)
    assert.ok(real.every((c) => !String(c).startsWith('teams-')))
  } finally { h.done() }
})

test('a generated design is labelled generated and rendered with nothing but itself', async () => {
  const h = setup()
  let csp = ''
  let html = ''
  try {
    const db = h.db
    const taste = createTasteService({
      db, dataDir: h.dataDir, now: h.clock, run: h.run, fetchImage: null,
      render: async (page, policy) => { html = page; csp = policy; return png() },
    })
    await taste.prepare()
    const row = db.prepare("SELECT * FROM taste_items WHERE domain = 'design' AND origin = 'generated'").get()
    assert.ok(row)
    assert.equal(csp, "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:")
    assert.doesNotMatch(html, /<script/i)
    const [draft] = taste.draftsFor('refresh', NOW_DAY)
    assert.equal(draft.type, 'design')
    assert.equal(draft.data.origin, 'generated')
    assert.equal(draft.data.changed, 'the spacing')
  } finally { h.done() }
})

test('the weekly proposal is staged, never written, and waits a week and five ratings', async () => {
  const h = setup()
  try {
    await h.taste.curatorStep()
    assert.equal(h.staged.length, 0, 'nothing rated yet: no proposal')
    const state = await h.service.openEdition()
    const writing = tasteCards(state).find((c) => c.type === 'writing')
    // Changing his mind five times on one card is one rating, not five.
    for (let i = 0; i < 5; i += 1) h.taste.rate(writing.id, 'pick', i % 2 ? 'a' : 'b')
    await h.taste.propose()
    assert.equal(h.staged.length, 0, 'one card rated: no proposal')
    for (const id of seedCards(h, 'writing', 4)) h.taste.rate(id, 'pick', 'a')
    await h.taste.propose()
    assert.equal(h.staged.length, 1)
    const p = normalizeSkillProposal(h.staged[0])
    assert.equal(p.skill, 'write-as-owner')
    assert.equal(p.domain, 'writing')
    assert.equal(p.baseHash, sha256(h.files['write-as-owner']))
    assert.equal(h.files['write-as-owner'], '---\nname: write-as-owner\n---\n\nWrite plainly.\n', 'the skill is untouched')
    const proposals = h.run.runs.filter((r) => r.purpose.startsWith('taste-proposal-'))
    assert.equal(proposals.every((r) => r.web === false), true)
    // Not again within the week, even with more ratings.
    h.advance(60_000)
    for (const id of seedCards(h, 'writing', 6)) h.taste.rate(id, 'note', 'shorter please')
    await h.taste.propose()
    assert.equal(h.staged.length, 1)
    h.advance(7 * 86_400_000 + 1)
    await h.taste.propose()
    assert.equal(h.staged.length, 2)
  } finally { h.done() }
})

test('the accepted edit writes only Totem\'s block, and is refused if the skill changed', () => {
  const skill = '---\nname: design\n---\n\n# Design\n\nThe owner\'s own words.\n'
  const p = normalizeSkillProposal({ domain: 'design', skill: 'design', baseHash: sha256(skill), section: '## Taste notes from the Feed\n\n- Likes dense tables.', previous: '', why: 'x' })
  const once = acceptedSkillText(p, skill)
  assert.ok(once.startsWith(skill.trimEnd()), 'the owner\'s text is kept as it was')
  assert.ok(once.includes(`${BLOCK_START}\n## Taste notes from the Feed\n\n- Likes dense tables.\n${BLOCK_END}`))
  assert.equal(currentSection(once), '## Taste notes from the Feed\n\n- Likes dense tables.')
  // A second accept replaces the block in place.
  const twice = applyTasteSection(`${once}\nMore of his own words after.\n`, '## Taste notes from the Feed\n\n- Likes air.')
  assert.equal((twice.match(/totem-feed-taste:start/g) || []).length, 1)
  assert.match(twice, /More of his own words after\./)
  assert.match(twice, /Likes air/)
  assert.doesNotMatch(twice, /dense tables/)
  // Changed since proposed, or broken markers, or a marker in the section: refused.
  assert.throws(() => acceptedSkillText(p, `${skill}edited\n`), /changed after this proposal/)
  assert.throws(() => applyTasteSection(`${skill}${BLOCK_START}\n`, '## x'), /markers are broken/)
  assert.throws(() => normalizeSkillProposal({ ...p, section: '## x <!-- totem-feed-taste:end -->' }), /comment marker/)
  assert.throws(() => normalizeSkillProposal({ ...p, skill: '../etc' }), /missing its domain, skill/)
})

test('a skill proposal is high risk at the approval gate', () => {
  assert.equal(inboxApprovalRisk({ kind: 'skill' }, 'accept'), 'high')
})

test('taste files never quote what was received', () => {
  const files = buildTasteFiles([{
    type: 'writing', at: at(NOW_DAY),
    data: { origin: 'real', channel: 'email', audience: 'client', situation: 'thanks', incoming: SECRET_PHRASE, from: 'Robin', drafts: [{ id: 'a', text: 'Thanks!' }, { id: 'b', text: 'Thank you.' }], differs: 'warmer' },
    skillDraft: 'a', taste: { verdict: null, pick: 'b', note: null, regions: [] },
  }])
  const text = files.get(join('writing', 'email-client.md'))
  assert.ok(text)
  assert.ok(!text.includes(SECRET_PHRASE) && !text.includes('Robin'))
  assert.match(text, /picked the variant \(warmer\): "Thank you\."/)
})

/* ---------------------------------------------------------- council r1 */

test('the taste guardrails are protected from the change-Totem flow', async () => {
  const { classifyPath, GUARDED_LINE } = await import('../../dev/change.ts')
  for (const f of ['proposal', 'situations', 'files', 'images', 'prompts', 'service', 'http']) {
    assert.equal(classifyPath(`feed/taste/${f}.ts`)?.kind, 'protected', f)
  }
  for (const name of ['tasteSkillFile', 'tasteSkillSlug', 'queueInboxSkill', 'doQueueInboxSkill', 'readInboxSkill', 'readTasteMessages']) {
    assert.match(`const x = ${name}(y)`, GUARDED_LINE, name)
  }
})

test('after a pick the card names the variant by the letter it was shown under', () => {
  const h = setup()
  try {
    const [shownFirst] = seedCards(h, 'writing', 1)
    // seedCards puts the skill's draft first (skillDraft a): the variant is B.
    assert.equal(h.taste.rate(shownFirst, 'pick', 'a').data.variant, 'b')
    const [flipped] = seedCards(h, 'writing', 1)
    h.db.prepare('UPDATE taste_items SET data = json_set(data, \'$.skillDraft\', \'b\') WHERE id = ?').run(`item-${flipped}`)
    assert.equal(h.taste.rate(flipped, 'pick', 'a').data.variant, 'a')
    // Before the pick a client sees neither which is which nor the skill's side.
    const card = h.db.prepare('SELECT data FROM cards WHERE id = ?').get(seedCards(h, 'writing', 1)[0])
    assert.equal(JSON.parse(String(card.data)).variant, undefined)
    assert.equal(JSON.parse(String(card.data)).skillDraft, undefined)
    // The prompt asks for the variant alone, never by letter.
    const prompt = writingDraftsPrompt({ channel: 'email', audience: 'client', situation: 'thanks', real: false, skill: '', notes: '' })
    assert.match(prompt, /never naming either draft by letter/)
    assert.doesNotMatch(prompt, /how B differs from A/)
  } finally { h.done() }
})

test('a busy inbox still leaves room for a made-up context (Teams, a manager)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    const db = openFeedDatabase({ file: ':memory:' })
    const now = at(NOW_DAY)
    const run = fakeRun()
    const many = Array.from({ length: 6 }, (_, i) => ({ channel: 'imessage' as const, ref: `busy-${i}`, text: `Could you send me the photos from Saturday ${i}?`, senderName: 'Pat', senderAddress: '+15550100', at: now - i * 60_000 }))
    const taste = createTasteService({ db, dataDir, now: () => now, run, readMessages: async () => many, feedOn: () => true })
    taste.setEnabled(true)
    await taste.prepare()
    const origins = db.prepare("SELECT origin FROM taste_items WHERE domain = 'writing'").all().map((r) => r.origin)
    assert.equal(origins.length, 3)
    assert.equal(origins.filter((o) => o === 'generated').length, 1, origins.join(','))
  } finally { rmSync(dataDir, { recursive: true, force: true }) }
})

test('over many days of a busy inbox, the made-up context is still drawn now and then', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    const db = openFeedDatabase({ file: ':memory:' })
    let now = at(NOW_DAY)
    const clock = () => now
    // New real messages every day, so the real slots refill on every run.
    const daily = () => Array.from({ length: 4 }, (_, i) => ({ channel: 'imessage' as const, ref: `day-${now}-${i}`, text: `Can we move dinner to ${['Monday', 'Tuesday', 'Thursday', 'Friday'][i]}?`, senderName: 'Pat', senderAddress: '+15550100', at: now - (i + 1) * 60_000 }))
    const taste = createTasteService({ db, dataDir, now: clock, run: fakeRun(), readMessages: async () => daily(), feedOn: () => true })
    taste.setEnabled(true)
    // Each day: the 4am fill, then the day's edition and one refresh draw from the pool.
    const drawn: string[] = []
    for (let day = 0; day < 14; day++) {
      await taste.prepare()
      for (const kind of ['edition', 'refresh'] as const) {
        drawn.push(...taste.draftsFor(kind, `day-${day}`).filter((d) => d.type === 'writing').map((d) => d.data.origin))
      }
      now += 86_400_000
    }
    assert.ok(drawn.length >= 20, drawn.join(','))
    const made = drawn.filter((o) => o === 'generated').length
    assert.ok(made >= 2, `generated ${made} of ${drawn.length}: ${drawn.join(',')}`)
    assert.ok(drawn.filter((o) => o === 'real').length > made, drawn.join(','))
  } finally { rmSync(dataDir, { recursive: true, force: true }) }
})

test('Gmail snippets are read as text, and texts from machines are skipped', async () => {
  const { decodeEntities } = await import('./situations.ts')
  const now = at(NOW_DAY)
  assert.equal(decodeEntities('We&#39;re heading out &amp; thanks &quot;again&quot; &#x1F44B; &bogus;'), 'We\'re heading out & thanks "again" 👋 &bogus;')
  const found = realSituations([
    { channel: 'email', ref: 'e1', text: 'We&#39;re all set for the review on Friday, thanks!', senderName: 'Lee', senderAddress: 'lee@client-example.com', at: now - 1000 },
    { channel: 'imessage', ref: 's1', text: 'Your Example Bank verification code is 849201. Do not share it.', senderAddress: '+15550199', at: now - 1000 },
    { channel: 'imessage', ref: 's2', text: 'Hi there, your package is out for delivery today between 2 and 4.', senderAddress: '72975', at: now - 1000 },
    { channel: 'imessage', ref: 's3', text: 'Are you still coming over for dinner on Sunday?', senderAddress: '262966', at: now - 1000 },
    { channel: 'imessage', ref: 's4', text: 'Are you still coming over for dinner on Sunday?', senderName: 'Alex Example', senderAddress: '+15550123', at: now - 1000 },
  ], { now })
  assert.deepEqual(found.map((f) => f.text).sort(), ['Are you still coming over for dinner on Sunday?', 'We\'re all set for the review on Friday, thanks!'])
  assert.equal(found.find((f) => f.channel === 'email')?.situation, 'thanks')
  assert.equal(decodeEntities('Monday &mdash; or Tuesday&hellip; &ldquo;fine&rdquo;'), 'Monday — or Tuesday… “fine”')
  // A text message is what was typed: an ampersand word in it is left alone.
  const typed = realSituations([{ channel: 'imessage', ref: 't1', text: 'Is the R&amp;D lunch still on for Friday?', senderName: 'Alex Example', senderAddress: '+15550123', at: now - 1000 }], { now })
  assert.equal(typed[0]?.text, 'Is the R&amp;D lunch still on for Friday?')
})

test('a note under a real message stays out of the taste files, so out of every prompt', () => {
  const files = buildTasteFiles([
    { type: 'writing', at: at(NOW_DAY), data: { origin: 'real', channel: 'imessage', audience: 'friend_family', situation: 'scheduling', drafts: [{ id: 'a', text: 'Sure!' }, { id: 'b', text: 'Sure.' }] }, skillDraft: 'a', taste: { verdict: null, pick: 'a', note: `tell them ${SECRET_PHRASE}`, regions: [] } },
    { type: 'writing', at: at(NOW_DAY), data: { origin: 'generated', channel: 'imessage', audience: 'friend_family', situation: 'thanks', scenario: 'x', drafts: [{ id: 'a', text: 'Ta' }, { id: 'b', text: 'Thanks!' }] }, skillDraft: 'a', taste: { verdict: null, pick: 'b', note: 'warmer is better', regions: [] } },
  ])
  const text = files.get(join('writing', 'imessage-friend_family.md'))
  assert.ok(!text.includes(SECRET_PHRASE))
  assert.match(text, /a note \(kept on this box/)
  assert.match(text, /note: "warmer is better"/)
})

test('switching taste training off mid-run writes nothing, and verdicts are for designs only', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    const db = openFeedDatabase({ file: ':memory:' })
    const inner = fakeRun()
    let taste
    const run = async (prompt, opts) => { const out = await inner(prompt, opts); taste.setEnabled(false); return out }
    let reads = 0
    taste = createTasteService({ db, dataDir, now: () => at(NOW_DAY), run, readMessages: async () => { reads += 1; return invented(at(NOW_DAY)) }, fetchImage: async () => ({ bytes: png(), ext: 'png' as const }), render: async () => png(), feedOn: () => true })
    taste.setEnabled(true)
    await taste.prepare()
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM taste_items').get().n, 0)
    // Nothing more is asked of the model, and no message is read, once it is off.
    assert.equal(inner.runs.length, 1, JSON.stringify(inner.runs.map((r) => r.purpose ?? r)))
    assert.equal(reads, 0)
    const images = join(dataDir, 'feed-taste', 'images')
    assert.ok(!existsSync(images) || readdirSync(images).length === 0, 'no picture is left behind')
  } finally { rmSync(dataDir, { recursive: true, force: true }) }
  const h = setup()
  try {
    const [w] = seedCards(h, 'writing', 1)
    assert.throws(() => h.taste.rate(w, 'verdict', 'up'), (e) => code(e) === 'INVALID_TASTE')
  } finally { h.done() }
})

test('a proposal already waiting means no run and no new week', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'feed-taste-'))
  try {
    const h = setup()
    const run = fakeRun()
    let waiting: string | null = 'P9'
    const staged = []
    const taste = createTasteService({
      db: h.db, dataDir, now: h.clock, run, feedOn: () => true,
      skills: async () => ({ design: 'design', writing: null }),
      skillFile: async (slug) => ({ slug, path: '/nowhere/design/SKILL.md', text: '# Design\n' }),
      stage: async (p) => { staged.push(p); return { id: 'P10' } },
      openProposal: async () => waiting,
    })
    taste.setEnabled(true)
    for (const id of seedCards(h, 'design', 5)) taste.rate(id, 'verdict', 'up')
    assert.match(await taste.propose(), /already waiting \(P9\)/)
    assert.equal(run.runs.length, 0)
    assert.equal(h.db.prepare('SELECT COUNT(*) AS n FROM taste_proposals').get().n, 0)
    // Once he decides it, the next run proposes at once: the week was not restarted.
    waiting = null
    await taste.propose()
    assert.equal(staged.length, 1)
    h.done()
  } finally { rmSync(dataDir, { recursive: true, force: true }) }
})

test('the picture route: refused while the Feed is off, and a vanished file is a 404, not a crash', async () => {
  const { createServer } = await import('node:http')
  const { createTasteHttpHandler } = await import('./http.ts')
  let feed = false
  const fake = { imagePath: () => join(tmpdir(), `no-such-taste-image-${process.pid}.png`) }
  const handler = createTasteHttpHandler({ taste: fake, feedOn: () => feed })
  const server = createServer(async (req, res) => { if (!(await handler(req, res, new URL(req.url, 'http://x')))) { res.writeHead(500); res.end() } })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  try {
    const url = `http://127.0.0.1:${(server.address() as any).port}/api/feed/taste/images/00000000-0000-0000-0000-000000000000.png`
    const off = await fetch(url)
    assert.equal(off.status, 409)
    assert.equal(((await off.json()) as any).error.code, 'FEED_OFF')
    feed = true
    const gone = await fetch(url)
    assert.equal(gone.status, 404)
    assert.equal((await fetch(url)).status, 404, 'the server is still up')
  } finally { server.close() }
})

test('picture sizes are read from JPEG, GIF and WebP headers too', async () => {
  const { imageSize } = await import('./images.ts')
  const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x03, 0x58, 0x02])
  assert.deepEqual(imageSize(gif), { width: 800, height: 600 })
  // JPEG: SOI, an APP0 segment, then SOF0 with height 480, width 640.
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(imageSize(jpg), { width: 640, height: 480 })
  // Fill bytes (extra 0xFF) before a marker are allowed.
  const filled = Buffer.from([0xff, 0xd8, 0xff, 0xff, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0])
  assert.deepEqual(imageSize(filled), { width: 640, height: 480 })
  const webp = Buffer.alloc(30)
  webp.write('RIFF', 0, 'latin1'); webp.write('WEBP', 8, 'latin1'); webp.write('VP8X', 12, 'latin1')
  webp.writeUIntLE(1199, 24, 3); webp.writeUIntLE(799, 27, 3)
  assert.deepEqual(imageSize(webp), { width: 1200, height: 800 })
  assert.deepEqual(imageSize(png(728, 480)), { width: 728, height: 480 })
  assert.equal(imageSize(Buffer.from('not a picture')), null)
})

test('a writing context whose ratings are all gone loses its file, and nothing else is removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'taste-files-'))
  try {
    mkdirSync(join(dir, 'writing'), { recursive: true })
    writeFileSync(join(dir, 'writing', 'email-client.md'), 'old')
    writeFileSync(join(dir, 'writing', 'README.txt'), 'not ours')
    writeTasteFiles(dir, new Map([['design.md', '# Design'], [join('writing', 'teams-manager.md'), '# Teams']]))
    assert.deepEqual(readdirSync(join(dir, 'writing')).sort(), ['README.txt', 'teams-manager.md'])
    assert.equal(readFileSync(join(dir, 'design.md'), 'utf8'), '# Design')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a variant description that names a draft by letter or place is dropped, since the drafts are shuffled', () => {
  const reply = (differs: string) => JSON.stringify({ drafts: ['Sounds good.', 'Sounds good, thanks!'], differs })
  for (const bad of ['A leads with the answer; B softens it first', 'Draft B is warmer', 'the second one is shorter', 'warmer than the other', 'B, with a sign-off', 'adds a sign-off, unlike B', 'a is longer', 'the latter is curt']) {
    assert.equal(readDrafts(reply(bad), { real: true })?.differs, '', bad)
  }
  for (const good of ['warmer, with a sign-off', 'A warmer opening', 'shorter and more direct', 'ends with a question', 'uses a first-name greeting', 'puts the answer first and then thanks them']) {
    assert.equal(readDrafts(reply(good), { real: true })?.differs, good, good)
  }
})

test('a section that would pass only without its heading is refused, so it never fails at accept', () => {
  const near = '- x'.padEnd(SECTION_MAX - 10, 'y')
  assert.equal(readSection(JSON.stringify({ section: near })), null)
  const fits = readSection(JSON.stringify({ section: '- Prefers short replies.' }))
  assert.equal(fits?.section, '## Taste notes from the Feed\n\n- Prefers short replies.')
  assert.doesNotThrow(() => normalizeSkillProposal({ domain: 'writing', skill: 'write-as-owner', baseHash: sha256('x'), section: fits!.section, previous: '', why: 'w' }))
})
