/**
 * A reply's Markdown, adjusted for the native renderer (ui/Markdown.tsx, md4c) where it reads
 * something differently from marked, which the web draws with. Free of React Native
 * imports: its tests run under the bridge's `npm test`.
 */
import { FS_PATH, fileNameOf } from '../links.ts'

const FENCE = /^(?:[ \t>]|[-*+] |\d+[.)] )*(`{3,}|~{3,})/
const FENCE_END = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/
// A heading or a list item: either ends a table.
const TABLE_END = /^[ \t>]*(#{1,6}|[-*+]|\d{1,9}[.)])([ \t]|$)/
const BR = /<br\s{0,8}\/?>/gi
// A line separator: a new line inside the paragraph or cell it is in.
const LINE = '&#8232;'
const LINK = /\[([^\][\n]+)\]\((<?)([^()<>\s]+)(>?)\)/g

function words(line: string): string {
  return line
    // The library drops inline HTML; `<br>` is how a model breaks a line in a table cell.
    .replace(BR, LINE)
    // A file named by its path reads as the file's name (the web's decorateFileLinks).
    .replace(LINK, (whole, said: string, open: string, href: string, close: string) => {
      const path = href.replace(/^file:\/\/(localhost)?/i, '')
      if (!FS_PATH.test(path) || !said.includes('/') || !path.endsWith(said.replace(/^(~|\.{1,2})?\//, '/'))) return whole
      return `[${fileNameOf(path)}](${open}${href}${close})`
    })
}

/**
 * `words` on everything but inline code. Every step here runs on each streamed update, so all of
 * it takes linear time whatever the text (nativeMarkdown.test.ts times it).
 */
function outsideCode(line: string): string {
  const runs = [...line.matchAll(/`+/g)]
  // For each run of backticks, the next one as long: where the code it opens would end.
  const closer: number[] = []
  const later = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    closer[i] = later.get(runs[i][0].length) ?? -1
    later.set(runs[i][0].length, i)
  }
  let out = '', from = 0
  for (let i = 0; i < runs.length; i++) {
    if (closer[i] < 0) continue
    const stop = runs[closer[i]].index + runs[i][0].length
    out += words(line.slice(from, runs[i].index)) + line.slice(runs[i].index, stop)
    from = stop
    i = closer[i]
  }
  return out + words(line.slice(from))
}

/** The `|---|:--:|` row under a table's header. */
function isDelimiter(line: string | undefined): boolean {
  if (!line?.includes('|') || !line.includes('-')) return false
  const row = line.replace(/^[ \t>]+/, '').trim().replace(/^\|/, '').replace(/\|$/, '')
  return row.split('|').every((cell) => /^:?-+:?$/.test(cell.trim()))
}

// A quote can open on a list item's own line.
const quoted = (line: string) => /^(?:[ \t]|[-*+] |\d+[.)] )*>/.test(line)

export function nativeMarkdown(text: string): string {
  const lines = String(text || '').replace(/\r\n?/g, '\n').trimEnd().split('\n')
  const out: string[] = []
  let fence = '', fenceQuoted = false, table = false, tableQuoted = false
  lines.forEach((line, i) => {
    // A fence opened inside a quote ends with the quote.
    if (fence && fenceQuoted && !quoted(line)) fence = ''
    const mark = FENCE.exec(line)?.[1]
    const info = mark ? line.slice(line.indexOf(mark) + mark.length) : ''
    if (fence) {
      // In a fence that is not quoted, a quoted one is only more code.
      const end = quoted(line) === fenceQuoted ? FENCE_END.exec(line)?.[1] : ''
      if (end && end[0] === fence[0] && end.length >= fence.length) fence = ''
      out.push(line)
      return
    }
    // Backticks after the opening ones make it inline code on one line, not a fence.
    if (mark && !(mark[0] === '`' && info.includes('`'))) { fence = mark; fenceQuoted = quoted(line); table = false; out.push(line); return }
    if (/^[ \t>]*$/.test(line) || TABLE_END.test(line) || (tableQuoted && !quoted(line))) table = false
    // GFM starts a table right under a line of text; md4c only at the start of a paragraph.
    if (!table && line.includes('|') && isDelimiter(lines[i + 1])) {
      const above = lines[i - 1]
      if (above && !/^[ \t>]*$/.test(above)) out.push(/^[ \t]*(>[ \t]*)*/.exec(line)![0].trimEnd())
      table = true
      tableQuoted = quoted(line)
    }
    out.push(outsideCode(line))
  })
  return out.join('\n')
}
