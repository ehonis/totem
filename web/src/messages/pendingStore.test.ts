import { describe, expect, it } from 'vitest'
import { enqueueSend, pendingFor, subscribePending, updatePending, type Pending } from './pendingStore'

const bubble = (tempId: string): Pending => ({ tempId, text: tempId, at: 0, state: 'queued', after: 0 })

describe('pendingStore', () => {
  it('keeps bubbles per chat, past the view that made them', () => {
    let woken = 0
    const off = subscribePending(1, () => { woken++ })
    updatePending(1, (list) => [...list, bubble('a')])
    off()
    // A newer view of chat 1 reads what the old one left.
    expect(pendingFor(1).map((p) => p.tempId)).toEqual(['a'])
    expect(pendingFor(2)).toEqual([])
    expect(woken).toBe(1)
    updatePending(1, () => [])
    expect(pendingFor(1)).toEqual([])
  })

  it('an update that changes nothing wakes no one', () => {
    let woken = 0
    const off = subscribePending(3, () => { woken++ })
    updatePending(3, (list) => list)
    off()
    expect(woken).toBe(0)
  })

  it('sends in one chat run one at a time, and a failure does not stop the next', async () => {
    const order: string[] = []
    const later = (name: string, ms: number, fail = false) => () => new Promise<string>((resolve, reject) => setTimeout(() => { order.push(name); fail ? reject(new Error(name)) : resolve(name) }, ms))
    const a = enqueueSend(4, later('a', 30, true))
    const b = enqueueSend(4, later('b', 1))
    const other = enqueueSend(5, later('other', 1))
    await expect(a).rejects.toThrow('a')
    await expect(b).resolves.toBe('b')
    await other
    // b waited for a even though it is quicker; chat 5 did not wait for chat 4.
    expect(order).toEqual(['other', 'a', 'b'])
  })
})
