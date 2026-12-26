import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dropCommentValues } from './env-comments.ts'

test('a setting that is only a comment is dropped, and real values stay', () => {
  const env = {
    BRIDGE_SECRET: '# a comment, as Docker Compose passes it',
    OPENCODE_MODEL: '  # another',
    PORT_NOTE: '8787 # kept',
    HASH_SECRET: '#x9f',
    PS1: '# ',
    EMPTY: '',
  }
  assert.deepEqual(dropCommentValues(env), ['BRIDGE_SECRET', 'OPENCODE_MODEL'])
  assert.deepEqual(env, { PORT_NOTE: '8787 # kept', HASH_SECRET: '#x9f', PS1: '# ', EMPTY: '' })
})

test('.env.example has no comment after an empty value', () => {
  const lines = readFileSync(new URL('../.env.example', import.meta.url), 'utf8').split('\n')
  assert.deepEqual(lines.filter((line) => /^[A-Z][A-Z0-9_]*=\s*#\s/.test(line)), [])
})

test('bridge.ts cleans its environment before any other module loads', () => {
  const first = readFileSync(new URL('../bridge.ts', import.meta.url), 'utf8').split('\n').find((line) => line.startsWith('import '))
  assert.match(first, /'\.\/auth\/env-comments\.ts'/)
})
