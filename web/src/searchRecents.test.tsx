// Search opens on what he looked for and opened last. Those are his own words: they stay in
// this browser's storage, capped and clearable, and a deleted item leaves without an error.
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SearchView from './components/SearchView'
import { pendingLanding } from './landing'
import { dayWords } from './search/day'
import { addOpened, addSearch, findSection, lookUp, MAX_RECENT, readRecents, RECENTS_KEY, saveRecents, type RecentItem } from './search/recents'

const EMPTY = { searches: [], opened: [] }
const task = (n: number): RecentItem => ({ id: `task:t${n}`, kind: 'task', title: `Task ${n}`, target: { tab: 'productivity', app: 'todos', id: `t${n}` } })
const section: RecentItem = { id: 'note:home/garden.md#5', kind: 'note', title: 'garden › Spring', target: { tab: 'brain', path: 'home/garden.md', line: 5 } }
const saved = () => JSON.parse(localStorage.getItem(RECENTS_KEY) || 'null')

let asked: { url: string; method: string; body: string }[]
let answers: Record<string, () => Response | Promise<Response>>
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const found = (...hits: RecentItem[]) => () => json({ query: '', results: hits.map((h) => ({ ...h, snippet: '', date: null })), counts: {}, total: hits.length, loose: false, tookMs: 1 })

beforeEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/search')
  asked = []
  answers = { '/api/search?': found(task(1), section), '/api/search/doc': () => json({ ...task(1), body: 'All of it', location: 'Tasks' }), '/api/brain/note': () => json({ path: 'home/garden.md', markdown: '# Garden\n\nx\n\n## Spring\n\nseeds' }) }
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    asked.push({ url: String(url), method: init?.method || 'GET', body: String(init?.body ?? '') })
    const key = Object.keys(answers).sort((a, b) => b.length - a.length).find((k) => String(url).startsWith(k))
    return key ? answers[key]() : json({}, 404)
  }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const onNavigate = vi.fn()
const show = () => { onNavigate.mockClear(); return render(<SearchView onAuthError={() => {}} onNavigate={onNavigate} />) }
const box = () => screen.getByLabelText('Search everything')
const type = (value: string) => { fireEvent.change(box(), { target: { value } }); fireEvent.keyDown(box(), { key: value.slice(-1) || 'Backspace' }) }
const recent = (name: string) => screen.getByRole('region', { name })
const rows = (name: string) => [...recent(name).querySelectorAll('[data-row]')].map((x) => x.querySelector('.search-recent-title')!.textContent)

it('a result’s date is said in words, with the year only when it is another one', () => {
  const now = new Date(2026, 2, 9)
  expect(dayWords('2026-03-04', now)).toBe('Mar 4')
  expect(dayWords('2025-12-31', now)).toBe('Dec 31, 2025')
})

describe('what is kept', () => {
  it('the last few, newest first, each once', () => {
    let r: ReturnType<typeof readRecents> = EMPTY
    for (let i = 0; i < 12; i += 1) r = addOpened(addSearch(r, `words ${i}`), task(i))
    expect(r.searches).toHaveLength(MAX_RECENT)
    expect(r.opened).toHaveLength(MAX_RECENT)
    r = addOpened(addSearch(r, '  WORDS   6 '), { ...task(6), title: 'Renamed' })
    expect(r.searches[0]).toBe('WORDS 6')
    expect(r.searches.filter((q) => /words 6/i.test(q))).toHaveLength(1)
    expect(r.opened[0].title).toBe('Renamed')
    expect(r.opened.filter((x) => x.id === 'task:t6')).toHaveLength(1)
    expect(addSearch(EMPTY, '   ')).toEqual(EMPTY)
  })

  it('never what the item says: its text stays in Totem', () => {
    saveRecents(localStorage, addOpened(EMPTY, { ...task(1), snippet: 'private words', body: 'more' } as RecentItem))
    expect(localStorage.getItem(RECENTS_KEY)).not.toMatch(/private words|more/)
  })

  it('nothing from damaged or refused storage, without an error', () => {
    for (const bad of ['{', 'null', '[]', '{"searches":[1,""],"opened":[{"id":3},null]}']) {
      localStorage.setItem(RECENTS_KEY, bad)
      expect(readRecents(localStorage), bad).toEqual(EMPTY)
    }
    const refuses = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('full') }, removeItem: () => {} }
    expect(readRecents(refuses)).toEqual(EMPTY)
    expect(() => saveRecents(refuses, addSearch(EMPTY, 'x'))).not.toThrow()
  })

  it('a note’s section is found again where it moved to', () => {
    expect(findSection(section, '# Garden\n\nx\n\n## Autumn\n\nleaves\n\n## Spring\n\nseeds')).toMatchObject({ id: 'note:home/garden.md#9', target: { line: 9 } })
    // The nearest of two that say the same.
    expect(findSection(section, '## Spring\n\n\n\n\n\n## Spring').target!.line).toBe(7)
  })

  it('a section whose heading was reworded or taken out becomes the top of its note', () => {
    const top = { id: 'note:home/garden.md#1', kind: 'note', title: 'garden', target: { tab: 'brain', path: 'home/garden.md', line: 1 } }
    for (const now of ['# Garden\n\nx\n\n## Early spring\n\nseeds', '# Garden\n\n```\n## Spring\n```', 'Some words\n\n## Summer', '# Garden\r\n\r\n## Summer\r\n', '']) expect(findSection(section, now), now).toEqual(top)
    expect(findSection(section, '\n\n# My garden\n\nx')).toMatchObject({ id: 'note:home/garden.md#3', title: 'garden › My garden', target: { line: 3 } })
    // The title itself was the part he opened.
    expect(findSection(top, '# My garden\n\nx')).toMatchObject({ id: 'note:home/garden.md#1', title: 'garden › My garden' })
  })

  it('a file name may hold the mark that comes before a section', () => {
    const path = 'home/one › two.md'
    const at = (title: string, line: number): RecentItem => ({ id: `note:${path}#${line}`, kind: 'note', title, target: { tab: 'brain', path, line } })
    const text = '# Head\n\nwords\n\n## Part'
    for (const item of [at('one › two › Head', 1), at('one › two › Part', 5)]) expect(findSection(item, text)).toEqual(item)
    expect(findSection(at('one › two', 1), 'words\n\n# Head')).toEqual(at('one › two', 1))
  })

  it('only “not there” counts as gone', async () => {
    const fails = (status: number) => ({ doc: async () => { throw Object.assign(new Error('no'), { status }) }, note: async () => { throw Object.assign(new Error('no'), { status }) } })
    for (const item of [task(1), section]) {
      expect(await lookUp(item, fails(404))).toBeNull()
      for (const status of [0, 401, 500, 503]) expect(await lookUp(item, fails(status)), String(status)).toEqual(item)
    }
  })
})

describe('the page', () => {
  it('says what it is for before there is anything to show', () => {
    show()
    expect(screen.getByRole('heading', { name: 'Find anything you’ve kept' })).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/keyword|exact|match/i)
  })

  it('typing keeps nothing; Enter does', async () => {
    show()
    for (const q of ['g', 'ga', 'garden']) type(q)
    await screen.findByText('Task 1')
    expect(saved()).toBeNull()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(saved()).toEqual({ searches: ['garden'], opened: [] })
    type('')
    expect(rows('Recent searches')).toEqual(['garden'])
  })

  it('opening a result keeps it and the words that found it; a click opens it again on the match', async () => {
    show()
    type('spring')
    const hit = (await screen.findByText('garden › Spring')).closest('li')!
    fireEvent.click(within(hit).getByRole('button', { name: 'Open' }))
    expect(saved().searches).toEqual(['spring'])
    expect(saved().opened).toEqual([section])
    cleanup()

    // The section moved down while he was away.
    answers['/api/brain/note'] = () => json({ path: 'home/garden.md', markdown: '# Garden\n\nx\n\n## Autumn\n\nleaves\n\n## Spring\n\nseeds' })
    window.history.replaceState(null, '', '/search')
    show()
    fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^garden › Spring/ }))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ tab: 'brain', hash: 'home/garden.md' }))
    expect(pendingLanding('note')).toMatchObject({ id: 'home/garden.md', extra: { line: '9' } })
  })

  it('reading a result’s full text counts as opening it', async () => {
    show()
    type('task')
    fireEvent.click(await screen.findByText('Task 1'))
    await screen.findByText('All of it')
    expect(saved()).toEqual({ searches: ['task'], opened: [task(1)] })
  })

  it('a deleted item leaves quietly, and clicking it first opens nothing', async () => {
    saveRecents(localStorage, addOpened(addOpened(EMPTY, task(1)), task(2)))
    let answer: (r: Response) => void = () => {}
    answers['/api/search/doc'] = () => new Promise((done) => { answer = done })
    answers['/api/search/doc?id=task%3At1'] = () => json({ ...task(1), body: '' })
    show()
    fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^Task 2/ }))
    await act(async () => answer(json({ error: 'That result no longer exists.' }, 404)))
    await waitFor(() => expect(rows('Recently opened')).toEqual(['Task 1']))
    expect(onNavigate).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(saved().opened).toEqual([task(1)])
  })

  it('a note stays when its heading was reworded, and opens at its top', async () => {
    saveRecents(localStorage, addOpened(EMPTY, section))
    answers['/api/brain/note'] = () => json({ path: 'home/garden.md', markdown: '# Garden\n\n## Early spring\n\nseeds' })
    show()
    await waitFor(() => expect(rows('Recently opened')).toEqual(['garden']))
    fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^garden/ }))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ tab: 'brain', hash: 'home/garden.md' }))
    expect(pendingLanding('note')).toMatchObject({ extra: { line: '1' } })
  })

  describe('a recent item that takes long to look up opens nothing', () => {
    let answer: () => Promise<void>
    const wait = () => {
      saveRecents(localStorage, addOpened(addOpened(addSearch(EMPTY, 'garden'), task(1)), task(2)))
      answers['/api/search/doc?id=task%3At1'] = () => json({ ...task(1), body: '' })
      answers['/api/search/doc?id=task%3At2'] = () => new Promise((done) => { answer = async () => { await act(async () => done(json({ ...task(2), body: '' }))) } })
      const view = show()
      fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^Task 2/ }))
      return view
    }
    const last = () => saved().opened[0].id

    it('unless he waited for it', async () => {
      wait()
      await answer()
      expect(onNavigate).toHaveBeenCalledTimes(1)
    })
    it('once the page is gone', async () => {
      wait().unmount()
      await answer()
      expect(onNavigate).not.toHaveBeenCalled()
    })
    it('once Settings is open over the page', async () => {
      wait()
      window.history.pushState(null, '', '/settings/general')
      await answer()
      expect(onNavigate).not.toHaveBeenCalled()
    })
    it('once he opened another', async () => {
      wait()
      fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^Task 1/ }))
      await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1))
      await answer()
      expect(onNavigate).toHaveBeenCalledTimes(1)
      expect(last()).toBe('task:t1')
    })
    it('once he began a search, though it is cleared again', async () => {
      wait()
      fireEvent.click(within(recent('Recent searches')).getByRole('button', { name: 'garden' }))
      type('')
      await answer()
      expect(onNavigate).not.toHaveBeenCalled()
    })
    it('once he took it off the list, where it stays off', async () => {
      wait()
      fireEvent.click(screen.getByRole('button', { name: 'Remove “Task 2”' }))
      await answer()
      expect(onNavigate).not.toHaveBeenCalled()
      expect(rows('Recently opened')).toEqual(['Task 1'])
    })
  })

  it('says so when no opened item is of the kinds he picked', async () => {
    saveRecents(localStorage, addOpened(EMPTY, task(1)))
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }))
    expect(screen.getByText('Nothing you opened lately is in Chats.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Lists' }))
    expect(screen.getByText('Nothing you opened lately is in Chats or Lists.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tasks' }))
    expect(rows('Recently opened')).toEqual(['Task 1'])
    expect(screen.queryByText(/Nothing you opened/)).toBeNull()
    await act(async () => {})
  })

  it('an item of a kind it no longer has is as good as none', () => {
    saveRecents(localStorage, addOpened(EMPTY, { ...task(1), kind: 'goal' }))
    show()
    expect(screen.getByRole('heading', { name: 'Find anything you’ve kept' })).toBeTruthy()
  })

  it('keeps them all while Totem cannot be asked, and still opens one', async () => {
    saveRecents(localStorage, addOpened(EMPTY, task(1)))
    answers['/api/search/doc'] = () => json({ error: 'busy' }, 503)
    show()
    fireEvent.click(within(recent('Recently opened')).getByRole('button', { name: /^Task 1/ }))
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ tab: 'productivity', app: 'todos' }))
    expect(saved().opened).toEqual([task(1)])
  })

  it('takes one out, or clears each list', () => {
    saveRecents(localStorage, addOpened(addSearch(addSearch(EMPTY, 'one'), 'two'), task(1)))
    show()
    fireEvent.click(screen.getByRole('button', { name: 'Remove “one”' }))
    expect(rows('Recent searches')).toEqual(['two'])
    fireEvent.click(screen.getByRole('button', { name: 'Clear recent searches' }))
    expect(screen.queryByRole('region', { name: 'Recent searches' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear recently opened' }))
    expect(localStorage.getItem(RECENTS_KEY)).toBeNull()
    expect(screen.getByRole('heading', { name: 'Find anything you’ve kept' })).toBeTruthy()
  })

  it('puts none of it in the address, and asks for an opened item by its id alone', async () => {
    saveRecents(localStorage, addOpened(addSearch(EMPTY, 'my private words'), task(1)))
    const visited: string[] = []
    for (const how of ['pushState', 'replaceState'] as const) {
      const real = window.history[how].bind(window.history)
      vi.spyOn(window.history, how).mockImplementation((state, title, url) => { visited.push(`${url} ${JSON.stringify(state)}`); real(state, title, url) })
    }
    show()
    type('garden')
    await screen.findByText('Task 1')
    fireEvent.keyDown(box(), { key: 'Enter' })
    type('')
    await act(async () => {})
    expect([...visited, ...asked.map((a) => a.url + a.body)].join('\n')).not.toMatch(/private/)
    expect(asked[0]).toEqual({ url: '/api/search/doc?id=task%3At1', method: 'GET', body: '' })
    expect(asked.every((a) => a.method === 'GET')).toBe(true)
  })

  it('walks from the box down the rows and back', () => {
    saveRecents(localStorage, addSearch(addSearch(EMPTY, 'one'), 'two'))
    show()
    box().focus()
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(document.activeElement?.textContent).toBe('two')
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(box())
  })

  it('a failed search says so in the page and can be tried again', async () => {
    answers['/api/search?'] = () => json({ error: 'The index is busy.' }, 503)
    show()
    type('garden')
    expect((await screen.findByRole('alert')).textContent).toContain('The index is busy.')
    answers['/api/search?'] = found(task(1))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Task 1')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('an answer that comes after he cleared the box is dropped', async () => {
    let answer: (r: Response) => void = () => {}
    answers['/api/search?'] = () => new Promise((done) => { answer = done })
    show()
    type('garden')
    await waitFor(() => expect(asked.some((a) => a.url.startsWith('/api/search?'))).toBe(true))
    type('')
    await act(async () => answer(found(task(1))() as Response))
    expect(screen.queryByText('Task 1')).toBeNull()
  })
})
