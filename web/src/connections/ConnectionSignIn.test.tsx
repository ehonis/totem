// The sign-in dialog, step by step. The bridge is a fake fetch, polled every 2 s.
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConnectionSignIn from './ConnectionSignIn'

const STARTED = { ok: true, id: 'vercel', authUrl: 'https://vercel.example/authorize?state=s', redirectHost: 'localhost', redirectPort: '8787' }
let start: () => Promise<any> | any
let status: any
let polls: number
let visibility: string
let starts: any[]
let pasted: any[]
let finished: any
const opened = vi.fn(() => null)
const signedIn = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  start = () => STARTED
  status = { state: 'waiting' }
  starts = []
  pasted = []
  finished = { ok: true, message: '' }
  polls = 0
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  opened.mockClear(); signedIn.mockClear()
  window.open = opened as any
  vi.stubGlobal('fetch', vi.fn(async (input: any, init: any) => {
    const url = String(input?.url || input)
    if (url.includes('/oauth/start')) { starts.push(JSON.parse(init.body)); return new Response(JSON.stringify(await start()), { status: 200 }) }
    if (url.includes('/sign-in/finish')) { pasted.push(JSON.parse(init.body)); return new Response(JSON.stringify(finished), { status: 200 }) }
    polls++
    if (status instanceof Promise) await status
    if (status instanceof Error) throw status
    return new Response(JSON.stringify(status), { status: 200 })
  }))
})
afterEach(() => { cleanup(); delete (document as any).visibilityState; vi.useRealTimers(); vi.unstubAllGlobals() })

function Row(props: Partial<React.ComponentProps<typeof ConnectionSignIn>>) {
  const [on, setOn] = useState(false)
  return (
    <>
      <button data-conn-row="vercel">Vercel</button>
      <button onClick={() => setOn(true)}>Sign in</button>
      {on && <ConnectionSignIn id="vercel" name="Vercel" onSignedIn={signedIn} onClose={() => setOn(false)} onAuthError={vi.fn()} {...props} />}
    </>
  )
}
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function openDialog(props = {}) {
  render(<Row {...props} />)
  const button = screen.getByRole('button', { name: 'Sign in' })
  button.focus()
  fireEvent.click(button)
  await settle()
  return button
}
const dialog = () => screen.getByRole('dialog')

const PUBLIC = { ...STARTED, returns: true, redirectHost: 'totem.example.com', redirectPort: '443', ownClient: false }
const ADDRESS = 'http://localhost:8787/mcp-oauth/callback?code=c&state=s'
const box = () => screen.queryByLabelText('Address of the page that didn’t open')
async function paste(address = ADDRESS) {
  fireEvent.change(box()!, { target: { value: address } })
  fireEvent.click(screen.getByRole('button', { name: 'Finish' }))
  await settle()
}

describe('the last page', () => {
  it('is on the public address: nothing to paste, and it finishes by itself', async () => {
    start = () => PUBLIC
    await openDialog()
    expect(dialog()).toHaveAccessibleDescription('Approve access on the sign-in page. This finishes by itself.')
    expect(dialog().querySelector('details')).not.toHaveAttribute('open')
    expect(box()).toHaveAttribute('placeholder', 'https://…')
    status = { state: 'done' }
    await settle(2100)
    expect(dialog()).toHaveAccessibleName('Vercel is connected')
    expect(pasted).toEqual([])
  })

  it('is this dashboard’s own localhost: the same', async () => {
    start = () => ({ ...STARTED, returns: false, redirectHost: window.location.hostname, redirectPort: window.location.port })
    await openDialog()
    expect(dialog()).toHaveAccessibleDescription('Approve access on the sign-in page. This finishes by itself.')
    expect(dialog().querySelector('details')).not.toHaveAttribute('open')
    // It has no public address to go without, nor one to paste.
    expect(screen.queryByText(/refuse Totem’s address/)).toBeNull()
    expect(box()).toHaveAttribute('placeholder', 'http://localhost…')
  })

  it('is a localhost that is not here: its address is pasted back and finishes the sign-in', async () => {
    await openDialog()
    expect(dialog()).toHaveAccessibleDescription(/won’t open: copy that page’s address and paste it here/)
    expect(dialog().querySelector('details')).toBeNull()
    expect(screen.getByRole('button', { name: 'Finish' })).toBeDisabled()
    finished = { ok: false, message: 'That address is from a different sign-in.' }
    await paste()
    expect(pasted).toEqual([{ kind: 'mcp', id: 'vercel', address: ADDRESS }])
    expect(screen.getByRole('alert')).toHaveTextContent('That address is from a different sign-in.')
    expect(signedIn).not.toHaveBeenCalled()
    finished = { ok: true, message: '' }
    await paste()
    expect(dialog()).toHaveAccessibleName('Vercel is connected')
    expect(signedIn).toHaveBeenCalledTimes(1)
  })

  it('was refused by the service: starts again without the public address, also after trying again', async () => {
    start = () => (starts[starts.length - 1].redirect ? STARTED : PUBLIC)
    await openDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Sign in without it', hidden: true }))
    await settle()
    expect(starts).toEqual([{ id: 'vercel' }, { id: 'vercel', redirect: 'localhost' }])
    expect(box()).toBeVisible()
    status = { state: 'failed', reason: 'refused' }
    await settle(2100)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()
    expect(starts[2]).toEqual({ id: 'vercel', redirect: 'localhost' })
  })

  it('does not offer that for an app of the owner’s own, which is set up with the address', async () => {
    start = () => ({ ...PUBLIC, ownClient: true })
    await openDialog()
    expect(box()).toBeInTheDocument()
    expect(screen.queryByText(/refuse Totem’s address/)).toBeNull()
  })
})

describe('the sign-in dialog', () => {
  it('shows the app’s own logo and name, opens its page and waits', async () => {
    await openDialog()
    expect(dialog()).toHaveAccessibleName('Sign in to Vercel')
    expect(dialog().querySelector('.connection-icon svg path')).not.toBeNull()
    expect(opened).toHaveBeenCalledWith(STARTED.authUrl, '_blank', 'noopener,noreferrer')
    expect(screen.getByText('Waiting for your approval')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open sign-in page' })).toHaveFocus()
    expect(dialog().textContent).not.toMatch(/gateway|token|×/i)
  })

  it('says it is connected once the bridge does, and gives focus to the row', async () => {
    await openDialog({ gateway: { ok: true, servers: [{ id: 'vercel', ok: true, toolCount: 24 }] } })
    status = { state: 'done' }
    await settle(2100)
    expect(dialog()).toHaveAccessibleName('Vercel is connected')
    expect(dialog()).toHaveAccessibleDescription('24 tools are ready for your agents.')
    expect(signedIn).toHaveBeenCalledTimes(1)
    const done = screen.getByRole('button', { name: 'Done' })
    expect(done).toHaveFocus()
    fireEvent.click(done)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Vercel' })).toHaveFocus()
  })

  it.each([['denied', /didn’t approve/], ['refused', /last step with Vercel didn’t go through/], ['expired', /open too long/]])('says why when it was %s, and tries again', async (reason, why) => {
    await openDialog()
    status = { state: 'failed', reason }
    await settle(2100)
    expect(dialog()).toHaveAccessibleName('Couldn’t sign in to Vercel')
    expect(screen.getByText(why)).toBeInTheDocument()
    status = { state: 'waiting' }
    const again = screen.getByRole('button', { name: 'Try again' })
    expect(again).toHaveFocus()
    fireEvent.click(again)
    await settle()
    expect(dialog()).toHaveAccessibleName('Sign in to Vercel')
    expect(starts).toHaveLength(2)
  })

  it('has something to say when the server is gone by the time it is signed in', async () => {
    await openDialog({ gateway: { ok: true, servers: [] } })
    status = { state: 'done' }
    await settle(2100)
    expect(dialog()).toHaveAccessibleDescription('You’re signed in, but Vercel has since been removed or switched off.')
  })

  it('asks one question at a time, and none while the page is hidden', async () => {
    await openDialog()
    let answer: () => void = () => {}
    status = new Promise<void>((r) => { answer = r })
    await settle(2100)
    for (let i = 0; i < 6; i++) { fireEvent.focus(window); await settle(100) }
    expect(polls).toBe(1)
    status = { state: 'waiting' }
    answer()
    visibility = 'hidden'
    await settle(60_000)
    expect(polls).toBe(1)
    status = { state: 'done' }
    visibility = 'visible'
    fireEvent(document, new Event('visibilitychange'))
    await settle()
    expect(polls).toBe(2)
    expect(dialog()).toHaveAccessibleName('Vercel is connected')
  })

  it('stops waiting when the bridge can’t be asked for as long as a sign-in lasts', async () => {
    await openDialog()
    status = new Error('offline')
    await settle(14 * 60_000)
    expect(screen.getByText('Waiting for your approval')).toBeInTheDocument()
    await settle(2 * 60_000)
    expect(screen.getByText(/open too long/)).toBeInTheDocument()
  })

  it('asks for the owner’s own app when the service cannot register one', async () => {
    start = () => ({ ok: false, code: 'needs-client-credentials', redirectUri: 'http://localhost:8787/mcp-oauth/callback' })
    await openDialog()
    expect(screen.getByText('http://localhost:8787/mcp-oauth/callback')).toBeInTheDocument()
    const id = screen.getByLabelText('Client ID')
    expect(id).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled()
    start = () => STARTED
    fireEvent.change(id, { target: { value: ' my-app ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await settle()
    expect(starts[1]).toEqual({ id: 'vercel', clientId: 'my-app', clientSecret: '' })
    expect(screen.getByText('Waiting for your approval')).toBeInTheDocument()
  })

  it('says the service is not answering when it cannot start', async () => {
    start = () => ({ ok: false, code: 'error', message: 'fetch failed' })
    await openDialog()
    expect(screen.getByText('Vercel isn’t answering right now.')).toBeInTheDocument()
    expect(opened).not.toHaveBeenCalled()
  })

  it('Escape closes it, gives focus back, and a late answer opens nothing', async () => {
    let answer: (v: any) => void = () => {}
    start = () => new Promise((r) => { answer = r })
    const button = await openDialog()
    expect(dialog()).toHaveFocus()
    fireEvent.keyDown(dialog(), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button).toHaveFocus()
    answer(STARTED)
    await settle(5000)
    expect(opened).not.toHaveBeenCalled()
  })

  it('keeps Tab inside, and closes from its labelled icon button', async () => {
    start = () => PUBLIC
    await openDialog()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(close.querySelector('svg')).not.toBeNull()
    expect(close.textContent).toBe('')
    const last = screen.getByText('The last page didn’t open?')  // what is folded away is not a stop
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(close).toHaveFocus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()
    fireEvent.click(close)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
