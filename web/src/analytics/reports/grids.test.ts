import { describe, expect, it } from 'vitest'
import { answer, TODAY } from '../testing'
import { busiest, byProject, namesMissing, shortMonths, type Cell } from './grids'

const hours = (at: Record<number, number>) => Array.from({ length: 24 }, (_, h) => at[h] ?? 0)

describe('the busiest hour', () => {
  it('is the busiest on an average day, not the one with most days behind it', () => {
    expect(busiest([{ weekday: 1, days: 4, hours: hours({ 9: 12 }) }, { weekday: 2, days: 1, hours: hours({ 14: 5 }) }])).toEqual({ weekday: 2, days: 1, hour: 14, average: 5 })
  })
  it('is none without a finished day or a message', () => {
    expect(busiest([{ weekday: 1, days: 0, hours: hours({ 9: 12 }) }, { weekday: 2, days: 3, hours: hours({}) }])).toBeNull()
    expect(busiest([])).toBeNull()
  })
})

describe('projects by model', () => {
  const cell = (project: string, model: string, replies: number): Cell => ({ project, label: project.toUpperCase(), model, replies })
  it('puts the largest first, folds the rest, keeps unnamed replies last, and loses none', () => {
    const cells = [cell('a', 'x', 5), cell('a', 'Not recorded', 90), cell('b', 'y', 9), cell('b', 'z', 3), cell('c', 'w', 2), cell('d', 'x', 1)]
    const { models, projects } = byProject(cells, 3, 3)
    expect(models).toEqual([{ label: 'y', models: ['y'] }, { label: '3 others', models: ['x', 'z', 'w'] }, { label: 'Not recorded', models: ['Not recorded'] }])
    expect(projects.map((p) => [p.label, p.total, p.replies])).toEqual([['A', 95, [0, 5, 90]], ['B', 12, [9, 3, 0]], ['2 others', 3, [0, 3, 0]]])
  })
  it('folds nothing that fits, and takes no replies at all', () => {
    expect(byProject([cell('a', 'x', 1), cell('b', 'y', 1)], 2, 2).projects.map((p) => p.label)).toEqual(['A', 'B'])
    expect(byProject([], 5, 5)).toEqual({ models: [], projects: [] })
  })
})

describe('months a connection leaves short', () => {
  const report = (since: string, months: string[], until: string | null = null) => {
    const r = answer('/api/analytics/spending?from=2025-11-12&to=2026-06-10')
    r.breakdowns.connections = [{ id: 'c', name: 'Card', since, until }, { id: 'b', name: 'Bank', since: '2025-01-01', until: null }]
    r.breakdowns.months = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04'].map((month) => ({ month, spending: 1, complete: false, missing: months.includes(month) ? ['c'] : [] }))
    return r
  }
  it('are named with the year when it is another, and counted when there are many', () => {
    expect(shortMonths(report('2025-12-05', ['2025-11', '2025-12']), TODAY)).toEqual(['Card has no data before Dec 5, 2025, so November 2025 and December 2025 are short.'])
    expect(shortMonths(report('2026-03-05', ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03']), TODAY)).toEqual(['Card has no data before Mar 5, so November 2025 and 4 more months are short.'])
  })
  it('are named for one that stopped, one that did both, and not for one read yesterday', () => {
    expect(shortMonths(report('2025-01-01', ['2026-03', '2026-04'], '2026-03-20'), TODAY)).toEqual(['Card has no data after Mar 20, so March and April are short.'])
    expect(shortMonths(report('2025-12-05', ['2025-11', '2026-04'], '2026-04-10'), TODAY)).toEqual(['Card has no data before Dec 5, 2025 or after Apr 10, so November 2025 and April are short.'])
    expect(shortMonths(report('2025-01-01', [], '2026-06-09'), TODAY)).toEqual([])
    expect(shortMonths(report('2025-01-01', ['2026-04'], '2026-06-08'), TODAY)).toEqual(['Card has no data after Jun 8, so April is short.'])
    const april = { from: '2026-04-01', to: '2026-04-30', days: 30, tz: 'UTC', partial: false }
    expect(shortMonths({ ...report('2025-01-01', [], '2026-04-30'), range: april }, TODAY)).toEqual([])
    expect(shortMonths({ ...report('2025-01-01', ['2026-04'], '2026-04-29'), range: april }, TODAY)).toEqual(['Card has no data after Apr 29, so April is short.'])
  })
  it('are told apart when two connections have one name, and named once in a row', () => {
    const r = report('2025-01-01', ['2026-04'], '2026-04-10')
    r.breakdowns.connections = [...r.breakdowns.connections as any[], { id: 'd', name: 'Card', since: '2025-11-20', until: null }]
    const months = r.breakdowns.months as any[]
    months[0].missing = ['d']
    expect(shortMonths(r, TODAY)).toEqual(['Card has no data after Apr 10, so April is short.', 'Card has no data before Nov 20, 2025, so November 2025 is short.'])
    expect(namesMissing(r, { ...months[0], missing: ['c', 'b', 'd'] })).toBe('Card and Bank')
  })
  it('are none when it covers these days, and all when it begins after them', () => {
    expect(shortMonths(report('2025-11-12', []), TODAY)).toEqual([])
    expect(shortMonths({ ...report('2026-06-08', ['2026-04']), range: { from: '2026-04-01', to: '2026-04-30', days: 30, tz: 'UTC', partial: false } }, TODAY)).toEqual(['Card has no data before Jun 8, so April is short.'])
  })
})
