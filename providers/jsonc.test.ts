import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJsonc } from './jsonc.ts'

test('comments and trailing commas go, and strings are left as they are', () => {
  assert.deepEqual(parseJsonc(`\uFEFF// top
{
  "model": "a/b", // the model
  /* off for now, "x": 1, */
  "permission": { "src/**/*.ts": "allow", "say": "a \\"quoted\\" // word, ]" },
  "watcher": { "ignore": ["**/dist/**", "**/node_modules/**",], },
  "url": "https://example.com/x", // last
}`), {
    model: 'a/b',
    permission: { 'src/**/*.ts': 'allow', say: 'a "quoted" // word, ]' },
    watcher: { ignore: ['**/dist/**', '**/node_modules/**'] },
    url: 'https://example.com/x',
  })
  for (const bad of ['{"a": 1', '{"a": "x}', '{"a" 1}', '']) assert.throws(() => parseJsonc(bad))
})
