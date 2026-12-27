import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getWork } from '../work/state'
import { getState, setActive, showBrowser } from './store'
import { ThreadItem } from './ThreadList'
import BrowserPreview, { fitPreview } from './BrowserPreview'
import type { ChatThread } from './types'

const t: ChatThread = {
  id: 'chat', taskId: 'work', title: 'Check the release', provider: 'codex', modelSettings: { modelId: 'example' },
  kind: 'regular', createdAt: 1, updatedAt: 1, messages: [{ id: 'a', role: 'assistant', createdAt: 1,
    content: 'See https://github.com/org/repo/pull/18', parts: [{ type: 'tool', id: 'child', title: 'Review',
      kind: 'tool', status: 'running', agent: { provider: 'codex', title: 'Check tests', status: 'running', steps: [] } }] }],
}
const open = vi.fn((id: string) => setActive(id))
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')))
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Object.assign(getState(), {
    activeId: null, threads: [t], providers: [{ id: 'codex', name: 'Codex', driver: 'codex' }],
    browserOpen: false, agentsOpen: false, runs: { chat: { startedAt: 1, activity: 'Testing' } },
    browser: { chat: { live: true, runStart: 1, title: 'Release notes', url: 'https://example.org/', image: 'still' } },
  })
  Object.assign(getWork(), { loaded: true, tasks: [{ ref: 'work', title: 'Ship update', kind: 'local' }] })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it('inspects a background chat on hover and opens its agent only on click', () => {
  const { container } = render(<ThreadItem t={t} active={false} live onOpen={open} />)
  const row = container.querySelector('.vc-thread-main')!
  fireEvent.pointerEnter(row)
  act(() => vi.advanceTimersByTime(400))
  const panel = screen.getByRole('group', { name: 'Chat details' })
  expect(within(panel).getByText('Ship update')).toBeTruthy()
  expect(panel.textContent).toContain('example')
  expect(within(panel).getByRole('link').getAttribute('href')).toBe('https://github.com/org/repo/pull/18')
  expect(within(panel).getByAltText('Release notes')).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
  fireEvent.pointerLeave(row)
  fireEvent.pointerEnter(panel)
  act(() => vi.advanceTimersByTime(500))
  fireEvent.click(screen.getByText('Check tests'))
  expect(getState()).toMatchObject({ activeId: t.id, agentsOpen: true, agentFocus: 'child' })
  expect(screen.queryByRole('group')).toBeNull()
})

it('cancels a passing hover and opens the row menu without selecting the chat', () => {
  const { container } = render(<ThreadItem t={t} active={false} live onOpen={open} />)
  const row = container.querySelector('.vc-thread-main')!
  fireEvent.pointerEnter(row)
  fireEvent.pointerLeave(row)
  act(() => vi.advanceTimersByTime(500))
  expect(screen.queryByRole('group')).toBeNull()
  fireEvent.contextMenu(row)
  expect(screen.getByRole('menuitem', { name: 'Change task…' })).toBeTruthy()
  expect(open).not.toHaveBeenCalled()
})

it('uses a still until expanded, and dismisses independently of the browser', () => {
  const socket = vi.fn()
  vi.stubGlobal('WebSocket', socket)
  getState().activeId = t.id
  render(<BrowserPreview threadId={t.id} />)
  fireEvent.click(screen.getByAltText('Release notes'))
  expect(getState().browserOpen).toBe(true)
  expect(screen.queryByRole('complementary')).toBeNull()
  act(() => showBrowser(false))
  fireEvent.click(screen.getByLabelText('Dismiss browser preview'))
  expect(getState().browser.chat.live).toBe(true)
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(socket).not.toHaveBeenCalled()
})

it('keeps the entire preview in a narrow log above the composer after resizing', () => {
  const box = fitPreview({ x: 500, y: 450, width: 310, height: 200 }, { clientWidth: 230, clientHeight: 160 })
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(230)
  expect(box.y + box.height).toBeLessThanOrEqual(160)
})
