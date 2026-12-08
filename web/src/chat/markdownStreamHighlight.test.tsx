import { describe, expect, it, vi } from 'vitest'

// highlight.js arrives after the first paint (components/highlight.ts): a code block drawn
// before it is plain, with a marker, and highlighted in place once it lands. The streaming
// renderer caches each block's HTML, so a block first drawn while it was pending must not
// come back plain when it is drawn again later (here: the reply rewritten and redrawn).

const hl = vi.hoisted(() => ({ ready: false }))
vi.mock('../components/highlight', () => ({
  default: {
    getLanguage: () => true,
    highlight: (code: string, o: { language: string }) => ({ value: hl.ready ? `<span class="hljs-keyword">${code}</span>` : `<span data-hl-pending="${o.language}"></span>${code}` }),
  },
  highlightPending: () => 0,
  highlighterReady: Promise.resolve(),
}))

const { createStreamRenderer } = await import('../components/Markdown')

describe('streamed code blocks and the late highlighter', () => {
  it('draws a block highlighted once highlight.js is in, though it was first drawn plain', () => {
    const text = 'Before\n\n```ts\nconst x = 1\n```\n\nAfter the code.\n\nMore.\n'
    const root = document.createElement('div')
    const r = createStreamRenderer(root)
    r.update(text)
    expect(root.querySelector('[data-hl-pending]')).toBeTruthy()
    hl.ready = true
    r.update('Something else entirely.\n')
    r.update(text)
    expect(root.querySelector('[data-hl-pending]')).toBeNull()
    expect(root.querySelector('.hljs-keyword')?.textContent).toBe('const x = 1')
  })
})
