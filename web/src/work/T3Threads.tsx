import { useEffect, useId, useRef, useState, type ComponentProps } from 'react'
import { TI } from '../chat/ui'
import { IconArrowUpRight, IconClock, IconCopy, IconLinkOff, IconPlus, IconTerminal2, IconWorld } from '../chat/icons'
import { copyT3Link, onT3LinkClick, openT3Web, t3Href, touchDevice } from '../t3code'
import { pushToast } from '../toast'
import { wakeLabel } from '../todos/board'
import { PresetSnoozeMenu } from '../todos/TaskMenus'
import { useT3SnoozePresets } from '../snooze/settings'
import { looksLikeT3Link, t3ChoiceLink, type T3SnoozeSent, type T3ThreadChoice, type T3ThreadSearch, type TodoT3Thread } from '../todos/types'
import { searchT3Threads } from '../api'
import { ago } from '../chat/settle'

// The T3 Code threads working on a task, under its chats on the task card and the
// Tasks page's pane: one click opens a thread in T3 Code (web/src/t3code.ts decides
// how on this device). Link one by picking it from T3 Code's threads, searched by title
// on every machine T3 Code reaches, or by pasting what T3 Code's thread menu copies:
// Copy → Thread ID (the bridge finds its machine and title) or Copy → Thread (its link).

export const t3Label = (thread: Pick<TodoT3Thread, 'title' | 'threadId'>) =>
  thread.title || `T3 Code thread ${thread.threadId.slice(0, 8)}`

/** When a snoozed thread wakes, or null when it is not snoozed (now). */
export const t3SnoozedUntil = (thread: Pick<TodoT3Thread, 'snoozedUntil'>, now = Date.now()) => {
  const at = thread.snoozedUntil ? Date.parse(thread.snoozedUntil) : NaN
  return Number.isFinite(at) && at > now ? new Date(at) : null
}

/**
 * Snooze a thread (or wake it with null) and say so: Undo puts back what it was. A snooze
 * holds in Totem even when T3 Code did not hear it, and is sent again until it does.
 */
export async function snoozeT3WithToast(
  thread: TodoT3Thread,
  until: Date | null,
  snooze: (until: Date | null) => Promise<T3SnoozeSent | null>,
) {
  const before = t3SnoozedUntil(thread)
  const sent = await snooze(until)
  if (!sent) return
  const label = t3Label(thread)
  const elsewhere = sent.ok ? ''
    : sent.connected === false ? ' Only here: T3 Code is not connected.'
    : sent.pending ? ' T3 Code is slow to answer; it gets it when it does.'
    : ' T3 Code did not answer; it gets it on the next try.'
  const text = until ? `Snoozed ${label} until ${wakeLabel(until, new Date())}.` : `${label} is back.`
  pushToast(`${text}${elsewhere}`, 'info', {
    action: { label: 'Undo', onClick: async () => { await snooze(before && before.getTime() > Date.now() ? before : null) } },
  })
}

/** A T3 Code thread's snooze menu: T3 Code's own Snooze options (else the chat list), asked for only once one opens. */
export function T3SnoozeMenu(props: Omit<ComponentProps<typeof PresetSnoozeMenu>, 'presets' | 'heading'>) {
  return <PresetSnoozeMenu {...props} presets={useT3SnoozePresets()} heading="Snooze here and in T3 Code" />
}

export function T3Threads({ threads, onLink, onUnlink, onSnooze }: {
  threads: TodoT3Thread[]
  /** Link the pasted thread; answers the refusal's words to show under the field. */
  onLink: (link: string, title?: string) => Promise<{ ok: boolean; error?: string }>
  onUnlink: (thread: TodoT3Thread) => Promise<boolean>
  /** Snooze the thread here and in T3 Code, or wake it (null). Left out, no snooze button. */
  onSnooze?: (thread: TodoT3Thread, until: Date | null) => Promise<T3SnoozeSent | null>
}) {
  const [adding, setAdding] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const web = touchDevice()
  const [snoozing, setSnoozing] = useState<{ thread: TodoT3Thread; anchor: HTMLElement } | null>(null)
  const now = new Date()
  // Each answer keeps the words it was for: a list for older words is never picked from.
  const [found, setFound] = useState<(T3ThreadSearch & { query: string }) | null>(null)
  const listId = useId()
  const list = useRef<HTMLUListElement>(null)
  const [searching, setSearching] = useState(false)
  // Like the list, an error keeps the words it was for, so it never lets other words through.
  const [failed, setFailed] = useState<{ query: string; message: string } | null>(null)
  const [active, setActive] = useState(0)

  useEffect(() => { if (adding) field.current?.focus() }, [adding])

  // Search T3 Code as the owner types (recent threads while the field is empty); a link or
  // id being pasted is not searched for.
  const query = value.trim()
  const pasting = looksLikeT3Link(value)
  useEffect(() => {
    if (!adding || pasting) return
    // An earlier failure for these same words is no answer for this search.
    setFailed(null)
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      setSearching(true)
      try {
        setFound({ ...(await searchT3Threads(query, stop.signal)), query })
        setFailed(null)
        setActive(0)
      } catch (e) {
        if (stop.signal.aborted) return
        setFound(null)
        setFailed({ query, message: (e as { code?: string })?.code === 'T3_LOOKUP_UNAVAILABLE'
          ? 'Searching needs the T3 Code connection (Settings → Connections). Paste a thread\'s link instead (Copy → Thread).'
          : 'T3 Code could not be searched. Paste a thread\'s link instead (Copy → Thread).' })
      } finally {
        if (!stop.signal.aborted) setSearching(false)
      }
    }, query ? 250 : 0)
    return () => { clearTimeout(timer); stop.abort() }
  }, [adding, pasting, query])

  const linked = new Set(threads.map((t) => `${t.environmentId}/${t.threadId}`))
  const current = !pasting && found?.query === query ? found : null
  const searchError = !pasting && failed?.query === query ? failed.message : ''
  const choices = (current?.threads ?? []).filter((c) => !linked.has(`${c.environmentId}/${c.threadId}`))

  useEffect(() => {
    (list.current?.children[active] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  function close() { setAdding(false); setValue(''); setError(''); setFound(null); setFailed(null) }

  async function pick(choice: T3ThreadChoice) {
    if (busy) return
    setBusy(true)
    const result = await onLink(t3ChoiceLink(choice), choice.title || undefined)
    setBusy(false)
    if (result.ok) close()
    else { setError(result.error ?? ''); requestAnimationFrame(() => field.current?.focus()) }
  }

  async function submit(text: string) {
    const link = text.trim()
    if (!link || busy) return
    setBusy(true)
    const result = await onLink(link)
    setBusy(false)
    if (result.ok) close(); else setError(result.error ?? '')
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
          {threads.map((thread) => {
            const asleep = t3SnoozedUntil(thread, now.getTime())
            return (
            <li key={thread.id} className={`wk-t3-row${asleep ? ' snoozed' : ''}`}>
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
              {asleep && <span className="wk-t3-snoozed" title={`Snoozed here and in T3 Code until ${asleep.toLocaleString()}`}>Until {wakeLabel(asleep, now)}</span>}
              <span className="wk-t3-actions">
                {onSnooze && <button
                  type="button" className="vc-icon-btn sm" aria-label={`${asleep ? 'Snoozed' : 'Snooze'} ${t3Label(thread)}`} title={asleep ? 'Snoozed: change or wake' : 'Snooze, here and in T3 Code'}
                  aria-haspopup="menu" aria-expanded={snoozing?.thread.id === thread.id}
                  onClick={(event) => { const anchor = event.currentTarget; setSnoozing((open) => (open?.thread.id === thread.id ? null : { thread, anchor })) }}
                >
                  <TI icon={IconClock} size={14} />
                </button>}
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
            )
          })}
        </ul>
      )}
      {snoozing && onSnooze && (
        <T3SnoozeMenu anchor={snoozing.anchor} now={now}
          todo={{ id: `t3-${snoozing.thread.id}`, title: t3Label(snoozing.thread), dueDate: null, snoozedUntil: snoozing.thread.snoozedUntil ?? null }}
          onClose={() => setSnoozing(null)}
          onSnooze={(until) => void snoozeT3WithToast(snoozing.thread, until, (at) => onSnooze(snoozing.thread, at))}
          onWake={() => void snoozeT3WithToast(snoozing.thread, null, (at) => onSnooze(snoozing.thread, at))}
        />
      )}
      {adding ? (
        <form
          className="wk-t3-form"
          onSubmit={(event) => {
            event.preventDefault()
            const choice = choices[Math.min(active, choices.length - 1)]
            if (choice) void pick(choice)
            // Words still being searched for wait for their list; anything else is linked as
            // typed, as it is when the search could not be made.
            else if (pasting || current || searchError) void submit(value)
          }}
        >
          <div className="wk-t3-field">
          <input
            ref={field}
            type="text"
            role="combobox"
            aria-expanded={choices.length > 0}
            aria-controls={choices.length ? listId : undefined}
            aria-activedescendant={choices[active] ? `${listId}-${active}` : undefined}
            aria-label="Search T3 Code threads, or paste a link"
            placeholder="Search T3 Code threads, or paste a link"
            autoComplete="off"
            spellCheck={false}
            value={value}
            disabled={busy}
            onChange={(event) => { setValue(event.target.value); setError('') }}
            // Copy → Thread ID or Copy → Thread in T3 Code gives the whole thing, so a paste links it at once.
            onPaste={(event) => {
              const pasted = event.clipboardData.getData('text')
              // A title pasted is searched for like one typed.
              if (!value.trim() && looksLikeT3Link(pasted)) { event.preventDefault(); setValue(pasted); void submit(pasted) }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
              else if (event.key === 'ArrowDown' && choices.length) { event.preventDefault(); setActive((i) => (i + 1) % choices.length) }
              else if (event.key === 'ArrowUp' && choices.length) { event.preventDefault(); setActive((i) => (i - 1 + choices.length) % choices.length) }
            }}
            // A pick holds focus (its mousedown is cancelled), so a blur is the owner leaving.
            onBlur={() => { if (!value.trim()) close() }}
          />
          {/* Its mousedown is cancelled, so the field's blur never closes the picker first. */}
          <button type="button" className="btn compact" onMouseDown={(event) => event.preventDefault()} onClick={close}>Cancel</button>
          </div>
          {choices.length > 0 && (
            <ul ref={list} className="wk-t3-choices" id={listId} role="listbox" aria-label="T3 Code threads">
              {choices.map((choice, i) => (
                <li
                  key={`${choice.environmentId}/${choice.threadId}`}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`wk-t3-choice${i === active ? ' active' : ''}`}
                  // Before the field's blur, which would close the picker.
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => void pick(choice)}
                >
                  <span className="wk-t3-choice-title">{choice.title || `Thread ${choice.threadId.slice(0, 8)}`}</span>
                  <span className="wk-t3-choice-meta">
                    {[
                      choice.machine,
                      choice.snoozedUntil ? 'snoozed' : choice.settled ? 'settled' : null,
                      choice.updatedAt ? ago(Date.parse(choice.updatedAt), now.getTime()) : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {busy && <p className="tk-hint" role="status">Finding the thread in T3 Code…</p>}
          {error && <p className="tk-hint error" role="alert">{error}</p>}
          {!busy && !error && searchError && <p className="tk-hint" role="status">{searchError}</p>}
          {!busy && !error && !searchError && !pasting && searching && !choices.length && <p className="tk-hint" role="status">Searching T3 Code…</p>}
          {!busy && !error && !searchError && !pasting && !searching && current && !choices.length && (
            <p className="tk-hint">{query ? `No T3 Code thread called "${query}".` : 'No T3 Code threads to link.'} You can paste a thread's link too.</p>
          )}
          {!busy && !error && !searchError && current && current.unreachable.length > 0 && (
            <p className="tk-hint">Could not reach {current.unreachable.join(', ')}.</p>
          )}
          {!busy && !error && !searchError && !found && !searching && (
            <p className="tk-hint">Or paste from the thread's menu in T3 Code: Copy → Thread ID.</p>
          )}
        </form>
      ) : threads.length === 0 && (
        <p className="wk-card-empty">Working on it in T3 Code? Link the thread to open it from here.</p>
      )}
    </div>
  )
}
