import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import CliproxyView from './CliproxyView'
import * as toast from '../toast'

const refresh = vi.fn()
vi.mock('../useAiUsageLive', () => ({ useAiUsageLive: () => ({ forceRefresh: refresh }) }))
vi.mock('./pool/QuotaGraphs', () => ({ QuotaGraphs: () => null }))

const name = 'work.json'
const email = 'work@example.org'
const post = vi.fn()
vi.mock('../toast', () => ({ pushToast: vi.fn(), dismissToast: vi.fn() }))
const say = vi.mocked(toast.pushToast)
const dismiss = vi.mocked(toast.dismissToast)

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(false)
  // jsdom has dialog elements without the modal methods.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  say.mockReturnValue(42)
  dismiss.mockImplementation(() => {})
  post.mockResolvedValue(Response.json({ ok: true }))
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function show(overrides = {}) {
  const account = {
    id: 'claude:proxy:work.json', name, email, backend: 'claude', state: 'ok', meters: [],
    cooldowns: [{ scope: 'model', model: 'example', until: Date.now() + 60000 }], ...overrides,
  }
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
    if (init?.method === 'POST') return post(path, JSON.parse(String(init.body)))
    if (path.startsWith('/api/cliproxy/grants?')) return Response.json({
      eligible: true, grantId: 'g1', left: 1, pending: post.mock.calls.length ? { grantId: 'g1' } : null,
    })
    return Response.json({ configured: true, reachable: true, accounts: [account] })
  }))
  render(<CliproxyView onAuthError={() => {}} onNavigate={() => {}} />)
}

async function click(label: string) {
  fireEvent.click(await screen.findByRole('button', { name: label }))
}

function confirm(label: string) {
  const dialog = screen.getByRole('dialog', { name: label + '?' })
  expect(window.confirm).not.toHaveBeenCalled()
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(within(dialog).getByRole('button', { name: label }))
}

it('confirms a model cooldown in the app and reports progress and the result below the graphs', async () => {
  let resolve!: (value: Response) => void
  post.mockReturnValue(new Promise<Response>((done) => { resolve = done }))
  show()
  await click('Reset cooldown')
  expect(screen.getByRole('dialog')).toHaveTextContent(email)
  await click('Cancel')
  expect(post).not.toHaveBeenCalled()
  await click('Reset cooldown')
  confirm('Reset cooldown')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(post).toHaveBeenCalledWith('/api/cliproxy/accounts/cooldown', { name })
  expect(say).toHaveBeenCalledWith(expect.stringContaining(email), 'info', { duration: 0 })
  expect(screen.getByRole('button', { name: 'Reset cooldown' })).toBeDisabled()
  expect(screen.getByRole('switch')).toBeDisabled()
  resolve(Response.json({ ok: true }))
  await waitFor(() => expect(dismiss).toHaveBeenCalledWith(42))
  expect(say).toHaveBeenCalledWith(expect.stringContaining('Provider limits still apply'), 'success', expect.anything())
  expect(screen.getByRole('switch')).toBeEnabled()
})

it('reports a rejection and leaves the account available for retry', async () => {
  post.mockResolvedValue(Response.json({ error: 'This login is not cooling down.' }, { status: 409 }))
  show()
  await click('Reset cooldown')
  confirm('Reset cooldown')
  await waitFor(() => expect(say).toHaveBeenCalledWith('This login is not cooling down.', 'error', expect.anything()))
  expect(screen.getByRole('switch')).toBeEnabled()
})

it.each([
  ['More actions', 'Refresh login token', 'Refresh login token', 'accounts/refresh', { name }],
  ['More actions', 'Delete…', 'Delete login', 'accounts/delete', { name }],
  ['More proxy actions', 'Refresh login tokens', 'Refresh login tokens', 'accounts/refresh', { all: true }],
])('waits for confirmation for %s → %s', async (menu, item, action, route, body) => {
  show()
  post.mockResolvedValue(Response.json({ ok: true, results: [{ ok: true }] }))
  await click(menu)
  await click(item)
  confirm(action)
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/cliproxy/' + route, body))
  expect(post).toHaveBeenCalledTimes(1)
})

it.each([
  ['claude', 'Use reset grant', 'grants/claim', { name, grantId: 'g1' }],
  ['codex', 'Use reset credit', 'credits/consume', { name }],
])('keeps %s reset spending behind explicit confirmation', async (backend, action, route, body) => {
  show({ backend, state: 'limited', resetCredits: 2 })
  post.mockResolvedValue(Response.json({ result: 'unknown' }))
  await click('Use one')
  confirm(action)
  await waitFor(() => expect(say).toHaveBeenCalledWith(expect.stringContaining('Check usage'), 'error', expect.anything()))
  expect(post).toHaveBeenCalledWith('/api/cliproxy/' + route, body)
  if (backend === 'claude') {
    await click('Try again')
    expect(screen.getByRole('dialog')).toHaveTextContent('reuses the same request')
    await click('Cancel')
    expect(post).toHaveBeenCalledTimes(1)
  }
})

it('keeps the edited values when saving fails', async () => {
  show()
  post.mockResolvedValue(Response.json({ error: 'Try again' }, { status: 503 }))
  await click('More actions')
  await click('Edit…')
  fireEvent.change(screen.getByLabelText(/Priority/), { target: { value: '8' } })
  await click('Save')
  await waitFor(() => expect(say).toHaveBeenCalledWith('Try again', 'error', expect.anything()))
  expect(screen.getByLabelText(/Priority/)).toHaveValue('8')
})

it('reports when usage refresh returns a stale snapshot', async () => {
  show()
  refresh.mockResolvedValue({ proxy: { reachable: false, error: 'Offline' } })
  await click('Refresh usage')
  await waitFor(() => expect(say).toHaveBeenCalledWith('Offline', 'error', expect.anything()))
})

it('reports a failed provider read even when the proxy is reachable', async () => {
  show()
  refresh.mockResolvedValue({ ok: true, proxy: { reachable: true }, accounts: [
    { source: 'cliproxy', displayName: email, activeError: 'HTTP 503' },
    { source: 'cliproxy', disabled: true, activeError: 'disabled' },
  ] })
  await click('Refresh usage')
  await waitFor(() => expect(say).toHaveBeenCalledWith(expect.stringContaining(email), 'error', expect.anything()))
})

it('keeps the result of a switch when an older poll finishes late', async () => {
  const intervals = vi.spyOn(window, 'setInterval')
  show()
  const toggle = await screen.findByRole('switch')
  const poll = intervals.mock.calls.find(([, delay]) => delay === 30_000)![0] as () => Promise<void>
  let resolve!: (value: Response) => void
  const overview = (disabled: boolean) => Response.json({ configured: true, reachable: true, accounts: [
    { id: 'claude:proxy:work.json', name, email, backend: 'claude', state: disabled ? 'disabled' : 'ok', disabled },
  ] })
  vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done }))
  const pending = poll()
  fireEvent.click(toggle)
  expect(post).toHaveBeenCalledWith('/api/cliproxy/accounts/status', { name, disabled: true })
  vi.mocked(fetch).mockResolvedValueOnce(overview(true))
  await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
  resolve(overview(false))
  await pending
  expect(toggle).toHaveAttribute('aria-checked', 'false')
})
