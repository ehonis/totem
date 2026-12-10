import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeWritingSkill, writingDraftBlock, writingRule } from './writing.ts'

const skill = { slug: 'write-like-me', path: '/home/o/.claude/skills/write-like-me/SKILL.md', body: 'No em dashes. Short sentences.' }

test('a writing skill setting is a slug or nothing', () => {
  assert.equal(normalizeWritingSkill('write-like-me'), 'write-like-me')
  assert.equal(normalizeWritingSkill(' /Write-Like-Me '), 'write-like-me')
  assert.equal(normalizeWritingSkill(''), '')
  assert.equal(normalizeWritingSkill(null), '')
  assert.equal(normalizeWritingSkill(42), '')
  assert.equal(normalizeWritingSkill('../etc/passwd'), '')
  assert.equal(normalizeWritingSkill('a b'), '')
  assert.equal(normalizeWritingSkill('x'.repeat(81)), '')
})

test('the chat rule names the file and leaves the text out', () => {
  const rule = writingRule(skill)
  assert.match(rule, /^WRITING AS THE OWNER\./)
  assert.ok(rule.includes('/write-like-me'))
  assert.ok(rule.includes(skill.path))
  assert.ok(!rule.includes(skill.body))
  assert.match(rule, /email/)
  assert.match(rule, /own words in the request win/)
})

test('a run that cannot open the file gets the text', () => {
  const rule = writingRule(skill, { inline: true })
  assert.ok(rule.includes(skill.body))
  assert.ok(rule.includes('<skill name="write-like-me">'))
  assert.ok(!rule.includes(skill.path), 'a run that cannot open files is not sent a path')
  assert.ok(!rule.includes('Before you write the first draft, read'))
})

test('a long skill pasted loses the catalog’s read-the-rest pointer', () => {
  const long = { ...skill, body: `Rules.\n\n[…cut here; read the rest from ${skill.path}]` }
  for (const text of [writingRule(long, { inline: true }), writingDraftBlock(long)]) {
    assert.ok(!text.includes(skill.path))
    assert.match(text, /the rest of the skill is cut here/)
  }
})

test('a resumed session is reminded, not sent the text again', () => {
  const rule = writingRule(skill, { given: true })
  assert.ok(!rule.includes(skill.body))
  assert.match(rule, /given earlier in this chat/)
})

test('a run on another computer reads the file with the named tool', () => {
  assert.ok(writingRule(skill, { via: 'server_read' }).includes(`read ${skill.path} with server_read`))
})

test('no skill, no rule', () => {
  assert.equal(writingRule(null), '')
  assert.equal(writingRule({}), '')
  assert.equal(writingDraftBlock(null), '')
  assert.equal(writingDraftBlock({ slug: 'x', body: '' }), '')
})

test('the Messages draft carries the text and keeps the thread’s register', () => {
  const block = writingDraftBlock(skill)
  assert.ok(block.includes(skill.body))
  assert.match(block, /text message/)
  assert.match(block, /this thread wins/)
})
