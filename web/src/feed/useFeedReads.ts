// Reading the Feed while he is playing it. A read that began before an answer, a like
// or his place was saved can land after it and would undo it on the page, so a read
// and a write that cross are read again.
import { useCallback, useRef } from 'react'
import { getFeed } from './api'
import type { FeedState } from './types'

/** A read waits this long for writes already on their way, then asks anyway. */
const WRITES_MS = 5000
const TRIES = 4

export function useFeedReads() {
  const changes = useRef(0)
  const writes = useRef(new Set<Promise<void>>())

  /** Something on the page is newer than any read already on its way. */
  const touch = useCallback(() => { changes.current += 1 }, [])

  /** Everything that changes the Feed is sent through here. */
  const write = useCallback(<T,>(sent: Promise<T>): Promise<T> => {
    changes.current += 1
    const landed = () => { changes.current += 1; writes.current.delete(done) }
    const done: Promise<void> = sent.then(landed, landed)
    writes.current.add(done)
    return sent
  }, [])

  /** The Feed with everything he has done in it, or null when he never paused long enough to get one. */
  const read = useCallback(async (): Promise<FeedState | null> => {
    for (let i = 0; i < TRIES; i += 1) {
      if (writes.current.size) await Promise.race([Promise.all(writes.current), new Promise((r) => setTimeout(r, WRITES_MS))])
      const asked = changes.current
      const state = await getFeed()
      if (asked === changes.current) return state
    }
    return null
  }, [])

  return { read, write, touch, changes }
}
