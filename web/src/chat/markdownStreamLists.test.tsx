// Part of markdownStream.test.tsx, in its own file so vitest runs it in parallel.
import { describe, expect, it } from 'vitest'
import { createStreamRenderer } from '../components/Markdown'
import { full, limits } from './markdownStream.shared'

describe('streamed Markdown draws what a full render draws', () => {
  // A list's end is decided by the next non-blank line, and that line can turn on its last
  // character: "2" after a blank line ends a list, "2." carries it on (loose); "**" after an
  // item's hard break is a new paragraph, "**b**" a lazy line inside the item. A list must not
  // be frozen until that line is whole (review of #390: both shapes froze it too early).
  it('lists, whatever follows an item (item × line end × next line)', () => {
    const ITEMS = ['- item', '1. item', '- **Step**', '* item', '9. nine']
    const ENDS = ['', '  ', '   ', '\\']
    const NEXT = ['**Note:** x', '*em* y', '-- z', '--- ', '== q', '# H', '1. next', '10. ten', '> quote', '`code` x', 'plain text', '  indented']
    const bad: string[] = []
    for (const item of ITEMS.slice(0, limits.listItems)) for (const end of ENDS) for (const next of NEXT) for (const gap of ['\n', '\n\n']) {
      const doc = `Intro.\n\n${item}${end}${gap}${next}\n\nTail para.\n`
      const root = document.createElement('div')
      const r = createStreamRenderer(root)
      for (let n = 1; n <= doc.length; n++) {
        r.update(doc.slice(0, n))
        if (root.innerHTML !== full(doc.slice(0, n))) { bad.push(JSON.stringify(doc.slice(0, n))); break }
      }
    }
    expect(bad).toEqual([])
  })
})
