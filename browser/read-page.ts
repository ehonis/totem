// readPage: one page loaded read-only (LinkedIn, X), in a Chromium of its own whose
// only way out is the read-only proxy (browser/read-proxy.ts). Kept apart from the
// agent browser (browser/manager.ts) so the change flow can protect it whole (#476 r5 F5),
// and made by the bridge itself, never through manager.ts (r6 F5): nothing on its path
// may be loosened by a chat's change.

import { readOnlyRequestDecision } from './read-only.ts'
import { readOnlyLaunchOptions } from './pick.ts'
import { startReadProxy } from './read-proxy.ts'
import type { ReadProxyUpstream } from './read-proxy.ts'
import { BrowserError, normalizeUrl, ownUserAgent, cleanPlaywrightError } from './common.ts'

declare const window: any

const VIEWPORT = { width: 1280, height: 800 }
// What a 1080p monitor reports; a viewport bigger than its screen is a tell.
const SCREEN = { width: 1920, height: 1080 }

export interface ReadPageOptions {
  executablePath?: string
  headed?: boolean
  loadPlaywright?: () => Promise<any>
  timezoneId?: () => string | undefined
  /** Tests only: where the proxy finds the hosts it was given (`readUpstream` is a guarded line in bridge.ts). */
  readUpstream?: ReadProxyUpstream
}

export function createReadPage({ executablePath, headed = false, loadPlaywright = () => import('playwright-core'), timezoneId = () => undefined, readUpstream = undefined }: ReadPageOptions = {}) {
  // Every read in flight, so closing the browser closes them too.
  const active = new Set<{ browser: any; proxy: any }>()
  // Bumped by closeAll: a read that started before it does not go on after it.
  let generation = 0

  /**
   * Chromium follows a server's 3xx inside its network stack, and Playwright lets the
   * redirected request through without asking readPage's route, so a site's own
   * redirect could take a read-only page anywhere (#476). Every answer to the page
   * is therefore also held at the response stage, and a redirect's Location is put
   * to the same policy before Chromium follows it: off the hosts, or not https, and
   * the request fails there. A page whose answers cannot be held is not read.
   */
  async function guardRedirects(context, page, hosts: readonly string[], blocked: string[], seen: { documentStatus: number; documentUrl: string }) {
    let cdp = null
    try {
      cdp = await context.newCDPSession(page)
      cdp.on('Fetch.requestPaused', (ev) => {
        const status = Number(ev.responseStatusCode) || 0
        // Only the page's own frame gets this far (the route refuses every other), so the
        // last document answer is the page's: kept for an error Chromium will not show.
        if (String(ev.resourceType || '') === 'Document' && status) {
          seen.documentStatus = status
          seen.documentUrl = String(ev.request?.url || '')
        }
        let allow = true
        if (status >= 300 && status < 400) {
          const loc = (ev.responseHeaders || []).find((h) => String(h.name).toLowerCase() === 'location')?.value
          if (loc != null) {
            let next = ''
            try { next = new URL(String(loc), ev.request?.url).href } catch {}
            const method = status === 303 ? 'GET' : ev.request?.method
            allow = Boolean(next) && readOnlyRequestDecision({ method, url: next, resourceType: String(ev.resourceType || '').toLowerCase() }, hosts) === 'continue'
            if (!allow && blocked.length < 40) blocked.push(`redirect ${String(ev.request?.url || '').slice(0, 120)} -> ${String(next || loc).slice(0, 120)}`)
          }
        }
        const sent = allow
          ? cdp.send('Fetch.continueRequest', { requestId: ev.requestId })
          : cdp.send('Fetch.failRequest', { requestId: ev.requestId, errorReason: 'BlockedByClient' })
        sent.catch(() => {})
      })
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Response' }] })
    } catch (e) {
      throw new BrowserError(`readPage could not hold the page's redirects, so it did not load it: ${cleanPlaywrightError(e)}`)
    }
  }

  /**
   * Load one page read-only, in a Chromium and a context of its own made from
   * `storageState` (a sign-in saved earlier), and run `extract(arg)` in it. That
   * Chromium reaches the network only through the read-only proxy
   * (browser/read-proxy.ts), which passes GET and HEAD to `hosts` and nothing else;
   * inside it only what readOnlyRequestDecision allows leaves the page. WebSockets
   * are closed, service workers blocked, popups closed, nothing downloaded. Each
   * `scrolls` scrolls the page two screens to load more. Returns the extract's
   * value, where the page ended up, the context's storage state afterwards (a
   * site may rotate its cookies on any answer) and what was blocked.
   */
  // `capture` keeps the bodies of the page's own JSON answers whose URL matches
  // (X's GraphQL reads): what the page fetched for itself, so a connector need not
  // scrape the DOM. Only answers to requests the policy above let out can arrive.
  async function readPage({ storageState = null, url, hosts, extract = null, arg = null, scrolls = 0, timeoutMs = 30_000, capture = null }: { storageState?: any; url?: string; hosts?: readonly string[]; extract?: ((arg: any) => any) | null; arg?: any; scrolls?: number; timeoutMs?: number; capture?: { match: RegExp; max?: number; maxBytes?: number } | null } = {}) {
    if (!Array.isArray(hosts) || !hosts.length) throw new BrowserError('readPage needs the hosts it may load from.')
    const href = normalizeUrl(url)
    if (readOnlyRequestDecision({ method: 'GET', url: href, resourceType: 'document' }, hosts) !== 'continue') throw new BrowserError(`readPage may not open ${href.slice(0, 200)}.`)
    if (!executablePath) throw new BrowserError('No Chromium on this machine. Run `npx playwright install chromium`, or install Google Chrome.')
    const gen = generation
    let context = null
    let readBrowser = null
    let proxy = null
    const live = { browser: null, proxy: null }
    active.add(live)
    try {
      // A Chromium of its own, whose only way out is the read-only proxy (#476 r4 F2):
      // workers, frames in other processes and the network service's own reports all
      // reach the network through it, where only GET and HEAD to `hosts` pass. The
      // routes, the redirect guard and the worker lock below are an inner layer.
      proxy = live.proxy = await startReadProxy({ hosts, upstream: readUpstream })
      const { chromium } = await loadPlaywright()
      if (gen !== generation) throw new BrowserError('The browser closed; the page was not read.')
      readBrowser = live.browser = await chromium.launch(readOnlyLaunchOptions({ executablePath, headed, proxyPort: proxy.port, spki: proxy.spki }))
      if (gen !== generation) throw new BrowserError('The browser closed; the page was not read.')
      const ua = await ownUserAgent(readBrowser)
      context = await readBrowser.newContext({
        viewport: VIEWPORT,
        screen: SCREEN,
        ...(ua ? { userAgent: ua } : {}),
        locale: 'en-US',
        timezoneId: timezoneId() || undefined,
        storageState: storageState || undefined,
        serviceWorkers: 'block',
        acceptDownloads: false,
      })
      const blocked = []
      // Only the page opened here; anything the site opens itself is closed.
      let page = null
      await context.route('**/*', (route) => {
        const r = route.request()
        // Only the main frame of that page loads anything. A frame from another
        // origin runs in its own process, past the redirect guard below, and a popup
        // can start loading before it is closed, so neither gets a request (fails
        // closed when Playwright cannot say which frame asked).
        let mainFrame = false
        try { mainFrame = Boolean(page) && r.frame() === page.mainFrame() } catch {}
        // A worker's requests reach neither this route nor the page's CDP session; the
        // init script below stops one being made, and this refuses its script if one
        // ever asks through here.
        try { if (['worker', 'sharedworker', 'serviceworker'].includes(r.headers()?.['sec-fetch-dest'])) mainFrame = false } catch {}
        if (mainFrame && readOnlyRequestDecision({ method: r.method(), url: r.url(), resourceType: r.resourceType() }, hosts) === 'continue') return route.continue()
        if (blocked.length < 40 && !['image', 'media', 'font'].includes(r.resourceType())) blocked.push(`${r.method()} ${r.url().slice(0, 160)}${mainFrame ? '' : ' (not the page)'}`)
        return route.abort('blockedbyclient')
      })
      // A socket can send anything; this one is never connected to its server.
      if (typeof context.routeWebSocket === 'function') await context.routeWebSocket(/.*/, (ws) => { ws.close() })
      context.on('page', (p) => { if (page && p !== page) p.close().catch(() => {}) })
      // A worker runs as a target of its own, past the route above and the redirect
      // guard below (#476 r3 F2, r4 F2). Both constructors are taken away in every frame
      // the init script reaches before any of the site's script runs, and cannot be put back.
      try {
        await context.addInitScript(() => {
          for (const name of ['SharedWorker', 'Worker']) {
            try { Object.defineProperty(globalThis, name, { value: undefined, configurable: false, writable: false }) } catch {}
          }
        })
      } catch (e) {
        throw new BrowserError(`readPage could not keep the page from starting a worker, so it did not load it: ${cleanPlaywrightError(e)}`)
      }
      page = await context.newPage()
      const seen = { documentStatus: 0, documentUrl: '' }
      await guardRedirects(context, page, hosts, blocked, seen)
      const captured = []
      const pendingCaptures = []
      // A matching answer the site refused (403, 429): the page's own read rate-limited
      // behind a 200 shell, which the caller must hear as a refusal, not as nothing (#476 r6 F21).
      let captureRefused: number | null = null
      if (capture?.match instanceof RegExp) {
        const most = Math.min(20, Math.max(1, Number(capture.max) || 8))
        const maxBytes = Math.min(4_000_000, Math.max(1000, Number(capture.maxBytes) || 2_000_000))
        page.on('response', (resp) => {
          if (pendingCaptures.length >= most) return
          const req = resp.request()
          if (req.method() !== 'GET' || !capture.match.test(resp.url())) return
          const status = resp.status()
          if (status === 429 || (status === 403 && captureRefused !== 429)) captureRefused = status
          if (status !== 200) return
          // An answer that says it is too big is not read at all.
          let length = NaN
          try { length = Number(resp.headers?.()?.['content-length']) } catch {}
          if (Number.isFinite(length) && length > maxBytes) return
          pendingCaptures.push(resp.text().then((body) => {
            if (typeof body === 'string' && body.length <= maxBytes) captured.push({ url: resp.url(), body })
          }, () => {}))
        })
      }
      let response = null
      let failedStatus = 0
      try {
        response = await page.goto(href, { waitUntil: 'domcontentloaded', timeout: Math.min(60_000, Math.max(1000, Number(timeoutMs) || 30_000)) })
      } catch (e) {
        // An error answer with no body (a refusal, the proxy's own) is shown as Chromium's
        // error page and thrown, not returned: its status is what the caller needs (#476 r5 F17).
        if (!/ERR_HTTP_RESPONSE_CODE_FAILURE/.test(String(e?.message || e)) || seen.documentStatus < 400) throw e
        failedStatus = seen.documentStatus
      }
      if (!failedStatus) {
        await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {})
        // The page moved itself on to a document that failed with no body: Chromium shows
        // its own error page, whose address says nothing; the answer's status does (r6 F20).
        if (String(page.url()).startsWith('chrome-error://') && seen.documentStatus >= 400) failedStatus = seen.documentStatus
      }
      // An error page is not scrolled for more.
      if (!failedStatus && !(Number(response?.status()) >= 400)) {
        for (let i = 0; i < Math.min(8, Math.max(0, Number(scrolls) || 0)); i++) {
          await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2)).catch(() => {})
          await page.waitForTimeout(900)
        }
      }
      const data = extract && !failedStatus ? await page.evaluate(extract, arg) : null
      // A capture still streaming is not waited on past a few seconds: a stalled answer
      // must not hold the read (and the reader queued behind it) for ever.
      let captureTimer = null
      await Promise.race([
        Promise.allSettled(pendingCaptures),
        new Promise((r) => { captureTimer = setTimeout(r, Math.min(5000, Math.max(500, Number(timeoutMs) || 30_000))) }),
      ])
      clearTimeout(captureTimer)
      return {
        ...(capture ? { responses: captured.slice(), captureRefused } : {}),
        // Where the failed document was asked for (a redirect to a sign-in page counts), not
        // Chromium's error page and not where the read began.
        url: failedStatus ? (seen.documentUrl || href) : page.url(),
        status: failedStatus || (response?.status() ?? null),
        title: failedStatus ? '' : await page.title().catch(() => ''),
        data,
        storageState: await context.storageState(),
        blocked: [...blocked, ...proxy.refused().list.map((r) => `proxy: ${r}`)].slice(0, 60),
        refused: proxy.refused().count,
        upstreamFailed: proxy.upstreamFailed(),
      }
    } catch (e) {
      throw e instanceof BrowserError ? e : new BrowserError(cleanPlaywrightError(e))
    } finally {
      await context?.close().catch(() => {})
      await readBrowser?.close().catch(() => {})
      await proxy?.close().catch(() => {})
      active.delete(live)
    }
  }

  async function closeAll() {
    generation++
    const reads = [...active]
    await Promise.all(reads.map(async (r) => {
      await r.browser?.close().catch(() => {})
      await r.proxy?.close().catch(() => {})
    }))
  }

  return { readPage, closeAll, active: () => active.size }
}
