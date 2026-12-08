// The service worker for shared-habit pages (/share/<token>), scope /share/.
// Served as /share/sw.js with its types stripped (habits/share-http.ts); a classic
// script, checked by tsconfig.sw.json here.
// It caches nothing and only shows the pushes the bridge sends when the owner
// finishes a habit he shares (habits/share-http.ts). A page outside /share/ is
// never opened from here.

// A service worker's global scope (tsconfig.sw.json gives it the WebWorker lib).
declare const self: ServiceWorkerGlobalScope & typeof globalThis

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let payload: any = {}
    try { payload = event.data ? event.data.json() : {} } catch {}
    const n = payload.notification || {}
    const data = payload.data || {}
    // iOS revokes a subscription whose push shows nothing, so always show one.
    await self.registration.showNotification(n.title || data.title || 'Habits', {
      body: n.body || data.body || '',
      icon: '/share/_/icon-192.png',
      badge: '/share/_/icon-192.png',
      tag: data.tag || undefined,
      data: { url: n.navigate || data.url || null },
    })
  })())
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const raw = event.notification.data?.url
  let target = null
  try {
    const url = new URL(raw, self.location.origin)
    if (url.origin === self.location.origin && url.pathname.startsWith('/share/')) target = url.pathname
  } catch {}
  if (!target) return
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of clients) {
      if (new URL(client.url).pathname === target && 'focus' in client) return client.focus()
    }
    if (self.clients.openWindow) await self.clients.openWindow(target)
  })())
})
