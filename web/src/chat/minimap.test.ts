import { expect, it } from 'vitest'
import type { ChatMessage } from './types'
import { itemAt, markCount, markOf, minimapItems, minimapPreview, turnsInView } from './minimap'

const m = (id: string, role: 'user' | 'assistant', content: string, more = {}) => ({ id, role, content, createdAt: 1, ...more }) as ChatMessage

it('has one item per message he sent, with the last answer to it', () => {
  const items = minimapItems([
    m('a0', 'assistant', 'report'), m('u1', 'user', 'one'), m('a1', 'assistant', 'first'), m('a2', 'assistant', '## Then **this**\n\n- [x](http://y)'),
    m('w', 'user', 'woke', { wake: { id: 'w', label: 'x', outcome: 'met' } }), m('u2', 'user', ''),
  ])
  expect(items.map((i) => i.id)).toEqual(['u1', 'u2'])
  expect(minimapPreview(items[0])).toEqual({ asked: 'one', answer: 'Then this x' })
  expect(minimapPreview(items[1])).toEqual({ asked: 'Attachment', answer: '' })
})

it('shares marks once they would run together', () => {
  expect(markCount(10, 72)).toBe(10)
  expect(markCount(200, 495)).toBe(100)
  expect(markOf(0, 200, 100)).toBe(0)
  expect(markOf(199, 200, 100)).toBe(99)
})

it('maps the pointer to an item', () => {
  expect(itemAt(5, 100, 40, 90)).toBe(0)
  expect(itemAt(5, 100, 40, 121)).toBe(2)
  expect(itemAt(5, 100, 40, 999)).toBe(4)
})

it('keeps a turn lit while its reply is on screen', () => {
  expect(turnsInView([-3000, 900, 1500], 800)).toEqual([0, 0])
  expect(turnsInView([-3000, 300, 700, 900], 800)).toEqual([0, 2])
  expect(turnsInView([-900, -300], 800)).toEqual([1, 1])
  expect(turnsInView([900], 800)).toBeNull()
})
