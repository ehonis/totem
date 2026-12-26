// What the markdownStream*.test.tsx files share: the documents, and what a full render draws
// for a text. Split over several files because vitest runs files, not tests, in parallel.
import { render } from '@testing-library/react'
import React from 'react'
import Markdown from '../components/Markdown'

export const limits = process.env.TOTEM_MARKDOWN_SAMPLE === '1'
  ? { mixes: 4, listItems: 2, setext: 6, seeds: [390], replies: 5 }
  : { mixes: 40, listItems: undefined, setext: 60, seeds: [390, 391, 392], replies: 25 }

export const DOCS: Record<string, string> = {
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

// One mounted Markdown, given each text in turn: what a full render draws for it. The same
// prefix comes up in hundreds of documents, so each is rendered once.
let reference: ReturnType<typeof render> | null = null
const drawn = new Map<string, string>()
export function full(text: string) {
  const known = drawn.get(text)
  if (known !== undefined) return known
  const el = <Markdown text={text} className="vc-streaming" />
  if (!reference) reference = render(el)
  else reference.rerender(el)
  const html = (reference.container.firstChild as HTMLElement).innerHTML
  // Not code drawn before highlight.js loaded: the same text comes out different afterwards.
  if (!html.includes('data-hl-pending')) drawn.set(text, html)
  return html
}
