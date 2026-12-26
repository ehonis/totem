import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import ListsView from '../components/ListsView'
import type { TotemList } from './types'

const list = (id: string, title: string, checked: number, itemCount: number): TotemList => ({
  id, title, position: 0, createdAt: '', updatedAt: '', itemCount, checkedCount: checked, linkedTodos: [],
  items: Array.from({ length: itemCount }, (_, i) => ({ id: `${id}${i}`, listId: id, text: `Item ${i}`, checked: i < checked, position: i, createdAt: '', updatedAt: '' })),
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function show(lists: TotemList[]) {
  vi.stubGlobal('fetch', async (url: string) => Response.json(String(url).includes('/api/lists') ? { lists } : { todos: [], counts: { archived: 0, deleted: 0 } }))
  render(<ListsView onAuthError={vi.fn()} />)
  return within(await screen.findByRole('region', { name: 'Your lists' }))
}

it('draws progress only for a list that has items', async () => {
  const rows = await show([list('a', 'Groceries', 1, 3), list('b', 'Gift ideas', 0, 0)])
  const some = rows.getByRole('button', { name: 'Groceries, 1 of 3' })
  expect(some.querySelector<HTMLElement>('.lv-row-bar > span')!.style.width).toMatch(/^33\.3/)
  const none = rows.getByRole('button', { name: 'Gift ideas, No items' })
  expect(none.querySelector('.lv-row-bar')).toBeNull()
  expect(none).toHaveTextContent('No items')
})
