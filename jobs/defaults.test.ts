// Run with: node --test jobs/defaults.test.ts
//
// A fresh install is a blank canvas: nothing scheduled runs until its owner turns
// it on, and nothing shipped encodes one particular person's life. These checks
// read the shipped defaults (the seed job table in bridge.ts, the skill seeds and
// .env.example) the same way todos/prompt-surfaces.test.ts reads prompt text.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

function seedJobBlock() {
  const bridge = read('bridge.ts')
  const start = bridge.indexOf('const SEED_JOB_DEFS = {')
  const end = bridge.indexOf('\n}\n', start)
  assert.notEqual(start, -1, 'SEED_JOB_DEFS not found in bridge.ts')
  return bridge.slice(start, end)
}

// Local housekeeping for the task board. Both only apply the owner's own saved
// archive/retention preferences, which are off until set, and touch nothing
// outside the local database.
const ALWAYS_ON = new Set(['todo-maintenance', 'todo-archive'])

test('every shipped job is off unless an env flag or deliberate setup turns it on', () => {
  const block = seedJobBlock()
  const jobs = [...block.matchAll(/\n  '?([a-z-]+)'?: \{[\s\S]*?\n    enabled: ([^\n]+),/g)]
  assert.ok(jobs.length >= 10, `expected the seed jobs, found ${jobs.length}`)
  for (const [, id, enabled] of jobs) {
    if (ALWAYS_ON.has(id)) {
      assert.equal(enabled.trim(), 'true', id)
      continue
    }
    assert.match(
      enabled,
      /^isTruthyFlag\([A-Z_.a-z]+\)$/,
      `${id} must default to off on a fresh install (enabled: ${enabled})`,
    )
  }
})

test('the Feed Curator is seeded off and only an env flag turns it on', () => {
  const block = seedJobBlock()
  const m = block.match(/\n  'feed-curator': \{[\s\S]*?\n    enabled: ([^\n]+),/)
  assert.ok(m, 'feed-curator seed job missing')
  assert.equal(m[1].trim(), 'isTruthyFlag(FEED_CURATOR_ENABLED)')
  assert.match(read('bridge.ts'), /FEED_CURATOR_ENABLED = 'false'/)
})

test('Weekly Wrapped is seeded off, Sunday evening, and only an env flag turns it on', () => {
  const block = seedJobBlock()
  const m = block.match(/\n  'feed-wrapped': \{[\s\S]*?\n    enabled: ([^\n]+),\n    schedule: ([^\n]+),/)
  assert.ok(m, 'feed-wrapped seed job missing')
  assert.equal(m[1].trim(), 'isTruthyFlag(FEED_WRAPPED_ENABLED)')
  assert.match(m[2], /type: 'weekly'.*days: \[0\]/)
  assert.match(read('bridge.ts'), /FEED_WRAPPED_ENABLED = 'false'/)
})

test('.env.example switches no scheduled job on', () => {
  const env = read('.env.example')
  const on = env.split('\n').filter((l) => /^[A-Z_]+_(ENABLED|SYNC_ENABLED)=\s*(true|1|yes)\b/i.test(l))
  // Weather and news are data sources the brief reads, not schedules.
  assert.deepEqual(on.filter((l) => !/^(WEATHER|NEWS)_ENABLED=/.test(l)), [])
})

test('shipped skill seeds name no particular person, venture or employer', () => {
  const dir = join(ROOT, 'skills', 'seeds')
  for (const id of readdirSync(dir)) {
    const text = readFileSync(join(dir, id, 'SKILL.md'), 'utf8')
    assert.doesNotMatch(text, /\bEthan\b|venture: [A-Z]/i, `skills/seeds/${id}`)
  }
})
