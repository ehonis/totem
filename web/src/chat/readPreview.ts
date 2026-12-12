import { authHeaders } from '../api'
import { refusalMessage, type Artifact } from './store'
import { archiveEntries, ARCHIVE_LIMIT, readPreviewBytes, SIZE_ERROR, artifactKind, textOrHexDump, TEXT_LIMIT } from './filePreview'

export type Preview =
  | { kind: 'doc' | 'sheet' | 'slides'; bytes: ArrayBuffer }
  | { kind: 'pdf'; url: string }
  | { kind: 'archive'; directory: ReturnType<typeof archiveEntries> }
  | { kind: 'text'; text: string; binary: boolean; truncated: boolean }

async function readBytes(url: string, limit: number, signal: AbortSignal) {
  const sameOrigin = new URL(url, window.location.href).origin === window.location.origin
  const headers = sameOrigin ? authHeaders({ Range: 'bytes=0-' + limit }) : {}
  const response = await fetch(url, { headers, credentials: 'same-origin', signal })
  return readPreviewBytes(response, limit, refusalMessage)
}

export async function readPreview(a: Artifact, signal: AbortSignal): Promise<Preview> {
  const kind = artifactKind(a.mime, a.name)
  const office = kind === 'doc' || kind === 'sheet' || kind === 'slides'
  const whole = office || kind === 'archive' || kind === 'pdf'
  if (whole && a.size > ARCHIVE_LIMIT) throw new Error(SIZE_ERROR)
  const bytes = await readBytes(a.url, whole ? ARCHIVE_LIMIT : TEXT_LIMIT, signal)
  if (kind === 'pdf') {
    const pdf = new Blob([bytes], { type: 'application/pdf' })
    return { kind, url: URL.createObjectURL(pdf) }
  }
  if (office) return { kind, bytes: bytes.buffer }
  if (kind === 'archive') return { kind, directory: archiveEntries(bytes) }
  return { kind: 'text', ...textOrHexDump(bytes, kind === 'binary') }
}
