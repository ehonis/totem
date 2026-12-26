// Run with `node --test mobile/src/lib/connections/*.test.ts` (also in the root test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readCallback } from '../../../../connections/oauth.ts'
import { finishPasted, isCallback } from './callback.ts'

const LOCAL = 'http://localhost:8787/mcp-oauth/callback?code=c&state=s'
const gone = Object.assign(new Error('not found'), { status: 404 })
const run = async (pasted: string, answer: { ok: boolean; message: string } | Error) => {
  const loaded: string[] = []
  let asked = 0
  const result = await finishPasted(pasted, {
    ask: async () => { asked++; if (answer instanceof Error) throw answer; return answer },
    load: async (path) => { loaded.push(path); return { ok: true, status: 200, html: '<p>ok</p>' } },
  })
  return { result, asked, loaded }
}

test('a pasted address goes to the bridge, whose answer is shown', async () => {
  const no = { ok: false, message: 'That address is from a different sign-in.' }
  assert.deepEqual(await run(LOCAL, no), { result: no, asked: 1, loaded: [] })
  for (const url of ['https://totem.example.com/mcp-oauth/callback/team-wiki?code=c&state=s', 'https://example.com/totem/drive-oauth/callback?code=c&state=s']) {
    assert.equal((await run(url, { ok: true, message: '' })).result.ok, true, url)
  }
})

test('a bridge without that route has the page loaded on it, as before', async () => {
  const { result, loaded } = await run(LOCAL, gone)
  assert.equal(result.ok, true)
  assert.deepEqual(loaded, ['/mcp-oauth/callback?code=c&state=s'])
})

test('takes what the bridge, and so the dashboard’s paste box, takes', async () => {
  for (const [url, ok] of [
    [LOCAL, true], ['localhost:8787/mcp-oauth/callback?code=c&state=s', true], [' totem.example.com/totem/mcp-oauth/callback/wiki?code=c&state=s \n', true],
    ['http://localhost:8787/mcp-oauth/call\nback?code=c&state=s', true],
    ['localhost:8787', false], ['/mcp-oauth/callback?code=c', false], ['example.com/?next=/mcp-oauth/callback', false], ['localhost/drive-oauth/callback/x', false],
  ] as const) assert.deepEqual([isCallback(url), !!readCallback(url)], [ok, ok], url)
  // An older bridge loads the same page for it.
  assert.deepEqual((await run('localhost:8787/mcp-oauth/callback?code=c&\nstate=s', gone)).loaded, ['/mcp-oauth/callback?code=c&state=s'])
})

test('nothing but a sign-in page is sent or loaded, and only a missing route falls back', async () => {
  for (const url of ['', 'hello', 'https://example.com/', 'http://localhost:8787/api/mcp/remove?x=/mcp-oauth/callback', 'http://localhost:8787/mcp-oauth/callback/../../api/x']) {
    const { result, asked, loaded } = await run(url, gone)
    assert.equal(result.ok, false, url)
    assert.deepEqual([asked, loaded], [0, []], url)
  }
  assert.deepEqual((await run('https://example.com/x/mcp-oauth/callback?code=c', gone)).loaded, [])
  const down = await run(LOCAL, new Error('offline'))
  assert.deepEqual([down.result, down.loaded], [{ ok: false, message: 'offline' }, []])
})
