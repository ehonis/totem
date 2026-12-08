// Run with: node --test runner/build.test.ts
// The runner a computer gets is plain JavaScript (#407): the repository keeps it as
// TypeScript, and the desktop build and /api/hosts/runner.mjs strip the types.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runnerScript, stripTypes, RUNNER_SOURCE_FILE } from './build.ts'
import { createHostsHttp } from '../hosts/http.ts'

const BUILD = join(import.meta.dirname, 'build.ts')

async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'runner-build-'))
  try { return await fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('type syntax is blanked out, leaving a script plain Node runs', () => withDir((dir) => {
  const out = stripTypes('const n: number = 2\nfunction f(a: string): string { return a + n }\nconsole.log(f("x" as string))\n')
  assert.doesNotMatch(out, /: number|: string|as string/)
  assert.equal(out.split('\n').length, 4, 'line numbers stay put')
  writeFileSync(join(dir, 'a.mjs'), out)
  const r = spawnSync(process.execPath, ['--no-experimental-strip-types', join(dir, 'a.mjs')], { encoding: 'utf8' })
  assert.equal(r.stdout.trim(), 'x2', r.stderr)
}))

test('non-erasable syntax is refused rather than shipped', () => {
  assert.throws(() => stripTypes('enum E { A }\n'))
})

test('the build writes the runner as a plain .mjs that parses without type stripping', () => withDir((dir) => {
  const out = join(dir, 'nested', 'totem-runner.mjs')
  const r = spawnSync(process.execPath, [BUILD, out], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.doesNotMatch(r.stderr, /ExperimentalWarning/)
  const text = readFileSync(out, 'utf8')
  assert.equal(text, runnerScript())
  assert.match(text, /^#!\/usr\/bin\/env node/)
  const check = spawnSync(process.execPath, ['--no-experimental-strip-types', '--check', out], { encoding: 'utf8' })
  assert.equal(check.status, 0, check.stderr)
  assert.equal(spawnSync(process.execPath, [BUILD], { encoding: 'utf8' }).status, 2, 'no out file is a usage error')
}))

test('/api/hosts/runner.mjs serves the stripped runner under its .mjs name', async () => withDir(async (dir) => {
  const file = join(dir, 'totem-runner.ts')
  writeFileSync(file, 'const port: number = 1\nexport { port }\n')
  const http = createHostsHttp({ store: {}, hub: {}, send: () => assert.fail('no error expected'), runnerFile: file } as any)
  const res = { status: 0, headers: null, body: null, writeHead(status, headers) { this.status = status; this.headers = headers }, end(body) { this.body = body } }
  assert.equal(await http.handle({ method: 'GET' }, res, new URL('http://x/api/hosts/runner.mjs'), '/api/hosts/runner.mjs'), true)
  assert.equal(res.status, 200)
  assert.equal(String(res.body), stripTypes('const port: number = 1\nexport { port }\n'))
  assert.doesNotMatch(String(res.body), /: number/)
  assert.equal(res.headers['content-length'], res.body.length)
  assert.match(res.headers['content-disposition'], /filename="totem-runner\.mjs"/)
  assert.ok(RUNNER_SOURCE_FILE.endsWith('runner/totem-runner.ts'))
}))
