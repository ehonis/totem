import { unzipSync } from 'fflate'
import { SaxesParser } from 'saxes'
import { ARCHIVE_LIMIT, TEXT_LIMIT } from './filePreview.ts'

/** WebKit has Office viewers but no OpenDocument reader. Only read the document body. */
export function openDocumentText(bytes: Uint8Array): string {
  if (bytes.length > ARCHIVE_LIMIT) throw new Error('Document previews are limited to 32 MB.')
  let found = false
  const files = unzipSync(bytes, {
    filter(entry) {
      if (found || entry.name !== 'content.xml') return false
      found = true
      if (entry.originalSize > 4 * TEXT_LIMIT || entry.size > 4 * TEXT_LIMIT) {
        throw new Error('This document has too much text to preview.')
      }
      return true
    },
  })
  if (!files['content.xml']) throw new Error('Couldn’t read this document.')
  const parser = new SaxesParser({ xmlns: true })
  const parts: string[] = []
  let paragraph = false
  parser.on('opentag', tag => {
    if (tag.local === 'p' || tag.local === 'h') paragraph = true
    if (tag.local === 's') parts.push(' ')
    if (tag.local === 'tab') parts.push('\t')
    if (tag.local === 'line-break') parts.push('\n')
    if (tag.local === 'table' || tag.local === 'page') {
      const name = Object.values(tag.attributes).find(attr => attr.local === 'name')
      if (name) parts.push('\n', name.value, '\n')
    }
  })
  parser.on('text', value => { if (paragraph) parts.push(value) })
  parser.on('closetag', tag => {
    if (tag.local === 'p' || tag.local === 'h') {
      parts.push('\n')
      paragraph = false
    }
    if (tag.local === 'table-cell') {
      if (parts[parts.length - 1] === '\n') parts.pop()
      parts.push('\t')
    }
    if (tag.local === 'table-row') parts.push('\n')
  })
  parser.write(new TextDecoder().decode(files['content.xml'])).close()
  const text = parts.join('').trim()
  return text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) + '\n…' : text
}
