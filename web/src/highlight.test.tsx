import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, act } from '@testing-library/react'

// highlight.js arrives as its own chunk (components/highlight.ts). Hold it back to
// see what a reply drawn before it lands looks like, then let it in.
let open!: () => void
const gate = new Promise<void>((resolve) => { open = resolve })
vi.mock('highlight.js/lib/common', async () => {
  const actual = await vi.importActual<typeof import('highlight.js/lib/common')>('highlight.js/lib/common')
  await gate
  return actual
})

const { default: Markdown } = await import('./components/Markdown')
const { highlighterReady } = await import('./components/highlight')
const realHljs = (await vi.importActual<typeof import('highlight.js/lib/common')>('highlight.js/lib/common')).default

afterEach(cleanup)

const REPLY = 'Here:\n\n```ts\nconst a: number = 1 < 2 ? "x" : \'y\'\n```\n\n```nosuchlang\nplain & simple\n```\n'

describe('code blocks while highlight.js is still on its way', () => {
  it('draw as plain text with the same label and copy text, then highlight in place exactly as a later render does', async () => {
    const early = render(<Markdown text={REPLY} />)
    const codes = () => [...early.container.querySelectorAll('pre code')] as HTMLElement[]
    expect(codes().map((c) => c.textContent)).toEqual([`const a: number = 1 < 2 ? "x" : 'y'\n`, 'plain & simple\n'])
    expect(codes()[0].querySelector('.hljs-keyword')).toBeNull()
    expect([...early.container.querySelectorAll('.md-code-head > span')].map((s) => s.textContent)).toEqual(['ts', 'nosuchlang'])
    expect(codes()[0].className).toBe('hljs language-ts')

    await act(async () => { open(); await highlighterReady })

    expect(codes()[0].querySelector('.hljs-keyword')!.textContent).toBe('const')
    expect(early.container.querySelector('[data-hl-pending]')).toBeNull()
    // The same markup a reply rendered after the chunk arrived gets.
    const late = render(<Markdown text={REPLY} />)
    const lateCodes = [...late.container.querySelectorAll('pre code')] as HTMLElement[]
    expect(codes().map((c) => c.innerHTML)).toEqual(lateCodes.map((c) => c.innerHTML))
    const direct = document.createElement('code')
    direct.innerHTML = `${realHljs.highlight(`const a: number = 1 < 2 ? "x" : 'y'`, { language: 'ts' }).value}\n`
    expect(lateCodes[0].innerHTML).toBe(direct.innerHTML)
    expect([...late.container.querySelectorAll('.md-code-head > span')].map((s) => s.textContent)).toEqual(['ts', 'nosuchlang'])
  })
})
