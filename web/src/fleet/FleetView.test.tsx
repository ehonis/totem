import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FleetDeviceDetail, FleetStatus } from './api'
import FleetView from './FleetView'

const GB = 2 ** 30
const NOW = Date.now()
const mem = { total: 32 * GB, used: 24 * GB, swapTotal: 0, swapUsed: 0 }
const device: FleetDeviceDetail = {
  id: 'bench', name: 'Workbench', hostname: 'bench', platform: 'linux', os: 'Debian 13', cpuModel: 'Desktop processor', cores: 2,
  local: false, online: true, lastSeen: NOW, bootedAt: NOW - 3 * 86400e3,
  uptime: { pct24h: 100, pct7d: 99.8, pct30d: 97.25, since: NOW - 30 * 86400e3 },
  health: { level: 'warn', issues: [{ level: 'warn', text: 'Memory is high' }] },
  now: { cpu: 41.6, load: [1.5, 1.25, 1], mem, temps: { cpu: 54 }, watts: 186.4, measured: 'partial', net: { rxBps: 0, txBps: 0 } },
  power: { note: null, parts: null, model: null, overrides: { baseWatts: null, efficiency: null } },
  energy: { avgWatts: 170, todayKwh: 2.2, todayCost: 0.39, monthKwh: 102, monthCost: 17.48, projectedMonthKwh: 136, projectedMonthCost: 23.25, projectedYearCost: 279 },
  series: [{ t: NOW - 30e3, cpu: 40, mem: 75, w: 180, rx: 0, tx: 0 }, { t: NOW, cpu: 41.6, mem: 75, w: 186.4, rx: 0, tx: 0 }], hidden: false,
  daily: [{ day: '2026-04-01', kwh: 2.2, upPct: 100 }],
  detail: {
    at: NOW, cpu: { total: 41.6, cores: [63, 20], load: [1.5, 1.25, 1] }, memory: mem,
    disks: [{ mount: '/', device: '/dev/sda1', fs: 'ext4', size: 500 * GB, used: 200 * GB }],
    net: { rxBps: 0, txBps: 0, rxTotal: GB, txTotal: GB }, temps: { cpu: 54 }, fans: [], gpu: null,
    processes: [{ pid: 4242, ppid: 1, name: 'node', cmd: 'node server.ts --port 1', user: 'sam', cpu: 12.5, mem: GB, memPct: 3 }],
  },
}
const status: FleetStatus = {
  enabled: true, zip: null, rate: { centsPerKwh: 17.42, source: 'us', state: null, asOf: null }, devices: [device],
  totals: { watts: 186.4, todayCost: 0.39, monthCost: 17.48, projectedMonthCost: 23.25, projectedYearCost: 279 },
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const show = (deviceId: string | null, answer: (url: string) => Response = (url) => Response.json(url.includes('/devices/') ? device : status)) => {
  vi.stubGlobal('fetch', async (url: string) => answer(String(url)))
  return render(<FleetView onAuthError={vi.fn()} deviceId={deviceId} onOpen={vi.fn()} />)
}
/** What a figure says under its label: "Today" → "$0.39". */
const figure = (root: HTMLElement, label: string) => within(root).getByText(label).parentElement!.querySelector('b')!.textContent

it('shows each figure the bridge sent, under a plain label', async () => {
  show(null)
  const all = await screen.findByRole('region', { name: 'All machines' })
  expect(['Drawing now', 'Today', 'This month', 'Projected month', 'Projected year'].map((l) => figure(all, l)))
    .toEqual(['186 W', '$0.39', '$17', '$23', '$279'])
  const card = screen.getByRole('button', { name: /Workbench/ })
  expect(['CPU', 'Memory', 'Up, 24 hours', '7 days', '30 days', 'Now', 'Today', 'This month', 'Projected month'].map((l) => figure(card, l)))
    .toEqual(['42%', '75%', '100.0%', '99.8%', '97.3%', '186 W', '$0.39', '$17', '$23'])
  expect(card).toHaveTextContent('Memory is high')
  expect(screen.getByText('Costs are estimates at 17.42¢/kWh, US average.')).toBeInTheDocument()
})

it('names every panel and column of a machine in sentence case', async () => {
  show('bench')
  expect(await screen.findByRole('heading', { name: 'Processes' })).toBeInTheDocument()
  const words = [...screen.getAllByRole('heading', { level: 2 }), ...screen.getAllByRole('columnheader')].map((e) => e.textContent!.trim())
  expect(words).toEqual(expect.arrayContaining(['CPU', 'Memory', 'Disks and network', 'Uptime', 'Power', 'Energy', 'PID', 'Program', 'User']))
  for (const w of words) expect(w).toMatch(/^[A-Z]/)
  expect(screen.getByText('4242')).toBeInTheDocument()
  expect(screen.getByText('--port 1', { exact: false })).toBeInTheDocument()
})

it('says when Fleet cannot be read, and keeps no spinner beside it', async () => {
  show(null, () => new Response(JSON.stringify({ error: 'The bridge is restarting.' }), { status: 503, headers: { 'content-type': 'application/json' } }))
  expect(await screen.findByText(/bridge is restarting/)).toBeInTheDocument()
  expect(screen.queryByText('Reading machines…')).toBeNull()
})

const laptop: FleetDeviceDetail = { ...device, id: 'laptop', name: 'Work laptop', temporary: true, health: { level: 'ok', issues: [] } }
const gone: FleetDeviceDetail = { ...laptop, online: false, now: null, lastSeen: NOW - 3 * 3600e3, health: { level: 'absent', issues: [] } }
const fleetOf = (...devices: FleetDeviceDetail[]) => (url: string) => Response.json(url.includes('/devices/') ? devices[devices.length - 1] : { ...status, devices })

it('gives a connected temporary machine a labelled card without uptime percentages', async () => {
  show(null, fleetOf(device, laptop))
  const card = await screen.findByRole('button', { name: /Work laptop/ })
  expect(within(card).getByText('Temporary')).toBeInTheDocument()
  expect(within(card).queryByText('Up, 24 hours')).toBeNull()
  expect(figure(card, 'Now')).toBe('186 W')
  expect(within(screen.getByRole('button', { name: /Workbench/ })).queryByText('Temporary')).toBeNull()
  expect(screen.queryByText(/Not connected/)).toBeNull()
})

it('takes a temporary machine off the grid while it is away, and links its page; hidden wins', async () => {
  show(null, fleetOf(device, gone, { ...gone, id: 'old', name: 'Old laptop', hidden: true }))
  await screen.findByRole('button', { name: /Workbench/ })
  expect(document.querySelectorAll('.fl-card')).toHaveLength(1)
  expect([...document.querySelectorAll('.fl-hidden')].map((e) => e.textContent)).toEqual(['Not connected: Work laptop', 'Hidden: Old laptop'])
  expect(document.body).not.toHaveTextContent(/Offline|last seen/)
})

it('marks a machine temporary from its page, which never calls it offline', async () => {
  const puts: unknown[] = []
  let now: FleetDeviceDetail = { ...gone, temporary: false, health: { level: 'down', issues: [{ level: 'down', text: 'Not reporting' }] } }
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); now = gone }
    return Response.json(String(url).includes('/devices/') ? now : { ...status, devices: [now] })
  })
  render(<FleetView onAuthError={vi.fn()} deviceId="laptop" onOpen={vi.fn()} />)
  const toggle = await screen.findByRole('switch', { name: 'Temporary' })
  expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(screen.getByText('Last 7 days')).toBeInTheDocument()
  fireEvent.click(toggle)
  expect(await screen.findByText('Last seen 3h 0m ago')).toBeInTheDocument()
  expect(toggle).toHaveAttribute('aria-checked', 'true')
  expect(puts).toEqual([{ temporary: true }])
  expect(screen.queryByText('Last 7 days')).toBeNull()
  expect(document.body).not.toHaveTextContent(/Offline|Not reporting/)
})
