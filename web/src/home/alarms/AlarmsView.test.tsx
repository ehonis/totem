import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyHomeEvent, EMPTY_STATE } from '../state'
import type { AlarmRing, HomeSnapshot } from '../types'
import { normalizeAlarm, specOf } from './model'
import type { AlarmsPayload, AlarmView } from './types'

const TZ = 'America/New_York'
const NOW = Date.parse('2026-11-27T15:00:00Z') // 10:00 on a Friday in New York
const view = (spec: object, nextAt: string | null): AlarmView => ({ ...normalizeAlarm(spec), summary: '', nextAt, backupRinging: false, missed: false })
let payload: AlarmsPayload
const api = {
  listAlarms: vi.fn(async () => structuredClone(payload)),
  // As the bridge does: an edit keeps the fields it does not name.
  saveAlarm: vi.fn(async (id: string | null, spec: object) => {
    const before = id ? payload.alarms.find((a) => a.id === id) : undefined
    return { alarm: view({ ...(before ? specOf(before) : {}), id: id ?? 'wake_new', ...spec }, null), created: !id, synced: true }
  }),
  deleteAlarm: vi.fn(async () => ({ ok: true })),
  snoozeAlarm: vi.fn(async () => ({ ok: true })),
  dismissAlarm: vi.fn(async () => ({ ok: true })),
  skipNextAlarm: vi.fn(async (id: string, skip: boolean) => {
    const at = payload.alarms.findIndex((a) => a.id === id)
    payload.alarms[at] = { ...payload.alarms[at], skipNext: skip ? '2026-11-30' : null }
    return { alarm: payload.alarms[at], synced: true }
  }),
  testBackupRing: vi.fn(async () => ({ ok: true, seconds: 15 })),
  searchPlaylists: vi.fn(async (q: string) => ({ query: q, playlists: [{ name: 'Morning mix', uri: 'spotify://playlist/m1' }, { name: 'Bad', uri: '{{ x }}' }] })),
}
vi.mock('./api', () => api)
const toasts = vi.fn()
vi.mock('../../toast', async (original) => ({ ...await original<object>(), pushToast: toasts }))

const { default: AlarmsView } = await import('./AlarmsView')

const snapshot = (lastTriggered: string | null = null) => ({
  areas: [], scenes: [], media: [], nextAlarm: null, generatedAt: '', health: { ha: { ok: true, detail: '' }, satellite: { ok: true, detail: '' }, speaker: { ok: true, detail: '' } },
  entities: [{ id: 'light.bedside', domain: 'light', name: 'Bedside', areaId: null, state: 'off', available: true, attrs: {} }],
  automations: [{ id: 'totem_alarm_work', name: 'Totem alarm work', enabled: true, lastTriggered, ownedByTotem: true, entityId: 'automation.totem_alarm_work', editable: true }],
}) as HomeSnapshot

function mount({ hash = null as string | null, rings = {} as Record<string, AlarmRing>, lastTriggered = null as string | null } = {}) {
  const onOpen = vi.fn()
  const result = render(<AlarmsView snapshot={snapshot(lastTriggered)} rings={rings} changed={0} hash={hash} connected onBack={() => {}} onOpen={onOpen} onAuthError={() => {}} />)
  return { ...result, onOpen }
}

describe('the alarms screen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    payload = {
      alarms: [view({ id: 'work', time: '06:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'], label: 'Work' }, '2026-11-30T11:30:00Z')],
      nextAlarm: { id: 'work', label: 'Work', at: '2026-11-30T11:30:00Z' },
      sync: { ok: true, at: null, error: null }, away: null,
      timeZone: { ha: TZ, totem: TZ, note: null }, backup: { configured: true, ringing: null },
    }
  })
  afterEach(() => { cleanup(); vi.useRealTimers(); for (const fn of Object.values(api)) fn.mockClear() })

  it('lists an alarm with its next ring in words, in Home Assistant\'s zone', async () => {
    mount()
    const next = await screen.findByRole('region', { name: 'Next alarm' })
    expect(next).toHaveTextContent('in 2 days')
    expect(within(next).getByRole('button', { name: '6:30 AM, Monday. Work · Weekdays. Edit' })).toBeInTheDocument()
    expect(within(next).getByRole('switch', { name: 'Work on' })).toBeChecked()
  })

  const pastOne = () => ({ ...view({ id: 'nap', time: '14:00', date: '2026-11-20', enabled: false, label: 'Nap' }, null) })

  it('folds a spent one-off under Past, where one tap sets it again and nothing else is sent', async () => {
    payload.alarms.push(pastOne())
    mount()
    const fold = await screen.findByRole('button', { name: 'Past (1)' })
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /^2:00 PM, Nap/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Off' })).not.toBeInTheDocument()
    fireEvent.click(fold)
    const past = within(screen.getByRole('list', { name: 'Past' }))
    expect(past.getByRole('button', { name: '2:00 PM, Nap. Fri 20 Nov. Edit' })).toBeInTheDocument()
    expect(past.queryByRole('switch')).not.toBeInTheDocument()
    expect(api.saveAlarm).not.toHaveBeenCalled()
    expect(api.deleteAlarm).not.toHaveBeenCalled()
    fireEvent.click(past.getByRole('button', { name: 'Set 2:00 PM, Nap again' }))
    await waitFor(() => expect(api.saveAlarm).toHaveBeenCalledTimes(1))
    expect(api.saveAlarm).toHaveBeenCalledWith('nap', { date: '2026-11-27', enabled: true })
  })

  it('keeps a missed one-off in the list, saying so, with Set again', async () => {
    payload.alarms.push({ ...pastOne(), missed: true })
    mount()
    const off = within(await screen.findByRole('list', { name: 'Off' }))
    expect(off.getByText('Fri 20 Nov · Missed')).toBeInTheDocument()
    expect(off.getByRole('button', { name: 'Set 2:00 PM, Nap again' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Past/ })).not.toBeInTheDocument()
  })

  it('keeps a snoozed one-off off Past and offers nothing on its row that its card does not', async () => {
    payload.alarms.push(pastOne())
    mount({ rings: { nap: { id: 'nap', state: 'snoozed', at: new Date(NOW - 60_000).toISOString(), snoozes: 1 } } })
    expect(await screen.findByRole('alert', { name: 'Nap snoozed' })).toHaveTextContent('Snoozed. Rings again at 10:08 AM')
    const off = within(screen.getByRole('list', { name: 'Off' }))
    expect(off.getByText('Fri 20 Nov · Snoozed')).toBeInTheDocument()
    expect(off.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: /^Past/ })).not.toBeInTheDocument()
  })

  it('opens Past for a link to an alarm in it', async () => {
    payload.alarms.push(pastOne())
    mount({ hash: 'nap' })
    expect(await screen.findByRole('button', { name: 'Past (1)' })).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('alarm-nap')).toBeVisible()
  })

  describe('a link to an alarm (#id)', () => {
    const seen = vi.fn()
    beforeEach(() => { seen.mockClear(); Element.prototype.scrollIntoView = function scrollIntoView() { seen(this.id) } })
    afterEach(() => { delete (Element.prototype as Partial<Element>).scrollIntoView })
    const page = (hash: string | null, house: HomeSnapshot | null = snapshot()) =>
      <AlarmsView snapshot={house} rings={{}} changed={0} hash={hash} connected onBack={() => {}} onOpen={() => {}} onAuthError={() => {}} />

    it('scrolls to it under Past, whichever of the list and the house comes last', async () => {
      payload.alarms.push(pastOne())
      let answer = (_: AlarmsPayload) => {}
      api.listAlarms.mockImplementationOnce(() => new Promise((ok) => { answer = ok }))
      render(page('nap'))
      expect(seen).not.toHaveBeenCalled()
      await act(async () => answer(structuredClone(payload)))
      expect(seen.mock.calls).toEqual([['alarm-nap']])
      cleanup()
      seen.mockClear()
      const { rerender } = render(page('nap', null))
      await screen.findByRole('list', { name: 'Past' })
      expect(seen).not.toHaveBeenCalled()
      rerender(page('nap'))
      expect(seen.mock.calls).toEqual([['alarm-nap']])
    })

    it('scrolls to one opened on a page already showing, once per link, and Past can be folded again', async () => {
      payload.alarms.push(pastOne())
      const { rerender } = render(page('work'))
      await waitFor(() => expect(seen.mock.calls).toEqual([['alarm-work']]))
      rerender(page('nap'))
      expect(seen.mock.calls).toEqual([['alarm-work'], ['alarm-nap']])
      const fold = screen.getByRole('button', { name: 'Past (1)' })
      fireEvent.click(fold)
      rerender(page('nap', snapshot()))
      expect(fold).toHaveAttribute('aria-expanded', 'false')
      rerender(page(null))
      rerender(page('nap'))
      expect(fold).toHaveAttribute('aria-expanded', 'true')
      expect(seen.mock.calls).toEqual([['alarm-work'], ['alarm-nap'], ['alarm-nap']])
    })

    it('waits for one the list does not have yet', async () => {
      const { rerender } = render(page('nap'))
      await screen.findByRole('region', { name: 'Next alarm' })
      expect(seen).not.toHaveBeenCalled()
      payload.alarms.push(pastOne())
      rerender(<AlarmsView snapshot={snapshot()} rings={{}} changed={1} hash="nap" connected onBack={() => {}} onOpen={() => {}} onAuthError={() => {}} />)
      await waitFor(() => expect(seen.mock.calls).toEqual([['alarm-nap']]))
    })
  })

  describe('the keyboard', () => {
    const press = (el: HTMLElement) => { el.focus(); fireEvent.click(el) }
    // The bridge says when a saved alarm rings next; the list read after it agrees.
    const saves = (nextAt: string | null) => api.saveAlarm.mockImplementationOnce(async (id, spec) => {
      const i = payload.alarms.findIndex((a) => a.id === id)
      payload.alarms[i] = view({ ...specOf(payload.alarms[i]), ...spec }, nextAt)
      return { alarm: payload.alarms[i], created: false, synced: true }
    })

    it('follows an alarm set again out of Past, to the row and not to the button that skips its ring', async () => {
      payload.alarms.push(pastOne())
      saves('2026-11-27T19:00:00Z')
      mount({ hash: 'nap' })
      press(await screen.findByRole('button', { name: 'Set 2:00 PM, Nap again' }))
      const next = within(screen.getByRole('region', { name: 'Next alarm' }))
      await waitFor(() => expect(next.getByRole('button', { name: /^2:00 PM, Today/ })).toHaveFocus())
      expect(toasts).toHaveBeenCalledWith('Alarm set for today at 2:00 PM', 'success')
    })

    it('stays on a switch whose row moves, and goes to Past when the row is folded away there', async () => {
      payload.alarms.push({ ...pastOne(), enabled: true })
      saves(null)
      saves(null)
      mount()
      press(await screen.findByRole('switch', { name: 'Work on' }))
      await waitFor(() => expect(screen.getByRole('switch', { name: 'Work off' })).toHaveFocus())
      expect(within(screen.getByRole('list', { name: 'Off' })).getByRole('switch')).toHaveFocus()
      press(screen.getByRole('switch', { name: 'Nap on' }))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Past (1)' })).toHaveFocus())
    })

    it('is left where he moved it meanwhile', async () => {
      payload.alarms.push(pastOne())
      saves('2026-11-27T19:00:00Z')
      mount({ hash: 'nap' })
      press(await screen.findByRole('button', { name: 'Set 2:00 PM, Nap again' }))
      const elsewhere = screen.getByRole('button', { name: 'New' })
      elsewhere.focus()
      await screen.findByRole('button', { name: /^2:00 PM, Today/ })
      expect(elsewhere).toHaveFocus()
    })
  })

  it('counts the away days: a one-off for one does not lead the page, and setting one says so', async () => {
    payload.away = { value: '2026-12-08' }
    payload.alarms = [view({ id: 'trip', time: '06:30', date: '2026-12-08', label: 'Trip' }, null)]
    mount()
    const on = within(await screen.findByRole('list', { name: 'On' }))
    expect(on.getByText('Tue 8 Dec · Away that day, so it won\'t ring')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Next alarm' })).not.toBeInTheDocument()
    expect(screen.getByText('Nothing rings this week')).toBeInTheDocument()
    cleanup()
    mount({ hash: 'edit-trip' })
    expect(await screen.findByText('Away that day, so it won\'t ring')).toBeInTheDocument()
  })

  it('says why Set again failed and leaves the alarm where it was', async () => {
    payload.alarms.push(pastOne())
    api.saveAlarm.mockRejectedValueOnce(new Error('at most 30 alarms'))
    mount({ hash: 'nap' })
    const button = await screen.findByRole('button', { name: 'Set 2:00 PM, Nap again' })
    fireEvent.click(button)
    await waitFor(() => expect(toasts).toHaveBeenCalledWith('Couldn\'t set it again: at most 30 alarms', 'error'))
    await waitFor(() => expect(button).toBeEnabled())
  })

  it('sets an alarm in three taps: time, days, add', async () => {
    mount()
    const add = await screen.findByRole('form', { name: 'New alarm' })
    fireEvent.change(within(add).getByLabelText('Time'), { target: { value: '07:15' } })
    fireEvent.click(within(add).getByRole('button', { name: 'Every day' }))
    fireEvent.click(within(add).getByRole('button', { name: 'Add alarm' }))
    await waitFor(() => expect(api.saveAlarm).toHaveBeenCalled())
    const [id, spec] = api.saveAlarm.mock.calls[0] as [string | null, Record<string, unknown>]
    expect(id).toBeNull()
    expect(spec).not.toHaveProperty('id')
    expect(spec).toMatchObject({ time: '07:15', days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], date: null, phoneAlert: false, skipAway: true })
  })

  it('refuses what the bridge refuses before a save, in the owner\'s words, next to the days', async () => {
    mount()
    const add = await screen.findByRole('form', { name: 'New alarm' })
    for (const d of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) fireEvent.click(within(add).getByRole('button', { name: d }))
    const alert = within(add).getByRole('alert')
    expect(alert).toHaveTextContent('Pick at least one day, or Once.')
    expect(alert.previousElementSibling).toHaveClass('al-when')
    expect(within(add).getByRole('button', { name: 'Add alarm' })).toBeDisabled()
  })

  it('skips the next ring, with its undo on the row', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: /Skip next/ }))
    await waitFor(() => expect(api.skipNextAlarm).toHaveBeenCalledWith('work', true))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo skip: 6:30 AM, Work' }))
    await waitFor(() => expect(api.skipNextAlarm).toHaveBeenLastCalledWith('work', false))
  })

  it('shows a ringing alarm with Snooze and Dismiss, from the stream', async () => {
    mount({ rings: { work: { id: 'work', state: 'ringing', at: new Date(NOW - 60_000).toISOString(), snoozes: 0 } } })
    const card = await screen.findByRole('alert', { name: 'Work ringing' })
    fireEvent.click(within(card).getByRole('button', { name: 'Snooze 9 min' }))
    await waitFor(() => expect(api.snoozeAlarm).toHaveBeenCalledWith('work'))
    const snoozed = await screen.findByRole('alert', { name: 'Work snoozed' })
    expect(snoozed).toHaveTextContent('Rings again at 10:09 AM')
    fireEvent.click(within(snoozed).getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => expect(api.dismissAlarm).toHaveBeenCalledWith('work'))
    await waitFor(() => expect(screen.queryByRole('alert', { name: /Work/ })).not.toBeInTheDocument())
  })

  it('a backup ring offers only Stop, and Stop clears the card at once', async () => {
    payload.alarms[0] = { ...payload.alarms[0], backupRinging: true }
    mount()
    const card = await screen.findByRole('alert', { name: 'Work ringing' })
    expect(card).toHaveTextContent('Backup ringing')
    expect(within(card).queryByRole('button', { name: /Snooze/ })).not.toBeInTheDocument()
    expect(card).not.toHaveTextContent('Rings again')
    payload.alarms[0] = { ...payload.alarms[0], backupRinging: false }
    const reads = api.listAlarms.mock.calls.length
    fireEvent.click(within(card).getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(api.dismissAlarm).toHaveBeenCalledWith('work'))
    await waitFor(() => expect(screen.queryByRole('alert', { name: /Work/ })).not.toBeInTheDocument())
    await waitFor(() => expect(api.listAlarms.mock.calls.length).toBeGreaterThan(reads), { timeout: 2000 })
  })

  it('edits send only what changed, so a skip set meanwhile stays', async () => {
    mount({ hash: 'edit-work' })
    const form = await screen.findByRole('form', { name: 'Alarm' })
    fireEvent.change(within(form).getByRole('textbox', { name: /Label/ }), { target: { value: 'Office' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveAlarm).toHaveBeenCalled())
    expect(api.saveAlarm.mock.calls[0]).toEqual(['work', { label: 'Office' }])
  })

  it('opened from the push (#id), shows the alarm ringing when its automation fired within the hour', async () => {
    mount({ hash: 'work', lastTriggered: new Date(NOW - 5 * 60_000).toISOString() })
    expect(await screen.findByRole('alert', { name: 'Work ringing' })).toHaveTextContent('from the alert')
    cleanup()
    mount({ hash: null, lastTriggered: new Date(NOW - 5 * 60_000).toISOString() })
    await screen.findByRole('button', { name: /^6:30 AM/ })
    expect(screen.queryByRole('alert', { name: 'Work ringing' })).not.toBeInTheDocument()
  })

  it('edits options under More and saves what changed', async () => {
    const { onOpen } = mount({ hash: 'edit-work' })
    const form = await screen.findByRole('form', { name: 'Alarm' })
    fireEvent.click(within(form).getByRole('button', { name: /More/ }))
    fireEvent.click(within(form).getByRole('radio', { name: 'Spotify' }))
    fireEvent.change(within(form).getByLabelText('Playlist'), { target: { value: 'spotify:playlist:abc' } })
    fireEvent.click(within(form).getByRole('switch', { name: 'Sunrise' }))
    fireEvent.change(within(within(form).getByRole('region', { name: 'Sunrise' })).getByRole('combobox', { name: 'Add lights' }), { target: { value: 'light.bedside' } })
    fireEvent.click(within(form).getByRole('switch', { name: 'Phone alert' }))
    fireEvent.click(within(form).getByRole('switch', { name: 'Skip on away days' }))
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveAlarm).toHaveBeenCalled())
    const [id, spec] = api.saveAlarm.mock.calls[0] as [string, Record<string, unknown>]
    expect(id).toBe('work')
    expect(spec).toEqual({
      sound: { kind: 'spotify', playlist: 'spotify:playlist:abc' },
      sunrise: { minutes: 20, lights: ['light.bedside'] },
      phoneAlert: true,
      skipAway: false,
    })
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(null))
  })

  it('picks a Spotify playlist from Music Assistant\'s search, or takes a typed URI as it is', async () => {
    mount({ hash: 'edit-work' })
    const form = await screen.findByRole('form', { name: 'Alarm' })
    fireEvent.click(within(form).getByRole('button', { name: /More/ }))
    fireEvent.click(within(form).getByRole('radio', { name: 'Spotify' }))
    fireEvent.change(within(form).getByLabelText('Playlist', { exact: true }), { target: { value: 'spotify:playlist:typed' } })
    await new Promise((r) => setTimeout(r, 450))
    expect(api.searchPlaylists).not.toHaveBeenCalled()
    fireEvent.change(within(form).getByLabelText('Playlist', { exact: true }), { target: { value: 'morning' } })
    const hits = await screen.findByRole('listbox', { name: 'Playlists for morning' })
    await within(hits).findByRole('option', {}, { timeout: 2000 })
    expect(api.searchPlaylists).toHaveBeenCalledWith('morning')
    expect(within(hits).getAllByRole('option').map((o) => o.textContent)).toEqual(['Morning mixspotify://playlist/m1'])
    fireEvent.click(within(hits).getByRole('option'))
    expect(within(form).getByLabelText('Playlist', { exact: true })).toHaveValue('spotify://playlist/m1')
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.saveAlarm).toHaveBeenCalled())
    expect((api.saveAlarm.mock.calls[0] as [string, Record<string, unknown>])[1].sound).toEqual({ kind: 'spotify', playlist: 'spotify://playlist/m1' })
  })

  it('an error inside More shows on its header while it is folded away', async () => {
    mount({ hash: 'edit-work' })
    const form = await screen.findByRole('form', { name: 'Alarm' })
    fireEvent.click(within(form).getByRole('button', { name: /^More/ }))
    fireEvent.click(within(form).getByRole('radio', { name: 'Spotify' }))
    expect(within(form).getByRole('region', { name: 'Sound' })).toHaveTextContent('Pick a playlist, or paste its Spotify URI.')
    fireEvent.click(within(form).getByRole('button', { name: /^More/ }))
    expect(within(form).queryByRole('region', { name: 'Sound' })).not.toBeInTheDocument()
    expect(within(form).getByRole('button', { name: /^More/ })).toHaveTextContent('Pick a playlist, or paste its Spotify URI.')
  })

  it('reads the list again when the tab is shown again', async () => {
    mount()
    await screen.findByRole('button', { name: /^6:30 AM/ })
    const reads = api.listAlarms.mock.calls.length
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => expect(api.listAlarms.mock.calls.length).toBe(reads + 1))
  })

  it('tests the backup ring from the alarm settings', async () => {
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Test backup ring' }))
    expect(await screen.findByText('The satellite is ringing for 15 s.')).toBeInTheDocument()
  })
})

describe('alarm events on the live stream', () => {
  it('keeps each alarm\'s last ring and counts edits, and a new snapshot keeps them', () => {
    let s = applyHomeEvent(EMPTY_STATE, { type: 'alarm', data: { alarm: { id: 'work', state: 'ringing', at: '2026-11-27T11:30:00Z', snoozes: 0 } } })
    expect(s.rings?.work.state).toBe('ringing')
    s = applyHomeEvent(s, { type: 'alarm', data: { alarm: { id: 'work', state: 'nonsense' as 'ringing', at: 'x', snoozes: 0 } } })
    expect(s.rings?.work.state).toBe('ringing')
    s = applyHomeEvent(s, { type: 'snapshot', data: snapshot() })
    s = applyHomeEvent(s, { type: 'health', data: snapshot().health })
    expect(s.rings?.work.state).toBe('ringing')
    s = applyHomeEvent(s, { type: 'alarms', data: { alarms: [], nextAlarm: { id: 'work', label: 'Work', at: '2026-11-30T11:30:00Z' } } })
    expect(s.rings?.work.state).toBe('ringing')
    expect(s.alarmsChanged).toBe(1)
    expect(s.snapshot?.nextAlarm?.id).toBe('work')
  })
})
