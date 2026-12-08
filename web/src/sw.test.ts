// @vitest-environment node
// The service worker as served: src/sw.ts built by sw-build.ts, run as the classic
// script a browser runs at /sw.js, against a stand-in for its global scope.
import { describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { buildServiceWorker } from '../sw-build.ts'

const ENTRY = fileURLToPath(new URL('./sw.ts', import.meta.url))
const ORIGIN = 'https://totem.example'

async function boot({ clients = [] as any[] } = {}) {
  const code = await buildServiceWorker(ENTRY)
  const listeners: Record<string, (event: any) => void> = {}
  const shown: any[] = []
  const opened: string[] = []
  const fetches: any[] = []
  const badges: any[] = []
  const self: any = {
    addEventListener: (type: string, fn: (event: any) => void) => { listeners[type] = fn },
    location: { origin: ORIGIN },
    navigator: {
      setAppBadge: async (n: number) => { badges.push(n) },
      clearAppBadge: async () => { badges.push(0) },
    },
    registration: {
      showNotification: async (title: string, options: any) => { shown.push({ title, options }) },
      pushManager: { subscribe: async (opts: any) => ({ endpoint: 'https://push/new', toJSON: () => ({ endpoint: 'https://push/new', opts }) }) },
    },
    clients: {
      matchAll: async () => clients,
      openWindow: async (url: string) => { opened.push(url) },
    },
  }
  const fetch = async (url: string, init: any) => { fetches.push({ url, init }) }
  runInNewContext(code, { self, fetch, URL, JSON, Number, Boolean, Promise })
  const fire = async (type: string, event: any) => {
    let work: Promise<unknown> = Promise.resolve()
    listeners[type]({ ...event, waitUntil: (p: Promise<unknown>) => { work = p } })
    await work
  }
  return { code, listeners, shown, opened, fetches, badges, fire }
}

describe('the built service worker', () => {
  it('is one classic script: no imports, exports, types or source map', async () => {
    const { code, listeners } = await boot()
    expect(code).not.toMatch(/^\s*(import|export)\b/m)
    expect(code).not.toMatch(/sourceMappingURL|use strict|declare const/)
    expect(Object.keys(listeners).sort()).toEqual(['notificationclick', 'push', 'pushsubscriptionchange'])
  })

  it('shows a push with its tag, badge and click data', async () => {
    const sw = await boot()
    const data = { title: 'Hi', body: 'There', url: '/inbox#P12', entryId: 'e1', category: 'inbox', badge: 3, silent: true }
    await sw.fire('push', { data: { json: () => ({ data }) } })
    expect(sw.badges).toEqual([3])
    expect(sw.shown).toEqual([{ title: 'Hi', options: {
      body: 'There', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: 'e1', silent: true,
      data: { url: '/inbox#P12', entryId: 'e1', category: 'inbox' },
    } }])
  })

  it('still shows something for a push that is not JSON', async () => {
    const sw = await boot()
    await sw.fire('push', { data: { json: () => { throw new Error('not json') } } })
    expect(sw.badges).toEqual([0])
    expect(sw.shown).toEqual([{ title: 'Totem', options: {
      body: '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', tag: undefined, silent: false,
      data: { url: '/', entryId: null, category: null },
    } }])
  })

  it('puts the entry id ahead of the hash and focuses an open window', async () => {
    const navigated: string[] = []
    const client = { focus: async () => {}, navigate: async (url: string) => { navigated.push(url) } }
    const sw = await boot({ clients: [client] })
    let closed = false
    await sw.fire('notificationclick', { notification: { close: () => { closed = true }, data: { url: '/inbox#P12', entryId: 'e1' } } })
    expect(closed).toBe(true)
    expect(navigated).toEqual(['/inbox?n=e1#P12'])
    expect(sw.opened).toEqual([])
  })

  it('opens another site as given, in a new window when none is open', async () => {
    const sw = await boot()
    await sw.fire('notificationclick', { notification: { close: () => {}, data: { url: 'https://elsewhere.example/a', entryId: 'e1' } } })
    expect(sw.opened).toEqual(['https://elsewhere.example/a'])
  })

  it('reports a rotated subscription with the endpoint it replaces', async () => {
    const sw = await boot()
    await sw.fire('pushsubscriptionchange', { oldSubscription: { endpoint: 'https://push/old', options: { applicationServerKey: 'k' } } })
    expect(sw.fetches).toHaveLength(1)
    expect(sw.fetches[0].url).toBe('/api/push/rotate')
    expect(JSON.parse(sw.fetches[0].init.body)).toEqual({
      oldEndpoint: 'https://push/old',
      subscription: { endpoint: 'https://push/new', opts: { userVisibleOnly: true, applicationServerKey: 'k' } },
    })
  })
})
