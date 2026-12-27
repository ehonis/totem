import React, { useLayoutEffect, useRef, useState } from 'react'
import { host } from './BrowserPanel'
import { IconArrowsDiagonal, IconArrowsMaximize, IconGripVertical, IconX } from './icons'
import { browsingFrame, hideBrowserPreview, showBrowser, useChat } from './store'
import { TI } from './ui'

type Box = { x: number; y: number; width: number; height: number }
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

const GAP = 12
const FADE_CLEARANCE = 30
export function fitPreview(box: Box, area: { clientWidth: number; clientHeight: number }) {
  const right = area.clientWidth - GAP
  const bottom = area.clientHeight - FADE_CLEARANCE
  const width = clamp(box.width, 240, Math.max(0, right - GAP))
  const height = clamp(box.height, 150, Math.max(0, bottom - GAP))
  return { width, height, x: clamp(box.x, GAP, right - width), y: clamp(box.y, GAP, bottom - height) }
}

export default React.memo(function BrowserPreview({ threadId }: { threadId: string }) {
  const frame = useChat(s => {
    const frame = browsingFrame(s, threadId)
    return !frame?.previewHidden && !s.browserOpen ? frame : null
  })
  const waiting = useChat(s => !!s.handoffs[threadId])
  const root = useRef<HTMLElement>(null)
  const [wanted, setWanted] = useState(() => ({ x: GAP, y: Infinity, width: innerWidth <= 600 ? 240 : 320, height: innerWidth <= 600 ? 150 : 200 }))
  const [area, setArea] = useState({ clientWidth: 0, clientHeight: 0 })
  const box = fitPreview(wanted, area)
  const drag = useRef<{ id: number; x: number; y: number; start: Box }>()
  const shown = !!frame
  useLayoutEffect(() => {
    drag.current = undefined
    const parent = root.current?.parentElement
    if (!parent) return
    const fit = () => setArea({ clientWidth: parent.clientWidth, clientHeight: parent.clientHeight })
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [shown])
  if (!frame) return null

  const handle = (resize: boolean) => {
    const change = (start: Box, dx: number, dy: number) => {
      const next = resize
        ? { ...start, width: start.width + dx, height: start.height + dy }
        : { ...start, x: start.x + dx, y: start.y + dy }
      setWanted(fitPreview(next, area))
    }
    return {
      onPointerDown(e: React.PointerEvent) {
        if (e.button !== 0 || !e.isPrimary) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: box }
      },
      onPointerMove(e: React.PointerEvent) {
        const d = drag.current
        if (d?.id === e.pointerId) change(d.start, e.clientX - d.x, e.clientY - d.y)
      },
      onLostPointerCapture() { drag.current = undefined },
      onKeyDown(e: React.KeyboardEvent) {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
        e.preventDefault()
        change(box, e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0, e.key === 'ArrowUp' ? -16 : e.key === 'ArrowDown' ? 16 : 0)
      },
    }
  }
  return (
    <aside className="vc-mini" aria-label="Floating browser preview" ref={root}
      style={{ left: box.x, top: box.y, width: box.width, height: box.height }}>
      <header>
        <button type="button" className="vc-mini-grip" aria-label="Move browser preview" title="Drag or use arrow keys to move" {...handle(false)}>
          <TI icon={IconGripVertical} size={16} /><span>{waiting ? 'Your turn · ' : ''}{host(frame.url) || 'Browser'}</span>
        </button>
        <button type="button" className="vc-icon-btn" aria-label="Open browser panel" title="Open browser panel" onClick={() => showBrowser(true)}><TI icon={IconArrowsMaximize} size={16} /></button>
        <button type="button" className="vc-icon-btn" aria-label="Dismiss browser preview" title="Dismiss preview" onClick={hideBrowserPreview}><TI icon={IconX} size={16} /></button>
      </header>
      <button type="button" className="vc-mini-page" onClick={() => showBrowser(true)} title="Open browser panel">
        <img src={frame.image} alt={frame.title || 'Browser preview'} draggable={false} decoding="async" />
      </button>
      <button type="button" className="vc-mini-size" aria-label="Resize browser preview" title="Drag or use arrow keys to resize" {...handle(true)}><TI icon={IconArrowsDiagonal} size={14} /></button>
    </aside>
  )
})
