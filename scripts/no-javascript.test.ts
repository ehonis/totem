// Run with: node --test scripts/no-javascript.test.ts
//
// Totem is TypeScript throughout since #420: the server, the dashboard, the iPhone
// and desktop apps, their scripts and config, and the friend's share page (served
// with its types stripped). No JavaScript source is tracked anywhere in the repo,
// symlinks included. Build output (web/dist, the runner a computer downloads, the
// desktop build's copy of it) is generated and never tracked.
//
// A file that truly has to be JavaScript (generated or vendored, with no TypeScript
// form) goes in ALLOWED with the reason, and nothing else does.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

const REPO = dirname(import.meta.dirname)

/** Tracked path → why it is JavaScript. */
export const ALLOWED: Record<string, string> = {}

/** .js, .mjs, .cjs and .jsx, in any case. */
export const isJavaScript = (path: string) => /\.[cm]?jsx?$/i.test(path)

/**
 * Every tracked path, or null in a copy with no git history (a release tarball).
 * A checkout whose git fails throws rather than passing quietly, and CI always
 * has a checkout.
 */
function tracked(): string[] | null {
  if (!existsSync(join(REPO, '.git')) && !process.env.CI) return null
  return execFileSync('git', ['-C', REPO, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean)
}

test('which names count as JavaScript', () => {
  for (const p of ['bridge.mjs', 'a/b.js', 'c.cjs', 'App.JSX', 'x.Mjs']) assert.equal(isJavaScript(p), true, p)
  for (const p of ['bridge.ts', 'a.json', 'b.jsonc', 'c.mts', 'web/src/App.tsx', 'notes.js.md', 'jsx']) assert.equal(isJavaScript(p), false, p)
})

test('every ALLOWED entry says why it must stay JavaScript', () => {
  for (const [path, why] of Object.entries(ALLOWED)) assert.ok(typeof why === 'string' && why.trim(), `ALLOWED['${path}'] needs its reason`)
})

test('no JavaScript source is tracked, outside the allowlist', (t) => {
  const files = tracked()
  if (!files) return t.skip('not a git checkout')
  const found = files.filter(isJavaScript)
  assert.deepEqual(found.filter((p) => !(p in ALLOWED)), [], 'write it in TypeScript, or add it to ALLOWED in scripts/no-javascript.test.ts with the reason it must stay JavaScript')
  // An entry for a file that is gone is dropped, so the list stays the truth.
  assert.deepEqual(Object.keys(ALLOWED).filter((p) => !found.includes(p)), [], 'ALLOWED names a file that is not tracked')
})
