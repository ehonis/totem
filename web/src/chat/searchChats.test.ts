import { describe, it, expect } from 'vitest'
import { searchThreads, RECENT_LIMIT } from './searchChats'
import { DAY_MS, HOUR_MS } from './settle'
import type { ChatThread, Project } from './types'

const NOW = new Date(2026, 10, 28, 10, 0).getTime()
const msg = [{ id: 'm', role: 'user' as const, content: 'hi', createdAt: NOW - HOUR_MS }]
const chat = (id: string, title: string, extra: Partial<ChatThread> = {}): ChatThread =>
  ({ id, kind: 'regular', title, messages: msg, createdAt: NOW - HOUR_MS, updatedAt: NOW - HOUR_MS, ...extra })
const project = (id: string, name: string, parentId?: string): Project =>
  ({ id, name, instructions: '', fileCount: 0, chatCount: 0, createdAt: 0, updatedAt: 0, ...(parentId ? { parentId } : {}) }) as Project
const PROJECTS = [project('acme', 'Acme'), project('net', 'Network refresh', 'acme')]
const opts = { now: NOW, autoDays: 3, titleOf: (t: ChatThread) => t.title || 'New chat' }
const ids = (q: string, threads: ChatThread[]) => searchThreads(threads, PROJECTS, q, opts).map((h) => h.t.id)

describe('searching every chat', () => {
  it('finds chats on every shelf and in every project, but not totems’ own or empty ones', () => {
    const threads = [
      chat('home', 'Router budget'),
      chat('folder', 'Router swap plan', { projectId: 'net' }),
      chat('settled', 'Old router notes', { settledOverride: 'settled', settledAt: NOW - DAY_MS }),
      chat('snoozed', 'Router order', { snoozedUntil: NOW + DAY_MS }),
      chat('totem', 'Router watch', { totemId: 'x' }),
      chat('empty', 'Router draft', { messages: [], messageCount: 0 }),
    ]
    expect(ids('router', threads).sort()).toEqual(['folder', 'home', 'settled', 'snoozed'])
    const hits = searchThreads(threads, PROJECTS, 'router', opts)
    expect(hits.find((h) => h.t.id === 'settled')?.shelf).toBe('settled')
    expect(hits.find((h) => h.t.id === 'snoozed')?.shelf).toBe('snoozed')
    expect(hits.find((h) => h.t.id === 'folder')?.place).toBe('Acme › Network refresh')
  })

  it('ranks an exact title, then a title starting with it, then one containing it, then a place match', () => {
    const threads = [
      chat('place', 'Cabling', { projectId: 'net', updatedAt: NOW }),
      chat('contains', 'The network map', { updatedAt: NOW - 1 }),
      chat('starts', 'Network map v2', { updatedAt: NOW - 2 }),
      chat('exact', 'network', { updatedAt: NOW - 3 }),
    ]
    expect(ids('Network', threads)).toEqual(['exact', 'starts', 'contains', 'place'])
  })

  it('needs every word, in the title or the place, in any order, ignoring case and accents', () => {
    const threads = [
      chat('both', 'Café budget', { projectId: 'acme' }),
      chat('one', 'Café menu'),
    ]
    expect(ids('acme cafe', threads)).toEqual(['both'])
    expect(ids('  CAFE  ', threads).sort()).toEqual(['both', 'one'])
    expect(ids('nothing like it', threads)).toEqual([])
  })

  it('shows the latest chats before anything is typed', () => {
    const threads = Array.from({ length: 20 }, (_, i) => chat(`c${i}`, `Chat ${i}`, { updatedAt: NOW - i * HOUR_MS }))
    const recent = ids('', threads)
    expect(recent).toHaveLength(RECENT_LIMIT)
    expect(recent[0]).toBe('c0')
  })
})
