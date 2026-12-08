// Totem's service worker. Deliberately tiny.
//
// It caches nothing. Totem is a live dashboard behind an authenticated API, and
// an offline copy of it would be a stale, confusing version of a personal
// assistant — the only thing worse than no offline mode is one that lies. Its
// whole job is to receive pushes, open the right view when one is tapped, and
// recover its subscription when iOS rotates it.
//
// Built on its own to /sw.js (sw-build.ts): its types stripped, never bundled with
// the app or hashed. A hashed service worker cannot claim the scope it needs, and
// a renamed one leaves every registered worker on the old file for good.

// A service worker's global scope (tsconfig.sw.json gives it the WebWorker lib).
declare const self: ServiceWorkerGlobalScope & typeof globalThis

// iOS revokes a subscription that receives a push and shows nothing, so every
// path through this handler ends in showNotification — including the ones where
// the payload is missing or unparseable.
self.addEventListener('push', (event) => {
  event.waitUntil(handlePush(event))
})

async function handlePush(event: PushEvent): Promise<void> {
  let payload: any = {}
  try {
    payload = event.data ? event.data.json() : {}
  } catch {
    // Not JSON. Fall through to the fallback notification rather than throwing,
    // which would show nothing at all.
  }

  const notification: any = payload.notification || {}
  const data: any = payload.data || {}
  // A declarative payload carries `notification`; a service-worker payload carries
  // only `data`. Either way the fields are the same.
  const title = notification.title || data.title || 'Totem'
  const body = notification.body || data.body || ''
  const url = notification.navigate || data.url || '/'

  const badge = Number(data.badge ?? notification.app_badge ?? 0)
  if (self.navigator && 'setAppBadge' in self.navigator) {
    try {
      if (badge > 0) await self.navigator.setAppBadge(badge)
      else await self.navigator.clearAppBadge()
    } catch {
      // Badging is best effort; never let it cost the notification.
    }
  }

  await self.registration.showNotification(title, {
    body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    // Replaces an earlier notification about the same thing instead of stacking
    // two. The server sends the dedupe key as the tag.
    tag: data.tag || data.entryId || undefined,
    // A thread's update (a passive category) shows without sound or vibration.
    silent: Boolean(data.silent || notification.silent),
    data: { url, entryId: data.entryId || null, category: data.category || null },
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data: any = event.notification.data || {}
  // The entry id rides on the URL so the app can report the open back to the
  // bridge. That single fact is the strongest feedback signal there is, and it
  // costs the user nothing.
  // It goes in the query, ahead of any #section (`/inbox#P12`): appended after
  // the hash it became part of it, and the section never matched. Only on our
  // own pages; another site has no use for the id.
  const target = (() => {
    const raw = data.url || '/'
    if (!data.entryId) return raw
    let url: URL
    // A feed's link is whatever the feed said; a malformed one still opens as given.
    try { url = new URL(raw, self.location.origin) } catch { return raw }
    if (url.origin !== self.location.origin) return raw
    url.searchParams.set('n', data.entryId)
    return url.pathname + url.search + url.hash
  })()

  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    // Focus a window that is already open rather than opening a second copy of
    // the app, which on iOS is a jarring way to answer a tap.
    for (const client of clients) {
      if ('focus' in client) {
        await client.focus()
        if ('navigate' in client) {
          try { await client.navigate(target) } catch { /* cross-origin or closing */ }
        }
        return
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target)
  })())
})

// iOS rotates subscriptions on its own schedule. Without this the app goes quiet
// and nothing says why. (TypeScript's lib has no type for this event yet.)
self.addEventListener('pushsubscriptionchange', (event: any) => {
  event.waitUntil((async () => {
    try {
      const old = event.oldSubscription || null
      let next = event.newSubscription || null
      if (!next) {
        const key = old?.options?.applicationServerKey
        if (!key) return
        next = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        })
      }
      // No bearer token is available in a service worker, so this endpoint accepts
      // a rotation only when it can name the old endpoint it is replacing.
      await fetch('/api/push/rotate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          oldEndpoint: old ? old.endpoint : null,
          subscription: next.toJSON ? next.toJSON() : next,
        }),
      })
    } catch {
      // Nothing useful to do here; Settings will show the device as expired the
      // next time a send fails against it.
    }
  })())
})
