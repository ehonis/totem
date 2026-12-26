// Run with: node --test connections/oauth.test.ts
// The rules every sign-in shares. What the routes do with them: providers/mcp-signin*.test.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CALLBACK_HEADERS, callbackKind, callbackPage, createSignInStates, errorCode, exchangeProblem, publicRedirect, readCallback, redirectInfo, withScheme } from './oauth.ts'

test('a state is claimed once, looked at for free, and gone after 15 minutes', () => {
  let now = 1_000
  const states = createSignInStates<{ id: string }>({ now: () => now })
  const a = states.issue({ id: 'a' })
  assert.match(a, /^[\w-]{32}$/)
  assert.notEqual(a, states.issue({ id: 'a' }))
  assert.equal(states.peek(a)!.id, 'a')
  assert.equal(states.claim(a)!.id, 'a')
  assert.equal(states.claim(a), null)
  assert.equal(states.claim('forged'), null)
  const b = states.issue({ id: 'b' })
  now += 15 * 60_000 - 1
  assert.ok(states.peek(b))
  now += 1
  assert.equal(states.peek(b), null)
  assert.equal(states.claim(b), null)
  const c = states.issue({ id: 'c' })
  const d = states.issue({ id: 'd' })
  states.drop((s) => s.id === 'c')
  assert.deepEqual([states.peek(c), states.peek(d)?.id], [null, 'd'])
})

test('only a plain https address is a public one', () => {
  const at = '/mcp-oauth/callback/wiki'
  assert.equal(publicRedirect('https://totem.example.com', at), `https://totem.example.com${at}`)
  assert.equal(publicRedirect('https://example.com:8443/totem/', at), `https://example.com:8443/totem${at}`)
  // Typed without a scheme it means https, as everywhere else.
  assert.equal(publicRedirect('totem.example.com', at), `https://totem.example.com${at}`)
  assert.equal(publicRedirect('totem.example.com:8443', at), `https://totem.example.com:8443${at}`)
  assert.equal(publicRedirect(' totem.example.com:8443/totem/ ', at), `https://totem.example.com:8443/totem${at}`)
  // But not this machine's own name, which only it can open.
  for (const url of ['localhost', 'localhost:8787', 'LOCALHOST:8787', 'totem.localhost:8787', '127.0.0.1:8787', '127.1', '0.0.0.0:8787', '[::1]:8787']) {
    assert.deepEqual([publicRedirect(url, at), withScheme(url)], ['', `http://${url}`])
  }
  for (const url of ['', 'not an address', 'me:pw@totem.example.com', 'ftp://totem.example.com', 'http://totem.example.com', 'http://localhost:8787', 'https://me:pw@totem.example.com', 'https://totem.example.com/?a=1', 'https://totem.example.com/#x', 'javascript:alert(1)']) assert.equal(publicRedirect(url, at), '', url)
  assert.deepEqual(redirectInfo('http://localhost:8787/x'), { redirectUri: 'http://localhost:8787/x', redirectHost: 'localhost', redirectPort: '8787', returns: false })
  assert.equal(redirectInfo(`https://totem.example.com${at}`).returns, true)
})

test('a pasted address is read wherever it points, and anything else is not one', () => {
  const read = (address: unknown) => { const r = readCallback(address); return r && [r.kind, r.path, r.query.get('state'), r.query.get('code')] }
  assert.deepEqual(read(' http://localhost:8787/mcp-oauth/callback?code=c%2F1&state=s \n'), ['mcp', '/mcp-oauth/callback', 's', 'c/1'])
  assert.deepEqual(read('localhost:8787/gcal-oauth/callback?state=s&code=c'), ['calendar', '/gcal-oauth/callback', 's', 'c'])
  assert.deepEqual(read('https://example.com/totem/mcp-oauth/callback/wiki?state=s&code=c'), ['mcp', '/mcp-oauth/callback/wiki', 's', 'c'])
  for (const x of [undefined, 7, {}, '', 'hello', 'https://example.com/', 'http://localhost:8787/?next=/mcp-oauth/callback', 'http://localhost/mcp-oauth/callback/a/b', 'http://localhost/drive-oauth/callback/x', `http://localhost/mcp-oauth/callback?code=${'x'.repeat(20_000)}`]) assert.equal(read(x), null, String(x).slice(0, 80))
  for (const path of ['/mcp-oauth/callback/', '/mcp-oauth/callbackx', '/MCP-oauth/callback', '/api/mcp-oauth/callback', '/mcp']) assert.equal(callbackKind(path), null, path)
})

test('what a service sent back is never repeated but for a plain error code', () => {
  assert.equal(errorCode('access_denied'), 'access_denied')
  for (const x of ['the code c-123 is bad', '<b>', 'x'.repeat(41), 7, undefined]) assert.equal(errorCode(x), '', String(x))
  assert.match(exchangeProblem(400, { error: 'invalid_grant', error_description: 'code c-123' }), /HTTP 400, invalid_grant\)/)
  assert.doesNotMatch(exchangeProblem(400, { error: 'invalid_grant', error_description: 'code c-123' }), /c-123/)
  assert.match(exchangeProblem(502, null), /HTTP 502\)/)
})

test('the last page is kept nowhere, tells nobody where it was, and shows text as text', () => {
  assert.equal(CALLBACK_HEADERS['cache-control'], 'no-store')
  assert.equal(CALLBACK_HEADERS['referrer-policy'], 'no-referrer')
  assert.match(CALLBACK_HEADERS['content-security-policy'], /default-src 'none'/)
  const page = callbackPage({ ok: false, message: '<img src=x>&"' })
  assert.match(page, /&#60;img src=x&#62;&#38;&#34;/)
  assert.doesNotMatch(page, /<(img|script|a|link)\b/)
})
