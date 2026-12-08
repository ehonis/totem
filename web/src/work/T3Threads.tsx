import { useEffect, useRef, useState } from 'react'
import { TI } from '../chat/ui'
import { IconArrowUpRight, IconCopy, IconLinkOff, IconPlus, IconTerminal2, IconWorld } from '../chat/icons'
import { copyT3Link, onT3LinkClick, openT3Web, t3Href, touchDevice } from '../t3code'
import { pushToast } from '../toast'
import type { TodoT3Thread } from '../todos/types'

// The T3 Code threads working on a task, under its chats on the task card and the
// Tasks page's pane: one click opens a thread in T3 Code (web/src/t3code.ts decides
// how on this device). Link one by pasting what T3 Code's thread menu copies: Copy →
// Thread ID (the bridge finds its machine and title through the T3 Code connection) or
// Copy → Thread (its link).

export const t3Label = (thread: Pick<TodoT3Thread, 'title' | 'threadId'>) =>
  thread.title || `T3 Code thread ${thread.threadId.slice(0, 8)}`

export function T3Threads({ threads, onLink, onUnlink }: {
  threads: TodoT3Thread[]
  /** Link the pasted thread; answers the refusal's words to show under the field. */
  onLink: (link: string, title?: string) => Promise<{ ok: boolean; error?: string }>
  onUnlink: (thread: TodoT3Thread) => Promise<boolean>
}) {
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const web = touchDevice()

  useEffect(() => { if (adding) field.current?.focus() }, [adding])

  async function submit(text: string) {
    const link = text.trim()
    if (!link || busy) return
    setBusy(true)
    const result = await onLink(link)
    setBusy(false)
    if (result.ok) { setValue(''); setError(''); setAdding(false) } else setError(result.error ?? '')
  }

  async function unlink(thread: TodoT3Thread) {
    if (!(await onUnlink(thread))) return
    pushToast(`Unlinked ${t3Label(thread)}.`, 'info', {
      action: { label: 'Undo', onClick: async () => { await onLink(thread.webUrl, thread.title || undefined) } },
    })
  }

  return (
    <div className="wk-card-section wk-t3" aria-label="T3 Code threads">
      <div className="wk-card-section-head">
        <TI icon={IconTerminal2} size={14} />
        <span>T3 Code{threads.length ? <span className="wk-card-count">{threads.length}</span> : null}</span>
        {!adding && (
          <button type="button" className="wk-card-link" onClick={() => setAdding(true)}><TI icon={IconPlus} size={13} />Link thread</button>
        )}
      </div>
      {threads.length > 0 && (
        <ul className="wk-t3-list">
          {threads.map((thread) => (
            <li key={thread.id} className="wk-t3-row">
              <a
                className="wk-t3-open"
                href={t3Href(thread)}
                {...(web ? { target: '_blank', rel: 'noreferrer' } : {})}
                title={web ? 'Open in T3 Code' : 'Open in the T3 Code app'}
                onClick={(event) => onT3LinkClick(event, thread)}
              >
                <span className="wk-t3-title">{t3Label(thread)}</span>
                <TI icon={IconArrowUpRight} size={13} className="wk-t3-go" />
              </a>
              <span className="wk-t3-actions">
                {!web && (
                  <button type="button" className="vc-icon-btn sm" aria-label={`Open ${t3Label(thread)} on the web`} title="Open on the web" onClick={() => openT3Web(thread)}>
                    <TI icon={IconWorld} size={14} />
                  </button>
                )}
                <button
                  type="button" className="vc-icon-btn sm" aria-label={`Copy the link to ${t3Label(thread)}`} title="Copy link"
                  onClick={async () => pushToast((await copyT3Link(thread, thread.title)) ? 'Link copied.' : 'The link could not be copied.', 'info')}
                >
                  <TI icon={IconCopy} size={14} />
                </button>
                <button type="button" className="vc-icon-btn sm" aria-label={`Unlink ${t3Label(thread)}`} title="Unlink" onClick={() => void unlink(thread)}>
                  <TI icon={IconLinkOff} size={14} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {adding ? (
        <form className="wk-t3-form" onSubmit={(event) => { event.preventDefault(); void submit(value) }}>
          <input
            ref={field}
            type="text"
            aria-label="T3 Code thread ID or link"
            placeholder="Paste a thread ID or link from T3 Code"
            autoComplete="off"
            spellCheck={false}
            value={value}
            disabled={busy}
            onChange={(event) => { setValue(event.target.value); setError('') }}
            // Copy → Thread ID or Copy → Thread in T3 Code gives the whole thing, so a paste links it at once.
            onPaste={(event) => {
              const pasted = event.clipboardData.getData('text')
              if (!value.trim() && pasted.trim()) { event.preventDefault(); setValue(pasted); void submit(pasted) }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setAdding(false); setValue(''); setError('') }
            }}
            onBlur={() => { if (!value.trim()) { setAdding(false); setError('') } }}
          />
          {busy && <p className="tk-hint" role="status">Finding the thread in T3 Code…</p>}
          {error && <p className="tk-hint error" role="alert">{error}</p>}
          {!busy && !error && <p className="tk-hint">In T3 Code, open the thread's menu: Copy → Thread ID.</p>}
        </form>
      ) : threads.length === 0 && (
        <p className="wk-card-empty">Working on it in T3 Code? Link the thread to open it from here.</p>
      )}
    </div>
  )
}
