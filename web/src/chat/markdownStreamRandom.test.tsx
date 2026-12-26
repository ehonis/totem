// Part of markdownStream.test.tsx, in its own file so vitest runs it in parallel.
import { describe, expect, it } from 'vitest'
import { createStreamRenderer } from '../components/Markdown'
import { full, limits } from './markdownStream.shared'

describe('streamed Markdown draws what a full render draws', () => {
  // Random replies built from the line shapes below, appended a few characters
  // at a time ("list-heavy"), or with the tail cut, replaced or edited in the middle along the
  // way ("rewrite-heavy").
  const LINES = ['- one', '- two  ', '* star', '1. first', '2. second', '9. nine', '10. ten', '  - nested', '   - three-space item', '   continued', '    code', '\t \ttab code', '**bold** start', '-- dash', '---', '***', '___', '=', '===', '> quote', 'lazy line', 'Plain words here.', '## Heading', '| a | b |', '|---|---|', '| 1 | 2 |', '```', 'const x = 1', '`tick`', 'ends with backslash\\']
  for (const mode of ['list-heavy', 'rewrite-heavy'] as const) {
    for (const start of limits.seeds) {
      it(`random replies, ${mode}, seed ${start}`, () => {
        let seed = start
        const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
        const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
        const line = () => pick(LINES) + pick(['\n', '\n', '\n\n', '  \n'])
        for (let doc = 0; doc < limits.replies; doc++) {
          let text = ''
          for (let i = 0, n = 4 + Math.floor(rand() * 14); i < n; i++) text += line()
          const root = document.createElement('div')
          const r = createStreamRenderer(root)
          let shown = ''
          for (let step = 0; shown.length < text.length && step < 400; step++) {
            if (mode === 'rewrite-heavy' && rand() < 0.15 && shown.length > 4) {
              const at = Math.floor(rand() * shown.length)
              const edit = rand()
              shown = edit < 0.33 ? shown.slice(0, at) : edit < 0.66 ? shown.slice(0, at) + line() : shown.slice(0, at) + line() + shown.slice(at)
              text = shown + text.slice(Math.min(text.length, shown.length))
            } else shown = text.slice(0, Math.min(text.length, shown.length + 1 + Math.floor(rand() * 5)))
            r.update(shown)
            expect(root.innerHTML, `doc ${doc} step ${step}: ${JSON.stringify(shown)}`).toBe(full(shown))
          }
        }
      })
    }
  }
})
