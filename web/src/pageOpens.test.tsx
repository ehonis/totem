import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAGE_IDS, pageId, pageTracker } from './analytics/pages'
import { usePageOpens } from './analytics/usePageOpens'
import { PRODUCTIVITY_APPS, TAB_IDS, buildPath, toRoute, withDefaults, type Route } from './router'

const page = (target: Parameters<typeof toRoute>[0]) => pageId(buildPath(withDefaults(toRoute(target))))

describe('which page an address is', () => {
  it('knows every page of the dashboard, and only those ids', () => {
    const pages = [...TAB_IDS, ...PRODUCTIVITY_APPS].map((id) => page(id))
    expect(pages).not.toContain(null)
    expect(pages.filter((id) => !PAGE_IDS.includes(id!))).toEqual([])
  })

  it('counts an old address as the page it opens', () => {
    expect(['goals', 'journal', 'recs', 'code', 'logs', 'cliproxy', 'studio'].map(page))
      .toEqual(['todos', 'todos', 'todos', 'dev', 'settings', 'analytics', 'totems'])
  })

  it('reads the app’s addresses, and leaves out its sheets', () => {
    expect(['/', '/productivity', '/productivity/habits', '/totem/abc', '/list/abc', '/fleet/abc', '/cliproxy', '/settings/usage'].map(pageId))
      .toEqual(['overview', 'productivity', 'habits', 'totems', 'lists', 'fleet', 'analytics', 'settings'])
    expect(['/chat/model', '/overview/away', '/todo/abc', '/habit/day', '/calendar/event', '/search-result', '/constructor'].map(pageId))
      .toEqual([null, null, null, null, null, null, null])
  })
})

describe('what counts as opening a page', () => {
  const opens = (pages: (string | null)[], already: string | null = null) => {
    const opened: string[] = []
    const track = pageTracker((id) => opened.push(id), already)
    pages.forEach((id) => track(id))
    return opened
  }

  it('counts a change of page, not a stay, a sheet or a return from Settings', () => {
    expect(opens(['chat', 'chat', null, 'chat', 'settings', 'settings', 'chat', 'overview', 'chat'])).toEqual(['chat', 'settings', 'overview', 'chat'])
  })

  it('does not count the page he already had open', () => {
    expect(opens(['chat', 'habits'], 'chat')).toEqual(['habits'])
  })
})

describe('the dashboard', () => {
  let sent: any[]
  let visible: DocumentVisibilityState
  const route = (target: Parameters<typeof toRoute>[0]) => withDefaults(toRoute(target))
  function App({ at, unlocked = true }: { at: Route; unlocked?: boolean }) { usePageOpens(at, unlocked); return null }

  beforeEach(() => {
    sent = []
    visible = 'visible'
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { sent.push([url, JSON.parse(String(init.body))]); throw new Error('offline') }))
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible)
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

  it('sends the page he lands on once signed in, then each he goes to, by id alone', () => {
    window.history.replaceState(null, '', '/chat?thread=private-thread')
    const view = render(<App at={route('chat')} unlocked={false} />)
    expect(sent).toEqual([])
    view.rerender(<App at={route('chat')} />)
    view.rerender(<App at={route({ tab: 'chat', hash: 'x' })} />)
    view.rerender(<App at={route('goals')} />)
    expect(sent).toEqual([
      ['/api/analytics/page-opens', { page: 'chat', client: 'web' }],
      ['/api/analytics/page-opens', { page: 'todos', client: 'web' }],
    ])
  })

  it('waits until a window opened out of sight is looked at', () => {
    visible = 'hidden'
    render(<App at={route('overview')} />)
    expect(sent).toEqual([])
    visible = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(sent.map(([, body]) => body.page)).toEqual(['overview'])
  })

  it('does not count a reload', () => {
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' }] as any)
    const view = render(<App at={route('overview')} />)
    view.rerender(<App at={route('dev')} />)
    expect(sent.map(([, body]) => body.page)).toEqual(['dev'])
  })
})
