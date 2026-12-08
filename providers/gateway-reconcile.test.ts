// Run with: node --test providers/gateway-reconcile.test.ts
//
// Which accounts the boot reconcile syncs again (#419). One real bridge moving every
// provider's config is in providers/mcp-sync.test.ts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { namesOldGateway, staleGatewayAccounts } from './gateway-reconcile.ts'

function checkouts(t) {
  const dir = mkdtempSync(join(tmpdir(), 'totem-gateway-reconcile-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const here = join(dir, 'totem')
  const other = join(dir, 'other')
  for (const c of [here, other]) {
    mkdirSync(c)
    writeFileSync(join(c, 'mcp-gateway.ts'), '')
    symlinkSync('mcp-gateway.ts', join(c, 'mcp-gateway.mjs'))
  }
  // The live checkout is reached through a link (~/projects/totem → ~/apps/totem).
  const link = join(dir, 'link')
  symlinkSync(here, link)
  return { here, other, link }
}

const run = (over: Partial<Parameters<typeof staleGatewayAccounts>[0]> & { configs: Record<string, string[] | null | Error>, sources?: Record<string, string> }) => {
  const { configs, sources = {}, ...rest } = over
  const calls: string[] = []
  return staleGatewayAccounts({
    mode: 'gateway',
    script: '/x/mcp-gateway.ts',
    checkout: '',
    accounts: Object.keys(configs).map((id) => ({ id })),
    configuredArgs: async ({ id }) => { calls.push(id); const c = configs[id]; if (c instanceof Error) throw c; return c },
    source: ({ id }) => sources[id] ?? `/cfg/${id}`,
    ...rest,
  }).then((ids) => ({ ids, calls }))
}

test('the old name of this checkout\'s gateway, through links, and nothing else', (t) => {
  const { here, other, link } = checkouts(t)
  assert.equal(namesOldGateway(['/usr/bin/node', join(link, 'mcp-gateway.mjs')], here), true)
  assert.equal(namesOldGateway([join(here, 'mcp-gateway.mjs')], link), true)
  assert.equal(namesOldGateway([join(here, 'mcp-gateway.ts')], here), false)
  assert.equal(namesOldGateway([join(other, 'mcp-gateway.mjs')], here), false)
  assert.equal(namesOldGateway([join(here, 'mcp-gateway.mjs')], join(here, 'gone')), false)
})

test('every account still on the old name is listed, judged by its own config', async (t) => {
  const { here, other } = checkouts(t)
  const old = ['node', join(here, 'mcp-gateway.mjs')]
  const { ids } = await run({
    checkout: here,
    configs: { codex: old, claude: old, moved: ['node', join(here, 'mcp-gateway.ts')], elsewhere: ['node', join(other, 'mcp-gateway.mjs')], none: null, unreadable: new Error('EACCES') },
  })
  assert.deepEqual(ids, ['codex', 'claude'])
})

test('two accounts sharing one config file are synced once', async (t) => {
  const { here } = checkouts(t)
  const old = ['node', join(here, 'mcp-gateway.mjs')]
  const { ids } = await run({ checkout: here, configs: { codex: old, codex_work: old, claude: old }, sources: { codex: '/h/.codex/config.toml', codex_work: '/h/.codex/config.toml' } })
  assert.deepEqual(ids, ['codex', 'claude'])
})

test('with MCP off, or the gateway script itself set to the old name, nothing is read or listed', async (t) => {
  const { here } = checkouts(t)
  const configs = { codex: ['node', join(here, 'mcp-gateway.mjs')] }
  for (const over of [{ mode: 'off' }, { script: join(here, 'mcp-gateway.mjs') }]) {
    const { ids, calls } = await run({ checkout: here, configs, ...over })
    assert.deepEqual(ids, [], JSON.stringify(over))
    assert.deepEqual(calls, [], JSON.stringify(over))
  }
})
