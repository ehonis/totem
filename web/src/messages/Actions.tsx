import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { downloadUrl } from '../downloads'
import { attachmentUrl, type Message, type MessageAttachment, type ReactionKind, type ReactionStatus } from './api'
import { firstName, isImage } from './format'
import { IconChecklist, IconCopy, IconDownload, IconExternalLink, IconMoodSmile } from './icons'
import { placeMenu } from './menuPlacement'
import { TapbackGlyph } from './Tapbacks'

// A message's menu: right-click, a long press on a touch screen, or the "…"
// that shows on hover. The tapback row is there only when Totem can react to
// this message: the helper is ready, and it is not an older reply (canReactTo).
// Everything else works on any message.

export const REACTION_KINDS: ReactionKind[] = ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question']
const WORDS: Record<ReactionKind, string> = { love: 'Love', like: 'Like', dislike: 'Dislike', laugh: 'Ha ha', emphasize: 'Emphasize', question: 'Question' }

export interface MenuTarget {
  message: Message
  /** The message's side edge (left for mine, right for theirs) and its top and bottom. */
  x: number
  y: number
  bottom?: number
  /** The bubble's other side edge (right for mine, left for theirs), to line the menu up with it when it sits above. */
  inner?: number
  mine?: boolean
  /** What had focus, to give it back on close. */
  trigger?: HTMLElement | null
}

interface Props {
  target: MenuTarget
  /** Totem can react to this one (canReactTo, helper ready). */
  canReact: boolean
  /** The owner's current classic tapback on it, drawn as selected (choosing it again takes it off). */
  current: ReactionKind | null
  /** Why there is no tapback row, when there is a reason worth saying. */
  note?: string | null
  /** Reactions are not set up yet: offers the steps in place of the tapback row. */
  onSetUp?: () => void
  onReact: (m: Message, kind: ReactionKind) => void
  onMakeTask: (m: Message) => void
  onClose: () => void
}

/** Messages' own picture of a photo is a JPEG, whatever the original was. */
const saveName = (a: MessageAttachment) => (a.preview ? `${(a.name || 'photo').replace(/\.[^.]*$/, '')}.jpg` : a.name || 'photo')

/**
 * Whether Messages can be brought to this message to react to it: any but an
 * unsent one, and a reply only while it is the chat's newest message (an older
 * one opens under the message it answers; apple/react.ts refuses it too).
 */
export const canReactTo = (m: Message, newest: boolean) => !m.unsent && !m.event && (newest || !m.replyTo)

/** Why a message offers no tapback, when that is worth saying. */
export function reactionNote(reactions: ReactionStatus | undefined, reachable: boolean): string | null {
  if (reactions?.available) return reachable ? null : 'Totem can react to a reply only while it is the newest message.'
  return reactions?.step ? null : reactions?.reason || null // with a step left, the menu offers the setup instead
}

/** What the quote says for a message with no words: its first file, by kind. */
export function attachmentWord(m: Message): string {
  const a = m.attachments[0]
  if (!a) return m.link?.url || 'Message'
  if (a.sticker) return 'Sticker'
  if (m.audio || a.mime?.startsWith('audio/')) return 'Voice message'
  if (a.mime?.startsWith('image/')) return m.attachments.length > 1 ? `${m.attachments.length} photos` : 'Photo'
  if (a.mime?.startsWith('video/')) return 'Video'
  return a.name || 'File'
}

export function MessageMenu({ target, canReact, current, note = null, onSetUp, onReact, onMakeTask, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: target.x, top: target.y })
  const m = target.message
  const image = m.attachments.find((a) => isImage(a) && !a.missing)
  const link = m.link?.url || (m.text.match(/https?:\/\/[^\s<]+[^\s<.,;:!?)"'\]]/) || [])[0] || null

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    // Never over the composer: the menu stays above its top edge.
    const composerTop = document.querySelector('.msgs-compose')?.getBoundingClientRect().top ?? window.innerHeight
    const col = document.querySelector('.msgs-scroll')?.getBoundingClientRect()
    // Only the target's own side: the other side's bubbles are not what it would cover.
    const sameSide = target.bottom === undefined ? [] : [...document.querySelectorAll<HTMLElement>('.msgs-scroll .msgs-stack, .msgs-scroll .msgs-tapbacks')]
      .filter((n) => !!n.closest('.msgs-msg')?.classList.contains('mine') === !!target.mine)
      .map((n) => n.getBoundingClientRect())
    setPos(placeMenu({
      w: el.offsetWidth,
      h: el.offsetHeight,
      viewportWidth: window.innerWidth,
      floor: Math.min(window.innerHeight, composerTop) - 8,
      target,
      column: { left: col?.left ?? 0, right: col?.right ?? window.innerWidth },
      sameSide,
    }))
  }, [target.x, target.y, target.bottom, target.inner, target.mine])

  // Read through a ref, so a parent re-render (a poll) never re-runs the effect
  // below and pulls focus off the button he arrowed to.
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const onClose = () => closeRef.current()
    // The menu itself takes focus, so nothing looks chosen; arrows move onto the buttons.
    ref.current?.focus()
    const close = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.('.msgs-menu-backdrop')) onClose() }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return }
      // Arrow keys walk the buttons, as in a native menu.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') || [])]
        const at = items.indexOf(document.activeElement as HTMLButtonElement)
        const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
        items[(at + step + items.length) % items.length]?.focus()
        e.preventDefault()
      }
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', key, true)
    window.addEventListener('resize', onClose)
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', key, true); window.removeEventListener('resize', onClose) }
  }, [])

  const act = (fn: () => void) => () => { onClose(); fn() }
  const copy = (text: string) => { void navigator.clipboard?.writeText(text) }

  return createPortal(
    <>
    {/* Phones: a real backdrop takes the dismissing tap, so it never opens what is under it. */}
    {/* Closed on the click, not the press: iOS Safari would hand a click that outlives the backdrop to whatever is beneath. */}
    <div className="msgs-menu-backdrop" aria-hidden onPointerDown={(e) => { e.preventDefault(); e.stopPropagation() }} onClick={(e) => { e.preventDefault(); e.stopPropagation(); onClose() }} />
    <div ref={ref} className="msgs-menu msgs-msg-menu" role="menu" aria-label="Message" style={pos} tabIndex={-1}>
      {(m.text || m.attachments.length > 0) && <p className="msgs-menu-quote">{m.fromMe ? 'You' : firstName(m.senderName || m.sender)}: {m.text || attachmentWord(m)}</p>}
      {canReact && (
        <div className="msgs-picker" role="group" aria-label="Tapback">
          {REACTION_KINDS.map((k) => (
            <button
              key={k} type="button" role="menuitemradio" aria-checked={current === k}
              className={`msgs-pick ${current === k ? 'on' : ''}`} title={current === k ? `Take back ${WORDS[k].toLowerCase()}` : WORDS[k]}
              aria-label={current === k ? `Take back ${WORDS[k]}` : WORDS[k]}
              onClick={act(() => onReact(m, k))}
            >
              <TapbackGlyph type={k} />
            </button>
          ))}
        </div>
      )}
      {note && <p className="msgs-menu-note">{note}</p>}
      {onSetUp && <button type="button" role="menuitem" onClick={act(onSetUp)}><IconMoodSmile size={16} stroke={1.7} aria-hidden />Set up reactions…</button>}
      {m.text && <button type="button" role="menuitem" onClick={act(() => copy(m.text))}><IconCopy size={16} stroke={1.7} aria-hidden />Copy</button>}
      {link && <button type="button" role="menuitem" onClick={act(() => copy(link))}><IconExternalLink size={16} stroke={1.7} aria-hidden />Copy link</button>}
      {image && (
        <button type="button" role="menuitem" onClick={act(() => { const a = document.createElement('a'); a.href = downloadUrl(attachmentUrl(image.id)); a.download = saveName(image); a.click() })}>
          <IconDownload size={16} stroke={1.7} aria-hidden />{image.preview ? 'Save preview' : 'Save image'}
        </button>
      )}
      <button type="button" role="menuitem" onClick={act(() => onMakeTask(m))}><IconChecklist size={16} stroke={1.7} aria-hidden />Make a task</button>
    </div>
    </>,
    document.body,
  )
}

/** Right-click and a 500 ms press on touch both open the menu at the pointer. */
export function useMessageMenu(onOpen: (x: number, y: number) => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fired = useRef(false)
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null }
  return {
    onContextMenu: (e: React.MouseEvent) => {
      // A link or a field keeps the browser's own menu, as Shift does everywhere.
      if (e.shiftKey || (e.target as HTMLElement).closest('a[href], input, textarea')) return
      e.preventDefault()
      onOpen(e.clientX, e.clientY)
    },
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]
      fired.current = false
      cancel()
      timer.current = setTimeout(() => { fired.current = true; onOpen(t.clientX, t.clientY) }, 500)
    },
    onTouchMove: cancel,
    onTouchEnd: (e: React.TouchEvent) => { cancel(); if (fired.current) e.preventDefault() },
  }
}
