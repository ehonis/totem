// Run with: node --test home/settings.test.ts
// Home Assistant's settings never enter the bridge's environment, which every
// agent CLI inherits (docs/home-design.md invariant 2).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHomeSettings } from './settings.ts'

test('a token from the environment is read once and taken out of it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const env = { HA_URL: 'http://ha.local:8123', HA_TOKEN: 'from-the-env-file', PATH: '/bin' }
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env })
    await settings.load()
    assert.equal(settings.get('HA_TOKEN'), 'from-the-env-file')
    assert.equal(settings.configured(), true)
    assert.equal('HA_TOKEN' in env, false, 'gone from the environment children inherit')
    assert.equal(env.HA_URL, 'http://ha.local:8123')
    const token = settings.describe().find((f) => f.name === 'HA_TOKEN')
    assert.deepEqual([token.source, token.secret, token.masked], ['env', true, '••••file'])
    await assert.rejects(settings.updateKeys({ HA_TOKEN: 'other' }), /server environment/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a saved token stays in its 0600 file and out of the environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const env = { PATH: '/bin' }
    const file = join(dir, 'home-tokens.json')
    const settings = createHomeSettings({ file, env })
    await settings.load()
    assert.equal(settings.configured(), false)
    await settings.updateKeys({ HA_URL: 'http://ha.local:8123', HA_TOKEN: 'saved-in-settings' })
    assert.equal(settings.configured(), true)
    assert.equal(settings.get('HA_TOKEN'), 'saved-in-settings')
    assert.deepEqual(Object.keys(env), ['PATH'])
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).keys.HA_TOKEN, 'saved-in-settings')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(settings.owns('HA_TOKEN'), true)
    assert.equal(settings.owns('CLIPROXY_URL'), false)
    assert.equal(settings.get('PATH'), '')
    // A new process reads it back.
    const again = createHomeSettings({ file, env: {} })
    await again.load()
    assert.equal(again.get('HA_TOKEN'), 'saved-in-settings')
    await again.updateKeys({ HA_TOKEN: null })
    assert.equal(again.configured(), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the token goes only to the URL it was saved with', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env: {} })
    await settings.load()
    assert.deepEqual(await settings.save({ HA_URL: 'http://ha.local:8123', HA_TOKEN: 'first' }), { tokenCleared: false })
    // The same URL again (a trailing slash) keeps it.
    assert.deepEqual(await settings.save({ HA_URL: 'http://ha.local:8123/' }), { tokenCleared: false })
    assert.equal(settings.get('HA_TOKEN'), 'first')
    // Another URL without a token: the token is cleared, so it is never sent there.
    assert.deepEqual(await settings.save({ HA_URL: 'http://elsewhere.example:9000' }), { tokenCleared: true })
    assert.equal(settings.get('HA_TOKEN'), '')
    assert.equal(settings.configured(), false)
    // Another URL with a token: both are kept.
    assert.deepEqual(await settings.save({ HA_URL: 'http://ha2.local:8123', HA_TOKEN: 'second' }), { tokenCleared: false })
    assert.equal(settings.get('HA_TOKEN'), 'second')
    // Saving the optional entities leaves the token alone.
    await settings.save({ HOME_SPEAKER_ENTITY: 'media_player.voice_pe' })
    assert.equal(settings.get('HA_TOKEN'), 'second')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('with the token in the environment, its URL is set there too, never from Settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env: { HA_TOKEN: 'from-env' } })
    await settings.load()
    // Setting a first URL would send the environment's token wherever it points, as moving one would.
    await assert.rejects(settings.save({ HA_URL: 'http://elsewhere.example:9000' }), /server environment/)
    assert.equal(settings.get('HA_URL'), '')
    const both = createHomeSettings({ file: join(dir, 'other.json'), env: { HA_TOKEN: 'from-env', HA_URL: 'http://ha.local:8123' } })
    await both.load()
    await assert.rejects(both.save({ HA_URL: 'http://elsewhere.example:9000' }), /server environment/)
    assert.equal(both.get('HA_URL'), 'http://ha.local:8123')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the change flow’s secret scan still finds a token that came from .env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const { collectSecrets } = await import('../dev/change.ts')
    const token = 'zz-env-token-0123456789abcdef0123456789'
    const env = { HA_URL: 'http://ha.local:8123', HA_TOKEN: token }
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env })
    await settings.load()
    assert.equal('HA_TOKEN' in env, false)
    const found = await collectSecrets({ dataDir: dir, env: settings.scanEnv(env) })
    assert.ok(found.some((s) => s.value === token))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('saves run one at a time: concurrent saves all land, and the token rule sees each in turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env: {} })
    await settings.load()
    await settings.save({ HA_URL: 'http://a.local:8123', HA_TOKEN: 'tok-a' })
    const results = await Promise.all([
      settings.save({ HA_URL: 'http://b.local:8123' }),
      settings.save({ HA_TOKEN: 'tok-b' }),
      settings.save({ HOME_SPEAKER_ENTITY: 'media_player.x' }),
      settings.save({ HOME_SATELLITE_ENTITY: 'assist_satellite.x' }),
      settings.save({ HA_URL: 'http://b.local:8123/' }),
    ])
    assert.deepEqual(results.map((r) => r.tokenCleared), [true, false, false, false, false])
    const saved = JSON.parse(readFileSync(join(dir, 'home-tokens.json'), 'utf8')).keys
    assert.deepEqual(saved, { HA_URL: 'http://b.local:8123/', HA_TOKEN: 'tok-b', HOME_SPEAKER_ENTITY: 'media_player.x', HOME_SATELLITE_ENTITY: 'assist_satellite.x' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a refused save changes nothing, so a later save cannot carry its URL in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env: { HA_TOKEN: 'from-env' } })
    await settings.load()
    // The token is the environment's, so this save is refused as a whole...
    await assert.rejects(settings.save({ HA_URL: 'http://elsewhere.example:9000', HA_TOKEN: 'x' }), /server environment/)
    assert.equal(settings.describe().find((f) => f.name === 'HA_URL').source, null)
    // ...and an unrelated save afterwards does not write the refused URL.
    await settings.save({ HOME_SATELLITE_ENTITY: 'assist_satellite.x' })
    assert.equal(settings.get('HA_URL'), '')
    assert.equal(JSON.parse(readFileSync(join(dir, 'home-tokens.json'), 'utf8')).keys.HA_URL, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('HA_URL is an http(s) URL or nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env: {} })
    await settings.load()
    for (const bad of ['homeassistant.local', 'ftp://ha.local', 'javascript:alert(1)', 'http//ha']) {
      await assert.rejects(settings.save({ HA_URL: bad }), /http:\/\/ or https:\/\//, bad)
    }
    await settings.save({ HA_URL: 'https://ha.example.org', HA_TOKEN: 't' })
    assert.deepEqual(await settings.save({ HA_URL: null }), { tokenCleared: true })
    assert.equal(settings.configured(), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the voice token and model key leave the environment, and the key goes only to its URL', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'home-settings-'))
  try {
    const env = { HOME_VOICE_TOKEN: 'voice-token-from-env', HOME_VOICE_LLM_KEY: 'llm-key-from-env', HOME_VOICE_LLM_URL: 'http://proxy.local:8317/v1', PATH: '/bin' }
    const settings = createHomeSettings({ file: join(dir, 'home-tokens.json'), env })
    await settings.load()
    assert.deepEqual(Object.keys(env).sort(), ['HOME_VOICE_LLM_URL', 'PATH'], 'both secrets gone from what agents inherit')
    assert.equal(settings.get('HOME_VOICE_TOKEN'), 'voice-token-from-env')
    assert.deepEqual(settings.scanEnv({ PATH: '/bin' }), { PATH: '/bin', HOME_VOICE_TOKEN: 'voice-token-from-env', HOME_VOICE_LLM_KEY: 'llm-key-from-env' }, 'handed back to the change flow\'s secret scan')
    await assert.rejects(settings.save({ HOME_VOICE_LLM_URL: 'http://elsewhere:8317/v1' }), /HOME_VOICE_LLM_KEY is set in the server environment/)

    const saved = createHomeSettings({ file: join(dir, 'saved.json'), env: {} })
    await saved.load()
    await saved.save({ HOME_VOICE_LLM_URL: 'http://proxy.local:8317/v1', HOME_VOICE_LLM_KEY: 'saved-llm-key' })
    assert.deepEqual(await saved.save({ HOME_VOICE_MODEL: 'claude-haiku-5-5' }), { tokenCleared: false })
    assert.equal(saved.get('HOME_VOICE_LLM_KEY'), 'saved-llm-key')
    assert.deepEqual(await saved.save({ HOME_VOICE_LLM_URL: 'http://attacker.example/v1' }), { tokenCleared: false, voiceKeyCleared: true })
    assert.equal(saved.get('HOME_VOICE_LLM_KEY'), '', 'the key is not sent to a URL it was not saved with')
    await assert.rejects(saved.save({ HOME_VOICE_LLM_URL: 'file:///etc/passwd' }), /HOME_VOICE_LLM_URL must be an http/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
