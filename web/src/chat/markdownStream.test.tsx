// The streaming reply is drawn block by block (components/Markdown.tsx createStreamRenderer).
// Whatever text it has reached, it must draw exactly what a full render of that text draws,
// so nothing jumps while it streams or when the finished Markdown takes over.
import { describe, expect, it } from 'vitest'
import { createStreamRenderer } from '../components/Markdown'
import { DOCS, full, limits } from './markdownStream.shared'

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
    for (let doc = 0; doc < limits.mixes; doc++) {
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
    for (let i = 0; i < limits.setext; i++) {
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
