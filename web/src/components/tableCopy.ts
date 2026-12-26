// Copying a table out of a reply, in T3 Code's formats: Markdown, CSV, HTML (rich targets
// paste a real table), bullet lines for chat apps that draw no tables, and a picture.
import { copyText } from '../clipboard'

export type TableFormat = 'markdown' | 'csv' | 'html' | 'chat' | 'png'

const rowsOf = (table: HTMLTableElement) => [...table.rows].map((r) => [...r.cells])
const plain = (cell: Element) => cellText(cell).replace(/\s+/g, ' ').trim()

/** A cell's words, with a break kept as a space and an image as its name. */
function cellText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || ''
  if (node.nodeName === 'BR') return ' '
  if (node.nodeName === 'IMG') return (node as HTMLImageElement).alt
  if (node.nodeName.toLowerCase() === 'svg') return ''
  return [...node.childNodes].map(cellText).join('')
}

const wrapped = (text: string, mark: string) => (text.trim() ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, `$1${mark}$2${mark}$3`) : text)

/** A cell as the Markdown it came from: a GFM cell only holds inline text. */
function cellMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.nodeValue || '').replace(/([\\`*_[\]<])/g, '\\$1')
  const el = node as HTMLElement
  const inner = () => [...el.childNodes].map(cellMarkdown).join('')
  switch (el.nodeName.toLowerCase()) {
    case 'svg': return ''
    case 'br': return '<br>'
    case 'strong': case 'b': return wrapped(inner(), '**')
    case 'em': case 'i': return wrapped(inner(), '*')
    case 'del': case 's': return wrapped(inner(), '~~')
    case 'code': {
      const code = el.textContent || ''
      const fence = '`'.repeat(Math.max(0, ...(code.match(/`+/g) || []).map((r) => r.length)) + 1)
      const pad = /^`|`$/.test(code) ? ' ' : ''
      return `${fence}${pad}${code}${pad}${fence}`
    }
    case 'a': return el.getAttribute('href') ? `[${inner()}](${el.getAttribute('href')!.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)})` : inner()
    case 'img': return `![${(el as HTMLImageElement).alt}](${el.getAttribute('src') || ''})`
    default: return inner()
  }
}

export function tableMarkdown(table: HTMLTableElement): string {
  const rows = rowsOf(table)
  if (!rows.length) return ''
  const columns = Math.max(...rows.map((r) => r.length))
  const line = (cells: string[]) => `| ${cells.join(' | ')} |`
  const out = rows.map((r) => line(Array.from({ length: columns }, (_, i) => (r[i] ? cellMarkdown(r[i]).replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim() : ''))))
  const align = Array.from({ length: columns }, (_, i) => {
    const a = rows[0][i]?.getAttribute('align') || rows[0][i]?.style.textAlign
    return a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'
  })
  out.splice(1, 0, line(align))
  return out.join('\n')
}

export const tableCsv = (table: HTMLTableElement) => rowsOf(table)
  .map((r) => r.map((c) => { const t = plain(c); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }).join(','))
  .join('\r\n')

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export function tableHtml(table: HTMLTableElement): string {
  const row = (r: HTMLTableCellElement[]) => `<tr>${r.map((c) => { const tag = c.nodeName.toLowerCase(); return `<${tag}>${escapeHtml(plain(c))}</${tag}>` }).join('')}</tr>`
  return `<table>${rowsOf(table).map(row).join('')}</table>`
}

/** Chat apps draw no tables: each row as its first cell, then "Column: value" lines. Two columns are one line each. */
export function tableForChat(table: HTMLTableElement): string {
  const [head = [], ...body] = rowsOf(table).map((r) => r.map(plain))
  if (head.length <= 2) return body.map((r) => `• ${r.filter(Boolean).join(': ')}`).join('\n')
  return body.map((r) => [`• ${r[0] || ''}`, ...r.slice(1).flatMap((v, i) => (v ? [`   ${head[i + 1] ? `${head[i + 1]}: ` : ''}${v}`] : []))].join('\n')).join('\n')
}

/** Only over https (or localhost) does a browser take a picture for the clipboard. */
export const canCopyImage = () => typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard?.write === 'function'

export async function copyTable(table: HTMLTableElement, format: TableFormat): Promise<boolean> {
  if (format === 'png') {
    // The picture goes in as a promise, so the write itself starts inside the click.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': tablePng(table) })])
    return true
  }
  if (format === 'html') {
    const html = tableHtml(table)
    if (!canCopyImage()) return copyText(html)
    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([html], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })])
    return true
  }
  return copyText(format === 'csv' ? tableCsv(table) : format === 'chat' ? tableForChat(table) : tableMarkdown(table))
}

const MARGIN = 16
const MAX_SIDE = 16_384
const MAX_AREA = 16_777_216

/**
 * The table as it looks in the reply, drawn from the layout the browser already has: each
 * word where it stands, code backgrounds and row lines behind. (T3 Code's tablePng, cut to
 * what a GFM cell can hold.)
 */
export async function tablePng(table: HTMLTableElement): Promise<Blob> {
  const box = table.getBoundingClientRect()
  if (!box.width || !box.height) throw new Error('The table is not on the page.')
  const width = box.width + MARGIN * 2
  const height = box.height + MARGIN * 2
  const scale = Math.min(Math.max(2, window.devicePixelRatio || 1), 3, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No canvas.')
  ctx.scale(scale, scale)
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#000'
  ctx.fillRect(0, 0, width, height)
  const x0 = box.left - MARGIN
  const y0 = box.top - MARGIN
  const range = document.createRange()

  for (const el of table.querySelectorAll<HTMLElement>('tr, th, td, code')) {
    const css = getComputedStyle(el)
    const boxes = el.nodeName === 'CODE' ? el.getClientRects() : [el.getBoundingClientRect()]
    for (const r of boxes) {
      ctx.fillStyle = css.backgroundColor
      ctx.beginPath()
      ctx.roundRect(r.left - x0, r.top - y0, r.width, r.height, parseFloat(css.borderTopLeftRadius) || 0)
      ctx.fill()
      const line = parseFloat(css.borderBottomWidth) || 0
      if (line && css.borderBottomStyle !== 'none') { ctx.fillStyle = css.borderBottomColor; ctx.fillRect(r.left - x0, r.bottom - y0 - line, r.width, line) }
    }
  }
  for (const img of table.querySelectorAll('img')) {
    // Another site's picture would make the whole canvas unreadable: its name stands in for it.
    const r = img.getBoundingClientRect()
    if (img.complete && img.naturalWidth && new URL(img.currentSrc || img.src, location.href).origin === location.origin) ctx.drawImage(img, r.left - x0, r.top - y0, r.width, r.height)
    else if (img.alt) { ctx.fillStyle = getComputedStyle(img).color; ctx.font = '12px sans-serif'; ctx.textBaseline = 'top'; ctx.fillText(img.alt, r.left - x0, r.top - y0, r.width) }
  }
  ctx.textBaseline = 'alphabetic'
  const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const css = getComputedStyle(n.parentElement!)
    ctx.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = ctx.measureText('x')
    const line = css.textDecorationLine
    const put = (text: string, r: DOMRect) => {
      const base = r.top - y0 + (r.height - up - down) / 2 + up
      ctx.fillStyle = css.color
      // The page's tabular figures are wider than the canvas's: keep a right-aligned number's right edge.
      const x = css.textAlign === 'right' ? r.right - ctx.measureText(text).width : r.left
      ctx.fillText(text, x - x0, base)
      if (line.includes('underline')) ctx.fillRect(r.left - x0, base + 2, r.width, 1)
      if (line.includes('line-through')) ctx.fillRect(r.left - x0, base - parseFloat(css.fontSize) * 0.28, r.width, 1)
    }
    for (const m of n.data.matchAll(/\S+/g)) {
      range.setStart(n, m.index!)
      range.setEnd(n, m.index! + m[0].length)
      const rects = range.getClientRects()
      if (rects.length === 1) { put(m[0], rects[0]); continue }
      // A long word broken over lines: one line's run of characters at a time.
      let run = ''
      let at: DOMRect | null = null
      let i = m.index!
      for (const ch of m[0]) {
        range.setStart(n, i)
        range.setEnd(n, (i += ch.length))
        const r = range.getBoundingClientRect()
        if (at && Math.abs(r.top - at.top) > 1) { put(run, at); run = ''; at = null }
        at ||= r
        run += ch
      }
      if (at && run) put(run, at)
    }
  }
  return new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error('No picture.'))), 'image/png'))
}
