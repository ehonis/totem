import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Markdown from '../components/Markdown'
import hljs from '../components/highlight'
import OfficePreview from './OfficePreview'
import { artifactKind, parseDelimited } from './filePreview'
import { readPreview, type Preview } from './readPreview'
import { VISUAL_SANDBOX } from './visuals'
import { useChat, openArtifact, showFiles, type Artifact } from './store'
import { usePanelEscape } from './escape'
import { TI, useDismiss, formatBytes } from './ui'
export { downloadUrl } from '../downloads'
import { downloadUrl } from '../downloads'
import { IconChevronDown, IconX, IconArrowDown, IconFileText, IconFileTypePdf, IconWorld, IconClipboardText, IconCopy, IconCheck, IconLayoutSidebar, IconFileSpreadsheet, IconFileWord, IconPresentation, IconFileZip, IconFile, IconFolder, IconPhoto, IconHeadphones, IconPlayerPlay } from './icons'

const LABEL: Record<string, string> = { markdown: 'Document', html: 'Web page', table: 'Table', pdf: 'PDF', image: 'Image', sheet: 'Spreadsheet', doc: 'Word document', slides: 'Presentation', archive: 'Archive', audio: 'Audio', video: 'Video' }
const ICON: Record<string, any> = { html: IconWorld, pdf: IconFileTypePdf, table: IconClipboardText, sheet: IconFileSpreadsheet, doc: IconFileWord, slides: IconPresentation, archive: IconFileZip, image: IconPhoto, binary: IconFile, audio: IconHeadphones, video: IconPlayerPlay }

export function artifactLabel(mime: string, name = '') {
  return LABEL[artifactKind(mime, name)] || 'File'
}

export function artifactIcon(mime: string, name = '') {
  return ICON[artifactKind(mime, name)] || IconFileText
}

/**
 * A page the bridge serves under its own sandbox (a chart), framed by URL. As in
 * VisualFrame, a page that loads a second time navigated itself, which CSP cannot
 * stop, so it is closed rather than left showing wherever it went.
 */
function ServedPage({ url, title }: { url: string; title: string }) {
  const loads = useRef(0)
  const [left, setLeft] = useState(false)
  if (left) return <div className="vc-art-download"><strong>{title}</strong><span>This page reloaded or tried to open another page, so it was closed.</span></div>
  return <iframe className="vc-art-frame" src={url} sandbox={VISUAL_SANDBOX} referrerPolicy="no-referrer" title={title} onLoad={() => { if (++loads.current > 1) setLeft(true) }} />
}

function Source({ text, name, binary }: { text: string; name: string; binary: boolean }) {
  const ext = name.split('.').pop().toLowerCase()
  const language = ({ tsx: 'typescript', jsx: 'javascript', mdx: 'markdown', svg: 'xml' } as Record<string, string>)[ext] || ext
  const html = useMemo(() => {
    if (binary || text.length > 100_000 || !hljs.getLanguage(language)) return null
    try { return hljs.highlight(text, { language }).value } catch { return null }
  }, [text, language, binary])
  const numbers = useMemo(() => {
    const count = text.split('\n').length
    if (binary || count > 20000) return null
    return Array.from({ length: count }, (_, i) => i + 1).join('\n')
  }, [text, binary])
  return (
    <pre className="vc-source">
      {numbers && <span aria-hidden="true">{numbers}</span>}
      {html ? <code dangerouslySetInnerHTML={{ __html: html }} /> : <code>{text}</code>}
    </pre>
  )
}

function Table({ text, separator, partial }: { text: string; separator: string; partial: boolean }) {
  const { rows, truncated } = useMemo(() => parseDelimited(text, separator, partial), [text, separator, partial])
  const [header, ...body] = rows
  return (
    <div className="vc-art-table">
      {truncated && <p>Partial table. Open Source for the original text.</p>}
      <table>
        {header && <thead><tr>{header.map((cell, i) => <th key={i}>{cell}</th>)}</tr></thead>}
        <tbody>{body.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

function Body({ a, preview, error, onError, received }: {
  a: Artifact
  preview: Preview | null
  error: string | null
  onError: (message: string) => void
  received: boolean
}) {
  const [source, setSource] = useState(false)
  const kind = artifactKind(a.mime, a.name)
  const problem = a.error || error
  if (problem) return <div className="vc-art-download"><TI icon={artifactIcon(a.mime, a.name)} size={44} stroke={1.25} /><strong>{a.name}</strong><span>{problem}</span></div>
  if (!a.url) return <div className="vc-art-loading">Loading…</div>
  if (a.frame) return <ServedPage url={a.url} title={a.name} />
  if (preview?.kind === 'pdf') return <iframe className="vc-art-frame" src={preview.url} title={a.name} />
  if (kind === 'pdf' && !received) return <iframe className="vc-art-frame" src={a.url} title={a.name} />
  if (kind === 'image') return <div className="vc-art-image"><img src={a.url} alt={a.name} onError={() => onError('Couldn’t display this image.')} /></div>
  if (kind === 'audio' || kind === 'video') {
    const Player = kind
    return (
      <div className="vc-art-media">
        <Player src={a.url} aria-label={a.name} controls playsInline preload="metadata" onError={() => onError('Couldn’t play this file. Check the connection and the media format.')} />
      </div>
    )
  }
  if (!preview) return <div className="vc-art-loading">Loading…</div>
  if (preview.kind === 'archive') {
    const { entries, truncated } = preview.directory
    return (
      <div className="vc-art-table vc-archive">
        {truncated && <p>Showing the first 1,000 entries.</p>}
        {!entries.length ? <p>This archive is empty.</p> : (
          <table>
            <thead><tr><th>Path</th><th>Size</th></tr></thead>
            <tbody>{entries.map(({ name, size }, i) => (
              <tr key={i}><td>{name}</td><td>{name.endsWith('/') ? '—' : formatBytes(size)}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    )
  }
  if (preview.kind !== 'text') return <OfficePreview kind={preview.kind} bytes={preview.bytes} />
  const { text, binary, truncated } = preview
  // Messages can come from anyone. Keep linked images and active pages inert there.
  const rendered = kind === 'table' || (!truncated && !received && (kind === 'markdown' || kind === 'html'))
  return (
    <div className="vc-art-reader">
      {rendered && (
        <div className="vc-art-modes" role="group" aria-label="File view">
          <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>Preview</button>
          <button type="button" aria-pressed={source} onClick={() => setSource(true)}>Source</button>
        </div>
      )}
      {truncated && <div className="vc-art-note">{binary ? 'Hex preview of the first 4 KB' : 'Showing the first 1 MB'}</div>}
      <div className="vc-art-body" key={String(source)}>
        {!text ? <div className="vc-art-loading">This file is empty.</div>
          : source || !rendered ? <Source text={text} name={a.name} binary={binary} />
          : kind === 'markdown' ? <div className="vc-art-doc"><Markdown text={text} /></div>
          : kind === 'html' ? <iframe className="vc-art-frame" sandbox="allow-scripts allow-forms allow-popups allow-modals" srcDoc={text} title={a.name} />
          : <Table text={text} partial={truncated} separator={/\.tsv$/i.test(a.name) || /tab-separated/.test(a.mime) ? '\t' : ','} />}
      </div>
    </div>
  )
}

/** Every previewable file in the open thread, newest last, for the switcher. */
export function useThreadArtifacts(threadId: string | null): Artifact[] {
  const thread = useChat((s) => s.threads.find((t) => t.id === threadId))
  return useMemo(() => {
    const out: Artifact[] = []
    for (const m of thread?.messages || []) {
      for (const a of m.attachments || []) if (a.url && a.kind !== 'image') out.push({ uploadId: a.id, name: a.name, mime: a.mime, url: a.url, size: a.size })
      for (const p of m.parts || []) if (p.type === 'file') out.push({ uploadId: p.uploadId, name: p.name, mime: p.mime, url: p.url, size: p.size, path: p.path })
    }
    return out
  }, [thread])
}

export default function ArtifactPanel({ threadId, expanded, onExpand }: { threadId: string | null; expanded: boolean; onExpand: (v: boolean) => void }) {
  const a = useChat((s) => s.artifact)
  const files = useThreadArtifacts(threadId)
  if (!a) return null
  return <Canvas key={a.uploadId + a.url} a={a} files={files} expanded={expanded} onExpand={onExpand} />
}

export function FileDialog({ file, onClose }: { file: Artifact; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog className="vc-file-dialog" aria-label={file.name} ref={dialog} onCancel={onClose} onClick={e => { if (e.target === dialog.current) onClose() }}>
      <Canvas key={file.uploadId + file.url} a={file} files={[]} received onClose={onClose} />
    </dialog>
  )
}

function Canvas({ a, files, expanded, onExpand, received = false, onClose = () => openArtifact(null) }: {
  a: Artifact
  files: Artifact[]
  received?: boolean
  expanded?: boolean
  onExpand?: (value: boolean) => void
  onClose?: () => void
}) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const [copied, setCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(menu, menuRef, useCallback(() => setMenu(false), []))

  useEffect(() => {
    const kind = artifactKind(a.mime, a.name)
    if (!a.url || a.frame || (kind === 'pdf' && !received) || ['image', 'audio', 'video'].includes(kind)) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    readPreview(a, controller.signal).then(result => {
      if (result.kind === 'pdf') objectUrl = result.url
      if (!controller.signal.aborted) setPreview(result)
      else if (objectUrl) URL.revokeObjectURL(objectUrl)
    }).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof TypeError ? 'Couldn’t load this file. Check your connection and try again.' : e.message)
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [a.url, a.name, a.mime, a.frame, a.size, received])

  usePanelEscape(!!onExpand && !menu, onClose)
  const canCopy = preview?.kind === 'text' && !preview.binary && !preview.truncated
  return (
    <aside className="vc vc-artifact vc-canvas" aria-label={a.name}>
      <header className="vc-art-head">
        <div className="vc-art-switch" ref={menuRef}>
          <button type="button" className="vc-art-title" disabled={files.length < 2} onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu} title={a.path || a.name}>
            <TI icon={artifactIcon(a.mime, a.name)} size={17} />
            <span>{a.name}</span>
            {files.length > 1 && <TI icon={IconChevronDown} size={15} className="vc-chip-caret" />}
          </button>
          {menu && files.length > 1 && (
            <div className="vc-menu vc-art-menu" role="menu">
              {files.slice().reverse().map((f) => (
                <button key={f.uploadId} type="button" role="menuitemradio" aria-checked={f.uploadId === a.uploadId} onClick={() => { openArtifact(f); setMenu(false) }}>
                  <TI icon={artifactIcon(f.mime, f.name)} size={16} />
                  <span className="vc-menu-text"><span>{f.name}</span><small>{artifactLabel(f.mime, f.name)}{f.size ? ` · ${formatBytes(f.size)}` : ''}</small></span>
                  {f.uploadId === a.uploadId && <TI icon={IconCheck} size={16} className="vc-menu-check" />}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="vc-art-actions">
          {canCopy && (
            <button type="button" className="vc-icon-btn vc-art-copy" onClick={() => { navigator.clipboard?.writeText(preview.text); setCopied(true); setTimeout(() => setCopied(false), 1200) }} title={copied ? 'Copied' : 'Copy contents'} aria-label="Copy contents">
              <TI icon={copied ? IconCheck : IconCopy} size={18} />
            </button>
          )}
          {a.path && (
            <button type="button" className="vc-icon-btn vc-art-reveal" onClick={() => showFiles(true)} title="Show in Files" aria-label="Show in Files"><TI icon={IconFolder} size={18} /></button>
          )}
          {a.url && (
            <a className="vc-icon-btn" href={downloadUrl(a.url)} download={a.name} onClick={received ? onClose : undefined} title="Download" aria-label="Download">
              <TI icon={IconArrowDown} size={18} />
            </a>
          )}
          {onExpand && <button type="button" className={`vc-icon-btn vc-art-expand ${expanded ? 'on' : ''}`} onClick={() => onExpand(!expanded)} title={expanded ? 'Show the chat' : 'Full width'} aria-label={expanded ? 'Show the chat' : 'Full width'}>
            <TI icon={IconLayoutSidebar} size={18} />
          </button>}
          <button type="button" className="vc-icon-btn" onClick={onClose} title="Close" aria-label="Close"><TI icon={IconX} size={19} /></button>
        </div>
      </header>
      <div className="vc-art-body"><Body a={a} received={received} preview={preview} error={error} onError={setError} /></div>
    </aside>
  )
}

/** The card a file gets in the reply (and that opens it in the panel). */
export function FileCard({ file, onOpen }: { file: Artifact; onOpen: () => void }) {
  return (
    <button type="button" className="vc-filecard" onClick={onOpen} title={file.path || file.name}>
      <span className="vc-filecard-icon"><TI icon={artifactIcon(file.mime, file.name)} size={22} /></span>
      <span className="vc-filecard-text">
        <span className="vc-filecard-name">{file.name}</span>
        <span className="vc-filecard-kind">{artifactLabel(file.mime, file.name)}</span>
      </span>
    </button>
  )
}
