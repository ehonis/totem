import { memo, useEffect, useRef } from 'react'
import type { Layout } from './geometry'
import { chatScene } from './scenes'

interface Props {
  threadId: string
  layout: Layout
}

export const ChatScenery = memo(function ChatScenery({ threadId, layout }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    let cancelled = false
    let stop: (() => void) | undefined
    void import('./engine').then(
      ({ startScenery }) => {
        if (!cancelled) stop = startScenery(canvas, chatScene(threadId), threadId)
      },
      () => {
        /* An unavailable decorative chunk leaves the plain chat background. */
      },
    )
    return () => {
      cancelled = true
      stop?.()
    }
  }, [threadId])

  return (
    <div className="vc-scenery" data-layout={layout} aria-hidden="true">
      <canvas key={threadId} ref={canvasRef} data-layout={layout} />
    </div>
  )
})
