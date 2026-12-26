// What Markdown.tsx adds to a rendered reply, as T3 Code draws it: a bar on each code
// block (language, Wrap, Copy) that stays in view while a long block is read, a Copy menu
// under each table, and a chip for a link to a file on the box. Plain DOM, because it
// decorates marked's HTML and the streaming renderer keeps those nodes.
import { __iconNode as copyIcon } from '@tabler/icons-react/dist/esm/icons/IconCopy.mjs'
import { __iconNode as checkIcon } from '@tabler/icons-react/dist/esm/icons/IconCheck.mjs'
import { __iconNode as wrapIcon } from '@tabler/icons-react/dist/esm/icons/IconTextWrap.mjs'
import { __iconNode as fileIcon } from '@tabler/icons-react/dist/esm/icons/IconFile.mjs'
import { __iconNode as codeIcon } from '@tabler/icons-react/dist/esm/icons/IconFileCode.mjs'
import { __iconNode as textIcon } from '@tabler/icons-react/dist/esm/icons/IconFileText.mjs'
import { __iconNode as photoIcon } from '@tabler/icons-react/dist/esm/icons/IconPhoto.mjs'
import { __iconNode as tableIcon } from '@tabler/icons-react/dist/esm/icons/IconTable.mjs'
import { artifactKind } from '../chat/filePreview'
import { copyText } from '../clipboard'
import { classifyLink } from '../links'
import { pushError } from '../toast'
import { canCopyImage, copyTable, type TableFormat } from './tableCopy'

type Shapes = [string, Record<string, string>][]
const SVG = 'http://www.w3.org/2000/svg'

function icon(shapes: Shapes, size: number) {
  const svg = document.createElementNS(SVG, 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, String(v))
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG, tag)
    for (const [k, v] of Object.entries(attrs)) if (k !== 'key') el.setAttribute(k, v)
    svg.append(el)
  }
  return svg
}

function iconButton(shapes: Shapes, label: string, className: string) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = `md-tool ${className}`
  btn.title = label
  btn.setAttribute('aria-label', label)
  btn.append(icon(shapes, 14))
  return btn
}

const relabel = (btn: HTMLButtonElement, shapes: Shapes, label: string) => {
  btn.replaceChildren(icon(shapes, 14))
  btn.title = label
  btn.setAttribute('aria-label', label)
}

function sayCopied(btn: HTMLButtonElement, label: string) {
  relabel(btn, checkIcon, 'Copied')
  setTimeout(() => relabel(btn, copyIcon, label), 1200)
}

export function decorateCode(root: HTMLElement) {
  root.querySelectorAll('pre').forEach((pre) => {
    if (pre.parentElement?.classList.contains('md-code')) return
    const code = pre.querySelector('code')
    const lang = (code?.className.match(/language-([\w+-]+)/)?.[1] || '').replace('plaintext', '')
    const wrap = document.createElement('div')
    wrap.className = 'md-code'
    const head = document.createElement('div')
    head.className = 'md-code-head'
    const label = document.createElement('span')
    label.textContent = lang || 'text'
    const tools = document.createElement('div')
    tools.className = 'md-tools'
    const lines = iconButton(wrapIcon, 'Wrap long lines', 'md-wrap-btn')
    lines.setAttribute('aria-pressed', 'false')
    lines.onclick = () => lines.setAttribute('aria-pressed', String(wrap.classList.toggle('wrapped')))
    const copy = iconButton(copyIcon, 'Copy code', 'copy-btn')
    copy.onclick = async () => {
      if (await copyText((code || pre).textContent?.replace(/\n$/, '') || '')) sayCopied(copy, 'Copy code')
      else pushError('Couldn’t copy the code.')
    }
    tools.append(lines, copy)
    head.append(label, tools)
    pre.replaceWith(wrap)
    wrap.append(head, pre)
  })
}

const FORMATS: [TableFormat, string][] = [['markdown', 'Copy as Markdown'], ['csv', 'Copy as CSV'], ['html', 'Copy as HTML'], ['chat', 'Copy for chat apps'], ['png', 'Copy as image']]

let closeMenu: (() => void) | null = null

function openTableMenu(btn: HTMLButtonElement, table: HTMLTableElement) {
  closeMenu?.()
  const menu = document.createElement('div')
  menu.className = 'md-menu'
  menu.setAttribute('role', 'menu')
  const rows = FORMATS.filter(([f]) => f !== 'png' || canCopyImage()).map(([format, label]) => {
    const row = document.createElement('button')
    row.type = 'button'
    row.setAttribute('role', 'menuitem')
    row.textContent = label
    // Started inside the click: Safari refuses a clipboard write any later.
    row.onclick = () => {
      const done = copyTable(table, format)
      close(true)
      done.then((ok) => (ok ? sayCopied(btn, 'Copy table') : pushError('Couldn’t copy the table.')), () => pushError('Couldn’t copy the table.'))
    }
    return row
  })
  menu.append(...rows)
  document.body.append(menu)
  const place = () => {
    const at = btn.getBoundingClientRect()
    const { width, height } = menu.getBoundingClientRect()
    menu.style.left = `${Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8))}px`
    menu.style.top = `${at.bottom + 6 + height > window.innerHeight - 8 ? Math.max(8, at.top - height - 6) : at.bottom + 6}px`
  }
  place()

  const outside = (e: Event) => { if (!menu.contains(e.target as Node) && !btn.contains(e.target as Node)) close(false) }
  // A live reply scrolls the chat on its own, so the menu goes along with its button until that is gone or off the screen.
  const log = btn.closest('.vc-scroll')
  const scrolled = (e: Event) => {
    if (menu.contains(e.target as Node)) return
    const { top, bottom } = btn.getBoundingClientRect()
    // In a chat, off the screen is out of the log, not out of the window.
    const view = log?.getBoundingClientRect()
    if (!btn.isConnected || bottom < (view?.top ?? 0) || top > (view?.bottom ?? window.innerHeight)) close(false)
    else place()
  }
  // Another chat opened by a hotkey takes the focus to its message box.
  menu.addEventListener('focusout', (e) => {
    const to = e.relatedTarget as Node | null
    if (to && !menu.contains(to) && !btn.contains(to)) close(false)
  })
  // On the menu's own element: a side panel beside the chat closes on an Escape nobody took (chat/escape.ts).
  menu.addEventListener('keydown', (e) => {
    const i = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') rows[(i + 1) % rows.length].focus()
    else if (e.key === 'ArrowUp') rows[(i - 1 + rows.length) % rows.length].focus()
    else if (e.key === 'Home') rows[0].focus()
    else if (e.key === 'End') rows[rows.length - 1].focus()
    else if (e.key === 'Escape' || e.key === 'Tab') close(true)
    else return
    e.preventDefault()
    e.stopPropagation()
  })
  function close(focus: boolean) {
    menu.remove()
    document.removeEventListener('pointerdown', outside, true)
    document.removeEventListener('scroll', scrolled, true)
    window.removeEventListener('resize', scrolled)
    btn.setAttribute('aria-expanded', 'false')
    if (closeMenu === shut) closeMenu = null
    if (focus) btn.focus({ preventScroll: true })
  }
  const shut = () => close(false)
  closeMenu = shut
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('scroll', scrolled, true)
  window.addEventListener('resize', scrolled)
  btn.setAttribute('aria-expanded', 'true')
  rows[0].focus({ preventScroll: true })
}

export function decorateTables(root: HTMLElement) {
  root.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('md-table-scroll')) return
    const wrap = document.createElement('div')
    wrap.className = 'md-table'
    const scroll = document.createElement('div')
    scroll.className = 'md-table-scroll'
    const bar = document.createElement('div')
    bar.className = 'md-table-bar'
    const btn = iconButton(copyIcon, 'Copy table', 'md-table-copy')
    btn.setAttribute('aria-haspopup', 'menu')
    btn.setAttribute('aria-expanded', 'false')
    btn.onclick = () => (btn.getAttribute('aria-expanded') === 'true' ? closeMenu?.() : openTableMenu(btn, table as HTMLTableElement))
    bar.append(btn)
    table.replaceWith(wrap)
    scroll.append(table)
    wrap.append(scroll, bar)
  })
}

const KIND_ICON: Record<string, Shapes> = { image: photoIcon, sheet: tableIcon, table: tableIcon, text: codeIcon, html: codeIcon, markdown: textIcon, doc: textIcon, pdf: textIcon }

/** A link to a file on the box reads as the file: its icon and name, the whole path on hover. */
export function decorateFileLinks(root: HTMLElement) {
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    if (a.classList.contains('md-file') || a.classList.contains('md-card') || a.querySelector('img')) return
    const route = classifyLink(a.getAttribute('href') || '', location.origin)
    if (route?.kind !== 'file') return
    const name = route.path.split('/').filter(Boolean).pop() || route.path
    const said = (a.textContent || '').trim()
    // Named by its path, it shows the file's name; words of the agent's own stay as they are.
    if (said.includes('/') && (said === route.path || route.path.endsWith(said.replace(/^(~|\.{1,2})?\//, '/')))) a.textContent = name
    a.classList.add('md-file')
    a.title = route.path
    a.prepend(icon(KIND_ICON[artifactKind('', name)] || fileIcon, 14))
  })
}
