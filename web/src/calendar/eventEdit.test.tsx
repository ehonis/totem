// @vitest-environment jsdom
// Editing a timed event sends exact times: the bridge may be in another time zone, and
// changing only the title must not move the event.
import React from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import CalendarView from '../components/CalendarView'

let tz: string | undefined
beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'America/New_York' })
afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz })

let event: any
let sent: any
beforeEach(() => {
  localStorage.setItem('totem.calendar.view', 'agenda')
  sent = null
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') { sent = JSON.parse(String(init.body)); return json({ event: { ...event, ...sent } }) }
    return json(String(url).includes('/api/away') ? { spans: [] } : { events: [event], errors: [] })
  })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear() })

async function save(on: string, times: Record<string, string>, change: () => void) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(on) })
  event = { id: 'normal:e1', account: 'normal', title: 'Dentist', location: '', description: '', htmlLink: '', allDay: false, ...times }
  render(<CalendarView onAuthError={() => {}} />)
  fireEvent.click(await screen.findByRole('button', { name: /^Dentist/ }))
  change()
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
  await waitFor(() => expect(sent).not.toBeNull())
  return [sent.start, sent.end]
}
const retitle = () => fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Dentist, 2nd floor' } })
const setStart = (value: string) => fireEvent.change(screen.getByLabelText('Starts'), { target: { value } })

test('changing only the title sends the same instants', async () => {
  expect(await save('2026-07-10T12:00:00Z', { start: '2026-07-10T14:30:05-04:00', end: '2026-07-10T14:30:55-04:00' }, retitle))
    .toEqual(['2026-07-10T18:30:05.000Z', '2026-07-10T18:30:55.000Z'])
})

test('a changed time is this device\'s clock on that day, across a clock change', async () => {
  // Moved from Saturday (EST) to Sunday 2026-03-08, after the clocks went forward.
  expect((await save('2026-03-07T12:00:00Z', { start: '2026-03-07T09:00:00-05:00', end: '2026-03-08T11:00:00-04:00' }, () => setStart('2026-03-08T09:00')))[0])
    .toBe('2026-03-08T13:00:00.000Z')
})

test('an untouched time in the hour that happens twice keeps its own hour', async () => {
  // The second 1:30 on 2026-11-01, which the form can only show as 01:30.
  expect(await save('2026-11-01T04:30:00Z', { start: '2026-11-01T01:30:00-05:00', end: '2026-11-01T02:30:00-05:00' }, retitle))
    .toEqual(['2026-11-01T06:30:00.000Z', '2026-11-01T07:30:00.000Z'])
})

test('one end changed inside that hour stays in it, after the start', async () => {
  expect(await save('2026-11-01T04:30:00Z', { start: '2026-11-01T01:10:00-05:00', end: '2026-11-01T01:40:00-05:00' }, () => fireEvent.change(screen.getByLabelText('Ends'), { target: { value: '2026-11-01T01:50' } })))
    .toEqual(['2026-11-01T06:10:00.000Z', '2026-11-01T06:50:00.000Z'])
})

test('all-day events still send plain dates', async () => {
  expect(await save('2026-07-10T12:00:00Z', { start: '2026-07-10', end: '2026-07-11', allDay: true } as any, retitle))
    .toEqual(['2026-07-10', '2026-07-11'])
})

test('an all-day event given a time starts on this device\'s clock', async () => {
  expect((await save('2026-07-10T12:00:00Z', { start: '2026-07-10', end: '2026-07-11', allDay: true } as any, () => { fireEvent.click(screen.getByLabelText('All day')); setStart('2026-07-10T00:00') }))[0])
    .toBe('2026-07-10T04:00:00.000Z')
})
