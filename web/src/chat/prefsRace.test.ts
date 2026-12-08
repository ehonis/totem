// A read of the chat settings that a save began after (a wake's GET answering after the
// PUT) must not put the old settings back over the saved ones.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ api: vi.fn() }))
vi.mock('../api', async (original) => ({ ...(await original<typeof import('../api')>()), api: h.api }))

import { getState, loadPrefs, savePrefs } from './store'

const prefs = (snoozePresets: unknown) => ({ titles: { provider: '', model: '', effort: '', off: false }, autoSettleDays: 3, snoozePresets })

describe('chat settings reads and saves', () => {
  it('drops a read that a save began after', async () => {
    const old = [{ kind: 'after', minutes: 60 }]
    const saved = [{ kind: 'after', minutes: 15 }]
    let answerRead: (v: unknown) => void = () => {}
    h.api.mockImplementation((_path: string, init?: RequestInit) => (init?.method === 'PUT'
      ? Promise.resolve({ settings: prefs(saved) })
      : new Promise((resolve) => { answerRead = resolve })))
    const reading = loadPrefs()
    await savePrefs({ snoozePresets: saved as never })
    expect(getState().prefs.snoozePresets).toEqual(saved)
    answerRead({ settings: prefs(old) })
    await reading
    expect(getState().prefs.snoozePresets).toEqual(saved)
  })

  it('still takes a read when no save began meanwhile', async () => {
    const fresh = [{ kind: 'after', minutes: 45 }]
    h.api.mockImplementation(() => Promise.resolve({ settings: prefs(fresh) }))
    await loadPrefs()
    expect(getState().prefs.snoozePresets).toEqual(fresh)
  })
})
