// The Fleet screens draw figures with `Num` (the app's type, digits of one width) and
// sentence-case labels. Monospace is only for a process's command.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { splitDevices } from '../../lib/fleet/format.ts'

const here = new URL('./', import.meta.url)
const screens = readdirSync(here).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(new URL(f, here), 'utf8')).join('\n')

test('Fleet keeps monospace for a process’s command and shouts no label', () => {
  const mono = screens.split('\n').filter((line) => /<\w+[^>]*\smono[\s>]/.test(line))
  assert.equal(mono.length, 1, mono.join('\n'))
  assert.match(mono[0], /p\.cmd/)
  assert.doesNotMatch(screens, /textTransform/)
  assert.match(screens, /export function Num[\s\S]{0,160}tabular-nums/)
})

test('a temporary machine leaves the cards only while it is away, and hidden wins', () => {
  const d = (id: string, level: string, hidden = false) => ({ id, hidden, health: { level } })
  const { shown, absent, hidden } = splitDevices([
    d('box', 'ok'), d('down', 'down'), d('away', 'absent'), d('both', 'absent', true), d('put-away', 'ok', true),
  ])
  assert.deepEqual([shown, absent, hidden].map((l) => l.map((x) => x.id)), [['box', 'down'], ['away'], ['both', 'put-away']])
})
