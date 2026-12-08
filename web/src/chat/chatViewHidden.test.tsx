import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

// The chat view stays mounted while another page shows and draws nothing then. Its hooks
// must all run before that early return (a hook after it crashed the app on the first page
// switch), and the page is marked as showing a chat (`:root.has-chat`, chat.css) only while
// it draws, as the `.app:has(.vc)` rule it replaced matched.

vi.mock('../toast', async (orig) => ({ ...(await orig<typeof import('../toast')>()), pushToast: vi.fn(), pushError: vi.fn() }))
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
globalThis.fetch = vi.fn(async () => new Response('{}', { status: 503 })) as any
;(globalThis as any).ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} }
Element.prototype.scrollTo ||= function () {}
Element.prototype.scrollIntoView ||= function () {}

const { default: ChatView } = await import('../components/ChatView')

afterEach(() => { cleanup() })

it('switches between shown and hidden without breaking, marking the page only while shown', () => {
  const errors: unknown[] = []
  const spy = vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a) })
  try {
    const { rerender, container } = render(<ChatView onAuthError={() => {}} visible />)
    expect(container.querySelector('.vc')).toBeTruthy()
    expect(document.documentElement.classList.contains('has-chat')).toBe(true)
    rerender(<ChatView onAuthError={() => {}} visible={false} />)
    expect(container.querySelector('.vc')).toBeNull()
    expect(document.documentElement.classList.contains('has-chat')).toBe(false)
    rerender(<ChatView onAuthError={() => {}} visible />)
    expect(container.querySelector('.vc')).toBeTruthy()
    expect(document.documentElement.classList.contains('has-chat')).toBe(true)
    expect(errors.filter((e) => /hooks|Minified React error/i.test(String(e)))).toEqual([])
  } finally { spy.mockRestore() }
})
