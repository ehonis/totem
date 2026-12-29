import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Hi, ArrowUpIcon } from '../icons'
import { draftReply } from './api'
import { getDraft, setDraft } from './drafts'
import { joinWords } from './format'
import { IconPaperclip, IconSparkles, IconX } from './icons'

// The message box of an open conversation: its text and files, and Draft with Totem.

export function useAutosize(value: string) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`
  }, [value])
  return ref
}

/** Enter sends, Shift+Enter is a new line; nothing fires mid-IME composition. */
export const isSendKey = (e: React.KeyboardEvent) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing

export interface ComposerHandle { restore: (text: string, error: string) => void; addFiles: (files: File[]) => void }

export const Composer = React.forwardRef(function Composer(
  { chatId, sms, name, onSendBatch, onTray }: { chatId: number; sms: boolean; name: string; onSendBatch: (files: File[], text: string) => Promise<void>; onTray?: () => void },
  handle: React.Ref<ComposerHandle>,
) {
  const [text, setText] = useState(() => getDraft(chatId))
  // What restore() last put in the box, to keep returned words in order.
  const restored = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [files, setFiles] = useState<{ file: File; url: string | null }[]>([])
  const [draftError, setDraftError] = useState<string | null>(null)
  const [draftOpen, setDraftOpen] = useState(false)
  const [context, setContext] = useState('')
  const [drafting, setDrafting] = useState(false)
  const request = useRef<AbortController | null>(null)
  const brief = useRef<HTMLTextAreaElement>(null)
  const [beforeDraft, setBeforeDraft] = useState<string | null>(null)
  const ref = useAutosize(text)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => { setDraft(chatId, text) }, [chatId, text])
  useEffect(() => { if (window.matchMedia?.('(pointer: fine)').matches) ref.current?.focus() }, [chatId])
  const filesRef = useRef(files)
  filesRef.current = files
  useEffect(() => () => { for (const f of filesRef.current) if (f.url) URL.revokeObjectURL(f.url) }, [])
  const addFiles = (list: File[]) => {
    onTray?.()
    const add = list.filter((f) => f.size > 0).slice(0, 10).map((file) => ({ file, url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null }))
    if (add.length) setFiles((now) => [...now, ...add].slice(0, 10))
    ref.current?.focus()
  }
  const stopDraft = () => {
    request.current?.abort()
    setDrafting(false)
  }
  React.useImperativeHandle(handle, () => ({
    restore(body: string, err: string) {
      stopDraft()
      setBeforeDraft(null)
      // Never drops words: what he typed since stays, under the message that came back.
      // A box holding only words put back before keeps their order (A, then B).
      setText((now) => {
        const next = restored.current !== null && now === restored.current ? joinWords(now, body) : joinWords(body, now)
        restored.current = next
        return next
      })
      setError(err)
    },
    addFiles,
  }), [])

  const send = () => {
    if (draftOpen) return
    const body = text.trim()
    if (!body && !files.length) return
    setContext('')
    setError(null)
    setBeforeDraft(null)
    // The box empties at once; the thread shows every bubble as "Sending…" in order.
    const queue = files.map((f) => f.file)
    for (const f of files) if (f.url) URL.revokeObjectURL(f.url)
    setFiles([])
    setText('')
    ref.current?.focus()
    void onSendBatch(queue, body)
  }

  const closeDraft = () => {
    stopDraft()
    setDraftOpen(false)
    setDraftError(null)
    ref.current?.focus()
  }

  const draft = async () => {
    if (drafting) return
    const controller = new AbortController()
    request.current = controller
    brief.current?.focus()
    setDrafting(true)
    setDraftError(null)
    try {
      const out = await draftReply(chatId, text, context.trim(), controller.signal)
      if (controller.signal.aborted) return
      setBeforeDraft(text)
      setText(out.text)
      setDraftOpen(false)
      ref.current?.focus()
    } catch (e) {
      if (!controller.signal.aborted) setDraftError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!controller.signal.aborted) setDrafting(false)
    }
  }

  return (
    <div className="msgs-compose" onKeyDown={(e) => {
      if (draftOpen && e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); closeDraft() }
    }}>
      {error && <p className="msgs-send-error" role="alert">{error}</p>}
      {draftOpen && (
        <div className="msgs-brief">
          <label>
            What should the text say?
            <textarea
              ref={brief} autoFocus rows={2} value={context} readOnly={drafting}
              placeholder="Write a good night text. I loved our walk after dinner."
              onChange={(e) => setContext(e.target.value)}
              onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); void draft() } }}
            />
          </label>
          {draftError && <p className="msgs-send-error" role="alert">{draftError}</p>}
          <div className="msgs-brief-actions">
            <button type="button" className="btn" onClick={() => { setContext(''); closeDraft() }}>Cancel</button>
            <button type="button" className="btn primary" onClick={draft} disabled={drafting}>
              {drafting ? 'Drafting…' : context.trim() || text.trim() ? 'Generate draft' : 'Draft a reply'}
            </button>
          </div>
        </div>
      )}
      {!draftOpen && beforeDraft !== null && (
        <p className="msgs-draft-note" role="status">
          <IconSparkles size={13} stroke={1.8} aria-hidden /> Drafted by Totem. Edit it, then send.
          <button type="button" onClick={() => { setText(beforeDraft); setBeforeDraft(null) }}>Undo</button>
        </p>
      )}
      {files.length > 0 && (
        <div className="msgs-compose-files">
          {files.map((f, i) => (
            <span key={i} className="msgs-compose-file">
              {f.url ? <img src={f.url} alt="" /> : <span className="msgs-compose-file-name">{f.file.name}</span>}
              <button type="button" aria-label={`Remove ${f.file.name}`} onClick={() => setFiles((now) => { if (now[i]?.url) URL.revokeObjectURL(now[i].url!); return now.filter((_, j) => j !== i) })}><IconX size={12} stroke={2.4} /></button>
            </span>
          ))}
        </div>
      )}
      <div className={`msgs-compose-box ${drafting ? 'is-drafting' : ''}`}>
        <button type="button" className="msgs-compose-tool" onClick={() => picker.current?.click()} aria-label="Add a photo or file" title="Add a photo or file">
          <IconPaperclip size={18} stroke={1.7} aria-hidden />
        </button>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { addFiles([...(e.target.files || [])]); e.target.value = '' }} />
        <textarea
          ref={ref}
          rows={1}
          value={text}
          readOnly={draftOpen}
          placeholder={drafting ? 'Totem is drafting…' : sms ? 'Text Message' : 'iMessage'}
          aria-label={`Message ${name}`}
          onChange={(e) => { setText(e.target.value); if (beforeDraft !== null && !e.target.value) setBeforeDraft(null) }}
          onPaste={(e) => { const list = [...e.clipboardData.files]; if (list.length) { e.preventDefault(); addFiles(list) } }}
          onKeyDown={(e) => { if (isSendKey(e)) { e.preventDefault(); if (!e.repeat) send() } }}
        />
        <button
          type="button" className="msgs-compose-tool is-draft" onClick={() => { if (draftOpen) closeDraft(); else { onTray?.(); setDraftOpen(true) } }}
          aria-label="Draft with Totem" title={draftOpen ? 'Close draft instructions' : 'Draft with Totem'} aria-expanded={draftOpen}
        >
          {drafting ? <span className="msgs-send-spin is-dark" aria-hidden /> : <IconSparkles size={18} stroke={1.7} aria-hidden />}
          <span className="msgs-compose-tool-label">Draft</span>
        </button>
        <button type="button" className={`msgs-send ${sms ? 'sms' : ''}`} onClick={send} disabled={(!text.trim() && !files.length) || draftOpen} aria-label="Send">
          <Hi icon={ArrowUpIcon} size={17} strokeWidth={2.4} />
        </button>
      </div>
    </div>
  )
})
