import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { addDayKeys, dayKey } from './away'

const api = vi.hoisted(() => ({ answers: {} as Record<string, () => Promise<any>> }))
let ai: any = null
vi.mock('./useAiUsageLive', () => ({ useAiUsageLive: () => ({ data: ai }) }))
vi.mock('./useOwnerName', () => ({ useOwnerName: () => 'Sam' }))
vi.mock('./api', async (orig) => {
  const read = (name: string, empty: any) => () => (api.answers[name] ?? (async () => empty))()
  return {
    ...(await orig<typeof import('./api')>()),
    getTodos: read('todos', { todos: [] }), getCalendar: read('cal', { events: [] }), getHabits: read('habits', { today: '2026-12-02', habits: [], entries: {} }),
    getJobs: read('jobs', { jobs: [] }), getAssistantUsage: read('assistant', { daily: [], today: 0 }), getProductivity: read('prod', { daily: [] }),
    getInboxCount: read('inbox', { open: 0 }), getAway: read('away', { today: dayKey(new Date()), spans: [] }),
  }
})
const { default: OverviewView } = await import('./components/OverviewView')

afterEach(() => { cleanup(); api.answers = {}; ai = null })

const login = (backend: string, state: string, headroomPct: number) => ({ id: backend, backend, label: `${backend}@example.com`, state, headroomPct, meters: [{ key: '5h', label: '5-hour limit', remainingPct: headroomPct }] })
async function draw() {
  const onNavigate = vi.fn()
  await act(async () => { render(<OverviewView onNavigate={onNavigate} onAuthError={() => {}} />) })
  return onNavigate
}

describe('the top of the Overview', () => {
  it('has one row for every spent login together, and it opens Usage', async () => {
    ai = { ok: true, accounts: [login('claude', 'ok', 80), login('codex', 'limited', 0), login('cursor', 'limited', 0)] }
    const go = await draw()
    const rows = document.querySelectorAll('.ovx-attn-row')
    expect([...rows].map((r) => r.textContent)).toEqual(['Codex and Grok Build are at their limits · Claude has room'])
    fireEvent.click(rows[0])
    expect(go).toHaveBeenCalledWith({ tab: 'settings', sub: 'usage' })
  })

  it('has no such row while nothing is limited, or before a reading arrives', async () => {
    ai = { ok: true, accounts: [login('claude', 'ok', 80), login('codex', 'low', 6)] }
    await draw()
    expect(document.querySelector('.ovx-attn')).toBeNull()
    cleanup()
    ai = null
    await draw()
    expect(document.querySelector('.ovx-attn')).toBeNull()
  })

  it('offers what the rail has no button for, and nothing it has', async () => {
    const go = await draw()
    const apps = within(screen.getByRole('navigation', { name: 'Apps' })).getAllByRole('button')
    expect(apps.map((b) => b.textContent)).toEqual(['Tasks', 'Calendar', 'Habits', 'Lists', 'Activity', 'Skills'])
    fireEvent.click(apps[5])
    expect(go).toHaveBeenCalledWith({ tab: 'settings', sub: 'skills' })
  })

  it('names the trip alone on its band, and reads the whole of it out', async () => {
    const today = dayKey(new Date())
    api.answers.away = async () => ({ today, spans: [{ id: 'a', start: addDayKeys(today, 3), end: addDayKeys(today, 5), label: 'Lisbon', kind: 'trip' }] })
    await draw()
    expect(document.querySelector('.ovx-away-label')!.textContent).toBe('Lisbon')
    expect(screen.getByRole('button', { name: /^Next away: Lisbon, in 3 days · .+\. Edit time away$/ })).toBeTruthy()
  })
})
