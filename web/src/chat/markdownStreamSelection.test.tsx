// A correction above a kept block leaves a selection in that block (#390's third review): the
// renderer moves only the nodes that must move, and a node detached loses its selection.
import { expect, it } from 'vitest'
import { createStreamRenderer } from '../components/Markdown'

it('preserves a live selection in a kept paragraph after an earlier token is changed', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const renderer = createStreamRenderer(root)
  try {
    renderer.update('Draft title\n\nKeep this paragraph selected.\n\nLater.')
    const paragraph = root.querySelectorAll('p')[1]
    const text = paragraph.firstChild!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 4)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    expect(selection.toString()).toBe('Keep')
    renderer.update('Corrected title\n\nKeep this paragraph selected.\n\nLater.')
    expect(root.querySelectorAll('p')[1]).toBe(paragraph)
    expect(selection.toString()).toBe('Keep')
  } finally {
    root.remove()
  }
})
