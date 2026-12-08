// The streaming reply is drawn block by block (components/Markdown.tsx createStreamRenderer).
// Whatever text it has reached, it must draw exactly what a full render of that text draws,
// so nothing jumps while it streams or when the finished Markdown takes over.
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import React from 'react'
import Markdown, { createStreamRenderer } from '../components/Markdown'

const DOCS: Record<string, string> = {
  'unclosed fence, then closed': 'Here is the fix:\n\n```ts\nexport function f(a: number) {\n  return a * 2\n}\n```\n\nAnd after it, more words.\n',
  'list across chunks': '- first item with `code`\n- second item\n  continued line\n- third\n\n1. one\n2. two\n\n   indented paragraph in item\n3. three\n\nAfter the list.\n',
  'table': '| file | lines | note |\n|---|---:|---|\n| shell.css | 309 | grid **tracks** |\n| chat.css | 4000 | big |\n\nBelow the table.\n',
  'inline code and emphasis': 'Use `useChat((s) => s.runs)` and **not** the *whole* store; ~~old~~ way. A line\nbreak, then a [link](https://example.com/a?b=1).\n',
  'chip and image': 'Saved it: ![report.png](totem-ref://upload/abc123) and the chart:\n\n![chart](/api/chat/uploads/u1)\n\n![a](https://a.example/a.png) ![b](https://b.example/b.png)\n\nDone.\n',
  'setext and hr': 'Title line\n===\n\nA paragraph\n---\n\n---\n\nText after a rule.\n\n***\n',
  'indented code after paragraph': 'A paragraph\n    not code, a continuation\n\n    real indented code\n    more code\n\nEnd.\n',
  'headings and quotes': '# One\n\n## Two\n\n> quoted line\n> second\n\n> another quote\nlazy continuation\n\n### Three\n',
  'repeated blocks': 'ok\n\n---\n\nok\n\n---\n\nok\n\n- a\n\n- a\n',
  'nested lists and tasks': '- [ ] task one\n- [x] task two\n  - nested\n    - deeper\n\n* star list\n+ plus list\n',
  'link references (full render)': 'See [the docs][docs] and [more][m].\n\nSome text.\n\n[docs]: https://example.com/docs\n[m]: https://example.com/more "More"\n',
  'raw html (full render)': 'Before\n\n<details>\n<summary>Sum</summary>\n\nInside **md**\n\n</details>\n\nAfter <b>bold\n\nnext para</b>\n',
  'crlf and tabs': 'Line one\r\nLine two\r\n\r\n- item\r\n\tindented by tab\r\n\r\n\tcode by tab\r\n\r\nEnd\r\n',
  'long code being written': '```python\n' + Array.from({ length: 30 }, (_, i) => `def f${i}(x):\n    return x + ${i}\n`).join('') + '```\n',
}

// One mounted Markdown, given each text in turn: what a full render draws for it.
let reference: ReturnType<typeof render> | null = null
function full(text: string) {
  const el = <Markdown text={text} className="vc-streaming" />
  if (!reference) reference = render(el)
  else reference.rerender(el)
  return (reference.container.firstChild as HTMLElement).innerHTML
}

describe('streamed Markdown draws what a full render draws', () => {
  for (const [name, doc] of Object.entries(DOCS)) {
    for (const step of doc.length > 600 ? [9, 23] : [1, 4, 11]) {
      it(`${name}, ${step} chars at a time`, () => {
        const root = document.createElement('div')
        const r = createStreamRenderer(root)
        for (let n = step; ; n = Math.min(doc.length, n + step)) {
          const text = doc.slice(0, n)
          r.update(text)
          expect(root.innerHTML, `at ${n} chars`).toBe(full(text))
          if (n === doc.length) break
        }
      })
    }
  }

  it('random mixes of the above, streamed in random chunks', () => {
    let seed = 384
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const parts = Object.values(DOCS).flatMap((d) => d.split(/(?<=\n)/)).filter((l) => !/\[\w+\]:|<\/?\w/.test(l))
    for (let doc = 0; doc < 40; doc++) {
      let text = ''
      const lines = 6 + Math.floor(rand() * 30)
      for (let i = 0; i < lines; i++) text += parts[Math.floor(rand() * parts.length)] + (rand() < 0.3 ? '\n' : '')
      const root = document.createElement('div')
      const r = createStreamRenderer(root)
      for (let n = 0; n < text.length;) {
        n = Math.min(text.length, n + 1 + Math.floor(rand() * 15))
        r.update(text.slice(0, n))
        expect(root.innerHTML, `doc ${doc} at ${n}: ${JSON.stringify(text.slice(0, n))}`).toBe(full(text.slice(0, n)))
      }
    }
  })

  // A list's end is decided by the next non-blank line, and that line can turn on its last
  // character: "2" after a blank line ends a list, "2." carries it on (loose); "**" after an
  // item's hard break is a new paragraph, "**b**" a lazy line inside the item. A list must not
  // be frozen until that line is whole (review of #390: both shapes froze it too early).
  it('lists, whatever follows an item (item × line end × next line)', () => {
    const ITEMS = ['- item', '1. item', '- **Step**', '* item', '9. nine']
    const ENDS = ['', '  ', '   ', '\\']
    const NEXT = ['**Note:** x', '*em* y', '-- z', '--- ', '== q', '# H', '1. next', '10. ten', '> quote', '`code` x', 'plain text', '  indented']
    const bad: string[] = []
    for (const item of ITEMS) for (const end of ENDS) for (const next of NEXT) for (const gap of ['\n', '\n\n']) {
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

  it('loose lists, a character and a word at a time', () => {
    const docs = [
      'Three options:\n\n1. **First** does a thing.\n\n2. **Second** does another.\n\n3. **Third** wins.\n\nPick one.',
      'Steps:\n\n9. nine\n\n10. ten\n\n11. eleven\n\nend',
      'Notes:\n\n- one\n\n- two\n\n- three\n\nend',
      'Notes:\n\n* one\n\n* two\n\nend',
      '- a\n\n  more of a\n\n- b\n\n      code in b\n\nout',
    ]
    for (const doc of docs) {
      const words = [...doc.matchAll(/\S+\s*/g)].map((m) => m.index! + m[0].length)
      for (const cuts of [[...Array(doc.length).keys()].map((i) => i + 1), words]) {
        const root = document.createElement('div')
        const r = createStreamRenderer(root)
        for (const n of cuts) {
          r.update(doc.slice(0, n))
          expect(root.innerHTML, `at ${n}: ${JSON.stringify(doc.slice(0, n))}`).toBe(full(doc.slice(0, n)))
        }
      }
    }
  })

  // Shapes from #390's second review: a setext underline turns the paragraph above it into a
  // heading and takes every non-blank line between (rules, items indented 1–3 spaces) with it;
  // leading tabs (expanded once by marked, never twice); and edits behind the end of the text.
  it('setext underlines that reach back across what came before', () => {
    const docs = [
      'Intro\n***\nA\n***\nB\n-',
      'Summary:\n   - one\n   - two\n***\nNext steps\n=',
      'a\n  - b\n***\nc\n---\n',
      'lazy\n3\n   - n\n  lazy\n___\nhard  \n-',
    ]
    let seed = 7
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const MIDDLE = ['***', '___', '* * *', '   - one', ' - two', '  1. three', 'A', 'plain words', '> q', '    code']
    for (let i = 0; i < 60; i++) {
      const lines = ['Para line']
      for (let k = 0, n = 1 + Math.floor(rand() * 4); k < n; k++) lines.push(MIDDLE[Math.floor(rand() * MIDDLE.length)])
      lines.push(['=', '-', '===', '---', '- x'][Math.floor(rand() * 5)])
      docs.push(lines.join('\n') + (rand() < 0.5 ? '\n\nAfter.\n' : ''))
    }
    for (const doc of docs) {
      const root = document.createElement('div')
      const r = createStreamRenderer(root)
      for (let n = 1; n <= doc.length; n++) {
        r.update(doc.slice(0, n))
        expect(root.innerHTML, `at ${n}: ${JSON.stringify(doc.slice(0, n))}`).toBe(full(doc.slice(0, n)))
      }
    }
  })

  it('leading tabs, in and out of fences', () => {
    const docs = [
      'Here:\n\n\t \tindented code\n\nafter\n',
      'Here:\n\n  \t  \tx = 1\n\nend\n',
      'Run:\n\n```make\nall:\n\t \techo hi\n```\n\nok\n',
      '- item\n\t \tnested by tabs\n\n\t\tcode\n\nend\n',
    ]
    for (const doc of docs) {
      const root = document.createElement('div')
      const r = createStreamRenderer(root)
      for (let n = 1; n <= doc.length; n++) {
        r.update(doc.slice(0, n))
        expect(root.innerHTML, `at ${n}: ${JSON.stringify(doc.slice(0, n))}`).toBe(full(doc.slice(0, n)))
      }
    }
  })

  it('text rewritten behind its end (a steer, a regenerate, a correction)', () => {
    const pairs = [
      ['1. First\n\nNew paragraph.\n\n### Heading\n', '1. First\n\n2. Second\n\n### Heading\n'],
      ['a\n  - b\n***\nc\n', 'a\n  - b\n***\nc\n---\n'],
      ['- one\n\n- two\n\nend\n', '- one\n\nend\n'],
      ['# Title\n\n```ts\nconst x = 1\n```\n\nBody.\n', '# Title\n\nBody first.\n\n```ts\nconst x = 1\n```\n'],
    ]
    for (const [a, b] of pairs) {
      const root = document.createElement('div')
      const r = createStreamRenderer(root)
      r.update(a)
      expect(root.innerHTML).toBe(full(a))
      r.update(b)
      expect(root.innerHTML, JSON.stringify(b)).toBe(full(b))
    }
  })

  // Random replies built from every shape above, three seeds each: appended a few characters
  // at a time ("list-heavy"), or with the tail cut, replaced or edited in the middle along the
  // way ("rewrite-heavy").
  const LINES = ['- one', '- two  ', '* star', '1. first', '2. second', '9. nine', '10. ten', '  - nested', '   - three-space item', '   continued', '    code', '\t \ttab code', '**bold** start', '-- dash', '---', '***', '___', '=', '===', '> quote', 'lazy line', 'Plain words here.', '## Heading', '| a | b |', '|---|---|', '| 1 | 2 |', '```', 'const x = 1', '`tick`', 'ends with backslash\\']
  for (const mode of ['list-heavy', 'rewrite-heavy'] as const) {
    for (const start of [390, 391, 392]) {
      it(`random replies, ${mode}, seed ${start}`, () => {
        let seed = start
        const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
        const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]
        const line = () => pick(LINES) + pick(['\n', '\n', '\n\n', '  \n'])
        for (let doc = 0; doc < 25; doc++) {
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

  it('a rewrite (text that no longer starts the same) is drawn afresh', () => {
    const root = document.createElement('div')
    const r = createStreamRenderer(root)
    const a = DOCS['list across chunks'] + DOCS.table + DOCS['headings and quotes']
    r.update(a)
    const b = 'Started over.\n\n' + DOCS.table
    r.update(b)
    expect(root.innerHTML).toBe(full(b))
    r.update(DOCS['raw html (full render)'])
    expect(root.innerHTML).toBe(full(DOCS['raw html (full render)']))
    r.update(a)
    expect(root.innerHTML).toBe(full(a))
  })

  it('keeps the DOM of the blocks already drawn, rendering only the block being written', () => {
    const root = document.createElement('div')
    const r = createStreamRenderer(root)
    const head = '# Title\n\n```ts\nconst x = 1\n```\n\nFirst paragraph.\n\n'
    r.update(head + 'Second para')
    const heading = root.querySelector('h1')
    const code = root.querySelector('.md-code')
    r.update(head + 'Second paragraph grows, word by word')
    r.update(head + 'Second paragraph grows, word by word.\n\n- and a list')
    expect(root.querySelector('h1')).toBe(heading)
    expect(root.querySelector('.md-code')).toBe(code)
    expect(root.innerHTML).toBe(full(head + 'Second paragraph grows, word by word.\n\n- and a list'))
  })
})
