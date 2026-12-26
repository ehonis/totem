import { describe, expect, it } from 'vitest'
import { WRAP_CHIPS, clampSlide, rangeLabel, suggestionStatus, weekBanner, wrapIntent } from './model'
import type { WrapSuggestion } from './model'

describe('wrapIntent', () => {
  it('reads a wrap asked in the prompt box', () => {
    expect(wrapIntent('wrap my week')).toBe('week')
    expect(wrapIntent('Wrapped')).toBe('week')
    expect(wrapIntent('wrap it up')).toBe('week')
    expect(wrapIntent('dev wrap')).toBe('dev')
    expect(wrapIntent('Wrapped: fitness')).toBe('fitness')
    expect(wrapIntent('wrap how I prompt')).toBe('prompting')
    expect(wrapIntent('my AI usage, wrapped')).toBe('ai')
    expect(wrapIntent('agent runs wrap')).toBe('ai')
    expect(wrapIntent('habits wrap')).toBe('life')
    expect(wrapIntent('wrap my feed taste')).toBe('taste')
    expect(wrapIntent('Weekly Wrapped')).toBe('week')
    expect(wrapIntent('wrap up my week.')).toBe('week')
    expect(wrapIntent('wrap my dev this week')).toBe('dev')
    for (const chip of WRAP_CHIPS) if (chip.ask !== 'week') expect(wrapIntent(`${chip.label} wrap`)).toBe(chip.ask)
  })
  it('leaves an ordinary prompt to search the web', () => {
    expect(wrapIntent('AI news')).toBeNull()
    expect(wrapIntent('chicken wrap recipes')).toBeNull()
    expect(wrapIntent('gift wrap ideas')).toBeNull()
    expect(wrapIntent('')).toBeNull()
    // Only an explicit ask: a word "wrap" inside a search is a search.
    expect(wrapIntent('Find individually wrapped snacks')).toBeNull()
    expect(wrapIntent('wrapped bitcoin price')).toBeNull()
    expect(wrapIntent('css word wrap code')).toBeNull()
    expect(wrapIntent('text wrap in github diff')).toBeNull()
    expect(wrapIntent('how to wrap a gift this week')).toBeNull()
    expect(wrapIntent('Taylor Swift wrapped tour news')).toBeNull()
    // Words too general to mean his AI usage search the web.
    expect(wrapIntent('wrapped tokens')).toBeNull()
    expect(wrapIntent('wrapped models')).toBeNull()
  })
  it('never names Krakatoa: food is no part', () => {
    expect(wrapIntent('wrapped food')).toBeNull()
    expect(wrapIntent('krakatoa wrap')).toBeNull()
    expect(WRAP_CHIPS.map((c) => c.ask)).toEqual(['week', 'dev', 'prompting', 'life', 'fitness', 'ai', 'taste'])
  })
})

describe('the deck', () => {
  const s = (over: Partial<WrapSuggestion>): WrapSuggestion => ({ id: 's', title: 'T', body: 'B', evidence: '', effect: 'task', decision: 'pending', applied: false, ...over })
  it('says what accepting does before he accepts, and what it did after', () => {
    expect(suggestionStatus(s({}))).toBe('Accept to make it a task')
    expect(suggestionStatus(s({ effect: 'note' }))).toBe('Accept to write it in your notes')
    expect(suggestionStatus(s({ decision: 'accepted', applied: true, effect: 'note' }))).toBe('Noted')
    expect(suggestionStatus(s({ decision: 'declined' }))).toBe('Declined')
  })
  it('shows the banner only for a built week', () => {
    expect(weekBanner(null)).toBeNull()
    expect(weekBanner({ week: null, parts: [] })).toBeNull()
    const week = { id: 'w', kind: 'week' as const, part: null, range: { from: '2026-11-30', to: '2026-12-06' }, parts: ['dev', 'life', 'ai'] as any, slides: [{ part: 'intro' as const, kicker: '', big: '', line: '' }], suggestions: [], createdAt: 0 }
    expect(weekBanner({ week, parts: [] })).toBe('Your week, wrapped · 3 parts')
    expect(clampSlide(9, week.slides)).toBe(0)
    expect(rangeLabel(week.range)).toBe('Nov 30 – Dec 6')
  })
})
