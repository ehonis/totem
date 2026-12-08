import React, { useMemo, useRef, useEffect, useLayoutEffect } from 'react'
import { Lexer, Marked } from 'marked'
import { markedHighlight } from 'marked-highlight'
import hljs from './highlight'
import DOMPurify from 'dompurify'
import 'highlight.js/styles/github-dark.css'

// A private Marked instance, so nothing else that imports `marked` inherits the
// highlighter or the options.
const md = new Marked(
  markedHighlight({
    langPrefix: 'hljs language-',
    highlight(code, lang) {
      const language = hljs.getLanguage(lang) ? lang : 'plaintext'
      try {
        return hljs.highlight(code, { language }).value
      } catch {
        return code
      }
    },
  }),
  { breaks: true, gfm: true },
)

// Agent replies are model output that has read web pages and emails; rendering
// them as raw HTML is how a page's <img onerror> ends up running in the
// dashboard. Sanitised, with links forced into a new tab.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  // A screenshot the agent is sharing names a file on the box until the turn
  // ends and the bridge swaps in its upload URL; until then it's a placeholder,
  // not a broken image.
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src') || ''
    if (/^(file:\/\/|\/(?!api\/))/.test(src)) { node.removeAttribute('src'); node.setAttribute('data-pending', '') }
    node.setAttribute('loading', 'lazy')
  }
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer noopener')
    // A link to a file on the box (the agent names what it saved by absolute
    // path) opens in the chat's canvas, not a tab: links.ts routes the click.
  }
})

function render(text: string) {
  return DOMPurify.sanitize(md.parse(text || '') as string, { ADD_ATTR: ['target'] })
}

// Pictures the agent found, laid out the way ChatGPT shows products and places:
// a paragraph holding only images (each optionally linked) is a row of cards
// captioned by their alt text; an image on its own stays full width, so images
// in separate paragraphs stack as a column. Remote pictures go out without a
// referrer (most hotlink blocks key on it), and one that fails to load removes
// itself rather than leaving a broken frame.
function layoutImages(root: HTMLElement) {
  root.querySelectorAll('img').forEach((img) => {
    if (img.dataset.laid) return
    img.dataset.laid = '1'
    img.referrerPolicy = 'no-referrer'
    img.decoding = 'async'
    img.addEventListener('error', () => {
      const card = img.closest('.md-card') || (img.parentElement?.tagName === 'A' ? img.parentElement : img)
      const gallery = card.closest('.md-gallery')
      card.remove()
      if (gallery && !gallery.querySelector('img')) gallery.remove()
    }, { once: true })
  })
  root.querySelectorAll('p').forEach((p) => {
    if (p.classList.contains('md-gallery')) return
    const items = [...p.childNodes].filter((n) => !(n.nodeType === 3 && !n.textContent?.trim()) && (n as Element).tagName !== 'BR')
    const isImage = (n: Node) => (n as Element).tagName === 'IMG'
      || ((n as Element).tagName === 'A' && (n as Element).children.length === 1 && (n as Element).firstElementChild?.tagName === 'IMG' && !(n as Element).textContent?.trim())
    if (items.length < 2 || !items.every(isImage)) return
    p.classList.add('md-gallery')
    p.replaceChildren(...items.map((n) => {
      const img = ((n as Element).tagName === 'IMG' ? n : (n as Element).firstElementChild) as HTMLImageElement
      const href = (n as Element).tagName === 'A' ? (n as HTMLAnchorElement).href : img.getAttribute('src') || ''
      const card = document.createElement('a')
      card.className = 'md-card'
      if (href && !img.hasAttribute('data-pending')) { card.href = href; card.target = '_blank'; card.rel = 'noreferrer noopener' }
      const frame = document.createElement('span')
      frame.className = 'md-card-img'
      frame.append(img)
      card.append(frame)
      if (img.alt) {
        const cap = document.createElement('span')
        cap.className = 'md-card-cap'
        cap.textContent = img.alt
        card.append(cap)
      }
      return card
    }))
  })
}

/** Code blocks get a language label and a Copy button; image-only paragraphs become galleries. */
function decorate(root: HTMLElement) {
  layoutImages(root)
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
    const btn = document.createElement('button')
    btn.className = 'copy-btn'
    btn.type = 'button'
    btn.textContent = 'Copy'
    btn.onclick = () => {
      navigator.clipboard?.writeText(code?.innerText || pre.innerText)
      btn.textContent = 'Copied'
      setTimeout(() => (btn.textContent = 'Copy'), 1200)
    }
    head.append(label, btn)
    pre.replaceWith(wrap)
    wrap.append(head, pre)
  })
}

interface MarkdownProps {
  text?: string
  className?: string
}

/** Markdown with a language label and copy button on each code block. */
export default React.memo(function Markdown({ text, className = '' }: MarkdownProps) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => render(text || ''), [text])

  useEffect(() => {
    if (ref.current) decorate(ref.current)
  }, [html])

  return <div ref={ref} className={`md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />
})

// --- streaming ---------------------------------------------------------------
// A reply that is still arriving grows by a few words a frame (chat/smooth.ts).
// Rendering all of it again each time (marked, highlight.js, DOMPurify and a new
// DOM for the whole reply) cost more the longer it got. Instead each update runs
// marked's own block lexer over the whole text, as a full render does, so the
// top-level tokens are always the full render's; a token drawn before keeps its DOM
// (or its rendered HTML), and only tokens not seen before are inline-lexed,
// highlighted, rendered and sanitised. Nothing about marked's grammar is assumed
// beyond this: a top-level token's HTML depends only on the token, which holds
// unless the reply defines link references (`[x]: url`, read back into earlier
// blocks) or carries raw HTML (whose tags can span blocks); either sends the reply
// to a full render. What is drawn is exactly what `Markdown` draws for the same
// text (chat/markdownStream.test.tsx checks every prefix, edits included), so
// nothing moves when the reply ends and the finished `Markdown` takes over.

type Block = { key: string; nodes: Node[] }
type Rendered = { html: string; hasHtml: boolean }

const htmlCache = new Map<string, Rendered>()
// Kept to a few hundred blocks and a few MB of keys and HTML (a reply's code blocks can be long).
const CACHE_MAX = 400
const CACHE_MAX_CHARS = 4_000_000
let cacheChars = 0

/** Raw HTML anywhere in these tokens (block or inline): its tags can reach across blocks. */
function hasHtml(tokens: any[]): boolean {
  for (const t of tokens) {
    if (t.type === 'html') return true
    if (t.tokens && hasHtml(t.tokens)) return true
    if (t.items && hasHtml(t.items)) return true
    if (t.header && t.header.some((c: any) => hasHtml(c.tokens || []))) return true
    if (t.rows && t.rows.some((r: any[]) => r.some((c: any) => hasHtml(c.tokens || [])))) return true
  }
  return false
}

/** The block phase of md.lexer, over the whole text: its inline phase is left for the tokens that need it. */
function lexBlocks(text: string): any {
  // A copy of the options, as md.parse builds its own: the lexer writes into what it is given.
  const lexer = new Lexer({ ...md.defaults }) as any
  lexer.blockTokens(text.replace(/\r\n|\r/g, '\n'), lexer.tokens)
  return lexer
}

/** One top-level token, inline-lexed (its own entries of the lexer's queue), highlighted, rendered and sanitised. */
function renderToken(lexer: any, token: any): Rendered {
  const mine = new Set<unknown[]>()
  const collect = (t: any) => {
    if (!t || typeof t !== 'object') return
    if (Array.isArray(t.tokens)) { mine.add(t.tokens); t.tokens.forEach(collect) }
    if (Array.isArray(t.items)) t.items.forEach(collect)
    if (Array.isArray(t.header)) t.header.forEach(collect)
    if (Array.isArray(t.rows)) t.rows.forEach((row: any[]) => row.forEach(collect))
  }
  collect(token)
  for (const entry of lexer.inlineQueue) if (mine.has(entry.tokens)) lexer.inlineTokens(entry.src, entry.tokens)
  if (hasHtml([token])) return { html: '', hasHtml: true }
  const one = [token] as any
  one.links = {}
  if (md.defaults.walkTokens) md.walkTokens(one, md.defaults.walkTokens)
  return { html: DOMPurify.sanitize(md.parser(one) as string, { ADD_ATTR: ['target'] }) as string, hasHtml: false }
}

function rendered(lexer: any, token: any, key: string, growing: boolean): Rendered {
  const hit = htmlCache.get(key)
  if (hit) return hit
  const out = renderToken(lexer, token)
  // Not kept: the block still being written (its next update has a new raw, so it is never
  // read back, and a long one would cycle the cache), or code drawn plain while highlight.js
  // is still loading (./highlight.ts; highlighted in place when it lands, a later copy would stay plain).
  if (growing || out.html.includes('data-hl-pending')) return out
  if (htmlCache.size >= CACHE_MAX || cacheChars > CACHE_MAX_CHARS) { htmlCache.clear(); cacheChars = 0 }
  htmlCache.set(key, out)
  cacheChars += key.length + out.html.length
  return out
}

/** Draws growing Markdown into `root`, block by block. */
export function createStreamRenderer(root: HTMLElement) {
  // What is drawn, in order, one entry per top-level token.
  let shown: Block[] = []
  // Drawn by a full render (link references or raw HTML): root holds no blocks.
  let whole = false

  const nodesFor = (html: string): Node[] => {
    const box = document.createElement('div')
    box.innerHTML = html
    decorate(box)
    return [...box.childNodes]
  }

  // A kept block's nodes stay attached unless they must move: detaching a node collapses any
  // selection in it, so a correction above a paragraph being selected leaves the selection be.
  const draw = (next: Block[]) => {
    let i = 0
    while (i < shown.length && i < next.length && shown[i] === next[i]) i++
    const want = next.slice(i).flatMap((b) => b.nodes)
    const kept = new Set(want)
    for (let k = i; k < shown.length; k++) for (const n of shown[k].nodes) if (!kept.has(n) && n.parentNode === root) root.removeChild(n)
    // The first node after the unchanged blocks (a space token draws none, so look further back).
    let last: Node | undefined
    for (let k = i - 1; k >= 0 && !last; k--) last = shown[k].nodes[shown[k].nodes.length - 1]
    let at = last ? last.nextSibling : root.firstChild
    for (const n of want) {
      if (n === at) at = at.nextSibling
      else root.insertBefore(n, at)
    }
    shown = next
  }

  const drawWhole = (raw: string) => {
    shown = []
    whole = true
    root.innerHTML = render(raw)
    decorate(root)
  }

  const update = (raw: string) => {
    const lexer = lexBlocks(raw)
    const tokens: any[] = lexer.tokens
    if (Object.keys(lexer.tokens.links || {}).length || tokens.some((t) => t.type === 'html' || t.type === 'text')) return drawWhole(raw)
    // A token still drawn keeps its DOM, wherever it now sits (usually all but the one being written).
    const spare = new Map<string, Block[]>()
    for (const b of shown) {
      const list = spare.get(b.key)
      if (list) list.push(b)
      else spare.set(b.key, [b])
    }
    const next: Block[] = []
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      const key = `${t.type}\u0000${t.raw}`
      const kept = spare.get(key)?.shift()
      if (kept) { next.push(kept); continue }
      const r = rendered(lexer, t, key, i === tokens.length - 1)
      if (r.hasHtml) return drawWhole(raw)
      next.push({ key, nodes: nodesFor(r.html) })
    }
    if (whole) { root.textContent = ''; whole = false }
    draw(next)
  }

  return { update: (text: string) => update(text || '') }
}

/**
 * A reply's last text block while it streams: drawn as `Markdown` draws it, but block by
 * block (createStreamRenderer), so each new word costs the block it lands in, not the reply.
 */
export function StreamingMarkdown({ text, className = '' }: MarkdownProps) {
  const ref = useRef<HTMLDivElement>(null)
  const renderer = useRef<ReturnType<typeof createStreamRenderer> | null>(null)
  useLayoutEffect(() => {
    if (!ref.current) return
    renderer.current ||= createStreamRenderer(ref.current)
    renderer.current.update(text || '')
  }, [text])
  return <div ref={ref} className={`md ${className}`} />
}
