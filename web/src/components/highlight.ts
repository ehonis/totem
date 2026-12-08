// highlight.js, off the first paint (#385). Importing it builds all of its ~37
// grammars on the spot, 120–250 ms of main thread at 4× CPU throttling, so it is
// fetched as its own chunk the moment this module runs and evaluated when it lands.
//
// Markdown.tsx calls this as it called hljs. A code block rendered before the
// chunk arrives comes out plain (escaped, the same text) with an empty marker, and
// is highlighted in place once it does; one rendered after is highlighted as before.
// The block's class and label come from its fence (marked-highlight), not from here,
// so they are the same either way.
import type { HLJSApi } from 'highlight.js'

type Highlighter = Pick<HLJSApi, 'getLanguage' | 'highlight'>

let real: Highlighter | null = null
const MARK = 'data-hl-pending'

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** Highlights, in place, every block drawn before highlight.js arrived. */
export function highlightPending(root: ParentNode = document): number {
  if (!real) return 0
  let done = 0
  root.querySelectorAll<HTMLElement>(`code > span[${MARK}]`).forEach((mark) => {
    const code = mark.parentElement!
    const lang = mark.getAttribute(MARK) || ''
    mark.remove()
    // The renderer ends every block with a newline after the highlighted text.
    const text = (code.textContent || '').replace(/\n$/, '')
    const language = real!.getLanguage(lang) ? lang : 'plaintext'
    try {
      code.innerHTML = `${real!.highlight(text, { language }).value}\n`
    } catch {
      // Left plain, as a failed highlight always was.
    }
    done++
  })
  return done
}

/** Settles once highlight.js is in (or failed to arrive, leaving blocks plain). */
export const highlighterReady: Promise<void> = import('highlight.js/lib/common')
  .then((m) => {
    real = m.default
    highlightPending()
  })
  .catch(() => {
    // Offline or a deploy removed the chunk: code stays plain until the next load.
  })

const hljs: Highlighter = {
  // Until it arrives, every fenced language is taken as known: the block is
  // marked with it and highlighted for real later (or as plaintext, if unknown).
  getLanguage: ((name: string) => (real ? real.getLanguage(name) : (name ? ({} as ReturnType<HLJSApi['getLanguage']>) : undefined))) as HLJSApi['getLanguage'],
  highlight: ((code: string, options: { language: string }) => {
    if (real) return real.highlight(code, options)
    return { value: `<span ${MARK}="${escapeHtml(options.language)}"></span>${escapeHtml(code)}` }
  }) as unknown as HLJSApi['highlight'],
}

export default hljs
