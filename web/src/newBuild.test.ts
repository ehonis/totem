import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasUnsentText, runningBuild, shouldReload, watchForNewBuild } from './newBuild'

const base = { running: '/assets/index-A.js', served: '/assets/index-B.js', hidden: false, idleMs: 0, unsentText: false }

describe('reloading after a deploy', () => {
  it('stays put while the bundle is current or unknown', () => {
    expect(shouldReload({ ...base, served: base.running, hidden: true })).toBe(false)
    expect(shouldReload({ ...base, served: null, hidden: true })).toBe(false)
    expect(shouldReload({ ...base, running: null, hidden: true })).toBe(false)
  })

  it('reloads a hidden page at once', () => {
    expect(shouldReload({ ...base, hidden: true, unsentText: true })).toBe(true)
  })

  it('waits for downloads before reloading even a hidden or idle page', () => {
    expect(shouldReload({ ...base, hidden: true, downloading: true })).toBe(false)
    expect(shouldReload({ ...base, idleMs: 180000, downloading: true })).toBe(false)
  })

  it('waits for a quiet spell with nothing half-typed on a visible page', () => {
    expect(shouldReload(base)).toBe(false)
    expect(shouldReload({ ...base, idleMs: 3 * 60_000, unsentText: true })).toBe(false)
    expect(shouldReload({ ...base, idleMs: 3 * 60_000 })).toBe(true)
  })

  it('reads the running bundle from the page and spots typed text', () => {
    document.head.innerHTML = '<script type="module" crossorigin src="/assets/index-CiQ7mgsu.js"></script>'
    expect(runningBuild()).toBe('/assets/index-CiQ7mgsu.js')
    document.body.innerHTML = '<textarea></textarea>'
    expect(hasUnsentText()).toBe(false)
    document.querySelector('textarea')!.value = 'half a thought'
    expect(hasUnsentText()).toBe(true)
  })
})

describe('watching for a deploy', () => {
  let state: DocumentVisibilityState = 'visible'
  let served = '/assets/index-A.js'
  let reloads = 0
  let stop = () => {}
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const setVisible = async (v: DocumentVisibilityState) => {
    state = v
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    state = 'visible'
    served = '/assets/index-A.js'
    reloads = 0
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ build: served }) })))
    document.head.innerHTML = '<script type="module" src="/assets/index-A.js"></script>'
    document.body.innerHTML = ''
    stop = watchForNewBuild(() => { reloads++ })
  })
  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('does not reload a window the moment it is shown again', async () => {
    window.dispatchEvent(new KeyboardEvent('keydown'))
    await setVisible('hidden') // closed: the desktop app hides its window
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    served = '/assets/index-B.js' // a deploy lands while it is hidden, just before it is shown
    await setVisible('visible')
    window.dispatchEvent(new Event('focus'))
    await flush()
    expect(reloads).toBe(0)
    // Busy for a minute: still no reload.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reloads).toBe(0)
  })

  it('still reloads after a real two-minute lull once shown', async () => {
    await setVisible('hidden')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    served = '/assets/index-B.js'
    await setVisible('visible')
    expect(reloads).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 30_000)
    expect(reloads).toBe(1)
  })

  it('still reloads a hidden window at once, and holds for typed text when visible', async () => {
    served = '/assets/index-B.js'
    await setVisible('hidden')
    expect(reloads).toBe(1)
    stop()
    reloads = 0
    stop = watchForNewBuild(() => { reloads++ })
    document.body.innerHTML = '<textarea></textarea>'
    document.querySelector('textarea')!.value = 'half a thought'
    await setVisible('visible')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(reloads).toBe(0)
  })
})
