import { expect, it } from 'vitest'
import { findMatches, findQuery, sameMatch } from './threadFind'

const page = (html: string) => { const el = document.createElement('div'); el.innerHTML = html; document.body.append(el); return el }
const found = (el: Element, q: string) => findMatches(el, findQuery(q)).map((m) => `${m.row}#${m.occurrence}:${m.range.toString()}`)

it('finds a phrase across bold, links and code, whatever its case and spacing', () => {
  const el = page('<div data-land="msg:a"><p>Ship the <strong>first</strong>\n <a href="#">Step</a> by <code>friday</code></p></div>')
  expect(found(el, ' the FIRST   step ')).toEqual(['msg:a#0:the first\n Step'])
  expect(found(el, 'the first')).toEqual(['msg:a#0:the first'])
  expect(found(el, 'step by Friday')).toEqual(['msg:a#0:Step by friday'])
})

it('does not join two paragraphs, cells or lines', () => {
  const el = page('<div data-land="msg:a"><p>one</p><p>two</p><table><tr><td>red</td><td>blue</td></tr></table><p>up<br>down</p></div>')
  for (const q of ['onetwo', 'redblue', 'updown']) expect(found(el, q)).toEqual([])
})

it('leaves out buttons, code bars and history rows', () => {
  const el = page('<div class="vc-history">copy earlier</div><div data-land="msg:a"><div class="md-code"><div class="md-code-head"><span>copy</span></div><pre><code>copy()</code></pre></div><div class="vc-actions">copy</div></div>')
  expect(found(el, 'copy')).toEqual(['msg:a#0:copy'])
})

it('keeps his place when an older page lands above', () => {
  const el = page('<div data-land="msg:b"><p>plan plan</p></div>')
  const was = findMatches(el, 'plan')[1]
  el.insertAdjacentHTML('afterbegin', '<div data-land="msg:a"><p>plan</p></div>')
  const next = findMatches(el, 'plan')
  expect(next.length).toBe(3)
  expect(sameMatch(next, was)).toBe(2)
})

it('keeps offsets right after letters whose lower case is longer', () => {
  const el = page('<div data-land="msg:a"><p>İİ plan</p></div>')
  expect(found(el, 'plan')).toEqual(['msg:a#0:plan'])
})
