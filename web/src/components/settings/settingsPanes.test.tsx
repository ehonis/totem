// The Activity, Skills, Notifications, Usage and Providers panes, drawn from a stubbed bridge.
import '@testing-library/jest-dom/vitest'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LogsView from '../LogsView'
import NotificationsSettings from '../NotificationsSettings'
import { openFolds } from '../SettingsView'
import ProvidersView from '../ProvidersView'
import SkillsView from '../SkillsView'
import UsageView from '../UsageView'
import { SettingsFold, SettingsRow } from './ui'
import { useAiUsageLive } from '../../useAiUsageLive'

vi.mock('../../useAiUsageLive', () => ({ useAiUsageLive: vi.fn() }))

type Answer = unknown | ((url: URL, init: RequestInit) => unknown)
let routes: Record<string, Answer>
let sent: { path: string; method: string; body: any }[]

beforeEach(() => {
  routes = {}
  sent = []
  vi.stubGlobal('fetch', vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init.method || 'GET'
    if (method !== 'GET') sent.push({ path: url.pathname, method, body: init.body ? JSON.parse(String(init.body)) : null })
    const answer = routes[url.pathname]
    if (answer === undefined) return new Response('{"error":"nothing here"}', { status: 500, headers: { 'content-type': 'application/json' } })
    const body = typeof answer === 'function' ? await (answer as any)(url, init) : answer
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const noop = () => {}

describe('Activity', () => {
  const at = Date.now()
  const entry = (i: number, over: any = {}) => ({ id: `e${i}`, ts: at - i * 60_000, iso: '', action: 'todo.reorder', actor: 'system', status: 'ok', summary: 'Sorted the list', detail: `{"run":${i}}`, ...over })
  const serve = (entries: any[]) => {
    Object.assign(routes, {
      '/api/logs': { entries, total: entries.length, owner: 'owner' },
      '/api/logs/summary': { count: entries.length, byStatus: {} },
      '/api/approvals': { grants: [] }, '/api/outputs': { outputs: [] }, '/api/runs': { runs: [] },
    })
  }

  it('folds repeats into one row that opens to every one of them', async () => {
    const user = userEvent.setup()
    serve([entry(1), entry(2), entry(3), entry(4, { status: 'error', summary: 'Could not sort', error: 'locked' }), entry(5, { status: 'error', summary: 'Could not sort', error: 'locked' })])
    render(<LogsView />)
    const fold = await screen.findByRole('button', { name: /Sorted the list.*×?3/ })
    expect(screen.getAllByRole('button', { name: /Could not sort.*Failed/ })).toHaveLength(2)
    await user.click(fold)
    const inside = screen.getAllByRole('button', { name: /Sorted the list/ }).slice(1)
    expect(inside).toHaveLength(3)
    await user.click(inside[1])
    expect(screen.getByText(/"run": 2/)).toBeInTheDocument()
    // The newest entry's id is also the fold's own key.
    await user.click(inside[0])
    expect(screen.getByText(/"run": 1/)).toBeInTheDocument()
    await user.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByRole('button', { name: /Sorted the list/ })).toEqual([fold])
  })

  it('says the log could not be read, and reads it again', async () => {
    const user = userEvent.setup()
    render(<LogsView />)
    expect(await screen.findByText(/The log could not be read/)).toBeInTheDocument()
    serve([entry(1)])
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: /Sorted the list/ })).toBeInTheDocument()
  })
})

describe('Skills', () => {
  const skill = (id: string, over: any = {}) => ({ id, name: id, description: `About ${id}`, command: `/${id}`, kind: 'seeded', enabled: true, edited: false, modified: false, usedBy: [], body: 'Do it', variables: [], ...over })

  it('calls only a known edit edited, and a differing copy that may be an old one nothing', async () => {
    routes['/api/skills'] = { skills: [skill('mine', { edited: true, modified: true }), skill('old', { edited: null, modified: true }), skill('same')] }
    render(<SkillsView onAuthError={noop} />)
    await screen.findByText('About mine')
    expect(screen.getAllByText('Edited')).toHaveLength(1)
    expect(within(screen.getByRole('button', { name: /mine/, expanded: false })).getByText('Edited')).toBeInTheDocument()
  })

  it('has New skill above the built-in ones', async () => {
    routes['/api/skills'] = { skills: [skill('built in'), skill('own', { kind: 'custom' })] }
    render(<SkillsView onAuthError={noop} />)
    const builtIn = await screen.findByText('About built in')
    for (const el of [screen.getByRole('button', { name: 'New skill' }), screen.getByText('About own')]) {
      expect(el.compareDocumentPosition(builtIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    }
  })

  it('says the skills could not be loaded, and loads them again', async () => {
    const user = userEvent.setup()
    render(<SkillsView onAuthError={noop} />)
    expect(await screen.findByText('Couldn’t load the skills')).toBeInTheDocument()
    routes['/api/skills'] = { skills: [skill('mine')] }
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('About mine')).toBeInTheDocument()
  })
})

describe('Notifications', () => {
  const device = (id: string, over: any = {}) => ({ id, label: 'iPhone', name: 'iPhone 17', via: 'Totem app 1.2.0', state: 'active', createdAt: 1, lastDeliveredAt: null, lastError: null, dropped: false, ...over })
  const gone = { state: 'expired', dropped: true, lastError: 'http 410' }

  beforeEach(() => {
    routes['/api/push/subscriptions'] = { configured: true, devices: [device('live'), device('quiet', { name: 'Mac', via: 'Chrome' }), device('g1', gone), device('g2', gone)] }
    routes['/api/push/devices/remove-dropped'] = () => {
      routes['/api/push/subscriptions'] = { configured: true, devices: [device('live')] }
      return { ok: true, removed: 2 }
    }
  })

  it('removes the dropped ones only after saying how many', async () => {
    const user = userEvent.setup()
    render(<NotificationsSettings />)
    await user.click(await screen.findByRole('button', { name: 'Remove all…' }))
    const ask = screen.getByRole('alertdialog', { name: 'Remove 2 dropped devices?' })
    expect(sent).toEqual([])
    await user.click(within(ask).getByRole('button', { name: /^Remove/ }))
    await waitFor(() => expect(sent).toEqual([{ path: '/api/push/devices/remove-dropped', method: 'POST', body: { ids: ['g1', 'g2'] } }]))
    await waitFor(() => expect(screen.queryByText(/dropped device/)).toBeNull())
  })

  it('removes nothing when he keeps them', async () => {
    const user = userEvent.setup()
    render(<NotificationsSettings />)
    await user.click(await screen.findByRole('button', { name: 'Remove all…' }))
    await user.click(screen.getByRole('button', { name: 'Keep them' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(sent).toEqual([])
  })

  it('says the list could not be loaded instead of showing none', async () => {
    delete routes['/api/push/subscriptions']
    render(<NotificationsSettings />)
    expect(await screen.findByText('Couldn’t load the devices')).toBeInTheDocument()
    expect(screen.getByText('nothing here')).toBeInTheDocument()
    expect(screen.queryByText('No devices yet')).toBeNull()
    // What was held back failed too, and can be read again on its own.
    expect(await screen.findByText('Couldn’t load what was held back')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(2)
    routes['/api/push/dedupe'] = { settings: { enabled: false, sameStoryScore: 0.6 }, days: 7, suppressed: 0, items: [], categories: {} }
    await userEvent.setup().click(within(screen.getByText('Couldn’t load what was held back').closest<HTMLElement>('[role=alert]')!).getByRole('button'))
    expect(await screen.findByText('0 held back in the last 7 days')).toBeInTheDocument()
    expect(screen.queryByText('Couldn’t load what was held back')).toBeNull()
    expect(screen.getByText('Couldn’t load the devices')).toBeInTheDocument()
  })
})

describe('Usage', () => {
  const live = (data: any, err = '') => vi.mocked(useAiUsageLive).mockReturnValue({ data, err, busy: false, forceRefresh: vi.fn() } as any)
  const login = (id: string, over: any = {}) => ({ id, backend: 'claude', label: id, displayName: `${id}@example.com`, email: `${id}@example.com`, plan: 'Max', status: 'ok', state: 'ok', meters: [{ key: 'five_hour', label: '5-hour limit', remainingPct: 70 }], ...over })
  beforeEach(() => {
    routes['/api/usage'] = { services: [{ id: 'claude', name: 'Claude', priceUsd: 200, usage: {} }] }
    routes['/api/assistant-usage'] = { total: 0 }
  })

  it('shows each email once and no word on a healthy login', async () => {
    live({ ok: true, accounts: [login('a'), login('b', { state: 'limited' })] })
    const { container } = render(<UsageView onAuthError={noop} />)
    await screen.findByText('$200 a month')
    expect(screen.getAllByText(/a@example\.com/)).toHaveLength(1)
    expect([...container.querySelectorAll('.lg-state')].map((el) => el.textContent)).toEqual(['Limited'])
    expect(container.querySelector('#quota')).not.toBeNull()
  })

  it('keeps the readings on screen when a refresh fails, and offers it again', async () => {
    const user = userEvent.setup()
    live({ ok: true, accounts: [login('a')] }, 'HTTP 502')
    render(<UsageView onAuthError={noop} />)
    expect(await screen.findByText('These are the last readings. HTTP 502')).toBeInTheDocument()
    expect(screen.getByText('a@example.com')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(vi.mocked(useAiUsageLive).mock.results.slice(-1)[0].value.forceRefresh).toHaveBeenCalledTimes(1)
    cleanup()
    live(null, 'HTTP 502')
    render(<UsageView onAuthError={noop} />)
    expect(await screen.findByText('The limits could not be read')).toBeInTheDocument()
    expect(screen.queryByText(/last readings/)).toBeNull()
  })

  it('keeps the live readings when activity cannot be read', async () => {
    delete routes['/api/usage']
    live({ ok: true, accounts: [login('a')] })
    render(<UsageView onAuthError={noop} />)
    expect(await screen.findByText(/Activity and subscriptions could not be read/)).toBeInTheDocument()
    expect(screen.getByText('nothing here')).toBeInTheDocument()
    expect(screen.getByText('a@example.com')).toBeInTheDocument()
  })
})

describe('Providers', () => {
  const account = (id: string, over: any = {}) => ({ id, driver: 'claude', name: id, cli: 'claude', installed: true, enabled: true, authenticated: true, ready: true, streaming: true, supportsStreaming: true, authCommand: 'claude', config: {}, homes: {}, auth: [], account: { email: `${id}@example.com`, plan: 'Max' }, ...over })

  it('shows each email once, and a state only on the account that cannot answer', async () => {
    routes['/api/connections'] = { providers: [account('first', { default: true }), account('second', { authenticated: false })], drivers: [] }
    const { container } = render(<ProvidersView onAuthError={noop} />)
    await screen.findByText(/first@example\.com/)
    expect(screen.getAllByText(/first@example\.com/)).toHaveLength(1)
    expect([...container.querySelectorAll('.lg-state')].map((el) => el.textContent)).toEqual(['Not signed in'])
    fireEvent.click(screen.getByRole('button', { name: /^second/ }))
    expect(screen.getAllByText(/second@example\.com/)).toHaveLength(1)
  })

  it('says the accounts could not be loaded, never that there are none', async () => {
    const user = userEvent.setup()
    render(<ProvidersView onAuthError={noop} />)
    expect(await screen.findByText('Couldn’t load the accounts')).toBeInTheDocument()
    expect(screen.queryByText(/No agent CLIs/)).toBeNull()
    routes['/api/connections'] = { providers: [account('first', { default: true })], drivers: [] }
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/first@example\.com/)).toBeInTheDocument()
  })
})

it('a search hit inside a fold opens every fold around it, and no other', () => {
  render(
    <>
      <SettingsFold title="Outer"><SettingsFold title="Inner"><SettingsRow id="hit" title="Found" /></SettingsFold></SettingsFold>
      <SettingsFold title="Other"><SettingsRow title="Elsewhere" /></SettingsFold>
    </>,
  )
  openFolds(document.getElementById('hit')!)
  expect([...document.querySelectorAll('details')].map((d) => [d.querySelector('strong')!.textContent, d.open])).toEqual([['Outer', true], ['Inner', true], ['Other', false]])
})
