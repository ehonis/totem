import { memo, useEffect, useRef } from 'react'
import type { Layout, Palette } from './geometry'

interface Props {
  threadId: string
  palette: Readonly<Palette>
  layout: Layout
}

export const ChatScenery = memo(function ChatScenery({ threadId, palette, layout }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    let cancelled = false
    let stop: (() => void) | undefined
    void import('./engine').then(
      ({ startScenery }) => {
        if (!cancelled) stop = startScenery(canvas, palette)
      },
      () => {
        /* An unavailable decorative chunk leaves the plain chat background. */
      },
    )
    return () => {
      cancelled = true
      stop?.()
    }
  }, [threadId, palette])

  return (
    <div className="vc-scenery" data-layout={layout} aria-hidden="true">
      <canvas key={threadId} ref={canvasRef} data-layout={layout} />
    </div>
  )
})
