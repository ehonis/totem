// The Fleet screens draw figures with `Num` (the app's type, digits of one width) and
// sentence-case labels. Monospace is only for a process's command.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const here = new URL('./', import.meta.url)
const screens = readdirSync(here).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(new URL(f, here), 'utf8')).join('\n')

test('Fleet keeps monospace for a process’s command and shouts no label', () => {
  const mono = screens.split('\n').filter((line) => /<\w+[^>]*\smono[\s>]/.test(line))
  assert.equal(mono.length, 1, mono.join('\n'))
  assert.match(mono[0], /p\.cmd/)
  assert.doesNotMatch(screens, /textTransform/)
  assert.match(screens, /export function Num[\s\S]{0,160}tabular-nums/)
})
