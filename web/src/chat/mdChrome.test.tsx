import React from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import Markdown from '../components/Markdown'
import { tableCsv, tableForChat, tableHtml, tableMarkdown } from '../components/tableCopy'

const copied: string[] = []
vi.mock('../clipboard', () => ({ copyText: async (t: string) => { copied.push(t); return true } }))
afterEach(() => { cleanup(); copied.length = 0; document.body.innerHTML = '' })

const TABLE = '| Name | Note | Price |\n|:--|---|--:|\n| **A** | `x\\|y` and [z](https://e.com/a_(b)) | 1,200 |\n| B |  | "3" |'

it('copies a table in each text format', () => {
  const { container } = render(<Markdown text={TABLE} />)
  const t = container.querySelector('table')!
  expect(tableMarkdown(t)).toBe('| Name | Note | Price |\n| :--- | --- | ---: |\n| **A** | `x\\|y` and [z](https://e.com/a_%28b%29) | 1,200 |\n| B |  | "3" |')
  expect(tableCsv(t)).toBe('Name,Note,Price\r\nA,x|y and z,"1,200"\r\nB,,"""3"""')
  expect(tableHtml(t)).toContain('<tr><td>B</td><td></td><td>&quot;3&quot;</td></tr>')
  expect(tableForChat(t)).toBe('• A\n   Note: x|y and z\n   Price: 1,200\n• B\n   Price: "3"')
})

it('opens the table menu, moves with the arrows, and Escape gives focus back without reaching the page', () => {
  const { container } = render(<Markdown text={TABLE} />)
  const btn = container.querySelector<HTMLButtonElement>('.md-table-copy')!
  const page = vi.fn()
  document.addEventListener('keydown', page)
  fireEvent.click(btn)
  const rows = [...document.querySelectorAll('.md-menu [role=menuitem]')]
  expect(rows.map((r) => r.textContent)).toEqual(['Copy as Markdown', 'Copy as CSV', 'Copy as HTML', 'Copy for chat apps'])
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(rows[1])
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  document.removeEventListener('keydown', page)
  expect(page).not.toHaveBeenCalled()
  expect(document.querySelector('.md-menu')).toBeNull()
  expect(document.activeElement).toBe(btn)
})

it('copies code without its last line break, and wraps on demand', async () => {
  const { container } = render(<Markdown text={'```sh\nls -l\npwd\n```'} />)
  fireEvent.click(container.querySelector('.copy-btn')!)
  await waitFor(() => expect(container.querySelector('.copy-btn')!.getAttribute('aria-label')).toBe('Copied'))
  expect(copied).toEqual(['ls -l\npwd'])
  const wrap = container.querySelector('.md-wrap-btn')!
  fireEvent.click(wrap)
  expect(wrap.getAttribute('aria-pressed')).toBe('true')
  expect(container.querySelector('.md-code')!.classList.contains('wrapped')).toBe(true)
})

it('draws a link to a file on the box as a chip, and leaves other links alone', () => {
  const { container } = render(<Markdown text={'[/home/me/out/report.pdf](/home/me/out/report.pdf) [the draft](/home/me/out/a.md) [site](https://e.com/x.pdf)'} />)
  const [path, words, site] = [...container.querySelectorAll('a')]
  expect([path.textContent, path.title, path.className, !!path.querySelector('svg')]).toEqual(['report.pdf', '/home/me/out/report.pdf', 'md-file', true])
  expect([words.textContent, words.title]).toEqual(['the draft', '/home/me/out/a.md'])
  expect([site.className, !!site.querySelector('svg')]).toEqual(['', false])
})

// ChatView holds the message he is reading as older ones land by measuring rows in a layout
// effect; bars added after that moved it by a screen where there is no scroll anchoring (WebKit).
it('has its bars before a parent measures it', () => {
  let bars = 0
  function Parent() {
    const ref = React.useRef<HTMLDivElement>(null)
    React.useLayoutEffect(() => { bars = ref.current!.querySelectorAll('.md-code-head, .md-table-bar').length }, [])
    return <div ref={ref}><Markdown text={'```js\nx\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'} /></div>
  }
  render(<Parent />)
  expect(bars).toBe(2)
})
