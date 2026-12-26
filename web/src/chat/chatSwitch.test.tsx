import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

// Every chat has a scroller of its own (`key` on `.vc-scroll`). Opening another chat must
// take the last one's away: when the scroller and what floats over it shared a key, each
// chat opened stayed on the page and squeezed the next into a sliver.

vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), pushToast: vi.fn(), pushError: vi.fn() }))
const chat = vi.hoisted(() => (id: string) => ({
  id, kind: 'regular', title: `Chat ${id}`, createdAt: 1, updatedAt: 1, messageCount: 2, history: { hasMore: false, before: null },
  messages: [{ id: `${id}-u`, role: 'user', content: `asked in ${id}`, createdAt: 1 }, { id: `${id}-a`, role: 'assistant', content: `answered in ${id}`, createdAt: 1, status: 'done' }],
}))
vi.mock('../api', async (orig) => ({ ...(await orig<typeof import('../api')>()), getThreadPage: async (id: string) => chat(id) }))
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
globalThis.fetch = vi.fn(async () => new Response('{}', { status: 503 })) as any
;(globalThis as any).ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
Element.prototype.scrollTo ||= function () {}
Element.prototype.scrollIntoView ||= function () {}

const store = await import('./store')
const { default: ChatView } = await import('../components/ChatView')

afterEach(() => { cleanup() })

it('shows one chat at a time, in a scroller of its own', async () => {
  const errors: string[] = []
  const spy = vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a.map(String).join(' ')) })
  try {
    const s = store.getState() as any
    Object.assign(s, { threads: ['a', 'b', 'c'].map(chat), projects: [], runs: {}, handoffs: {}, loaded: true })
    await act(async () => { store.setActive('a') })
    const { container } = render(<ChatView onAuthError={() => {}} visible />)
    expect(container.textContent).toContain('answered in a')
    let before = container.querySelector('.vc-scroll')
    for (const id of ['b', 'c', 'a', 'b']) {
      await act(async () => { store.setActive(id) })
      const scrollers = container.querySelectorAll('.vc-scroll')
      expect(scrollers.length, `scrollers after opening ${id}`).toBe(1)
      expect(scrollers[0].textContent).toContain(`answered in ${id}`)
      expect(scrollers[0]).not.toBe(before)
      before = scrollers[0]
    }
    expect(errors.filter((e) => /same key/i.test(e))).toEqual([])
  } finally { spy.mockRestore() }
})
