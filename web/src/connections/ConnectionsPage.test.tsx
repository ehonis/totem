// Settings → Connections as a page (components/McpSettingsView.tsx) inside the Settings
// dialog: one search over every section, and rows that speak only when they need you.
// The bridge is a fake fetch.
import React, { useState } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsView from '../components/SettingsView'
import { useToasts } from '../toast'
import { bridgeAnswers, CONNECTIONS } from './fixtures'

let answers: Record<string, any>
let posts: { path: string; body: any }[]
const closed = vi.fn()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  answers = bridgeAnswers()
  posts = []
  closed.mockClear()
  window.open = vi.fn(() => null)
  Element.prototype.scrollTo = vi.fn() as any // jsdom has none
  vi.stubGlobal('fetch', vi.fn(async (input: any, init: any = {}) => {
    const path = new URL(String(input?.url || input), 'http://totem.test').pathname
    if ((init.method || 'GET') !== 'GET') posts.push({ path, body: init.body ? JSON.parse(init.body) : null })
    const a = answers[path]
    if (a instanceof Error) return json({ error: a.message }, 500)
    return a === undefined ? json({ error: 'not found' }, 404) : json(typeof a === 'function' ? a() : a)
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

/** Settings with the address bar's part played: a jump comes back as the section to land on. */
function Settings() {
  const [hash, setHash] = useState<string | undefined>()
  return <SettingsView narrow={false} onAuthError={vi.fn()} subTab="connections" scrollTo={hash} onSubTab={(_, h) => setHash(h || undefined)} onClose={closed} />
}

async function open() {
  render(<Settings />)
  // Everything the search looks through has answered.
  await screen.findByText('Krakatoa')
  await screen.findByText('Figma')
  await screen.findByText('News')
  await screen.findByText('Strava')
  return screen.getByRole('searchbox', { name: 'Search connections' })
}
const sections = () => screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent)

describe('the search', () => {
  it('filters every section at once, by name, id and host', async () => {
    const user = userEvent.setup()
    const box = await open()
    expect(sections()).toEqual(expect.arrayContaining(['Data sources', 'MCP servers', 'Accounts', 'Built-in data', 'Claude tools', 'Add a connection']))

    for (const [query, section, row] of [
      ['weather', 'Data sources', 'Weather'], ['wiki.example.com', 'MCP servers', 'Team wiki'], ['team-wiki', 'MCP servers', 'Team wiki'],
      ['strava', 'Accounts', 'Strava'], ['figma', 'Claude tools', 'Figma'], ['mcp.canva.com', 'Add a connection', 'Canva'],
    ]) {
      await user.clear(box)
      await user.type(box, query)
      await waitFor(() => expect(sections(), query).toEqual([section]))
      expect(screen.getByText(row)).toBeVisible()
      expect(screen.getByText('1 match')).toBeInTheDocument()
    }
    await user.clear(box)
    await user.type(box, 'google')
    expect(sections()).toEqual(['Accounts', 'Built-in data'])
  })

  it('"/" focuses it, and Escape empties it before it closes Settings', async () => {
    const user = userEvent.setup()
    const box = await open()
    await user.keyboard('/')
    expect(box).toHaveFocus()
    expect(box).toHaveValue('')
    await user.type(box, 'canva')
    await user.keyboard('{Escape}')
    expect(box).toHaveValue('')
    expect(closed).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(closed).toHaveBeenCalled()
  })

  it('gives way to a jump from the Settings search, the same one twice too', async () => {
    const user = userEvent.setup()
    const box = await open()
    const landed: string[] = []
    Element.prototype.scrollIntoView = vi.fn(function (this: Element) { if (!this.closest('[hidden]')) landed.push(this.id) })
    for (const [filter, setting, id] of [['notion', 'weather', 'conn-data'], ['notion', 'weather', 'conn-data'], ['weather', 'gmail', 'conn-accounts'], ['weather', 'home assistant', 'home-assistant']]) {
      await user.clear(box)
      await user.type(box, filter)
      await waitFor(() => expect(document.getElementById(id)!.closest('[hidden]')).not.toBeNull())
      landed.length = 0
      await user.type(screen.getByRole('combobox', { name: 'Search settings' }), `${setting}{Enter}`)
      await waitFor(() => expect(landed).toContain(id))
      expect(box).toHaveValue('')
    }
  })

  it('offers a custom server when nothing matches, filled from what was typed', async () => {
    const user = userEvent.setup()
    const box = await open()
    await user.type(box, 'mcp.acme.com')
    expect(sections()).toEqual([])
    expect(screen.getByText('Nothing matches “mcp.acme.com”.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add it as a custom server' }))
    expect(screen.getByLabelText(/^ID/)).toHaveValue('acme')
    expect(screen.getByLabelText(/^ID/)).toHaveFocus()
    expect(screen.getByLabelText('Endpoint URL')).toHaveValue('https://mcp.acme.com')
    expect(box).toHaveValue('')
  })

  it('does not say nothing matches while part of the page is still loading', async () => {
    const user = userEvent.setup()
    answers['/api/mcp/gateway/status'] = () => new Promise(() => {})
    vi.stubGlobal('fetch', ((real) => (input: any, init: any) => (String(input?.url || input).includes('/gateway/status') ? new Promise(() => {}) : real(input, init)))(fetch))
    const box = await open()
    await user.type(box, 'zzz')
    expect(screen.getByText('Still checking your connections…')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing matches/)).toBeNull()
  })
})

describe('what a row says', () => {
  it('names a server by its name, and says a state only when it needs attention', async () => {
    await open()
    const list = document.getElementById('conn-mcp')!
    await waitFor(() => expect(within(list).getByText(/^12 tools/)).toBeInTheDocument())
    expect(within(list).getByText('Team wiki')).toBeInTheDocument()
    expect(within(list).getByRole('button', { name: /^Sign in to Vercel/ })).toBeInTheDocument()
    expect(within(list).getByText('Off')).toBeInTheDocument()
    expect(document.querySelector('.connections-view')!.textContent).not.toMatch(/\bLive\b|\bConnected\b|krakatoa ·|this Linux box/)
  })

  it('says it could not load, not that MCP is off', async () => {
    const user = userEvent.setup()
    answers['/api/mcp'] = new Error('The file is locked')
    render(<SettingsView narrow={false} onAuthError={vi.fn()} subTab="connections" onSubTab={vi.fn()} onClose={closed} />)
    expect(await screen.findByText('Totem couldn’t load your connections.')).toBeInTheDocument()
    expect(screen.queryByText(/MCP is off/)).toBeNull()
    answers['/api/mcp'] = bridgeAnswers()['/api/mcp']
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Krakatoa')).toBeInTheDocument()
  })
})

/** What a refused change is said in (the app's own toasts need a browser's layout). */
const Toasts = () => <>{useToasts().map((t) => <p key={t.id}>{t.text}</p>)}</>

describe('loading a server\'s tools on demand', () => {
  it('is a switch in the row, saved as it is flipped, and put back when it is refused', async () => {
    const user = userEvent.setup()
    const saying = (onDemand: boolean) => ({ ...bridgeAnswers()['/api/mcp'], connections: CONNECTIONS.map((c) => (c.id === 'krakatoa' ? { ...c, onDemand } : c)) })
    answers['/api/mcp'] = saying(false)
    answers['/api/mcp/on-demand'] = saying(true)
    await open()
    render(<Toasts />)
    await user.click(screen.getByRole('button', { name: /^Krakatoa/ }))
    const toggle = await screen.findByRole('switch', { name: 'Load tools on demand' })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    await waitFor(() => expect(toggle).toBeChecked())
    await waitFor(() => expect(toggle).toBeEnabled())
    expect(posts).toEqual([{ path: '/api/mcp/on-demand', body: { id: 'krakatoa', onDemand: true } }])

    answers['/api/mcp/on-demand'] = new Error('The file is locked')
    await user.click(toggle)
    expect(await screen.findByText('The file is locked')).toBeInTheDocument()
    expect(toggle).toBeChecked()
  })

  it('is left out when the bridge says nothing of it, and while the server is off', async () => {
    const user = userEvent.setup()
    answers['/api/mcp'] = { ...answers['/api/mcp'], connections: CONNECTIONS.map((c) => (c.id === 'team-wiki' ? { ...c, onDemand: false } : c)) }
    await open()
    for (const [name, id] of [[/^Krakatoa/, 'krakatoa'], [/^Team wiki/, 'team-wiki']] as const) {
      await user.click(screen.getByRole('button', { name }))
      expect(document.querySelector(`[data-conn-row="${id}"]`)).toHaveAttribute('aria-expanded', 'true')
      expect(screen.queryByRole('switch', { name: 'Load tools on demand' })).toBeNull()
    }
  })
})

describe('signing in from a row', () => {
  it('opens the dialog, and gives focus back to the row on closing', async () => {
    const user = userEvent.setup()
    answers['/api/mcp/gateway/oauth/start'] = { ok: true, id: 'vercel', authUrl: 'https://vercel.example/authorize', redirectHost: 'localhost', redirectPort: '8787' }
    answers['/api/mcp/gateway/oauth/status'] = { state: 'waiting' }
    await open()
    const button = await screen.findByRole('button', { name: /^Sign in to Vercel/ })
    await user.click(button)
    const dialog = await screen.findByRole('dialog', { name: 'Sign in to Vercel' })
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Open sign-in page' })).toHaveFocus())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Sign in to Vercel' })).toBeNull()
    expect(closed).not.toHaveBeenCalled()
    expect(button).toHaveFocus()
  })

  it('still shows an app found by what it is for once it is added', async () => {
    const user = userEvent.setup()
    const app = answers['/api/mcp/catalog'].catalog.find((a: any) => a.id === 'canva')
    app.description = 'Moodboards'
    answers['/api/mcp/add'] = { ...answers['/api/mcp'], connections: [...answers['/api/mcp'].connections, { id: 'canva', name: 'Canva', transport: 'http', url: 'https://mcp.canva.com/mcp', enabled: true }] }
    answers['/api/mcp/gateway/oauth/start'] = { ok: false, message: 'fetch failed' }
    const box = await open()
    await user.type(box, 'moodboards')
    await user.click(screen.getByRole('button', { name: /^Canva/ }))
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    await screen.findByRole('dialog', { name: 'Couldn’t sign in to Canva' })
    await user.keyboard('{Escape}')
    const row = document.querySelector('[data-conn-row="canva"]')!
    expect(row.closest('[hidden]')).toBeNull()
  })

  it('goes straight to sign-in after adding a catalog app that needs it', async () => {
    const user = userEvent.setup()
    const added = { ...answers['/api/mcp'], connections: [...answers['/api/mcp'].connections, { id: 'canva', name: 'Canva', transport: 'http', url: 'https://mcp.canva.com/mcp', enabled: true }] }
    answers['/api/mcp/add'] = added
    answers['/api/mcp/gateway/oauth/start'] = { ok: true, id: 'canva', authUrl: 'https://canva.example/authorize', redirectHost: 'localhost', redirectPort: '8787' }
    const box = await open()
    await user.type(box, 'canva')
    await user.click(screen.getByRole('button', { name: /^Canva/ }))
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('dialog', { name: 'Sign in to Canva' })).toBeInTheDocument()
    expect(posts.map((p) => p.path)).toEqual(['/api/mcp/add', '/api/mcp/gateway/oauth/start'])
  })
})

describe('adding a Google account', () => {
  const start = async (user: ReturnType<typeof userEvent.setup>, started: object) => {
    answers['/api/gmail/accounts/auth'] = { ok: true, label: 'side', authUrl: 'https://accounts.example/auth', ...started }
    await open()
    await user.click(screen.getByRole('button', { name: /^Gmail/ }))
    await user.type(await screen.findByLabelText('New account label'), 'side')
    await user.click(screen.getByRole('button', { name: 'Add account' }))
    return screen.findByText(/A Google sign-in tab opened for/)
  }
  const two = () => ({ configured: true, accounts: [...bridgeAnswers()['/api/gmail/accounts'].accounts, { label: 'side', email: 'side@example.com', status: 'ok' }] })

  it('takes the pasted address of a localhost page, for the label it was started with', async () => {
    const user = userEvent.setup()
    await start(user, { returns: false, redirectHost: 'localhost', redirectPort: '8787' })
    await user.type(screen.getByLabelText('Address of the page that didn’t open'), 'http://localhost:8787/gmail-oauth/callback?state=s')
    answers['/api/sign-in/finish'] = { ok: true, message: '' }
    answers['/api/gmail/accounts'] = two()
    await user.click(screen.getByRole('button', { name: 'Finish' }))
    expect(await screen.findByDisplayValue('side')).toBeInTheDocument()
    expect(screen.queryByText(/sign-in tab opened/)).toBeNull()
    expect(posts[posts.length - 1]).toEqual({ path: '/api/sign-in/finish', body: { kind: 'gmail', id: 'side', address: 'http://localhost:8787/gmail-oauth/callback?state=s' } })
  })

  it('finishes by itself on the public address, seen on coming back, and leaves a label being typed alone', async () => {
    const user = userEvent.setup()
    const note = await start(user, { returns: true, redirectHost: 'totem.example.com', redirectPort: '443' })
    expect(note).toHaveTextContent('Approve access there, then come back here.')
    const label = screen.getByLabelText('Label for sam@example.com')
    await user.type(label, '-new')
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(label).toHaveValue('home-new'))
    expect(note).toBeInTheDocument()
    answers['/api/gmail/accounts'] = two()
    window.dispatchEvent(new Event('focus'))
    expect(await screen.findByDisplayValue('side')).toBeInTheDocument()
    expect(screen.queryByText(/sign-in tab opened/)).toBeNull()
  })
})
