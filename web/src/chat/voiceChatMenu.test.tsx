// The Voice chat's "…" menu offers only what the bridge accepts for it: no Delete,
// Regenerate title or Move to… (each refused or dropped there), while Rename, Pin, the
// shelves and Link to task stay. An ordinary chat keeps them all.
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ChatThread } from './types'

const fake = { projects: [], prefs: {}, retitling: {}, handoffs: {}, runs: {}, threads: [] }
vi.mock('./store', async (orig) => ({ ...(await orig<typeof import('./store')>()), useChat: (sel: (s: typeof fake) => unknown) => sel(fake) }))
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia

const { ThreadItem } = await import('./ThreadList')

const thread = (kind: ChatThread['kind'], title: string) => ({
  id: kind === 'voice' ? 'voice' : 'c1', kind, title,
  messages: [{ id: 'm', role: 'user', content: 'what is the weather', createdAt: 1 }], createdAt: 1, updatedAt: 1,
}) as ChatThread

const menuItems = (title: string) => {
  fireEvent.click(screen.getByRole('button', { name: `Options for ${title}` }))
  return screen.getAllByRole('menuitem').map((b) => b.textContent)
}

describe('a chat row\'s menu', () => {
  afterEach(cleanup)

  it('leaves out what the bridge refuses for the Voice chat', () => {
    render(<ThreadItem t={thread('voice', 'Voice')} active={false} live={false} onOpen={() => {}} />)
    const items = menuItems('Voice')
    for (const refused of ['Delete', 'Regenerate title and icon', 'Move to…']) expect(items).not.toContain(refused)
    for (const kept of ['Rename', 'Pin', 'Link to task…']) expect(items).toContain(kept)
  })

  it('keeps them for any other chat', () => {
    render(<ThreadItem t={thread('regular', 'Trip plans')} active={false} live={false} onOpen={() => {}} />)
    const items = menuItems('Trip plans')
    for (const item of ['Delete', 'Regenerate title and icon', 'Move to…', 'Rename']) expect(items).toContain(item)
  })
})
