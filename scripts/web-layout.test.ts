import type { AddressInfo } from 'node:net'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve as resolvePath } from 'node:path'
import { describe, test } from 'node:test'
import { chromium } from 'playwright-core'
import { findChromium } from '../browser/manager.ts'

// Page globals: only touched inside functions Playwright runs in the page.
declare const document: any, window: any, getComputedStyle: any, innerHeight: number, innerWidth: number, matchMedia: any, requestAnimationFrame: any

const executablePath = findChromium()
// Each test starts its own Chromium, so three can run at once.
describe('web layout', { concurrency: 3 }, () => {

test('desktop pages fill the shell without reserving an empty right panel', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const css = await Promise.all(['styles.css', 'shell.css', 'chat/chat.css', 'cliproxy/cliproxy.css', 'analytics/analytics.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    await page.setContent(`<style>${css.join('\n')}</style><div class="app shell panel-open">
      <nav class="sh-rail">Totem</nav><aside class="sh-panel">Chats</aside>
      <main class="main"><section class="view analytics"><header class="view-head"><h1>Analytics</h1></header><div class="cp-view"><header class="cp-head">CLIProxy</header><div style="height:1800px">Fictional quota history</div></div></section></main>
      <aside class="term-panel">Terminal</aside>
    </div>`)
    await page.evaluate(() => document.querySelector('.app').style.setProperty('--term-w', '360px'))
    for (const width of [2000, 2560, 1366, 721, 390]) {
      await page.setViewportSize({ width, height: 900 })
      for (const panel of [true, false]) {
        for (const terminal of [false, true]) {
          await page.evaluate((open) => {
            document.querySelector('.app').classList.toggle('term-open', open)
            document.querySelector('.term-panel').style.display = open ? '' : 'none'
          }, terminal)
          await page.evaluate((open) => {
            document.querySelector('.sh-panel').style.display = open ? '' : 'none'
            document.querySelector('.app').classList.toggle('panel-open', open)
            if (innerWidth <= 720) document.querySelector('.sh-rail').style.display = 'none'
            else document.querySelector('.sh-rail').style.display = ''
            if (innerWidth <= 720) document.querySelector('.sh-panel').style.display = 'none'
          }, panel)
          const boxes = await page.evaluate(() => {
            const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: r.left, right: r.right } }
            return { main: box('.main'), view: box('.view'), term: box('.term-panel'), overflow: document.documentElement.scrollWidth > innerWidth }
          })
          assert.equal(boxes.overflow, false, `${width}px, panel ${panel}: document overflow`)
          // The terminal is a grid track holding up to --term-w; the page ends where it starts.
          const right = terminal && width > 720 ? boxes.term.left : width
          if (terminal && width >= 1366) assert.ok(Math.abs(boxes.term.right - boxes.term.left - 360) < 1, `${width}px: terminal keeps its width`)
          assert.ok(Math.abs(boxes.main.right - right) < 1, `${width}px, terminal ${terminal}: main reaches available edge (${boxes.main.right}, expected ${right})`)
          if (boxes.main.right - boxes.main.left >= 52) assert.ok(Math.abs(boxes.view.right - boxes.main.right) < 1, `${width}px: page scrollbar must reach main edge (view ${boxes.view.right}, main ${boxes.main.right})`)
        }
      }
    }
  } finally { await browser.close() }
})

// The Mac app has no title bar and its traffic lights sit at the window's top left,
// wider than the rail. Its chats panel and page start below a title strip, so the
// lights never land on the panel's curve and a page's scrollbar never runs into
// the window's rounded corner; full screen (no lights) drops the strip.
test('the Mac app keeps its traffic lights in a title strip above the panels', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } })
    const css = await Promise.all(['styles.css', 'shell.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    await page.setContent(`<html data-desktop="macos"><style>${css.join('\n')} html,body{height:100%;margin:0}</style><body><div class="app shell panel-open" style="height:100%">
      <nav class="sh-rail">Totem</nav><aside class="sh-panel"><div class="sh-panel-head">Chats</div></aside>
      <main class="main"><section class="view"><div style="height:1800px">Page</div></section></main>
    </div></body></html>`)
    const tops = () => page.evaluate(() => Object.fromEntries(['.sh-rail', '.sh-panel', '.main'].map((s) => [s, document.querySelector(s).getBoundingClientRect().top])))
    const strip = await tops()
    // The lights end about 77px in and 27px down; the panel's curve starts at 64px.
    assert.ok(strip['.sh-panel'] >= 34 && strip['.main'] >= 34, `panel and page start below the lights: ${JSON.stringify(strip)}`)
    await page.evaluate(() => document.documentElement.classList.add('wc-fullscreen'))
    const full = await tops()
    assert.equal(full['.sh-panel'], 0, 'full screen has no strip')
    await page.evaluate(() => { document.documentElement.classList.remove('wc-fullscreen'); document.documentElement.dataset.desktop = 'windows' })
    assert.equal((await tops())['.sh-panel'], 0, 'Windows has no strip')
  } finally { await browser.close() }
})

// The Windows app draws its own minimize/maximize/close at the window's top right
// (components/WindowControls.tsx). An open terminal is the rightmost column, so its
// tab bar runs under them: its + and × once sat on top of the window's buttons.
test('the Windows window controls never cover the terminal\'s buttons', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const css = await Promise.all(['styles.css', 'shell.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    await page.setContent(`<html data-desktop="windows"><style>${css.join('\n')} html,body{height:100%;margin:0}</style><body><div class="app shell term-open" style="height:100%">
      <nav class="sh-rail">Totem</nav>
      <main class="main"><section class="view">Page</section></main>
      <aside class="term-panel"><div class="term-tabs"><div class="term-tabs-scroll"><button class="term-tab active"><span class="term-tab-label">zsh</span></button></div>
        <button class="term-icon-btn">+</button><button class="term-icon-btn">×</button></div></aside>
      <div class="wc"><button class="wc-btn">_</button><button class="wc-btn">□</button><button class="wc-btn wc-close">×</button></div>
    </div></body></html>`)
    for (const width of [1600, 1000, 720, 420]) {
      await page.setViewportSize({ width, height: 800 })
      const hits = await page.evaluate(() => {
        const wc = [...document.querySelectorAll('.wc-btn')].map((b) => b.getBoundingClientRect())
        return [...document.querySelectorAll('.term-tabs button')].filter((b) => {
          const r = b.getBoundingClientRect()
          return wc.some((w) => r.left < w.right && r.right > w.left && r.top < w.bottom && r.bottom > w.top)
        }).map((b) => b.textContent)
      })
      assert.deepEqual(hits, [], `${width}px: terminal buttons under the window controls`)
    }
  } finally { await browser.close() }
})

// Productivity's panel never scrolls: each tab's own root is a `.view` that does.
// Habits once rendered a bare `.pk-page`, and a long habit list was cut off with no
// way down on desktop. These are the roots each view renders (components/*View.tsx);
// the source check below fails when one changes, so this copy cannot drift silently.
test('every Productivity tab scrolls its own page', { skip: !executablePath }, async () => {
  const roots = {
    habits: ['view hb-scroll', 'pk-page habits-view hb-view'],
    lists: ['view lv-view', 'pk-page lv-page'],
  }
  const sources = { habits: 'HabitsView', lists: 'ListsView' }
  for (const [id, [outer, inner]] of Object.entries(roots)) {
    const src = await readFile(new URL(`../web/src/components/${sources[id]}.tsx`, import.meta.url), 'utf8')
    assert.ok(src.includes(`className="${outer}"`) && src.includes(`className="${inner}"`), `${sources[id]} no longer renders ${outer} > ${inner}; update this test`)
  }
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const css = await Promise.all(['styles.css', 'shell.css', 'productivity/kit.css', 'habits/habits.css', 'lists/lists.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 800 })
      for (const [id, [outer, inner]] of Object.entries(roots)) {
        await page.setContent(`<style>${css.join('\n')}\nbody{margin:0;height:100vh}</style><div class="app shell" style="height:100vh">
          <nav class="sh-rail">Totem</nav>
          <main class="main"><div class="productivity"><div class="app-tabs"></div><div class="app-panel">
            <div class="${outer}"><div class="${inner}"><div style="height:3000px">Fictional ${id}</div></div></div>
          </div></div></main></div>`)
        const scrolls = await page.evaluate(() => {
          const el = document.querySelector('.app-panel > *')
          el.scrollTop = 10_000
          return el.scrollTop > 0
        })
        assert.ok(scrolls, `${width}px: ${id} cannot scroll to its end`)
      }
    }
  } finally { await browser.close() }
})


// The chat header beside a side panel. A side panel can leave the chat column any
// width (down to about 180px with three panels open), and what the header holds
// varies, so chat/headerFold.ts measures it and folds things into "…" until it
// fits. This draws the real ChatHeader (web/src/chat/ChatHeader.harness.tsx,
// bundled here) in each of its shapes, with the real CSS and the real usage
// pills (fed one provider or three), and sweeps the column from 1400px to 180px,
// beside a side panel, without one under the Windows caption buttons, and at
// phone width. Nothing may overlap or leave the header, the title keeps its floor
// (or, at the last step, a readable minimum), everything folded away is in "…",
// and narrowing never unfolds anything.
const WEB = new URL('../web/', import.meta.url)
function loadEsbuild() {
  try { return createRequire(new URL('package.json', WEB))('esbuild') } catch { return null }
}
const esbuild = loadEsbuild()

// Titles of several lengths: a long one, three in the 150–300px band where a floor
// that jumps once let the header unfold, and a short one.
const TITLES = ['Pittsburgh stays for the November birthday weekend', 'Fix the usage pills overlap', 'Hotels for Saturday night', 'Plan the Pittsburgh trip budget', 'Weekly review']
const range = (from, to, step) => Array.from({ length: Math.floor((from - to) / step) + 1 }, (_, i) => from - i * step)

const usageSnapshot = (providers) => {
  const now = Date.now()
  const acct = (id, backend, pct, state = 'ok') => ({ id, backend, label: id, state, meters: [{ key: '5h', label: '5-hour limit', remainingPct: pct, resetsAt: now + 7200e3 }], headroomPct: pct, fetchedAt: now })
  const all = [
    [acct('claude:a', 'claude', 83), { backend: 'claude', usable: 1, total: 1, headroomPct: 83 }],
    [acct('codex:a', 'codex', 0, 'limited'), { backend: 'codex', usable: 0, total: 1, nextBackAt: now + 2 * 3600e3 }],
    [acct('cursor:a', 'cursor', 0, 'limited'), { backend: 'cursor', usable: 0, total: 1, nextBackAt: now + 23 * 86400e3 }],
  ].slice(0, providers)
  return { type: 'snapshot', generatedAt: now, accounts: all.map((x) => x[0]), pools: all.map((x) => x[1]) }
}

/** Bundles a harness page (a web/src …harness.tsx) and serves it with the real CSS; `api` answers its /api/ reads. */
async function serveHarness({ entry = 'chat/ChatHeader.harness.tsx', styles = ['styles.css', 'shell.css', 'chat/chat.css'], api = () => null }: { entry?: string; styles?: string[]; api?: (url: string) => any } = {}) {
  const built = await esbuild.build({
    entryPoints: [fileURLToPath(new URL(`src/${entry}`, WEB))],
    bundle: true, write: false, format: 'esm', jsx: 'automatic', target: 'es2022', logLevel: 'silent',
    loader: { '.css': 'empty', '.module.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl' },
    define: { 'process.env.NODE_ENV': '"production"', __TOTEM_VERSION__: JSON.stringify({ version: 'test', date: '2026-01-01', commit: '' }), 'import.meta.env': '{}' },
    // Vite's `?raw` imports (the Totems glyph's SVG), as text.
    plugins: [{
      name: 'raw',
      setup(b) {
        b.onResolve({ filter: /\?raw$/ }, (a) => ({ path: resolvePath(a.resolveDir, a.path.replace(/\?raw$/, '')), namespace: 'raw' }))
        b.onLoad({ filter: /.*/, namespace: 'raw' }, async (a) => ({ contents: await readFile(a.path, 'utf8'), loader: 'text' }))
      },
    }],
  })
  const css = await Promise.all(styles.map((p) => readFile(new URL(`src/${p}`, WEB), 'utf8')))
  const html = `<!doctype html><meta charset="utf-8"><style>${css.join('\n')}\nbody{margin:0}</style><div id="root"></div><script type="module" src="/harness.js"></script>`
  const server = createServer((req, res) => {
    if (req.url === '/harness.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(built.outputFiles[0].text) }
    if (req.url.startsWith('/api/')) {
      const body = api(req.url)
      res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); return res.end(JSON.stringify(body || {}))
    }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(html)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => server.close() }
}

/** Every variant's header at the current widths: what shows, where, and what has folded. */
function measureHeaders() {
  const visible = (e) => e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== 'hidden'
  return [...document.querySelectorAll('[data-variant]')].map((root) => {
    const top = root.querySelector('.vc-top')
    const cs = getComputedStyle(top)
    const t = top.getBoundingClientRect()
    const inner = { left: t.left + parseFloat(cs.paddingLeft), right: t.right - parseFloat(cs.paddingRight) }
    const wrap = top.querySelector('.vc-top-title-wrap').getBoundingClientRect()
    const right = top.querySelector('.vc-top-right').getBoundingClientRect()
    // What sits in the title's side is clipped to it (overflow: hidden).
    const items = [...top.querySelectorAll('button, .vc-usage-chip, .vc-top-title')].filter(visible).filter((e) => !e.closest('.vc-usage-chip') || e.matches('.vc-usage-chip'))
      .filter((e) => !(e.parentElement?.closest('button')))
      .map((e) => {
        const b = e.getBoundingClientRect()
        const inWrap = !!e.closest('.vc-top-title-wrap')
        const left = inWrap ? Math.max(b.left, wrap.left) : b.left
        const rightEdge = inWrap ? Math.min(b.right, wrap.right) : b.right
        return { what: (e.getAttribute('aria-label') || e.className || e.tagName).toString().slice(0, 40), left, right: rightEdge, inWrap }
      }).filter((i) => i.right - i.left > 0.5)
    const title = top.querySelector('.vc-top-title') || top.querySelector('.vc-top-crumb.last .vc-top-project > span')
    // Folded means display: none (a crumb's wrapper is display: contents, which has no box of its own).
    const folded = [...top.querySelectorAll('[data-fold-into]')].filter((e) => getComputedStyle(e).display === 'none').length
    const more = top.querySelector('.vc-top-more')
    const pills = [...top.querySelectorAll('.vc-usage-chip')]
    return {
      id: root.dataset.variant, inner, wrapRight: wrap.right, rightLeft: right.left, items,
      fold: (top.dataset.fold || '').split(' ').filter(Boolean).length,
      title: title ? { width: title.clientWidth, natural: title.scrollWidth } : null,
      floor: title ? window.__titleFloor(title.scrollWidth, inner.right - inner.left) : 0,
      maxed: (top.dataset.fold || '').split(' ').filter(Boolean).length === window.__foldSteps.length,
      folded, more: !!more && visible(more),
      usage: pills.length ? pills.some(visible) : null,
      usageStep: window.__foldSteps.indexOf('usage') + 1,
    }
  })
}

test('the real chat header folds to fit from 1400px down to a 180px column', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness()
  const browser = await chromium.launch({ executablePath })
  try {
    const combos = TITLES.flatMap((title) => [3, 1].map((providers) => ({ title, providers })))
    const check = async ({ title, providers }) => {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
      const snapshot = JSON.stringify(usageSnapshot(providers))
      await page.route('**/api/ai-usage**', (r) => r.fulfill({ status: 200, contentType: r.request().url().includes('/stream') ? 'text/event-stream' : 'application/json', body: r.request().url().includes('/stream') ? `data: ${snapshot}\n\n` : snapshot }))
      await page.goto(`${served.url}?title=${encodeURIComponent(title)}`)
      await page.waitForSelector('.vc-usage-chip', { state: 'attached' })
      const layouts: { name: string; viewport: number | 'width'; windows: boolean; desktop?: string; widths: number[] }[] = [
        // 4px at a time where the steps come thick, so a header that unfolds for a few pixels is caught.
        { name: 'beside a side panel', viewport: 1600, windows: false, widths: [...range(1400, 500, 20), ...range(480, 180, 4)] },
        // The desktop app's window is at least 420px; under 720px that is the phone layout.
        { name: 'Windows app, no side panel', viewport: 1600, windows: true, widths: [1400, 1000, 800, 721] },
        { name: 'Windows app, no side panel', viewport: 'width', windows: true, widths: [720, 560, 420] },
        // The Mac app: the pills are in the title strip (components/TitleStrip.tsx), so the header folds without them.
        { name: 'macOS app, beside a side panel', viewport: 1600, windows: false, desktop: 'macos', widths: [1400, 1000, 700, 500, 380, 300, 240, 180] },
        { name: 'phone', viewport: 'width', windows: false, widths: [430, 390, 360, 320] },
      ]
      for (const layout of layouts) {
        const last = {}
        for (const width of [...layout.widths].sort((a, b) => b - a)) {
          await page.setViewportSize({ width: layout.viewport === 'width' ? width : layout.viewport, height: 900 })
          await page.evaluate(({ width, windows, phone, desktop }) => {
            if (windows || desktop) document.documentElement.dataset.desktop = windows ? 'windows' : desktop
            else delete document.documentElement.dataset.desktop
            for (const split of document.querySelectorAll('.vc-split')) {
              split.classList.toggle('has-artifact', !windows && !phone)
              split.lastElementChild.style.display = windows || phone ? 'none' : ''
              // The chat column's minimum (chat.css, --chat-min or 55%) is lifted here: a
              // narrow window with three panels open can still leave it this narrow.
              split.firstElementChild.style.flex = `0 0 ${width}px`
              split.firstElementChild.style.minWidth = '0'
            }
          }, { width, windows: layout.windows, phone: layout.name === 'phone', desktop: layout.desktop })
          // ResizeObserver delivers before the next paint.
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
          // HEADER_SHOTS=<dir> keeps a picture of every header at every width, for review.
          if (process.env.HEADER_SHOTS && width % 20 === 0 && title === TITLES[0]) {
            const shotDir = process.env.HEADER_SHOTS
            for (const id of await page.$$eval('[data-variant]', (els) => els.map((e) => e.dataset.variant))) {
              await page.locator(`[data-variant="${id}"]`).screenshot({ path: `${shotDir}/${providers}p-${layout.windows ? 'win' : layout.name === 'phone' ? 'phone' : 'panel'}-${id}-${width}.png` })
            }
          }
          for (const h of await page.evaluate(measureHeaders)) {
            // The phone's header (drawer button, New chat) exists only in the phone layout, a column of 320px or more.
            if (h.id === 'phone' && layout.name !== 'phone') continue
            const at = `"${title}", ${providers} provider${providers > 1 ? 's' : ''}, ${layout.name}, ${h.id} at ${width}px`
            for (const it of h.items) assert.ok(it.left >= h.inner.left - 0.5 && it.right <= h.inner.right + 0.5, `${at}: ${it.what} leaves the header (${it.left}–${it.right} outside ${h.inner.left}–${h.inner.right})`)
            const sorted = [...h.items].sort((a, b) => a.left - b.left)
            for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].left >= sorted[i - 1].right - 0.5, `${at}: ${sorted[i - 1].what} overlaps ${sorted[i].what}`)
            assert.ok(h.wrapRight <= h.rightLeft + 0.5, `${at}: the title runs under the right side`)
            // The fold's own floor (headerFold.ts), unless every step is taken; even then, a readable stub.
            if (h.title) {
              const floor = h.maxed ? Math.min(h.title.natural, 48) : h.floor
              assert.ok(h.title.width + 0.5 >= floor, `${at}: the title is ${h.title.width}px of ${h.title.natural}px (floor ${Math.round(floor)}, ${h.fold} steps)`)
            }
            // A usage pill shows until the step that moves it into "…" (one provider included); the Mac app's header has none.
            if (layout.desktop === 'macos') assert.equal(h.usage, null, `${at}: the Mac app's header draws usage pills (they belong in its title strip)`)
            else if (h.usage !== null && h.fold < h.usageStep) assert.ok(h.usage, `${at}: no usage pill, ${h.fold} steps in (it folds at step ${h.usageStep})`)
            if (h.folded) assert.ok(h.more, `${at}: ${h.folded} control(s) folded away but no "…" to reach them`)
            if (last[h.id] !== undefined) assert.ok(h.fold >= last[h.id], `${at}: narrower, yet it unfolded (${last[h.id]} → ${h.fold} steps)`)
            if (process.env.HEADER_TRACE) console.log(at, h.fold, h.title?.width)
            last[h.id] = h.fold
            if (width >= 1400 && !layout.windows && h.id === 'plain') assert.equal(h.fold, 0, `${at}: nothing folds at full width`)
          }
        }
      }
      // At 180px, every control of the fullest header is one "…" away.
      await page.setViewportSize({ width: 1600, height: 900 })
      await page.evaluate(() => {
        delete document.documentElement.dataset.desktop
        for (const split of document.querySelectorAll('.vc-split')) { split.classList.add('has-artifact'); split.lastElementChild.style.display = ''; split.firstElementChild.style.flex = '0 0 180px'; split.firstElementChild.style.minWidth = '0' }
      })
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      // The usage panel opens inside the chat column (beside the rail, the chats panel when shown) and the window.
      if (title === TITLES[0]) {
        await page.setViewportSize({ width: 1600, height: 900 })
        for (const inset of [64, 320]) for (const w of [900, 560, 380, 300]) {
          await page.evaluate(({ inset, w }) => {
            delete document.documentElement.dataset.desktop
            document.body.style.paddingLeft = `${inset}px`
            for (const split of document.querySelectorAll('.vc-split')) { split.classList.add('has-artifact'); split.lastElementChild.style.display = ''; split.firstElementChild.style.flex = `0 0 ${w}px`; split.firstElementChild.style.minWidth = '0' }
          }, { inset, w })
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
          const pills = page.locator('[data-variant="plain"] .vc-usage')
          if (!(await pills.isVisible())) continue
          // Not a mouse click: hovering opens the panel too, after 90 ms, and on a busy
          // machine it was over the pills before the press.
          const at = `${providers} provider(s), usage panel, ${w}px column ${inset}px from the left`
          assert.ok(await pills.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }), `${at}: a press on the pills reaches them`)
          await pills.dispatchEvent('click')
          await page.waitForSelector('[data-variant="plain"] .vc-usage-panel')
          const r = await page.evaluate(() => {
            const p = document.querySelector('[data-variant="plain"] .vc-usage-panel').getBoundingClientRect()
            const c = document.querySelector('[data-variant="plain"] .vc-split > .vc').getBoundingClientRect()
            return { left: p.left, right: p.right, bottom: p.bottom, column: c.left, vw: innerWidth, vh: innerHeight }
          })
          assert.ok(r.left >= r.column - 0.5, `${at}: it runs off the column's left (${Math.round(r.left)} < ${Math.round(r.column)})`)
          assert.ok(r.right <= r.vw + 0.5 && r.bottom <= r.vh + 0.5, `${at}: it leaves the window`)
          await page.keyboard.press('Escape')
          await page.waitForSelector('[data-variant="plain"] .vc-usage-panel', { state: 'detached' })
        }
        await page.evaluate(() => { document.body.style.paddingLeft = '' })
      }
      // One row in "…" for each control folded away, in every variant.
      for (const h of await page.evaluate(measureHeaders)) {
        if (!h.folded || h.id === 'phone') continue
        await page.click(`[data-variant="${h.id}"] .vc-top-more`)
        await page.waitForSelector('.vc-top-menu [role="menuitem"]')
        const rows = await page.$$eval('.vc-top-menu [role="menuitem"]', (els) => els.map((e) => e.querySelector('.vc-top-menu-label')?.textContent))
        assert.equal(rows.length, h.folded, `${providers} provider(s), ${h.id} at 180px: ${h.folded} control(s) folded, but "…" has ${rows.length} rows (${rows.join(', ')})`)
        if (h.id === 'projectGroup') {
          for (const want of ['Show chats', 'New chat', 'Personal finance and planning', 'All totems', 'Project context', 'Totems in this chat', '12 files', '2 working', 'Browsing', 'AI usage']) {
            assert.ok(rows.includes(want), `${providers} provider(s), projectGroup at 180px: "${want}" is not in "…" (${rows.join(', ')})`)
          }
        }
        await page.keyboard.press('Escape')
        await page.waitForSelector('.vc-top-menu', { state: 'detached' })
      }
      await page.close()
    }
    await Promise.all([1, 2, 3, 4].map(async () => { while (combos.length) await check(combos.shift()) }))
  } finally { await browser.close(); served.close() }
})

const SHELL = `<div class="app shell panel-open term-open">
  <nav class="sh-rail">Totem</nav>
  <aside class="sh-panel">Chats<div class="panel-resize dock-left" role="separator"></div></aside>
  <main class="main"><div class="vc-split has-artifact">
    <div class="vc"><header class="vc-top">Fictional chat</header></div>
    <div class="panel-resize dock-right inline" role="separator"></div>
    <aside class="vc vc-artifact vc-files"><iframe title="canvas"></iframe></aside>
  </div></main>
  <aside class="term-panel"><div class="panel-resize dock-right" role="separator"></div>Terminal</aside>
</div>`

// The shell's minimums (shell.css, chat.css), restated here so the test checks them.
const CHAT_MIN = 380, SIDE_MIN = 320, CHATS_MIN = 220
const termMin = (vw) => Math.min(340, vw * 0.24)

async function shellPage(browser) {
  const page = await browser.newPage()
  const css = await Promise.all(['styles.css', 'shell.css', 'chat/chat.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
  await page.setContent(`<style>${css.join('\n')}</style>${SHELL}`)
  const measure = () => page.evaluate(() => {
    const w = (s) => document.querySelector(s).getBoundingClientRect().width
    return {
      chats: w('.sh-panel'), main: w('.main'), term: w('.term-panel'), chat: w('.vc-split > .vc:first-child'), side: w('.vc-artifact'),
      split: w('.vc-split'), handles: [...document.querySelectorAll('.panel-resize')].map((h) => getComputedStyle(h).display !== 'none'),
      termLeft: document.querySelector('.term-panel').getBoundingClientRect().left, mainRight: document.querySelector('.main').getBoundingClientRect().right,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }
  })
  // Each width lives where it is read (registered, not inherited): the shell's two on the shell, the side panel's on the panel.
  const setWidths = (vars) => page.evaluate((v) => {
    for (const [k, val] of Object.entries(v)) {
      const el = k === '--vc-side-w' ? document.querySelector('.vc-artifact') : document.querySelector('.app')
      if (val === null) el.style.removeProperty(k); else el.style.setProperty(k, val)
    }
  }, vars)
  return { page, measure, setWidths }
}

test('resized side panels keep their widths, give way before the page, and vanish on a phone', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const { page, measure, setWidths } = await shellPage(browser)

    // Nothing saved: the defaults, as before this change.
    await page.setViewportSize({ width: 2560, height: 900 })
    let m = await measure()
    assert.equal(Math.round(m.chats), 268, 'chats panel default')
    assert.equal(Math.round(m.term), 520, 'terminal default')
    assert.ok(Math.abs(m.chat - Math.min(m.split * 0.46, 640)) < 1.5, `chat keeps min(46%, 640px) by default (${m.chat})`)

    // Saved widths, on a wide screen: every panel takes exactly what was saved.
    await setWidths({ '--sh-panel-w': '400px', '--term-w': '600px', '--vc-side-w': '700px' })
    m = await measure()
    assert.deepEqual([Math.round(m.chats), Math.round(m.term), Math.round(m.side)], [400, 600, 700])
    assert.ok(m.handles.every(Boolean), 'every handle shows on desktop')
    assert.ok(Math.abs(m.mainRight - m.termLeft) < 1, 'the page meets the terminal')

    // The chats panel has a ceiling of its own.
    await setWidths({ '--sh-panel-w': '5000px' })
    assert.equal(Math.round((await measure()).chats), 560, 'chats panel tops out at 560px')

    // Laptop to small windows, with the defaults and with widths saved on a big monitor: the
    // chats panel and the terminal give way first. While either is above its minimum the chat
    // and its side panel keep theirs; below that everything shares what is left, and nothing
    // scrolls sideways.
    const configs = {
      defaults: { '--sh-panel-w': null, '--term-w': null, '--vc-side-w': null },
      big: { '--sh-panel-w': '420px', '--term-w': '760px', '--vc-side-w': '900px' },
    }
    for (const [name, vars] of Object.entries(configs)) {
      await setWidths(vars)
      for (const width of [1920, 1600, 1366, 1280, 1100, 1000, 900, 800, 721]) {
        await page.setViewportSize({ width, height: 900 })
        m = await measure()
        const at = `${name} @ ${width}px (chats ${m.chats}, term ${m.term}, chat ${m.chat}, side ${m.side})`
        assert.equal(m.overflow, false, `${at}: no sideways scroll`)
        assert.ok(m.chats >= CHATS_MIN - 0.5, `${at}: chats panel keeps its minimum`)
        assert.ok(m.term >= termMin(width) - 0.5, `${at}: terminal keeps its minimum`)
        const outerCanGive = m.chats > CHATS_MIN + 1 || m.term > termMin(width) + 1
        if (outerCanGive) assert.ok(m.chat >= CHAT_MIN - 0.5 && m.side >= SIDE_MIN - 0.5, `${at}: chat and side panel keep their minimums while an outer panel can give`)
        assert.ok(m.main >= Math.min(CHAT_MIN + SIDE_MIN, width - 64 - CHATS_MIN - termMin(width)) - 1, `${at}: page keeps what it needs or all that is left`)
        assert.ok(Math.abs(m.chat + m.side - m.split) < 1.5, `${at}: chat and side panel fill the split`)
      }
    }
    // The laptop case the council measured: 1366 with the defaults.
    await setWidths(configs.defaults)
    await page.setViewportSize({ width: 1366, height: 900 })
    m = await measure()
    assert.ok(m.chat >= CHAT_MIN - 0.5 && m.side >= SIDE_MIN - 0.5, `1366 defaults: chat ${m.chat}, side ${m.side}`)

    // And the saved widths come back once the window is wide again.
    await setWidths(configs.big)
    await page.setViewportSize({ width: 2560, height: 900 })
    m = await measure()
    assert.deepEqual([Math.round(m.chats), Math.round(m.term), Math.round(m.side)], [420, 760, 900])

    // A phone: the terminal and the side panel are full-screen sheets with no handle.
    await page.evaluate(() => { document.querySelector('.app').classList.remove('panel-open'); document.querySelector('.sh-panel').style.display = 'none'; document.querySelector('.sh-rail').style.display = 'none' })
    await page.setViewportSize({ width: 390, height: 844 })
    m = await measure()
    assert.equal(m.overflow, false, 'phone: no sideways scroll')
    assert.ok(m.handles.every((shown) => !shown), 'phone: no resize handles')
    assert.equal(Math.round(m.term), 390, 'phone: terminal fills the screen')
    assert.equal(Math.round(m.side), 390, 'phone: side panel fills the screen')
    assert.equal(Math.round(m.main), 390, 'phone: the page keeps the full width')
  } finally { await browser.close() }
})

test('a resize strip reaches at most 2px past its edge, so the neighbour\'s scrollbar still scrolls', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const { page } = await shellPage(browser)
    await page.setViewportSize({ width: 1920, height: 900 })
    const hits = await page.evaluate(() => {
      const isHandle = (x, y) => !!document.elementFromPoint(x, y)?.classList.contains('panel-resize')
      const y = 400
      const chatsEdge = document.querySelector('.sh-panel').getBoundingClientRect().right
      const chatEdge = document.querySelector('.vc-split > .vc:first-child').getBoundingClientRect().right
      const termEdge = document.querySelector('.term-panel').getBoundingClientRect().left
      return {
        // Inside the neighbour, 3px from the edge: its scrollbar's, not the strip's.
        chatsOut: isHandle(chatsEdge + 3, y), chatOut: isHandle(chatEdge - 3, y), termOut: isHandle(termEdge - 3, y),
        // On the edge and inside the panel: the strip's.
        chatsIn: isHandle(chatsEdge - 1, y) && isHandle(chatsEdge - 7, y),
        sideIn: isHandle(chatEdge, y) && isHandle(chatEdge + 9, y),
        termIn: isHandle(termEdge, y) && isHandle(termEdge + 9, y),
      }
    })
    assert.deepEqual(hits, { chatsOut: false, chatOut: false, termOut: false, chatsIn: true, sideIn: true, termIn: true })
  } finally { await browser.close() }
})

test('without @property (older Safari and Firefox) the shell still lays out from the fallbacks', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const css = await Promise.all(['styles.css', 'shell.css', 'chat/chat.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    const stripped = css.join('\n').replace(/@property[^}]*\}/g, '')
    assert.ok(!/@property/.test(stripped))
    await page.setContent(`<style>${stripped}</style>${SHELL}`)
    await page.setViewportSize({ width: 2560, height: 900 })
    const w = () => page.evaluate(() => ({ rail: document.querySelector('.sh-rail').getBoundingClientRect().width, chats: document.querySelector('.sh-panel').getBoundingClientRect().width, term: document.querySelector('.term-panel').getBoundingClientRect().width }))
    assert.deepEqual(await w(), { rail: 64, chats: 268, term: 520 })
    await page.evaluate(() => { const app = document.querySelector('.app'); app.style.setProperty('--sh-panel-w', '400px'); app.style.setProperty('--term-w', '600px') })
    assert.deepEqual(await w(), { rail: 64, chats: 400, term: 600 })
  } finally { await browser.close() }
})

test('a canvas widened at 1366 keeps its width while held and from its saved width after a resize or reload', { skip: !executablePath }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    const { page, measure, setWidths } = await shellPage(browser)
    await page.setViewportSize({ width: 1366, height: 900 })
    // Saved chats 400 and terminal 520 do not both fit: the grid squeezes them.
    await setWidths({ '--sh-panel-w': '400px', '--term-w': '520px', '--vc-side-w': null })
    const before = await measure()
    assert.deepEqual([Math.round(before.chats), Math.round(before.term), Math.round(before.side), Math.round(before.chat)], [247, 354, 320, 380])
    // After the gesture (ResizeHandle's keep): the canvas saved at its new width and
    // published as --side-saved, the terminal saved at its saved 520 less the 20 it
    // gave, both drawn where the gesture left them, the chats panel held at 247.
    await setWidths({ '--term-w': '334px', '--vc-side-w': '340px', '--side-saved': '340px', '--sh-panel-w': '247px' })
    let m = await measure()
    assert.deepEqual([Math.round(m.chats), Math.round(m.term), Math.round(m.side), Math.round(m.chat)], [247, 334, 340, 380], 'no snap-back while held')
    // The holds drop (a resize, a reload): saved widths alone. The page keeps the
    // canvas's saved width, so the chats panel and the terminal share the squeeze
    // and the canvas stays at 340.
    await setWidths({ '--sh-panel-w': '400px', '--term-w': '500px' })
    m = await measure()
    assert.equal(m.overflow, false)
    assert.deepEqual([Math.round(m.side), Math.round(m.chat)], [340, 380], `saved widths keep the canvas (chats ${m.chats}, terminal ${m.term})`)
    assert.ok(m.chats >= 220 && m.term >= 1366 * 0.24 - 1, 'the outer panels squeeze to no less than their minimums')
    // Without --side-saved (the page reserving only the panel's minimum) the canvas would lose it.
    await setWidths({ '--side-saved': null })
    assert.equal(Math.round((await measure()).side), 320, 'the page minimum is what keeps it')
    await setWidths({ '--side-saved': '340px' })
    // Wide again: every saved width.
    await page.setViewportSize({ width: 2560, height: 900 })
    m = await measure()
    assert.deepEqual([Math.round(m.chats), Math.round(m.term), Math.round(m.side)], [400, 500, 340])
  } finally { await browser.close() }
})

// The Mac app's title strip also carries the AI usage pills, at its right end, on
// every page (components/TitleStrip.tsx); the rail's foot and the chat header then
// leave them out. Only the pills take clicks, so the rest of the strip still drags
// the window, and their panel hangs down inside the window. Full screen (no strip)
// and the Windows app keep the pills where a browser has them.
test('the Mac app keeps the usage pills at the title strip\'s right end', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'components/TitleStrip.harness.tsx' })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const providers of [3, 1]) for (const height of [800, 320]) {
      const page = await browser.newPage({ viewport: { width: 1200, height } })
      const snapshot = JSON.stringify(usageSnapshot(providers))
      await page.route('**/api/ai-usage**', (r) => r.fulfill({ status: 200, contentType: r.request().url().includes('/stream') ? 'text/event-stream' : 'application/json', body: r.request().url().includes('/stream') ? `data: ${snapshot}\n\n` : snapshot }))
      await page.goto(`${served.url}?desktop=macos`)
      await page.waitForSelector('.vc-usage-chip', { state: 'attached' })
      const at = `${providers} provider(s), ${height}px window`
      const where = () => page.evaluate(() => Object.fromEntries(['.sh-strip-usage', '.sh-rail', '.vc-top'].map((s) => [s, document.querySelectorAll(`${s} .vc-usage-chip`).length])))
      assert.deepEqual(await where(), { '.sh-strip-usage': providers, '.sh-rail': 0, '.vc-top': 0 }, `${at}: the pills show once, in the strip`)
      const m = await page.evaluate(() => {
        const r = document.querySelector('.sh-strip-usage .vc-usage').getBoundingClientRect()
        const pick = (x, y) => { const e = document.elementFromPoint(x, y); return e === document.querySelector('.app.shell') ? 'shell' : e?.closest('.vc-usage') ? 'pills' : e?.className || e?.tagName }
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, onPill: pick(r.left + r.width / 2, r.top + r.height / 2), beside: pick(r.left - 20, 20), gap: pick(r.right + 5, 20), middle: pick(innerWidth / 2, 20) }
      })
      // Inside the 40px strip, past the traffic lights (about 77px in), at the window's right end.
      assert.ok(m.top >= 4 && m.bottom <= 36, `${at}: the pills sit inside the strip (${m.top}–${m.bottom})`)
      assert.ok(m.left > 90 && m.right <= m.vw - 6 && m.right >= m.vw - 24, `${at}: the pills sit at the strip's right end (${m.left}–${m.right} of ${m.vw})`)
      // A press on a pill is the pills'; beside and between them it reaches the shell, which drags the window (desktop.ts).
      assert.equal(m.onPill, 'pills', `${at}: a press on a pill reaches it`)
      for (const k of ['beside', 'gap', 'middle']) assert.equal(m[k], 'shell', `${at}: the strip ${k} the pills drags the window (got ${m[k]})`)
      await page.locator('.sh-strip-usage .vc-usage').dispatchEvent('click') // no mouse, as above
      await page.waitForSelector('.sh-strip-usage .vc-usage-panel')
      await page.locator('.sh-strip-usage .vc-usage-panel').evaluate((e) => Promise.all(e.getAnimations({ subtree: true }).map((a) => a.finished)))
      const p = await page.evaluate(() => {
        const r = document.querySelector('.sh-strip-usage .vc-usage-panel').getBoundingClientRect()
        const e = document.elementFromPoint(r.left + r.width / 2, Math.min(r.bottom - 4, 60))
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, onTop: !!e?.closest('.vc-usage-panel') }
      })
      assert.ok(p.top >= 0 && p.top < 40 && p.bottom > 40, `${at}: the panel hangs down from the strip (${p.top}–${p.bottom})`)
      assert.ok(p.left >= 0 && p.right <= p.vw + 0.5 && p.bottom <= p.vh + 0.5, `${at}: the panel stays inside the window (${JSON.stringify(p)})`)
      assert.ok(p.onTop, `${at}: nothing covers the panel`)
      await page.keyboard.press('Escape')
      await page.waitForSelector('.sh-strip-usage .vc-usage-panel', { state: 'detached' })
      // Full screen has no strip: the pills go back to the rail (and to a chat's header).
      await page.evaluate(() => document.documentElement.classList.add('wc-fullscreen'))
      await page.waitForSelector('.sh-strip-usage', { state: 'detached' })
      assert.deepEqual(await where(), { '.sh-strip-usage': 0, '.sh-rail': providers, '.vc-top': providers }, `${at}: full screen puts the pills back`)
      await page.evaluate(() => document.documentElement.classList.remove('wc-fullscreen'))
      await page.waitForSelector('.sh-strip-usage .vc-usage-chip')
      // The Windows app and a browser never had the strip.
      for (const desktop of ['windows', '']) {
        await page.goto(`${served.url}?desktop=${desktop}`)
        await page.waitForSelector('.vc-usage-chip', { state: 'attached' })
        assert.deepEqual(await where(), { '.sh-strip-usage': 0, '.sh-rail': providers, '.vc-top': providers }, `${at}, ${desktop || 'browser'}: the pills stay in the rail and the header`)
      }
      await page.close()
    }
  } finally { await browser.close(); served.close() }
})

// The rail (components/Shell.tsx, railFit.ts) shows as many pages as the window has room
// for and puts the rest under More. It used to scroll with no sign of it, so at 820px in
// the Windows app the last pages were simply not there. This draws the real rail with
// every page a full set-up has, at the window sizes the app is used at, in each kind of
// window: every page must be on the rail, whole, or in More, and the usage pills fold
// before a page leaves.
const RAIL_PAGES = ['Overview', 'Chat', 'Productivity', 'Feed', 'Search', 'Dev', 'Fleet', 'Home', 'Analytics', 'Money', 'Messages']
const RAIL_CHROMES = [['a browser', ''], ['Mac', 'desktop=macos'], ['Mac full screen', 'desktop=macos&full=1'], ['Windows', 'desktop=windows']]
const RAIL_WINDOWS = [[1440, 900], [1180, 820], [1100, 700], [900, 560], [900, 420]]

function measureRail() {
  const box = (e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right } }
  const nav = document.querySelector('.sh-rail')
  const list = [...nav.querySelectorAll('.sh-rail-tabs > button')]
  const more = list.pop()
  const pills = [...nav.querySelectorAll('.sh-rail-foot .vc-usage-chip')].filter((e) => e.getClientRects().length)
  const foot = nav.querySelector('.sh-rail-foot').getBoundingClientRect()
  return {
    pages: list.map((b) => b.getAttribute('aria-label')), boxes: [...list, more].map(box), more: more.getAttribute('aria-label'),
    // A button is reachable when a press at its middle lands on it.
    hit: [...list, more].every((b) => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) }),
    fold: nav.dataset.fold, pills: pills.length, foot: foot.top, footEnd: foot.bottom, vh: innerHeight, slot: more.offsetHeight + 6,
  }
}

test('every page is on the rail or under its More, in every window', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'components/Rail.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'todos/menu.css'] })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const providers of [0, 1, 3]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      const snapshot = JSON.stringify(usageSnapshot(providers))
      await page.route('**/api/ai-usage**', (r) => r.fulfill({ status: 200, contentType: r.request().url().includes('/stream') ? 'text/event-stream' : 'application/json', body: r.request().url().includes('/stream') ? `data: ${snapshot}\n\n` : snapshot }))
      for (const [name, query] of RAIL_CHROMES) for (const chats of [0, 1]) {
        await page.goto(`${served.url}?${query}&chats=${chats}`)
        await page.waitForSelector('.sh-rail-tabs > button')
        if (providers) await page.waitForSelector('.vc-usage-chip', { state: 'attached' })
        for (const [width, height] of RAIL_WINDOWS) {
          await page.setViewportSize({ width, height })
          // The page hears of the new size a moment later, and a resize closes the menu.
          await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height])
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
          const m = await page.evaluate(measureRail)
          const at = `${name}, ${width}x${height}, chats ${chats ? 'shown' : 'hidden'}, ${providers} provider(s)`
          for (const b of m.boxes) assert.ok(b.top >= 0 && b.bottom <= m.foot + 0.5, `${at}: a button is cut off (${JSON.stringify(b)}, the foot starts at ${m.foot})`)
          assert.ok(m.footEnd <= m.vh + 0.5, `${at}: the foot runs off the window (${m.footEnd} of ${m.vh})`)
          assert.ok(m.hit, `${at}: every button takes its own click`)
          assert.deepEqual(m.pages, RAIL_PAGES.slice(0, m.pages.length), `${at}: the rail keeps the pages' order`)
          // The pills give way first: a page leaves only once they are folded, and only when there is no room for it.
          if (m.pages.length < RAIL_PAGES.length) {
            assert.equal(m.fold, 'pills', `${at}: pages left while the pills were whole`)
            assert.ok(m.foot - m.boxes.at(-1).bottom < m.slot + 12, `${at}: ${RAIL_PAGES.length - m.pages.length} page(s) left with room to spare`)
          }
          if (m.pills > 1) assert.notEqual(m.fold, 'pills', `${at}: folded pills show one provider`)
          // No mouse: left where the last window's More was, it can rest on the pills, whose panel then covers More.
          await page.locator('.sh-rail-tabs > button').last().dispatchEvent('click')
          const menu = await (await page.waitForFunction(() => {
            const el = document.querySelector('.tk-menu')
            const r = el?.getBoundingClientRect()
            return el && { items: [...document.querySelectorAll('.tk-menu [role="menuitemradio"] .tk-menu-label')].map((e) => e.textContent), top: r.top, bottom: r.bottom, left: r.left, right: r.right, vw: innerWidth, vh: innerHeight }
          })).jsonValue()
          assert.deepEqual([...m.pages, ...menu.items], [...RAIL_PAGES, 'Brain'], `${at}: every page is on the rail or in More`)
          assert.ok(menu.top >= 0 && menu.bottom <= menu.vh && menu.left > 0 && menu.right <= menu.vw, `${at}: the menu stays inside the window (${JSON.stringify(menu)})`)
          await page.keyboard.press('Escape')
          await page.waitForSelector('.tk-menu', { state: 'detached' })
        }
        // The whole rail stands at 900px where nothing but the pills is in the way.
        await page.setViewportSize({ width: 1440, height: 1000 })
        await page.waitForFunction((n) => document.querySelectorAll('.sh-rail-tabs > button').length === n + 1, RAIL_PAGES.length)
      }
      await page.close()
    }
  } finally { await browser.close(); served.close() }
})

// A page that stands in More is opened with the keyboard alone, and the rail says where he is.
test('a page under More opens from the keyboard and marks More', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'components/Rail.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'todos/menu.css'] })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } })
    await page.goto(`${served.url}?desktop=windows&chats=1`)
    await page.waitForSelector('.sh-rail-tabs > button')
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent)
    const order = []
    for (let i = 0; i < 20; i++) { await page.keyboard.press('Tab'); order.push(await focused()); if (order.at(-1) === 'Settings') break }
    const drawn = await page.evaluate(measureRail)
    assert.deepEqual(order.filter((l) => l !== 'Totems'), [...drawn.pages, 'More', 'Inbox', 'Settings'], 'Tab follows the rail from top to bottom, More after its pages')
    await page.locator('.sh-rail-tabs > button').last().focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.closest('.tk-menu'))
    assert.equal(await focused(), RAIL_PAGES[drawn.pages.length], 'the menu opens on the first page that has no room')
    await page.keyboard.press('ArrowDown')
    const next = await focused()
    await page.keyboard.press('Enter')
    await page.waitForSelector('.tk-menu', { state: 'detached' })
    const marks = await page.evaluate(() => [...document.querySelectorAll('.sh-rail [aria-current="page"]')].map((e) => ({ label: e.getAttribute('aria-label'), on: e.classList.contains('on') })))
    assert.deepEqual(marks, [{ label: `More, ${next} open`, on: true }])
    await page.waitForFunction((label) => document.activeElement?.getAttribute('aria-label') === label, `More, ${next} open`) // focus goes back to More
    // With room for it, the page takes its place on the rail and the mark goes with it.
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForFunction((label) => document.querySelector('.sh-rail [aria-current="page"]')?.getAttribute('aria-label') === label, next)
    await page.close()
  } finally { await browser.close(); served.close() }
})

// The chats panel (chat/ChatsNav.tsx) is one list of every chat, with the scope button
// pinned above it and the Tasks card, Snoozed and Settled pinned under it (PanelDock.tsx).
// The list must scroll inside the panel, or one longer than the window is cut off with no way down (the desktop app has no page
// scroll to fall back on): the old Tasks and Totems faces once put their rows
// straight into the non-scrolling .vc-threads. This draws the real SidePanel and
// MobileDrawer (web/src/chat/ChatsPanel.harness.tsx) with fictional chats, some
// linked to fictional tasks (gathered under their task's row, the other tasks in the
// card), and scrolls with the mouse wheel, as the owner does.
// On a phone the drawer stays one scroll, with no list scrolling on its own inside it.
const ago = (h) => new Date(Date.now() - h * 3600e3).toISOString()
const panelApi = (url) => {
  const path = url.split('?')[0]
  if (path === '/api/threads') {
    // Minutes apart, so none is old enough to settle on its own.
    return { threads: Array.from({ length: 60 }, (_, i) => {
      const at = Date.now() - (i + 1) * 60e3
      return { id: `c${i}`, kind: 'regular', title: `Fictional chat ${i}`, createdAt: at, updatedAt: at, messages: [{ id: `c${i}-u`, role: 'user', content: 'Fictional.', createdAt: at }], messageCount: 1, summary: true, ...(i % 3 === 0 ? { taskId: `k${i % 45}` } : {}) }
    }) }
  }
  if (path === '/api/todos/board') {
    return { counts: { archived: 0, snoozed: 0, deleted: 0 }, todos: Array.from({ length: 45 }, (_, i) => ({
      id: `k${i}`, title: `Fictional task ${String(i).padStart(2, '0')}`, description: '', area: 'Personal', ventureTag: null, status: 'todo', priority: 1, dueDate: null, recurrence: null,
      snoozedUntil: null, position: i, createdAt: ago(48), updatedAt: ago(1), completedAt: null, outcome: null, archivedAt: null, deletedAt: null,
      tags: [], notes: [], relations: [], lists: [], externalLinks: [], issueLink: null,
    })) }
  }
  return null
}

test('the chats panel scrolls to its last chat, its cards fit, and the phone drawer stays one scroll', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api: panelApi })
  const browser = await chromium.launch({ executablePath })
  const lastTitle = 'Fictional chat 59'
  try {
    const layouts: { name: string; desktop?: string; phone?: boolean }[] = [{ name: 'desktop' }, { name: 'macOS app', desktop: 'macos' }, { name: 'Windows app', desktop: 'windows' }, { name: 'phone', phone: true }]
    for (const layout of layouts) {
      const page = await browser.newPage({ viewport: layout.phone ? { width: 390, height: 700 } : { width: 1200, height: 600 } })
      await page.goto(`${served.url}?${new URLSearchParams({ ...(layout.phone ? { phone: '1' } : {}), ...(layout.desktop ? { desktop: layout.desktop } : {}) })}`)
      const frame = layout.phone ? '.sh-drawer' : '.sh-panel'
      const where = layout.name
      // Tasks load after the chats: wait for a group's task row and the card, too.
      await page.waitForFunction((frame) => !!document.querySelector(`${frame} .tn-group .st-task-name`) && !!document.querySelector(`${frame} .tn-card .tn-section-head`), frame, { timeout: 10000 })
        .catch(() => assert.fail(`${where}: no group showed its task, or no Tasks card`))
      const shape = await page.evaluate((frame) => ({
        groups: document.querySelectorAll(`${frame} .tn-group`).length,
        pairs: [...document.querySelectorAll(`${frame} .tn-group-chats`)].filter((g) => g.children.length === 2).length,
        badges: document.querySelectorAll(`${frame} .sb-task-title`).length,
        left: document.querySelector(`${frame} .tn-card .tn-section.undated .tn-count`)?.textContent,
        rows: document.querySelectorAll(`${frame} .tn-card .st-task`).length,
        inList: !!document.querySelector(`${frame} .vc-threads-list .tn-card`),
      }), frame)
      // 20 linked chats on 15 tasks (k0–k42 by 3, then k0–k12 again): five tasks hold two chats, 30 tasks have none.
      assert.deepEqual([shape.groups, shape.pairs], [15, 5], `${where}: one group per task, its chats under it`)
      assert.equal(shape.badges, 0, `${where}: a grouped chat has no badge for the task its group's row already shows`)
      assert.deepEqual([shape.left, shape.rows], ['30', 0], `${where}: the card counts the tasks not drawn above, folded`)
      assert.equal(shape.inList, false, `${where}: the card stays out of the chats' scroll`)
      await page.waitForFunction(([frame, lastTitle]) => [...document.querySelectorAll(`${frame} .vc-thread-title`)].some((e) => e.textContent === lastTitle), [frame, lastTitle], { timeout: 10000 })
        .catch(async () => assert.fail(`${where}: the harness never drew "${lastTitle}" (drew ${JSON.stringify(await page.evaluate((frame) => [...document.querySelectorAll(`${frame} .vc-thread-title`)].map((e) => e.textContent).slice(-3), frame))})`))
      const box = await page.locator(frame).boundingBox()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.75)
      for (let i = 0; i < 40; i++) await page.mouse.wheel(0, 300)
      await page.waitForTimeout(150)
      const got = await page.evaluate(([frame, lastTitle]) => {
        const f = document.querySelector(frame).getBoundingClientRect()
        const last = [...document.querySelectorAll(`${frame} .vc-thread-title`)].find((e) => e.textContent === lastTitle).getBoundingClientRect()
        const dock = document.querySelector(`${frame} .sb-dock`).getBoundingClientRect()
        const scrollers = [...document.querySelectorAll(`${frame} *`)].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.className)
        const scope = document.querySelector(`${frame} .sb-scope`)?.getBoundingClientRect()
        const wide = [...document.querySelectorAll(`${frame} .sb-card`)].filter((c) => c.scrollWidth > c.clientWidth + 1 || c.getBoundingClientRect().right > f.right + 1).length
        return { frameTop: f.top, frameBottom: f.bottom, lastTop: last.top, lastBottom: last.bottom, dockTop: dock.top, dockBottom: dock.bottom, scrollers, scopeTop: scope ? scope.top : null, wide, pageGrew: document.documentElement.scrollHeight > innerHeight }
      }, [frame, lastTitle])
      assert.ok(got.lastTop >= got.frameTop && got.lastBottom <= got.frameBottom + 1, `${where}: the wheel brings "${lastTitle}" into view (row ${got.lastTop}–${got.lastBottom}, panel ${got.frameTop}–${got.frameBottom})`)
      assert.equal(got.pageGrew, false, `${where}: the page itself does not grow`)
      if (layout.phone) assert.deepEqual(got.scrollers, ['sh-drawer-scroll'], `${where}: the drawer is the only scroller`)
      else assert.ok(got.scopeTop !== null && got.scopeTop >= got.frameTop && got.scopeTop < got.frameTop + 200, `${where}: the scope button stays at the top while the chats scroll (${got.scopeTop})`)
      assert.equal(got.wide, 0, `${where}: every card fits the panel`)
      assert.ok(got.lastBottom <= got.dockTop + 1 && got.dockBottom <= got.frameBottom + 1, `${where}: the foot sits under the last chat, inside the panel (${JSON.stringify(got)})`)
      // Thirty tasks opened in the card scroll inside it, and leave the chats their room; on the phone they join the one scroll.
      await page.locator(`${frame} .tn-section.undated .tn-section-head`).click()
      const opened = await page.evaluate((frame) => {
        const r = (sel) => document.querySelector(`${frame} ${sel}`).getBoundingClientRect()
        return {
          panel: r('.sb-panel').height, dock: r('.sb-dock').height, list: r('.vc-threads-list').height, dockBottom: r('.sb-dock').bottom, frameBottom: document.querySelector(frame).getBoundingClientRect().bottom,
          scrollers: [...document.querySelectorAll(`${frame} *`)].filter((e) => e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.className),
        }
      }, frame)
      if (layout.phone) assert.deepEqual(opened.scrollers, ['sh-drawer-scroll'], `${where}: still the only scroller with the card open`)
      else {
        assert.ok(opened.dock <= opened.panel * 0.62 + 1 && opened.list > opened.panel * 0.25, `${where}: an open card leaves the chats their room (${JSON.stringify(opened)})`)
        assert.ok(opened.scrollers.includes('tn-card-body') && opened.dockBottom <= opened.frameBottom + 1, `${where}: the card's tasks scroll inside it`)
      }
      await page.close()
    }
  } finally {
    await browser.close()
    served.close()
  }
})

test('a task row\'s right-click menu opens at the pointer, fits the window, and edits the task', { skip: !executablePath || !esbuild }, async () => {
  const patches: any[] = []
  const api = (url) => panelApi(url)
  const served = await serveHarness({
    entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css', 'todos/menu.css'], api,
  })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    await page.addInitScript(() => localStorage.setItem('totem.tasks.openDue', '["undated"]'))
    await page.route(/\/api\/todos\/k\d+$/, async (route) => {
      if (route.request().method() === 'PATCH') patches.push(JSON.parse(route.request().postData() || '{}'))
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"fictional"}' })
    })
    await page.goto(served.url)
    const row = page.locator('.sh-panel .tn-group .st-task').nth(1)
    await row.waitFor({ timeout: 10000 })
    const name = (await row.locator('.st-task-name').textContent())!
    // The open Tasks card leaves the list a short window: the row may start below it.
    await row.scrollIntoViewIfNeeded()
    const box = (await row.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' })
    const menu = page.getByRole('menu', { name: `Task: ${name}` })
    await menu.waitFor({ timeout: 3000 })
    const m = (await menu.boundingBox())!
    assert.ok(Math.abs(m.x - (box.x + box.width / 2)) < 2, `the menu opens at the pointer (${m.x} vs ${box.x + box.width / 2})`)
    assert.ok(m.y >= 0 && m.y + m.height <= 600, 'the menu fits the window')
    // Resting on Due date flies its menu out beside the main one, which stays open.
    await page.getByRole('menuitem', { name: /^Due date/ }).hover()
    const due = page.getByRole('menu', { name: /^Due date for/ })
    await due.waitFor({ timeout: 3000 })
    const f = (await due.boundingBox())!
    assert.ok(Math.abs(f.x - (m.x + m.width)) < 4, `the flyout sits beside the menu (${f.x} vs ${m.x + m.width})`)
    assert.ok(f.y >= 0 && f.y + f.height <= 600, `the flyout fits the window (${f.y}–${f.y + f.height})`)
    assert.ok(await menu.isVisible(), 'the main menu stays open')
    await page.getByRole('menuitem', { name: /^Priority/ }).hover()
    await page.getByRole('menu', { name: /^Priority for/ }).waitFor({ timeout: 3000 })
    assert.equal(await due.count(), 0, 'moving to another item swaps the flyout')
    // The answer, not the request: the route handler has recorded the body by then.
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH')
    await page.getByRole('menuitemradio', { name: /^P1/ }).click()
    await saved
    assert.deepEqual(patches.at(-1), { priority: 4 }, 'Priority › P1 saves the task')
    assert.equal(await page.getByRole('menu').count(), 0, 'a pick closes the whole menu')

    const last = page.locator('.sh-panel .tn-card .st-task').last()
    await last.scrollIntoViewIfNeeded()
    const lb = (await last.boundingBox())!
    await page.mouse.click(lb.x + 40, Math.min(lb.y + lb.height / 2, 590), { button: 'right' })
    const up = (await page.getByRole('menu').boundingBox())!
    assert.ok(up.y >= 0 && up.y + up.height <= 600, `the last row's menu fits the window (${up.y}–${up.y + up.height})`)
    await page.close()
  } finally {
    await browser.close()
    served.close()
  }
})

// A T3 Code thread linked to an open task is listed under it with the task's chats, and
// is a link to T3 Code, not a chat. A task whose only work is in T3 Code still heads a group.
const T3_ENV = '0f3c9a52-7d1e-4b6a-9c2d-5e8f1a2b3c4d'
const t3Api = (url) => {
  const body: any = panelApi(url)
  if (url.split('?')[0] !== '/api/todos/board') return body
  const thread = (n, linkedAt) => ({
    // Thread 1's title runs past the row's width, to the "…" beside it.
    id: `l${n}`, environmentId: T3_ENV, threadId: `thread-${n}`, title: `Fictional T3 thread ${n}${n === 1 ? ' with a title long enough to reach the edge of the row' : ''}`,
    appUrl: `t3code://threads/${T3_ENV}/thread-${n}`, webUrl: `https://app.t3.codes/threads/${T3_ENV}/thread-${n}`, linkedAt,
  })
  body.todos[0].t3Threads = [thread(1, new Date(Date.now() - 90e3).toISOString())]
  body.todos[44].t3Threads = [thread(2, new Date(Date.now() - 30e3).toISOString())]
  return body
}

test('the chats panel lists a task\'s T3 Code threads as links to T3 Code', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api: t3Api })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const phone of [false, true]) {
      // The phone as a touch screen (hover: none), where every chat's "…" shows with its 44 px target.
      const page = await browser.newPage(phone ? { viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true } : { viewport: { width: 1200, height: 600 } })
      await page.goto(`${served.url}${phone ? '?phone=1' : ''}`)
      const frame = phone ? '.sh-drawer' : '.sh-panel'
      const where = phone ? 'phone' : 'desktop'
      await page.waitForSelector(`${frame} .sb-t3 a`, { timeout: 10000 }).catch(() => assert.fail(`${where}: no T3 Code thread was listed`))
      const got = await page.evaluate((frame) => {
        const f = document.querySelector(frame).getBoundingClientRect()
        const rows = [...document.querySelectorAll(`${frame} .sb-t3`)]
        return {
          titles: rows.map((r) => r.querySelector('.vc-thread-title').textContent),
          hrefs: rows.map((r) => r.querySelector('a').getAttribute('href')),
          wide: rows.filter((r) => r.scrollWidth > r.clientWidth + 1 || r.getBoundingClientRect().right > f.right + 1).length,
          lonely: [...document.querySelectorAll(`${frame} .tn-group`)].some((g) => g.querySelector('.st-task-name')?.textContent === 'Fictional task 44' && g.querySelector('.sb-t3')),
        }
      }, frame)
      assert.deepEqual(got.titles.map((t) => t.slice(0, 21)).sort(), ['Fictional T3 thread 1', 'Fictional T3 thread 2'], `${where}: both threads are listed once`)
      assert.ok(got.hrefs.every((h) => h.startsWith('t3code://threads/') || h.startsWith('https://app.t3.codes/threads/')), `${where}: each opens T3 Code (${got.hrefs})`)
      assert.equal(got.wide, 0, `${where}: every thread's row fits the panel`)
      if (phone) {
        const sideways = await page.evaluate(() => { const e = document.querySelector('.sh-drawer-scroll'); return e.scrollWidth - e.clientWidth })
        assert.ok(sideways <= 0, `${where}: the drawer does not scroll sideways (${sideways}px)`)
        assert.ok(await page.evaluate(() => matchMedia('(hover: none)').matches), `${where}: drawn as a touch screen`)
        // Each chat is a thumb tall, or the 44 px targets of two stacked "…" would overlap.
        const shortest = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.sh-drawer .sb-card')].map((c) => c.getBoundingClientRect().height)))
        assert.ok(shortest >= 44, `${where}: a chat's row is ${shortest}px tall`)
        // A tap on a card's words (its status, the end of its title) opens the row, never the
        // "…" whose 44 px target sits beside them.
        const taps = await page.evaluate(() => [...document.querySelectorAll('.sh-drawer .sb-card')].flatMap((card) => {
          const hit = (el) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            const x = r.right - 2
            const y = r.top + r.height / 2
            const at = document.elementFromPoint(x, y)
            return at && at.closest('.vc-thread-more') ? `${card.querySelector('.vc-thread-title')?.textContent}: ${el.className.baseVal ?? el.className}` : null
          }
          return [hit(card.querySelector('.sb-status')), hit(card.querySelector('.sb-title-line .vc-thread-title'))].filter(Boolean)
        }))
        assert.deepEqual(taps, [], `${where}: taps on a card's words reach the "…" instead`)
      }
      assert.ok(got.lonely, `${where}: a task whose only work is in T3 Code heads a group`)
      if (process.env.T3_SHOTS) await page.screenshot({ path: `${process.env.T3_SHOTS}/${where}.png` })
      await page.close()
    }
  } finally {
    await browser.close()
    served.close()
  }
})

test('chat details and both row menus keep keyboard focus in reach', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api: panelApi })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 540 } })
    await page.goto(served.url)
    const row = page.locator('.sh-panel .tn-group .vc-thread.sb-card').first()
    await row.waitFor({ timeout: 5000 })
    await row.locator('.vc-thread-main').focus()
    await page.keyboard.press('ArrowRight')
    await page.waitForSelector('.sb-detail-title:focus', { timeout: 3000 })
    await page.keyboard.press('Escape')
    assert.ok(await row.locator('.vc-thread-main:focus').count())
    await row.locator('.vc-thread-more').press('Enter')
    await page.waitForSelector('.sb-options [role=menuitem]:focus', { timeout: 3000 })
    await page.getByRole('menuitem', { name: 'Snooze…' }).press('Enter')
    await page.waitForSelector('.vc-snooze-menu [role=menuitem]:focus', { timeout: 3000 })
    await page.keyboard.press('Escape')
    assert.ok(await row.locator('.vc-thread-more:focus').count())
  } finally {
    await browser.close()
    served.close()
  }
})

// The panel's Search row opens T3 Code's search over every chat (chat/ThreadSearch.tsx):
// a dialog that fits the window, lists the latest chats, narrows as he types, and
// opens the highlighted chat on Enter.
test('the chats panel\'s Search finds a chat and opens it', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api: panelApi })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const viewport of [{ width: 1200, height: 600 }, { width: 760, height: 420 }]) {
      const page = await browser.newPage({ viewport })
      await page.goto(served.url)
      await page.waitForFunction(() => document.querySelectorAll('.sh-panel .vc-thread-title').length > 10, null, { timeout: 10000 })
      const row = await page.evaluate(() => {
        const s = document.querySelector('.sh-panel .sh-search').getBoundingClientRect()
        const n = document.querySelector('.sh-panel .sh-new-chat').getBoundingClientRect()
        const p = document.querySelector('.sh-panel').getBoundingClientRect()
        return { beside: n.left >= s.right - 1 && Math.abs((n.top + n.bottom) / 2 - (s.top + s.bottom) / 2) < 2, inside: s.left >= p.left && n.right <= p.right + 1 }
      })
      assert.ok(row.beside && row.inside, `${viewport.width}px: New chat sits to the right of Search, on its line, inside the panel`)
      await page.click('.sh-panel .sh-search')
      await page.waitForSelector('.ts-dialog')
      const focused = await page.evaluate(() => document.activeElement?.closest('.ts-search') != null)
      assert.ok(focused, 'the search line has focus')
      const recent = await page.evaluate(() => document.querySelectorAll('.ts-row').length)
      assert.ok(recent > 0 && recent <= 12, `the latest chats show before anything is typed (${recent})`)
      await page.keyboard.type('chat 59')
      await page.waitForFunction(() => document.querySelector('.ts-row .ts-title')?.textContent === 'Fictional chat 59', null, { timeout: 5000 })
        .catch(async () => assert.fail(`typing found ${JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.ts-title')].map((e) => e.textContent)))}`))
      const fit = await page.evaluate(() => {
        const d = document.querySelector('.ts-dialog').getBoundingClientRect()
        const wide = [...document.querySelectorAll('.ts-row')].filter((r) => r.scrollWidth > r.clientWidth + 1).length
        return { inside: d.top >= 0 && d.bottom <= innerHeight && d.left >= 0 && d.right <= innerWidth, wide, pageGrew: document.documentElement.scrollWidth > innerWidth }
      })
      assert.ok(fit.inside, `${viewport.width}px: the dialog fits the window`)
      assert.equal(fit.wide, 0, 'every result fits its row')
      assert.equal(fit.pageGrew, false, 'the page does not grow sideways')
      await page.keyboard.press('Enter')
      await page.waitForSelector('.ts-dialog', { state: 'detached', timeout: 2000 })
      await page.waitForFunction(() => document.querySelector('.sh-panel .vc-thread.active .vc-thread-title')?.textContent === 'Fictional chat 59', null, { timeout: 5000 })
        .catch(() => assert.fail('Enter opens the chat'))
      // Escape closes it without opening anything.
      await page.click('.sh-panel .sh-search')
      await page.waitForSelector('.ts-dialog')
      await page.keyboard.press('Escape')
      await page.waitForSelector('.ts-dialog', { state: 'detached', timeout: 2000 })
      await page.close()
    }
  } finally {
    await browser.close()
    served.close()
  }
})

// The open Snoozed shelf scrolls on its own and is only as tall as its rows, so a menu drawn
// inside it would be cut off: a T3 Code thread's opens over the page, as a chat's does.
test('a snoozed T3 Code thread\'s menu is in reach from the short Snoozed shelf', { skip: !executablePath || !esbuild }, async () => {
  const api = (url) => {
    const body: any = t3Api(url)
    if (url.split('?')[0] === '/api/todos/board') body.todos[44].t3Threads[0].snoozedUntil = new Date(Date.now() + 864e5).toISOString()
    return body
  }
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    await page.goto(served.url)
    await page.locator('.sh-panel .sb-away', { hasText: 'Snoozed' }).click({ timeout: 10000 })
    const row = page.locator('.sh-panel .sb-dock .sb-t3')
    await row.hover()
    await row.locator('.vc-thread-more').click()
    const menu = page.getByRole('menu')
    await menu.waitFor({ timeout: 3000 })
    const items = await menu.evaluate((m) => [...m.querySelectorAll('[role="menuitem"]')].map((b) => {
      const r = b.getBoundingClientRect()
      return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }))
    assert.deepEqual(items, [true, true, true, true], 'every item can be clicked')
    await page.close()
  } finally {
    await browser.close()
    served.close()
  }
})

// A chat its agent marked done (doneAt) offers Settle at the end of its row, and
// keeps it under the pointer. It once sat on a row of its own that hid on hover, so the
// card shrank under the mouse, unhovered, grew back and flickered.
test('a done chat\'s Settle sits on its row and stays put on hover', { skip: !executablePath || !esbuild }, async () => {
  const api = (url) => {
    const got = panelApi(url)
    if (url.split('?')[0] !== '/api/threads') return got
    // c0 is under its task, c1 is on its own.
    for (const t of got.threads.slice(0, 2)) Object.assign(t, { doneAt: t.updatedAt, needsReply: true })
    return got
  }
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'tasksnav/tasksnav.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 600 } })
    await page.goto(served.url)
    await page.waitForFunction(() => document.querySelectorAll('.sh-panel .sb-card .vc-thread-done').length === 2, null, { timeout: 10000 })
      .catch(() => assert.fail('the two done chats never offered Settle'))
    await page.waitForFunction(() => !!document.querySelector('.sh-panel .tn-group'), null, { timeout: 10000 })
    const measure = (title) => page.evaluate((title) => {
      const card = [...document.querySelectorAll('.sh-panel .sb-card')].find((c) => c.querySelector('.vc-thread-title')?.textContent === title)
      const r = (e) => e && e.getBoundingClientRect()
      const chip = card.querySelector('.vc-thread-done')
      const text = r(card.querySelector('.vc-thread-title'))
      const c = r(chip)
      return {
        height: r(card).height, x: c?.x, shown: !!chip && getComputedStyle(chip).display !== 'none' && c.width > 0,
        onRow: !!c && c.top >= r(card).top && c.bottom <= r(card).bottom, clear: !!c && text.right <= c.left,
        inside: !!c && c.right <= r(card).right, hoverSettles: card.querySelectorAll('.vc-thread-actions [aria-label^="Settle"]').length,
      }
    }, title)
    for (const title of ['Fictional chat 0', 'Fictional chat 1']) {
      const before = await measure(title)
      assert.ok(before.shown && before.onRow && before.clear && before.inside, `${title}: Settle on the row, clear of the title (${JSON.stringify(before)})`)
      const card = page.locator('.sh-panel .sb-card', { has: page.locator('.vc-thread-title', { hasText: new RegExp(`^${title}$`) }) })
      await card.hover()
      await page.waitForTimeout(50)
      const after = await measure(title)
      assert.equal(after.height, before.height, `${title}: the card keeps its height on hover`)
      assert.ok(after.shown && after.onRow && Math.abs(after.x - before.x) < 1, `${title}: Settle stays under the pointer on hover (${before.x} → ${after.x})`)
      assert.equal(after.hoverSettles, 0, `${title}: no second Settle among the hover actions`)
    }
    await page.close()
  } finally {
    await browser.close()
    served.close()
  }
})

// Unsent drafts (chat/ChatsPanelDrafts.tsx) are a block at the top of the chats
// panel's scrolling list, above the chats and under a rule, and a chat with unsent
// words wears the pencil. With no drafts there is no block at all.
test('draft rows sit at the top of the chats list, inside its scroller', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatsPanel.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api: panelApi })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const layout of [{ name: 'desktop' }, { name: 'phone', phone: true }]) {
      const page = await browser.newPage({ viewport: layout.phone ? { width: 390, height: 700 } : { width: 1200, height: 600 } })
      const frame = layout.phone ? '.sh-drawer' : '.sh-panel'
      await page.goto(`${served.url}?drafts=1${layout.phone ? '&phone=1' : ''}`)
      await page.waitForFunction((frame) => document.querySelectorAll(`${frame} .vc-thread-title`).length > 50, frame, { timeout: 10000 })
      const got = await page.evaluate((frame) => {
        const list = document.querySelector(`${frame} .vc-threads-list`)
        const block = list?.querySelector(':scope > .vc-drafts')
        const rows = [...(block?.querySelectorAll('.vc-draft') || [])]
        const firstChat = list?.querySelector('.vc-thread')
        const pencilOn = [...document.querySelectorAll(`${frame} .vc-thread`)].filter((r) => r.querySelector('.vc-thread-draft')).map((r) => r.querySelector('.vc-thread-title').textContent)
        const style = block ? getComputedStyle(block) : null
        const overflowing = rows.filter((r) => r.scrollWidth > r.clientWidth + 1 || r.getBoundingClientRect().right > list.getBoundingClientRect().right + 1).length
        return {
          first: list?.firstElementChild === block,
          rows: rows.map((r) => r.querySelector('.vc-draft-text').textContent),
          above: !!block && !!firstChat && block.getBoundingClientRect().bottom <= firstChat.getBoundingClientRect().top + 1,
          rule: style ? parseFloat(style.borderBottomWidth) : 0,
          pencilOn,
          overflowing,
        }
      }, frame)
      const where = `drafts, ${layout.name}`
      assert.equal(got.first, true, `${where}: the block is the first thing in .vc-threads-list`)
      assert.deepEqual(got.rows.sort(), ['1 attachment', 'Fictional draft about the week ahead'], `${where}: both new-chat drafts, not the chat's`)
      assert.ok(got.above, `${where}: above the chats`)
      assert.ok(got.rule >= 1, `${where}: a rule under the block`)
      assert.deepEqual(got.pencilOn, ['Fictional chat 1'], `${where}: the chat with unsent words wears the pencil`)
      assert.equal(got.overflowing, 0, `${where}: rows fit the panel`)
      await page.close()
      // A new page has its own storage, so none of those drafts.
      const bare = await browser.newPage({ viewport: layout.phone ? { width: 390, height: 700 } : { width: 1200, height: 600 } })
      await bare.goto(`${served.url}?x=1${layout.phone ? '&phone=1' : ''}`)
      await bare.waitForFunction((frame) => document.querySelectorAll(`${frame} .vc-thread-title`).length > 50, frame, { timeout: 10000 })
      assert.equal(await bare.locator(`${frame} .vc-drafts`).count(), 0, `${where}: no drafts, no block`)
      await bare.close()
    }
  } finally {
    await browser.close()
    served.close()
  }
})

// The tab over the composer's top edge holds the linked task and the queued
// messages. It sits on the box and is one tab: the queue used to be a second tab
// tucked 22px under the box, which is see-through, so the tucked lip showed
// through the top of the box as a dark band. This draws the real Composer,
// TaskBar and QueuedMessages (web/src/chat/ComposerTab.harness.tsx).
test('the task and the queue share one tab that sits on the composer, never under it', { skip: !executablePath || !esbuild }, async () => {
  const todo = { id: 'k1', title: 'Fictional task to install a connector', description: '', area: 'Personal', ventureTag: null, status: 'todo', priority: 1, dueDate: new Date().toISOString().slice(0, 10), recurrence: null,
    snoozedUntil: null, position: 0, createdAt: ago(48), updatedAt: ago(1), completedAt: null, outcome: null, archivedAt: null, deletedAt: null,
    tags: [], notes: [], relations: [], lists: [], externalLinks: [], issueLink: null, folderId: null }
  const api = (url) => url.split('?')[0] === '/api/todos/board' ? { counts: { archived: 0, snoozed: 0, deleted: 0 }, todos: [todo] } : null
  const served = await serveHarness({ entry: 'chat/ComposerTab.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const v of ['both', 'task', 'queue', 'many']) {
      for (const width of [1100, 390]) {
        const where = `${v}, ${width}px`
        const page = await browser.newPage({ viewport: { width, height: 500 } })
        await page.goto(`${served.url}?v=${v}`)
        if (v !== 'queue') await page.waitForFunction(() => document.querySelector('.wk-taskbar-title')?.textContent?.startsWith('Fictional'), null, { timeout: 10000 })
        const got = await page.evaluate(() => {
          const r = (e) => e && e.getBoundingClientRect()
          const tab = document.querySelector('.vc-above')
          const kids = [...tab.children].map((e) => { const b = r(e); const s = getComputedStyle(e); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, radius: s.borderTopLeftRadius, side: s.borderLeftWidth } })
          return { tab: r(tab), box: r(document.querySelector('.vc-box')), kids }
        })
        assert.equal(got.kids.length, v === 'both' || v === 'many' ? 2 : 1, `${where}: one row per part`)
        assert.ok(Math.abs(got.tab.bottom - got.box.top) <= 1, `${where}: the tab sits on the box (tab ends ${got.tab.bottom}, box starts ${got.box.top})`)
        assert.ok(got.tab.left > got.box.left && got.tab.right < got.box.right, `${where}: the tab is inset from the box's corners`)
        for (const k of got.kids) {
          assert.ok(k.left >= got.tab.left && k.right <= got.tab.right, `${where}: a part runs the tab's width`)
          assert.equal(k.side, '0px', `${where}: a part draws no tab of its own`)
        }
        for (let i = 1; i < got.kids.length; i++) assert.ok(Math.abs(got.kids[i].top - got.kids[i - 1].bottom) <= 1, `${where}: the parts stack with no gap`)
        await page.close()
      }
    }
  } finally {
    await browser.close()
    served.close()
  }
})

// A chat opens at its latest message, with a normal gap between the last reply and
// the composer (#354). This draws the real ChatView (web/src/chat/ChatView.harness.tsx)
// over a fictional long chat whose replies carry a full set of stats: each reply's
// details card is laid out while invisible, and under the last reply it once hung
// ~200px past the end of the log, which the chat scrolled to.
const chatFixture = ({ queue = false, lastParts = undefined } = {}) => {
  const at = Date.parse('2026-11-20T10:00:00Z')
  const para = Array.from({ length: 4 }, (_, i) => `Paragraph ${i + 1}: a fictional answer that runs long enough to wrap across the reading column more than once.`).join('\n\n')
  const messages = []
  for (let i = 0; i < 6; i++) {
    messages.push({ id: `u${i}`, role: 'user', content: `Fictional question ${i + 1}?`, createdAt: at + i * 60e3 })
    messages.push({
      id: `a${i}`, role: 'assistant', content: `## Answer ${i + 1}\n\n${para}\n\nLast line of answer ${i + 1}.`, createdAt: at + i * 60e3 + 30e3,
      provider: 'claude', model: 'claude-opus-5-5', effort: 'medium', durationMs: 29_000,
      stats: { tps: 85, ttftMs: 2100, input: 306_000, cached: 290_000, output: 1800, reasoning: 400, tools: 6, costUsd: 0.42 },
    })
  }
  if (lastParts) messages.at(-1).parts = lastParts
  const thread = { id: 'fixture', title: 'A long fictional chat', kind: 'regular', createdAt: at, updatedAt: at + 400e3, messageCount: messages.length, needsReply: false,
    ...(queue ? { queue: [{ id: 'q1', text: 'Then check the second share too', createdAt: at + 500e3 }] } : {}) }
  return (url) => {
    if (url.startsWith('/api/threads?view=summary')) return { threads: [{ ...thread, summary: true, messages: messages.slice(-1) }] }
    if (url.startsWith('/api/threads/fixture')) return { ...thread, messages, history: { hasMore: false, before: null } }
    return null
  }
}

/** The open chat's scroller against its last message and the dock under it. */
function measureChatEnd() {
  const s = document.querySelector('.vc-scroll')
  const dock = document.querySelector('.vc-dock')
  const rows = [...s.querySelectorAll('[data-land^="msg:"]')]
  const last = rows[rows.length - 1].getBoundingClientRect()
  const view = s.getBoundingClientRect()
  return {
    fromBottom: Math.round(s.scrollHeight - s.scrollTop - s.clientHeight),
    gap: Math.round(view.bottom - last.bottom),
    lastBottom: Math.round(last.bottom), dockTop: Math.round(dock.getBoundingClientRect().top),
    jump: !!document.querySelector('.vc-jump'),
    dock: [...dock.children].map((c) => c.className.split(' ')[0]),
    queued: !!dock.querySelector('.vc-queue'),
  }
}

async function openFixture(browser, served, { width, query = '' }) {
  const page = await browser.newPage({ viewport: { width, height: 900 } })
  await page.goto(`${served.url}?${query}`)
  await page.waitForSelector('[data-land="msg:a5"]', { timeout: 15_000 })
  await page.waitForTimeout(1200)
  return page
}

test('desktop project and folder menus fit beside long lists and multiline drafts', { skip: !executablePath || !esbuild }, async () => {
  const projects = [{ id: 'root', name: 'Sample project' }, ...Array.from({ length: 24 }, (_, i) => ({ id: 'f' + i, name: 'Folder ' + i, parentId: 'root', chatCount: i ? 0 : 20 }))]
  const threads = Array.from({ length: 20 }, (_, i) => ({
    id: 'chat' + i, projectId: 'f0', title: 'Chat ' + i, kind: 'regular', updatedAt: Date.now(), summary: true,
    messages: [{ id: 'reply' + i, role: 'assistant', content: 'A sample reply' }],
  }))
  const api = (url) => {
    if (url === '/api/chat/projects') return { projects }
    if (url.startsWith('/api/chat/projects/')) return { project: projects.find((p) => url.endsWith('/' + p.id)) }
    if (url.startsWith('/api/threads?view=summary')) return { threads }
    return null
  }
  const served = await serveHarness({ entry: 'chat/ChatView.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const composer = page.locator('.vc-proj-composer')
    const checkMenu = async (selector: string) => {
      const bounds = await composer.locator(selector).evaluate(async (menu) => {
        await Promise.all(menu.getAnimations().map((a) => a.finished))
        const view = menu.closest('.vc-scroll')!.getBoundingClientRect()
        const box = menu.getBoundingClientRect()
        return { top: box.top, bottom: box.bottom, start: view.top, end: view.bottom - 28, overflow: menu.scrollHeight - menu.clientHeight }
      })
      assert.ok(bounds.top >= bounds.start && bounds.bottom <= bounds.end, page.url() + ' ' + selector + ' ' + JSON.stringify(bounds))
      return bounds
    }
    for (const [id, width, height] of [['f1', 1440, 800], ['root', 1152, 540], ['f0', 1152, 600]] as const) {
      await page.setViewportSize({ width, height })
      await page.goto(served.url + '?project=' + id)
      if (id === 'f0') await page.locator('.vc-proj-more button').first().click()
      if (id !== 'f1') {
        await page.locator('.vc-proj-chat').nth(19).waitFor()
        await page.locator('.vc-scroll').evaluate((view) => { view.scrollTop = 0 })
      }
      const editor = composer.locator('.vc-ed[contenteditable]')
      if (id !== 'f0') {
        for (let line = 0; line < 6; line++) {
          await editor.press('x')
          await editor.press('Shift+Enter')
        }
      }
      await editor.press('$')
      const commands = await checkMenu('.vc-cmd-menu')
      const box = await composer.boundingBox()
      assert.ok(box && (id === 'f1' ? commands.bottom <= box.y : commands.top >= box.y + box.height), id + ' opens on the roomier side')
      await editor.press('Backspace')
      await editor.press('/')
      await checkMenu('.vc-cmd-menu')
      await page.keyboard.press('Escape')
      await composer.getByRole('button', { name: 'Add files and more' }).click()
      const plus = await checkMenu('.vc-plus-menu')
      assert.equal(plus.overflow, 0, id + ' has room for the entire add menu')
    }
  } finally { await browser.close(); served.close() }
})

test('a settled approval keeps the title clear of the command and the decision readable', { skip: !executablePath || !esbuild }, async () => {
  const approval = {
    type: 'approval', id: 'check', tool: 'Bash', status: 'approved', decision: 'accept',
    title: 'Check the list of available downloads and find the latest archive',
    detail: 'curl -fsSL https://example.org/' + 'releases/'.repeat(25) + 'index.json',
  }
  const api = chatFixture({ lastParts: [approval, { ...approval, id: 'grant', decision: 'acceptForSession', unsaved: true }] })
  const served = await serveHarness({ entry: 'chat/ChatView.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    await page.goto(served.url)
    const rows = page.locator('.vc-approval.settled')
    await rows.nth(1).waitFor()
    for (const width of [1100, 390, 180]) {
      await page.setViewportSize({ width: width === 180 ? 1100 : width, height: 800 })
      if (width === 180) await page.locator('.vc-log').evaluate((log) => { log.style.width = '180px' })
      const results = await rows.evaluateAll((els) => els.map((el) => {
        const title = el.querySelector('.vc-approval-title')
        const command = el.querySelector('code')
        const outcome = el.querySelector('.vc-approval-outcome')
        return {
          overlap: title.getBoundingClientRect().left + (getComputedStyle(title).overflowX === 'visible' ? title.scrollWidth : title.clientWidth) > command.getBoundingClientRect().left,
          overflow: el.scrollWidth > el.clientWidth,
          titleWidth: title.clientWidth, commandWidth: command.clientWidth,
          clipped: outcome.scrollWidth > outcome.clientWidth,
        }
      }))
      for (const result of results) {
        assert.equal(result.overlap, false, `${width}px: title overlaps command`)
        assert.equal(result.overflow, false, `${width}px: approval row overflows`)
        assert.ok(result.titleWidth > 0 && result.commandWidth > 0, `${width}px: title or command disappeared`)
        assert.equal(result.clipped, false, `${width}px: decision cut off`)
      }
    }
  } finally { await browser.close(); served.close() }
})

test('a chat scrolled to its end leaves a normal gap above the composer, at desktop and phone width', { skip: !executablePath || !esbuild }, async () => {
  const browser = await chromium.launch({ executablePath })
  try {
    for (const queue of [false, true]) {
      const served = await serveHarness({ entry: 'chat/ChatView.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api: chatFixture({ queue }) })
      try {
        for (const width of [1440, 390]) {
          const where = `${width}px${queue ? ', a queued message' : ''}`
          const page = await openFixture(browser, served, { width })
          await page.evaluate(() => { const s = document.querySelector('.vc-scroll'); s.scrollTop = s.scrollHeight })
          await page.waitForTimeout(300)
          const m = await page.evaluate(measureChatEnd)
          assert.ok(m.fromBottom <= 1, `${where}: not at the end (${m.fromBottom}px left)`)
          assert.ok(m.lastBottom <= m.dockTop, `${where}: the composer covers the last message (${m.lastBottom} > ${m.dockTop})`)
          assert.ok(m.gap >= 16 && m.gap <= 48, `${where}: ${m.gap}px between the last message and the composer, expected 16–48`)
          assert.equal(m.jump, false, `${where}: the jump arrow shows at the end`)
          // The fixture is old enough to be settled, so its notice sits on the composer too.
          assert.ok(m.dock.includes('vc-parked'), `${where}: the settled notice is not over the composer (${m.dock})`)
          assert.equal(m.queued, queue, `${where}: the queued message ${queue ? 'is missing' : 'shows'}`)
          await page.close()
        }
      } finally { served.close() }
    }
  } finally { await browser.close() }
})

test('a chat opens at its latest message, even with an old remembered position, and a Search hit still lands on its message', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatView.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api: chatFixture() })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const width of [1440, 390]) {
      let page = await openFixture(browser, served, { width, query: 'saved=a2' })
      const opened = await page.evaluate(measureChatEnd)
      assert.ok(opened.fromBottom <= 1, `${width}px: a chat left mid-way opened ${opened.fromBottom}px above its end`)
      assert.equal(opened.jump, false, `${width}px: the jump arrow shows on opening`)
      await page.close()

      // A landing asked for over 6 s before the chat shows is dropped on purpose
      // (LANDING_TIMEOUT_MS), so a page that loaded that slowly is opened again.
      for (let tries = 0; ; tries++) {
        page = await openFixture(browser, served, { width, query: 'land=a2' })
        if (tries >= 3 || await page.evaluate(() => performance.now()) < 6000) break
        await page.close()
      }
      const landed = await page.evaluate(() => {
        const s = document.querySelector('.vc-scroll')
        const view = s.getBoundingClientRect()
        const row = s.querySelector('[data-land="msg:a2"]').getBoundingClientRect()
        return { top: row.top - view.top, bottom: row.bottom - view.top, height: view.height, fromBottom: s.scrollHeight - s.scrollTop - s.clientHeight }
      })
      assert.ok(landed.bottom > 0 && landed.top < landed.height, `${width}px: the Search hit is off screen (${JSON.stringify(landed)})`)
      assert.ok(landed.fromBottom > 200, `${width}px: the Search hit's chat went to its end instead`)
      await page.close()
    }
  } finally { await browser.close(); served.close() }
})

// The running chats float at the page's bottom right (chat/RunningChats.tsx), where Send is
// in a chat and in Messages. The quick-panel button used to stand under them; when it went,
// they once dropped into its place and took the clicks meant for Send (#541).
for (const [name, query, composer] of [['Messages', 'page=messages&chat=7', '.msgs-compose'], ['an open chat', '', '.vc-composer']]) test(`the running chats never cover a button of the composer in ${name}`, { skip: !executablePath || !esbuild }, async () => {
  const at = Date.parse('2026-11-20T10:00:00Z')
  const unread = Array.from({ length: 27 }, (_, i) => ({ id: `unread${i}`, title: `Fictional chat ${i + 1}`, kind: 'regular', createdAt: at, updatedAt: at + i, messageCount: 1, needsReply: true, summary: true, messages: [{ id: `r${i}`, role: 'assistant', content: 'Done.', status: 'done', createdAt: at }] }))
  const person = { handle: '+15550100', name: 'Sam Rivers' }
  const talk = { id: 7, guid: 'g7', title: 'Sam Rivers', isGroup: false, service: 'iMessage', identifier: person.handle, participants: [person], unread: 0, lastId: 1, last: { at: '2026-11-20T10:00:00Z', fromMe: false, text: 'See you then' } }
  const chats = chatFixture()
  const served = await serveHarness({
    entry: 'chat/RunningChats.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css', 'messages/messages.css'],
    api: (url) => {
      if (url.startsWith('/api/threads?view=summary')) return { threads: [...chats(url).threads, ...unread] }
      if (url.startsWith('/api/apple/chats?')) return { chats: [talk] }
      if (url.startsWith('/api/apple/chats/7?')) return { chat: talk, chatId: 7, messages: [{ id: 1, guid: 'm1', at: '2026-11-20T10:00:00Z', fromMe: false, sender: person.handle, senderName: person.name, text: 'See you then', service: 'iMessage', attachments: [], reactions: [] }], hasMore: false }
      return chats(url)
    },
  })
  const browser = await chromium.launch({ executablePath })
  try {
    await Promise.all([0, 1].map(async (panel) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
      await page.goto(`${served.url}?${query}&panel=${panel}`)
      await page.waitForSelector(`${composer} button`)
      await page.waitForSelector('.vc-runs-pill')
      assert.equal(await page.locator('.vc-runs-pill').innerText(), '27 unread')
      for (const list of ['the pill', 'the open list']) {
        if (list === 'the open list') await page.locator('.vc-runs-pill').click()
        await page.waitForSelector(list === 'the pill' ? '.vc-runs-pill' : '.vc-runs')
        for (const width of [1280, 1440, 1241, 1240, 1000, 721]) {
          await page.setViewportSize({ width, height: 820 })
          await page.waitForFunction((w) => innerWidth === w, width)
          // Let the layout settle, and any slide or fade finish.
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))).then(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})))))
          const { seen, covered } = await page.evaluate((composer) => {
            const r = document.querySelector('.vc-runs, .vc-runs-pill').getBoundingClientRect()
            const buttons = [...document.querySelectorAll(`${composer} button`)].map((e) => ({ name: e.getAttribute('aria-label') || e.textContent, box: e.getBoundingClientRect() })).filter((b) => b.box.width)
            return { seen: buttons.length, covered: buttons.filter(({ box: b }) => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top).map((b) => b.name) }
          }, composer)
          assert.ok(seen > 0, `${name}, ${width}px: the composer has its buttons`)
          assert.deepEqual(covered, [], `${name}, ${width}px, chats ${panel ? 'shown' : 'hidden'}: ${list} covers a button`)
        }
      }
      await page.close()
    }))
  } finally { await browser.close(); served.close() }
})

// The details card under the last reply rests at its chip's size (above) but still
// opens in full, and with reduced motion only fades, as it did before #354.
test('the last reply\'s details card opens in full, and only fades with reduced motion', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'chat/ChatView.harness.tsx', styles: ['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'], api: chatFixture() })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion })
      await page.goto(served.url)
      await page.waitForSelector('[data-land="msg:a5"]', { timeout: 15_000 })
      await page.waitForTimeout(800)
      const chip = page.locator('[data-land="msg:a5"] .vc-turn-chip')
      const rest = await chip.evaluate((c) => c.nextElementSibling.getBoundingClientRect().height)
      await chip.hover()
      await page.waitForTimeout(600)
      const open = await chip.evaluate((c) => {
        const panel = c.nextElementSibling
        const r = panel.getBoundingClientRect(), b = c.getBoundingClientRect()
        return { height: r.height, width: r.width, chipH: b.height, chipW: b.width, rows: panel.querySelectorAll('.vc-turn-row').length, transition: getComputedStyle(panel).transitionProperty }
      })
      assert.ok(rest <= open.chipH + 20, `${reducedMotion}: the resting card is ${rest}px tall, more than its chip`)
      assert.ok(open.height > open.chipH + open.rows * 12, `${reducedMotion}: the open card is only ${open.height}px tall for ${open.rows} rows`)
      assert.ok(open.width >= open.chipW + 20, `${reducedMotion}: the open card (${open.width}px) is not wider than its chip (${open.chipW}px) by its padding`)
      if (reducedMotion === 'reduce') assert.equal(open.transition, 'opacity', 'reduced motion: the card does more than fade')
      await page.close()
    }
  } finally { await browser.close(); served.close() }
})

// A chat's pinned task card (work/TaskCard.tsx, `.vc-pins`) sits over the chat's top
// right. While it is unfolded the reply text and the composer keep clear of it, at any
// width and with or without a side panel open; with one open the log fills the chat
// (`max-width: 100%` in chat.css), which once let text run under the card. A chat
// column under PIN_CRAMPED (chat/pins.ts) folds the card instead, so it is skipped.
test('chat text never runs under the pinned task card', { skip: !executablePath || !esbuild }, async () => {
  const pins = await readFile(new URL('../web/src/chat/pins.ts', import.meta.url), 'utf8')
  const cramped = Number(pins.match(/export const PIN_CRAMPED = (\d+)/)?.[1])
  assert.ok(cramped > 0, 'chat/pins.ts no longer exports PIN_CRAMPED; update this test')
  let checked = 0
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    const css = await Promise.all(['styles.css', 'shell.css', 'chat/chat.css', 'work/work.css'].map((p) => readFile(new URL(`../web/src/${p}`, import.meta.url), 'utf8')))
    const words = 'The automatic colouring is still there underneath, so a different rating picked from the dropdown recolours the cell. '.repeat(6)
    // ChatView marks the chat with `data-pins` as its pinned cards fold and unfold (chat/pinMarks.ts):
    // the real code marks this one, so the test fails if the marking and work.css part ways.
    const marks = await esbuild.build({ entryPoints: [new URL('src/chat/pinMarks.ts', WEB).pathname], bundle: true, write: false, format: 'iife', globalName: 'PinMarks', platform: 'browser', logLevel: 'silent' })
    await page.setContent(`<style>${css.join('\n')}\nbody{margin:0}</style><div class="vc-split" style="height:900px;width:100%">
      <div class="vc" style="position:relative;display:flex;flex-direction:column;height:900px">
        <div class="vc-pins"><div class="wk-card vc-pin pinned"><div class="wk-card-head"><h2 class="wk-card-title static">Score the roadmap items</h2></div><div style="height:420px"></div></div></div>
        <div class="vc-scroll"><div class="vc-log"><p class="probe">${words}</p><p class="probe">${words}</p></div></div>
        <div class="vc-dock"><div class="vc-composer probe-dock" style="height:80px">Fictional draft</div></div>
      </div>
      <div class="vc vc-artifact">Files</div>
    </div>`)
    await page.addScriptTag({ content: marks.outputFiles[0].text })
    assert.equal(await page.evaluate(() => { window.PinMarks.watchPinMarks(document.querySelector('.vc')); return document.querySelector('.vc').getAttribute('data-pins') }), 'open')
    for (const side of [false, true]) {
      await page.evaluate((open) => {
        document.querySelector('.vc-split').classList.toggle('has-artifact', open)
        document.querySelector('.vc-artifact').style.display = open ? '' : 'none'
      }, side)
      for (const width of [2560, 2000, 1600, 1440, 1366, 1300, 1200, 1100, 1000, 900, 800, 720]) {
        await page.setViewportSize({ width, height: 900 })
        const m = await page.evaluate(() => {
          const card = document.querySelector('.vc-pin').getBoundingClientRect()
          const range = document.createRange()
          let textRight = 0
          for (const p of document.querySelectorAll('.probe')) {
            range.selectNodeContents(p)
            for (const r of range.getClientRects()) textRight = Math.max(textRight, r.right)
          }
          return { cardLeft: card.left, textRight, dockRight: document.querySelector('.probe-dock').getBoundingClientRect().right, chat: document.querySelector('.vc').clientWidth }
        })
        if (m.chat < cramped) continue
        checked++
        const where = `${width}px window, ${side ? 'side panel open' : 'no side panel'} (chat ${m.chat}px)`
        assert.ok(m.textRight <= m.cardLeft, `${where}: reply text reaches ${m.textRight}px, under the card from ${m.cardLeft}px`)
        assert.ok(m.dockRight <= m.cardLeft, `${where}: the composer reaches ${m.dockRight}px, under the card from ${m.cardLeft}px`)
      }
    }
    assert.ok(checked >= 12, `only ${checked} layouts were wide enough to check`)
  } finally { await browser.close() }
})

// The sign-in dialog (connections/ConnectionSignIn.tsx). A rule for every span in it once
// turned the logo's box from a grid into a block, which left the glyph in its corner.
test('the sign-in dialog centres the app’s logo while it waits and once it is connected', { skip: !executablePath || !esbuild }, async () => {
  let state = 'waiting'
  const served = await serveHarness({
    entry: 'connections/ConnectionSignIn.harness.tsx',
    styles: ['styles.css', 'shell.css'],
    api: (url) => url.includes('/oauth/start') ? { ok: true, authUrl: 'https://app.example/authorize', redirectHost: 'localhost', redirectPort: '8787' }
      : url.includes('/oauth/status') ? { state } : null,
  })
  const browser = await chromium.launch({ executablePath })
  try {
    // A brand mark, and the letter an app without one gets.
    for (const app of ['id=vercel&name=Vercel', 'id=acme&name=Acme']) for (const width of [1440, 390]) {
      state = 'waiting'
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      await page.goto(`${served.url}?${app}`)
      for (const [step, title] of [['waiting', 'Sign in to '], ['done', ' is connected']]) {
        state = step
        await page.waitForFunction((t) => document.querySelector('#signin-title')?.textContent.includes(t), title)
        const m = await page.evaluate(() => {
          const middle = (b) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 })
          const box = document.querySelector('.signin').getBoundingClientRect()
          const tile = document.querySelector('.signin-logo .connection-icon')
          let glyph = tile.querySelector('svg, img')?.getBoundingClientRect()
          if (!glyph) { const r = document.createRange(); r.selectNodeContents(tile); glyph = r.getBoundingClientRect() }
          const t = tile.getBoundingClientRect()
          return { box: middle(box), tile: middle(t), glyph: middle(glyph), size: [t.width, t.height], drawn: glyph.width, mark: !!document.querySelector('.signin-mark'), over: document.documentElement.scrollWidth - innerWidth }
        })
        const where = `${app}, ${step}, ${width}px: ${JSON.stringify(m)}`
        assert.deepEqual(m.size, [56, 56], where)
        assert.ok(m.drawn > 6, `the logo is drawn: ${where}`)
        assert.ok(Math.abs(m.glyph.x - m.tile.x) <= 1 && Math.abs(m.glyph.y - m.tile.y) <= 1, `the glyph is in the middle of its tile: ${where}`)
        assert.ok(Math.abs(m.tile.x - m.box.x) <= 1, `the tile is in the middle of the dialog: ${where}`)
        assert.equal(m.mark, step === 'done', where)
        assert.ok(m.over <= 0, `nothing runs off the side: ${where}`)
      }
      // A pasted wall of text in the search takes two lines of the "nothing matches" note.
      const lines = await page.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', `<div class="conn-none"><p class="conn-none-query">${'long '.repeat(400)}</p></div>`)
        const p = document.querySelector('.conn-none-query')
        const range = document.createRange(); range.setStart(p.firstChild, 0); range.setEnd(p.firstChild, 1)
        return p.getBoundingClientRect().height / range.getBoundingClientRect().height
      })
      assert.ok(lines > 1.5 && lines < 3.2, `${lines} lines at ${width}px`)
      await page.close()
    }
  } finally { await browser.close(); served.close() }
})

// Analytics beside an open chats panel, in the windows of a small desktop.
// Each section in each state: no text runs into other text, past the page, or out of its box.
test('no text overlaps or is cut off in any Analytics section', { skip: !executablePath || !esbuild }, async () => {
  const served = await serveHarness({ entry: 'analytics/Analytics.harness.tsx', styles: ['styles.css', 'shell.css', 'analytics/analytics.css'] })
  const browser = await chromium.launch({ executablePath })
  try {
    const problems: string[] = []
    const at = async (width: number) => {
      const page = await browser.newPage({ viewport: { width, height: 820 }, timezoneId: 'America/New_York' })
      // How far under the top of Overview's "What changed" the lines below it start: as far whatever it
      // holds, and nearer, by one amount, when nothing could be compared.
      const starts = { full: new Set<number>(), bare: new Set<number>() }
      const start = () => page.evaluate(() => Math.round(document.querySelector('.an-summaries').getBoundingClientRect().top - document.querySelector('.an-moves').getBoundingClientRect().top))
      // Where the headings of a page of several reports are: in one place whatever each report holds, for
      // many days and for one, so that none moves while another loads or the dates are stepped through.
      const headings = new Map<string, Set<string>>()
      const REPORTS = ['work', 'agents', 'machines']
      page.on('pageerror', (e) => problems.push(`${width}px, page error: ${e.message}`))
      await page.clock.setFixedTime(new Date('2026-06-10T16:00:00Z'))
      for (const query of ['', '?range=90d', '?range=day', '?range=custom&from=2025-12-20&to=2026-01-08']) {
        await page.goto(`${served.url}analytics/overview${query}`)
        await page.waitForFunction(() => window.show)
        for (const section of ['overview', 'work', 'activity', 'dev', 'agents', 'ai', 't3-code', 'tools', 'cliproxy', 'sleep', 'habits', 'spending', 'machines']) {
          for (const mode of query && !(query === '?range=day' && REPORTS.includes(section)) ? ['full'] : ['full', 'partly', 'nothing', 'never', 'outside', 'failed', 'loading', ...(['overview', 'work', 'dev'].includes(section) ? ['refused', 'half'] : [])]) {
            await page.evaluate(([s, m]) => window.show(s, m), [section, mode])
            await page.waitForFunction((m) => document.querySelector('.analytics') && (m === 'loading' || !document.querySelector('.an-waiting')), mode)
            const found = await page.evaluate(measureText)
            assert.ok(found.width < 900, `the chats panel takes its room (${found.width}px left)`)
            assert.ok(found.count > 12, `${section}, ${mode}: something is drawn`)
            for (const f of found.bad) problems.push(`${width}px, ${section}, ${mode} ${query}: ${f}`)
            if (section === 'overview') starts[['partly', 'nothing', 'never', 'outside'].includes(mode) ? 'bare' : 'full'].add(await start())
            if (REPORTS.includes(section)) {
              const key = `${section}, ${query === '?range=day' ? 'one day' : 'many'}`
              const tops = await page.evaluate(() => { const y = [...document.querySelectorAll('.an-report > h2')].map((h) => h.getBoundingClientRect().top); return y.map((top) => Math.round(top - y[0])).join(' ') })
              headings.set(key, (headings.get(key) ?? new Set()).add(tops))
            }
          }
        }
      }
      assert.equal(headings.size, REPORTS.length * 2)
      for (const [key, tops] of headings) assert.equal(tops.size, 1, `${key}, ${width}px window: a report needs more than its room (analytics.css, --room), and moves the ones under it: ${[...tops].join(' | ')}`)
      // From one stretch with nothing to compare to the next, while it is still being asked for.
      await page.evaluate(() => window.show('overview', 'never'))
      await page.waitForFunction(() => document.querySelector('.an-moves-room') && !document.querySelector('.an-waiting'))
      await page.evaluate(() => { window.fetch = () => new Promise(() => {}); document.querySelector('.an-steps button').click() })
      await page.waitForSelector('.an-moves .an-waiting')
      starts.bare.add(await start())
      const [full, bare] = [[...starts.full], [...starts.bare]]
      assert.deepEqual([full.length, bare.length], [1, 1], `the lines under what changed move at ${width}px: ${full} with something to compare, ${bare} without`)
      assert.ok(bare[0] < full[0] - 200, `no list, and still ${bare[0]}px of the ${full[0]} it would take`)
      await page.close()
    }
    // Two columns side by side; one under the other; the figures of a report on two lines, and three to a line no more.
    await Promise.all([1180, 1024, 960, 820].map(at))
    assert.deepEqual(problems, [])
  } finally { await browser.close(); served.close() }
})

/** Text in the Analytics page that leaves it, is cut without an ellipsis, or sits on other text. */
function measureText() {
  const view = document.querySelector('.analytics')
  const box = view.getBoundingClientRect()
  const bad = []
  // The table of models scrolls sideways in a narrow page: what is past its edge is not drawn there.
  const edge = (e) => e.closest('.an-models')?.getBoundingClientRect().right ?? Infinity
  const texts = [...view.querySelectorAll('*')].filter((e) => {
    const b = e.getBoundingClientRect()
    return b.width > 0 && b.height > 0 && b.left < edge(e) && getComputedStyle(e).visibility !== 'hidden' && !e.closest('.sr-only') && e.tagName !== 'OPTION' && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
  }).map((e) => {
    const range = document.createRange()
    range.selectNodeContents(e)
    const r = range.getBoundingClientRect()
    const own = e.getBoundingClientRect()
    // An ellipsis ends the text at its box.
    const clipped = getComputedStyle(e).textOverflow === 'ellipsis'
    return { e, name: `“${e.textContent.trim().slice(0, 32)}”`, clipped, left: r.left, right: Math.min(r.right, clipped ? own.right : Infinity, edge(e)), top: r.top, bottom: r.bottom }
  })
  for (const t of texts) {
    if (t.left < box.left - 1 || t.right > box.right + 1) bad.push(`${t.name} leaves the page`)
    if (!t.clipped && t.e.scrollWidth > t.e.clientWidth + 1 && getComputedStyle(t.e).overflowX !== 'visible') bad.push(`${t.name} is cut off`)
  }
  texts.forEach((a, i) => {
    for (const b of texts.slice(i + 1)) {
      if (a.e.contains(b.e) || b.e.contains(a.e)) continue
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4) bad.push(`${a.name} is on ${b.name}`)
    }
  })
  return { width: box.width, count: texts.length, bad: [...new Set(bad)].slice(0, 6) }
}

// The Overview (components/Overview.harness.tsx) at every width a page gets beside the chats
// panel and the terminal. A trip's date once took the row from its name, and the app row
// once left its last item alone on a line (#542).
test('the Overview keeps a trip’s name whole, its app row full and its limits line uncut', { skip: !executablePath || !esbuild }, async () => {
  const key = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const spans = [['a', 0, 2, 'Lisbon'], ['b', 12, 21, 'Mountain cabin weekend']].map(([id, from, to, label]) => ({ id, start: key(from as number), end: key(to as number), label, kind: 'trip' }))
  const login = (backend: string, state: string, headroomPct: number) => ({ id: backend, backend, label: backend, state, headroomPct, meters: [{ key: '5h', label: '5-hour limit', remainingPct: headroomPct }] })
  let trips: any[] = spans
  const api = (url: string) => url.startsWith('/api/away') ? { today: key(0), spans: trips }
    : url === '/api/ai-usage' ? { ok: true, accounts: [login('claude', 'low', 12), login('codex', 'limited', 0), login('antigravity', 'limited', 0), login('cursor', 'limited', 0)] }
    : url.startsWith('/api/calendar') ? { events: [] } : url.startsWith('/api/todos') ? { todos: [] } : null
  const served = await serveHarness({ entry: 'components/Overview.harness.tsx', styles: ['styles.css', 'shell.css', 'components/overview/overview.css'], api })
  let browser
  try {
    browser = await chromium.launch({ executablePath })
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
    const measure = () => page.evaluate(() => {
      const all = (s) => [...document.querySelectorAll(s)]
      const rows = {}
      for (const b of all('.ovx-app')) { const y = Math.round(b.getBoundingClientRect().top); rows[y] = (rows[y] || 0) + 1 }
      const cut = (e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1
      return {
        apps: Object.values(rows),
        cut: all('.ovx-away-label, .ovx-away-when, .ovx-attn-text, .ovx-app-label').filter(cut).map((e) => e.textContent),
        out: all('.ovx-away-band > *, .ovx-away-text > *').filter((e) => { const b = e.closest('.ovx-away-band').getBoundingClientRect(), r = e.getBoundingClientRect(); return r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5 }).map((e) => e.textContent),
        lines: all('.ovx-away-text').map((e) => new Set([...e.children].map((c) => Math.round(c.getBoundingClientRect().bottom / 8))).size),
        over: document.querySelector('.ovx').scrollWidth - document.querySelector('.ovx').clientWidth,
      }
    })
    await page.goto(served.url)
    await page.waitForSelector('.ovx-away-band')
    await page.waitForSelector('.ovx-attn-row')
    const across = new Set()
    for (const width of [1440, 1100, 900, 760, 721, 700, 660, 620, 580, 520, 430, 390, 360, 320, 270]) {
      await page.setViewportSize({ width, height: 900 })
      const m = await measure()
      const where = `${width}px: ${JSON.stringify(m)}`
      assert.equal(m.apps.reduce((a: number, b: number) => a + b, 0), 6, where)
      assert.equal(new Set(m.apps).size, 1, `every line of apps is as full as the others: ${where}`)
      assert.deepEqual(m.cut, [], `nothing is cut short: ${where}`)
      assert.deepEqual(m.out, [], `nothing leaves its band: ${where}`)
      assert.ok(m.over <= 0, `nothing runs off the side: ${where}`)
      across.add(m.apps[0])
      if (width === 1440) assert.deepEqual(m.lines, [1, 1], `name and date share a line where both fit: ${where}`)
      if (width === 320) assert.equal(m.lines[1], 2, `the date goes under the name where they do not: ${where}`)
    }
    assert.deepEqual([...across].sort(), [2, 3, 6])
    // A name longer than any band wraps, then ends in "…"; it never widens the page.
    trips = [{ ...spans[0], label: 'Averylongplacenamewithoutaspace'.repeat(6) }]
    await page.reload()
    await page.waitForSelector('.ovx-away-band')
    for (const width of [1100, 390, 270]) {
      await page.setViewportSize({ width, height: 900 })
      const m = await measure()
      assert.deepEqual([m.out, Math.max(0, m.over)], [[], 0], `${width}px: ${JSON.stringify(m)}`)
    }
  } finally { await browser?.close(); served.close() }
})

// The chips of Lists (a list's linked tasks) and Totems (example descriptions) used to
// be cut: a task's title at 220px, the examples by a fade at the row's end. This draws
// both real pages (web/src/components/Pages.harness.tsx) with fictional rows.
test('linked-task and example chips wrap instead of being cut', { skip: !executablePath || !esbuild }, async () => {
  const LONG = 'Fictional task to ask the neighbours to water the plants'
  const linkedTodos = [LONG, 'Service the car', 'Book the campsite before the spring rush', 'Pack'].map((title, i) => ({ id: `t${i}`, title, status: 'todo', dueDate: null, completedAt: null }))
  const list = { id: 'l', title: 'Fictional trip', position: 0, createdAt: ago(9), updatedAt: ago(1), itemCount: 0, checkedCount: 0, items: [], linkedTodos }
  const api = (url) => ({ '/api/lists': { lists: [list] }, '/api/todos/board': { counts: { archived: 0, deleted: 0 }, todos: [] }, '/api/jobs': { jobs: [], restorable: [], timezone: 'UTC' } })[url.split('?')[0]] ?? null
  const served = await serveHarness({ entry: 'components/Pages.harness.tsx', styles: ['styles.css', 'shell.css', 'productivity/kit.css', 'lists/lists.css', 'components/totems.css'], api })
  const browser = await chromium.launch({ executablePath })
  try {
    for (const [page, chip, row, narrow] of [['lists', '.lv-chip', '.lv-chips', 740], ['totems', '.tm-chip', '.tm-compose-try', 420]] as const) {
      const tab = await browser.newPage()
      await tab.goto(`${served.url}?page=${page}`)
      await tab.waitForSelector(chip)
      for (const width of [1100, 860, narrow]) {
        await tab.setViewportSize({ width, height: 900 })
        const got = await tab.evaluate(([chip, row]) => {
          const box = document.querySelector(row), b = box.getBoundingClientRect()
          const chips = [...document.querySelectorAll(chip)]
          return {
            cut: chips.filter((c) => [c, ...c.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'hidden')).map((c) => c.textContent),
            out: chips.filter((c) => { const r = c.getBoundingClientRect(); return r.right > b.right + 1 || r.bottom > b.bottom + 1 }).map((c) => c.textContent),
            lines: new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top))).size,
            faded: getComputedStyle(box).maskImage !== 'none',
          }
        }, [chip, row])
        assert.deepEqual([got.cut, got.out, got.faded], [[], [], false], `${page}, ${width}px: ${JSON.stringify(got)}`)
        if (width === narrow) assert.ok(got.lines > 1, `${page}, ${width}px: the chips wrap (${got.lines} line)`)
      }
      await tab.close()
    }
  } finally { await browser.close(); served.close() }
})

// Fleet's figures were monospace and its cards sat in one narrow column of numbers. This
// draws the real page (web/src/components/Pages.harness.tsx) with three fictional machines.
test('Fleet draws figures in the page’s type and as many columns as there is room for', { skip: !executablePath || !esbuild }, async () => {
  const now = Date.now()
  const machine = (id) => ({ id, name: `Machine ${id}`, hostname: id, platform: 'linux', os: 'Debian', cpuModel: null, cores: 4, local: false, online: true, lastSeen: now, bootedAt: now - 9e8,
    uptime: { pct24h: 100, pct7d: 99.8, pct30d: 99.6, since: now - 9e8 }, health: { level: 'ok', issues: [] },
    now: { cpu: 71, load: [1, 1, 1], mem: { total: 100, used: 78, swapTotal: 0, swapUsed: 0 }, temps: {}, watts: 186, measured: 'measured', net: { rxBps: 0, txBps: 0 } },
    power: { note: null, parts: null, model: null, overrides: { baseWatts: null, efficiency: null } },
    energy: { avgWatts: 170, todayKwh: 2, todayCost: 1234.5, monthKwh: 100, monthCost: 12345, projectedMonthKwh: 136, projectedMonthCost: 23456, projectedYearCost: 279000 }, series: [], hidden: false })
  const fleet = { enabled: true, zip: null, rate: { centsPerKwh: 17.42, source: 'us', state: null, asOf: null }, devices: ['a', 'b', 'c'].map(machine), totals: { watts: 558, todayCost: 3703.5, monthCost: 37035, projectedMonthCost: 70368, projectedYearCost: 837000 } }
  const served = await serveHarness({ entry: 'components/Pages.harness.tsx', styles: ['styles.css', 'shell.css', 'fleet/fleet.css'], api: (url) => (url.startsWith('/api/fleet') ? fleet : null) })
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    await page.goto(`${served.url}?page=fleet`)
    await page.waitForSelector('.fl-card')
    for (const [width, columns] of [[1200, 3], [860, 2], [480, 1]]) {
      await page.setViewportSize({ width, height: 900 })
      const got = await page.evaluate(() => {
        const all = (s) => [...document.querySelectorAll(s)]
        const figures = all('.fl-figure b, .fl-meter b')
        const edge = (e) => e.closest('.fl-card, .fl-totals').getBoundingClientRect().right
        return {
          figures: figures.length,
          mono: figures.filter((e) => /mono/i.test(getComputedStyle(e).fontFamily)).length,
          loose: figures.filter((e) => !getComputedStyle(e).fontVariantNumeric.includes('tabular-nums')).length,
          shouted: all('.fleet-view *').filter((e) => getComputedStyle(e).textTransform === 'uppercase').length,
          out: figures.filter((e) => e.getBoundingClientRect().right > edge(e)).map((e) => e.textContent),
          columns: new Set(all('.fl-card').map((e) => Math.round(e.getBoundingClientRect().left))).size,
        }
      })
      const where = `${width}px: ${JSON.stringify(got)}`
      assert.ok(got.figures > 20, where)
      assert.deepEqual([got.mono, got.loose, got.shouted, got.out], [0, 0, 0, []], where)
      assert.equal(got.columns, columns, where)
    }
  } finally { await browser.close(); served.close() }
})

})
