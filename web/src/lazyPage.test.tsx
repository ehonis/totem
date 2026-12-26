import React, { Component, useEffect, useState, type ReactNode } from 'react'
import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lazyPage, preloadPages } from './lazyPage'

afterEach(() => { cleanup(); vi.useRealTimers() })

const deferred = <T,>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })

describe('a page loaded on demand', () => {
  it('draws nothing until its code arrives, then the page', async () => {
    const d = deferred<{ default: React.ComponentType<{ name: string }> }>()
    const Page = lazyPage(() => d.promise)
    const { container } = render(<main><Page name="Overview" /></main>)
    expect(container.querySelector('main')!.innerHTML).toBe('')
    d.resolve({ default: ({ name }) => <h1>{name}</h1> })
    await flush()
    expect(container.querySelector('h1')!.textContent).toBe('Overview')
  })

  it('draws in the very first commit once preloaded: no empty frame on a rail click', async () => {
    const Page = lazyPage(async () => ({ default: () => <h1>Dev</h1> }))
    await Page.preload()
    expect(Page.loaded()).toBe(true)
    // Rendered synchronously (no act flush): a bare React.lazy would still suspend here.
    const commits: string[] = []
    function Probe() { useEffect(() => { commits.push(document.querySelector('h1')?.textContent || '(empty)') }); return null }
    render(<><Page /><Probe /></>)
    expect(commits[0]).toBe('Dev')
  })

  it('keeps the page it mounted with when the code lands mid-visit, so its state survives', async () => {
    const d = deferred<{ default: React.ComponentType }>()
    const Page = lazyPage(() => d.promise)
    let mounts = 0
    function Counter() {
      const [n, setN] = useState(0)
      useEffect(() => { mounts++ }, [])
      return <button onClick={() => setN(n + 1)}>{n}</button>
    }
    function Host({ tick }: { tick: number }) { return <div data-tick={tick}><Page /></div> }
    const { container, rerender } = render(<Host tick={0} />)
    d.resolve({ default: Counter })
    await flush()
    await act(async () => { container.querySelector('button')!.click() })
    rerender(<Host tick={1} />)
    rerender(<Host tick={2} />)
    expect(container.querySelector('button')!.textContent).toBe('1')
    expect(mounts).toBe(1)
  })

  it('says so in its place when its code cannot be fetched, and points to Reload, the only way back', async () => {
    let calls = 0
    // As in Chromium: a dynamic import that failed keeps failing for the page's life.
    const Page = lazyPage(() => { calls++; return Promise.reject(new TypeError('Failed to fetch dynamically imported module')) })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = render(<main><Page /></main>)
    await flush()
    expect(container.querySelector('[role="alert"]')!.textContent).toMatch(/could not be loaded\. Check the connection, or reload/)
    expect(container.querySelector('button')!.textContent).toBe('Reload')
    cleanup()
    // The next visit shows the same line rather than a blank page, without asking again.
    const again = render(<main><Page /></main>)
    await flush()
    expect(again.container.querySelector('[role="alert"]')).not.toBeNull()
    expect(calls).toBe(1)
    err.mockRestore()
  })

  it('draws the line in the frame a page asks for, which still closes', async () => {
    const { SettingsLoadFailed } = await import('./pageFallbacks')
    const onClose = vi.fn()
    const Page = lazyPage<{ onClose: () => void }>(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')), {
      failed: (p, message) => <SettingsLoadFailed onClose={p.onClose}>{message}</SettingsLoadFailed>,
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = render(<div className="app shell"><Page onClose={onClose} /></div>)
    await flush()
    err.mockRestore()
    // One child of the shell, the dialog's own overlay: nothing new in the shell's grid.
    expect(container.querySelector('.app.shell')!.children).toHaveLength(1)
    expect(container.querySelector('.app.shell > .stg-root [role="dialog"] [role="alert"]')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    ;(container.querySelector('.stg-close') as HTMLButtonElement).click()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('asks before its Reload throws away typed text', async () => {
    const { reloadWindow } = await import('./lazyPage')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    document.body.insertAdjacentHTML('beforeend', '<textarea id="draft"></textarea>')
    ;(document.getElementById('draft') as HTMLTextAreaElement).value = 'half a thought'
    reloadWindow() // declined: jsdom would throw on a real reload
    expect(confirm).toHaveBeenCalledTimes(1)
    document.getElementById('draft')!.remove()
    confirm.mockRestore()
  })

  it('lets an error from the page itself go up, as it always did', async () => {
    const Page = lazyPage(async () => ({ default: () => { throw new Error('page bug') } }))
    await Page.preload()
    class Catch extends Component<{ children: ReactNode }, { error: string }> {
      state = { error: '' }
      static getDerivedStateFromError(e: Error) { return { error: e.message } }
      render() { return this.state.error ? <p className="caught">{this.state.error}</p> : this.props.children }
    }
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { container } = render(<Catch><Page /></Catch>)
    expect(container.querySelector('.caught')!.textContent).toBe('page bug')
    expect(container.querySelector('[role="alert"]')).toBeNull()
    err.mockRestore()
  })

  describe('a keyboard command for a page still loading', () => {
    const press = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
    const claims = async (command: string) => {
      const { onCommand } = await import('./shortcuts')
      const ran = vi.fn()
      onCommand(command, ran)()
      return ran.mock.calls.length > 0
    }

    it('waits for the page `g t t` started loading, however slow the link', async () => {
      const { runCommand } = await import('./shortcuts')
      vi.useFakeTimers()
      const d = deferred<{ default: React.ComponentType }>()
      const Page = lazyPage(() => d.promise)
      void Page.preload() // the second key navigated
      runCommand('test.gtt') // the third key, before the page is there
      await press(2200)
      d.resolve({ default: () => null })
      await flush()
      expect(await claims('test.gtt')).toBe(true)
    })

    it('waits for a page a desktop hotkey asks for in the same tick as its command', async () => {
      const { runCommand } = await import('./shortcuts')
      vi.useFakeTimers()
      const d = deferred<{ default: React.ComponentType }>()
      const Page = lazyPage(() => d.promise)
      runCommand('test.hotkey') // navigate() then runCommand(): React asks for the page after
      await press(5)
      void Page.preload()
      await press(2500)
      d.resolve({ default: () => null })
      await flush()
      expect(await claims('test.hotkey')).toBe(true)
    })

    it('is not woken by a later, unrelated load, and never lasts past ten seconds', async () => {
      const { runCommand } = await import('./shortcuts')
      vi.useFakeTimers()
      runCommand('test.stale') // nobody claims it
      await press(3000)
      const late = deferred<{ default: React.ComponentType }>()
      void lazyPage(() => late.promise).preload() // an idle preload, long after
      late.resolve({ default: () => null })
      await flush()
      expect(await claims('test.stale')).toBe(false)

      const slow = deferred<{ default: React.ComponentType }>()
      const Page = lazyPage(() => slow.promise)
      void Page.preload()
      runCommand('test.ceiling')
      await press(12_000)
      slow.resolve({ default: () => null })
      await flush()
      expect(await claims('test.ceiling')).toBe(false)
    })
  })

  it('waits to preload while the window is hidden or offline, and carries on when it is back', async () => {
    vi.useFakeTimers()
    let hidden = true
    let online = false
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'))
    const net = vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
    try {
      const order: string[] = []
      const cancel = preloadPages([{ preload: async () => { order.push('a') } }, { preload: async () => { order.push('b') } }], 10)
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(order).toEqual([])
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(order).toEqual([]) // shown, but still offline
      online = true
      window.dispatchEvent(new Event('online'))
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      expect(order).toEqual(['a', 'b'])
      cancel()
    } finally {
      vis.mockRestore()
      net.mockRestore()
    }
  })

  it('preloads a list one page at a time once the window is idle, and stops when cancelled', async () => {
    vi.useFakeTimers()
    const order: string[] = []
    const page = (id: string) => ({ preload: async () => { order.push(id) } })
    const cancel = preloadPages([page('a'), page('b'), page('c')], 100)
    expect(order).toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync(99) })
    expect(order).toEqual([])
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(order).toEqual(['a', 'b', 'c'])
    const order2: string[] = []
    const cancel2 = preloadPages([{ preload: async () => { order2.push('x') } }], 100)
    cancel2()
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(order2).toEqual([])
    cancel()
  })
})

// --- every page, through the table App draws them from ---------------------------

vi.stubGlobal('__TOTEM_VERSION__', { version: '1.1', date: '2026-01-01', commit: '' })

describe('each lazy page', () => {
  let PAGES: typeof import('./pages').PAGES
  beforeAll(async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    // jsdom lays nothing out and has no scrolling.
    Element.prototype.scrollIntoView ||= function () {}
    Element.prototype.scrollTo ||= function () {} as any
    // No bridge: every request fails the way an unreachable one does.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    PAGES = (await import('./pages')).PAGES
  })
  const noop = () => {}
  const props: Record<string, any> = {
    overview: { onNavigate: noop, onAuthError: noop },
    productivity: { app: '', onApp: noop, onAuthError: noop },
    search: { onAuthError: noop, onNavigate: noop },
    brain: { onAuthError: noop },
    dev: { onAuthError: noop },
    fleet: { onAuthError: noop, deviceId: null, onOpen: noop },
    home: { sub: null, hash: null, onNavigate: noop, onAuthError: noop },
    feed: { onAuthError: noop, onNavigate: noop },
    money: { onAuthError: noop, onNavigate: noop },
    analytics: { sub: 'tools', proxy: false, onAuthError: noop, onNavigate: noop },
    messages: { status: null, onRefreshStatus: noop, onAuthError: noop, narrow: false, onDetailChange: noop },
    screen: { status: null, onRefreshStatus: noop, narrow: false },
    totems: { onAuthError: noop, onOpenChat: noop },
    settings: { onAuthError: noop, subTab: 'appearance', onSubTab: noop, onClose: noop, narrow: false, startOnList: false },
  }

  for (const id of Object.keys(props)) {
    // A page's module graph is large; a loaded runner can take most of a minute.
    it(`${id} loads and draws`, { timeout: 60_000 }, async () => {
      const Page = (PAGES as Record<string, any>)[id]
      await Page.preload()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { container } = render(<main className="main"><Page {...props[id]} /></main>)
      await flush()
      err.mockRestore()
      const main = container.querySelector('main')!
      expect(main.querySelector('[role="alert"].page-load-failed')).toBeNull()
      expect(main.children.length + (document.body.children.length - 1)).toBeGreaterThan(0)
    })
  }

  it('covers every page in the table', () => {
    expect(Object.keys(PAGES).sort()).toEqual([...Object.keys(props), 'terminal'].sort())
  })
})

// --- the rule that keeps them lazy -------------------------------------------------

describe('the first bundle', () => {
  const SRC = dirname(fileURLToPath(import.meta.url))
  const resolveImport = (from: string, spec: string) => {
    const base = resolve(dirname(from), spec)
    for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) if (existsSync(base + ext) && (ext || /\.[a-z]+$/.test(base))) return base + ext
    return null
  }
  // Static, value imports only: `import type` is erased, `?page-css` brings styles only.
  const imports = (file: string) => {
    const text = readFileSync(file, 'utf8')
    const out: string[] = []
    for (const m of text.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'"`;]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm)) {
      if (m[1].endsWith('?page-css') || /\.(css|png|svg|json)$/.test(m[1])) continue
      const target = resolveImport(file, m[1])
      if (target && /\.(ts|tsx)$/.test(target)) out.push(target)
    }
    return out
  }

  it('keeps lazy pages and the scenery engine out of the first bundle', () => {
    const pages = readFileSync(join(SRC, 'pages.ts'), 'utf8')
    const pageFiles = new Set([...pages.matchAll(/import\('(\.[^']+)'\)/g)].map((m) => resolveImport(join(SRC, 'pages.ts'), m[1])))
    expect(pageFiles.size).toBe(15)
    pageFiles.add(join(SRC, 'chat/scenery/engine.ts'))
    const seen = new Map<string, string>()
    const stack: Array<[string, string]> = [[join(SRC, 'main.tsx'), 'main.tsx']]
    const leaks: string[] = []
    while (stack.length) {
      const [file, via] = stack.pop()!
      if (seen.has(file)) continue
      seen.set(file, via)
      if (pageFiles.has(file)) { leaks.push(`${file.slice(SRC.length + 1)} <- ${via}`); continue }
      for (const dep of imports(file)) stack.push([dep, file.slice(SRC.length + 1)])
    }
    expect(leaks).toEqual([])
  })

  it('keeps every lazy page\'s styles in the first sheet: each has its ?page-css import in App.tsx', () => {
    const pages = readFileSync(join(SRC, 'pages.ts'), 'utf8')
    const app = readFileSync(join(SRC, 'App.tsx'), 'utf8')
    const missing = [...pages.matchAll(/import\('(\.[^']+)'\)/g)].map((m) => m[1]).filter((path) => !app.includes(`import '${path}?page-css'`))
    expect(missing).toEqual([])
  })
})
