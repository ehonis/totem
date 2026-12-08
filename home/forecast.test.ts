// Run with: node --test home/forecast.test.ts
//
// service.forecast(): the one fixed read outside the allowlist. It reads a single
// canonical weather entity's forecast through weather.get_forecasts and writes
// nothing; the generic call path still refuses every weather service.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeClient } from './client.ts'
import { createHomeService } from './service.ts'
import { startFakeHa } from './testing/fake-ha.ts'

let fake
let client
let service
before(async () => {
  fake = await startFakeHa()
  fake.addEntity({ entity_id: 'weather.home', state: 'cloudy', attributes: { friendly_name: 'Home', temperature: 54, temperature_unit: '°F' } })
  fake.onService('weather.get_forecasts', (data) => ({
    [data.entity_id]: {
      forecast: [
        { datetime: '2026-11-27T12:00:00+00:00', condition: 'rainy', temperature: 58, templow: 44, precipitation_probability: 80, cloud_coverage: 90, apparent_temperature: 55, uv_index: 2 },
        { datetime: '2026-11-28T12:00:00+00:00', condition: 'sunny', temperature: 61, templow: 40 },
      ],
    },
  }))
  client = createHomeClient({ url: () => fake.url, token: () => fake.token, backoff: { min: 20, max: 80 }, pingEveryMs: 0 })
  service = createHomeService({ client, registryDebounceMs: 10 })
  await service.start()
})
after(async () => {
  await service.stop()
  await fake.close()
})

test('a forecast is read from one weather entity, with only the forecast fields', async () => {
  const before = fake.commands.length
  const out = await service.forecast('weather.home', 'daily')
  assert.deepEqual(out, {
    entityId: 'weather.home',
    type: 'daily',
    forecast: [
      { datetime: '2026-11-27T12:00:00+00:00', condition: 'rainy', temperature: 58, templow: 44, precipitation_probability: 80 },
      { datetime: '2026-11-28T12:00:00+00:00', condition: 'sunny', temperature: 61, templow: 40 },
    ],
  })
  const sent = fake.commands.slice(before).filter((c) => c.type === 'call_service')
  assert.deepEqual(sent.map(({ id, ...c }) => c), [{
    type: 'call_service', domain: 'weather', service: 'get_forecasts', target: { entity_id: 'weather.home' }, service_data: { type: 'daily' }, return_response: true,
  }])
})

test('anything but one canonical weather entity and daily or hourly is refused before HA', async () => {
  const before = fake.calls.length
  for (const id of ['light.desk_lamp', 'Weather.home', 'weather.home,weather.other', '{{ states.weather }}', ['weather.home'], 'all', '']) {
    await assert.rejects(service.forecast(id), (e: any) => e.status === 400 && e.code === 'bad_request', String(id))
  }
  await assert.rejects(service.forecast('weather.home', 'twice_daily'), (e: any) => e.status === 400)
  await assert.rejects(service.forecast('weather.nowhere'), (e: any) => e.status === 404)
  assert.equal(fake.calls.length, before, 'nothing reached HA')
})

test('call_service still refuses every weather service, get_forecasts included', async () => {
  for (const name of ['get_forecasts', 'get_forecast']) {
    await assert.rejects(
      service.callService({ domain: 'weather', service: name, target: { entity_id: 'weather.home' }, data: { type: 'daily' } }),
      (e: any) => e.status === 400 && e.code === 'not_allowed',
    )
    assert.throws(() => service.checkCall({ domain: 'weather', service: name, target: { entity_id: 'weather.home' } }), (e: any) => e.code === 'not_allowed')
  }
})

test('off while Home Assistant is not set up', async () => {
  const off = createHomeService({ client: createHomeClient({ url: () => '', token: () => '' }) })
  await assert.rejects(off.forecast('weather.home'), (e: any) => e.status === 409 && e.code === 'not_configured')
})
