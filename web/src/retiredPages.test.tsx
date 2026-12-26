// Goals, Journal and Recs have gone. What still points at them (links, bookmarks,
// saved preferences, a bridge that still finds their entries) must land somewhere.
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PRODUCTIVITY_APPS, buildPath, parseLocation, readAddress, resolveTarget, toRoute } from './router'
import { DEFAULTS, getSettings, setSetting } from './settings'
import { ACTIONS, readConfig, resetShortcuts, setBinding } from './shortcuts'
import GeneralPane from './components/settings/GeneralPane'
import SearchView from './components/SearchView'
import { toolApp } from './chat/ui'
import { CHANNEL_META, CHANNEL_ORDER } from './usageMeta'

const GONE = ['goals', 'recs', 'journal']
const at = (url: string) => new URL(url, 'http://totem.test') as unknown as Location

beforeEach(() => { (globalThis as any).__TOTEM_VERSION__ = { version: '1.1.1', date: '2026-12-24', commit: 'abc1234' } })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setSetting('landingTab', DEFAULTS.landingTab); resetShortcuts(); window.history.replaceState(null, '', '/') })

describe('old links', () => {
  it('Productivity holds what stayed', () => {
    expect(PRODUCTIVITY_APPS).toEqual(['todos', 'calendar', 'habits', 'lists'])
  })

  for (const id of GONE) {
    it(`/${id} opens Productivity, however the link is spelled`, () => {
      for (const url of [`/${id}`, `/${id}/`, `/${id}/x1`, `/${id}#x1`, `/productivity/${id}`, `/productivity/${id}#x1`, `/?tab=${id}`, `/?tab=productivity&app=${id}`]) {
        const route = parseLocation(at(url), 'overview')
        expect(route, url).toMatchObject({ tab: 'productivity', app: 'todos' })
        expect(buildPath(route), url).toMatch(/^\/productivity\/todos/)
      }
    })

    it(`a saved start page of ${id} opens Productivity, and a jump there keeps the last tool`, () => {
      expect(parseLocation(at('/'), id)).toMatchObject({ tab: 'productivity', app: 'todos' })
      expect(resolveTarget(toRoute('chat'), id, { app: 'lists' })).toMatchObject({ tab: 'productivity', app: 'lists' })
    })

    it(`Settings shows Productivity as the start page when ${id} was saved`, () => {
      setSetting('landingTab', id)
      vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})))
      render(<GeneralPane onAuthError={() => {}} />)
      const select = screen.getByLabelText('Open on') as HTMLSelectElement
      expect(select.value).toBe('productivity')
      expect([...select.options].map((o) => o.value)).not.toContain(id)
      expect(getSettings().landingTab).toBe(id)
    })
  }
})

describe('the address bar', () => {
  it('shows the page a link opened, not the one that has gone', () => {
    for (const id of GONE) {
      window.history.pushState({ kept: 1 }, '', `/productivity/${id}#x1`)
      expect(readAddress('overview')).toMatchObject({ tab: 'productivity', app: 'todos' })
      expect(window.location.pathname).toBe('/productivity/todos')
      expect(window.history.state).toEqual({ kept: 1 })
    }
  })

  it('leaves every other address as it was opened', () => {
    window.history.pushState(null, '', '/chat?thread=t1&file=%2Ftmp%2Fa.md')
    readAddress('overview')
    expect(window.location.pathname + window.location.search).toBe('/chat?thread=t1&file=%2Ftmp%2Fa.md')
  })
})

// Old chats and past usage still name these tools.
describe('old chats and analytics', () => {
  it('tool cards and analytics name them in words', () => {
    expect(toolApp('goals')!.icon).not.toBe(toolApp('unknown')!.icon)
    expect(toolApp('recs')?.label).toBe('Recommendations')
    expect(CHANNEL_ORDER).toContain('journal')
    expect(CHANNEL_META.journal.label).toBe('Journal ingest')
  })
})

describe('shortcuts', () => {
  it('has no way to the pages, and a saved key for one is ignored', () => {
    expect(ACTIONS.map((a) => a.id).filter((id) => /goals|recs|journal/i.test(id))).toEqual([])
    setBinding('nav.goals', 'z z')
    expect(Object.keys(readConfig().bindings)).not.toContain('nav.goals')
  })
})

describe('Search', () => {
  const hit = (kind: string, i: number) => ({ id: `${kind}:${i}`, kind, title: `${kind} ${i}`, snippet: '', date: null, target: null })
  let asked: string[] = []
  // A bridge that still indexes goals and the journal: `kinds` filters the hits,
  // but its counts and total cover everything.
  const serve = () => vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    asked.push(String(url))
    const kinds = new URL(String(url), 'http://totem.test').searchParams.get('kinds')?.split(',') || []
    const all = [hit('note', 1), hit('goal', 1), hit('journal', 1), hit('task', 1)]
    const results = all.filter((h) => !kinds.length || kinds.includes(h.kind))
    return new Response(JSON.stringify({ query: 'run', results, counts: { note: 1, goal: 40, journal: 9, task: 1 }, total: 51, loose: false, tookMs: 1 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))

  it('leaves out what has no page to open, and counts only what it shows', async () => {
    asked = []
    serve()
    render(<SearchView onAuthError={() => {}} onNavigate={() => {}} />)
    const filters = [...screen.getByRole('group', { name: 'Filter by kind' }).querySelectorAll('button')].map((b) => b.textContent)
    expect(filters).toEqual(['Memory', 'Chats', 'Tasks', 'Lists', 'Projects', 'Totems'])
    fireEvent.change(screen.getByLabelText('Search everything'), { target: { value: 'run' } })
    await waitFor(() => expect(screen.getByText('task 1')).toBeTruthy())
    expect(screen.getByText('note 1')).toBeTruthy()
    expect(screen.queryByText('goal 1')).toBeNull()
    expect(screen.queryByText('journal 1')).toBeNull()
    expect(screen.queryByText(/Showing the top/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^Tasks/ }))
    await waitFor(() => expect(asked.some((u) => u.endsWith('&kinds=task'))).toBe(true))
  })
})
