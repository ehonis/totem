// Settings → General › Google sign-ins finish by themselves. The bridge is a fake fetch.
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GeneralPane from './GeneralPane'

const ADDRESS = 'https://totem.example.com/gcal-oauth/callback'
const field = (source: string | null) => ({ name: 'GOOGLE_PUBLIC_REDIRECT', label: 'x', secret: false, source, masked: source && 'true' })
let google: any
let address: any
let puts: any[]

beforeEach(() => {
  google = { field: field(null), on: false, client: 'web', addresses: [ADDRESS] }
  address = { source: null }
  puts = []
  vi.stubGlobal('__TOTEM_VERSION__', { version: '1.0.0', date: 'today', commit: 'abc' })
  vi.stubGlobal('fetch', vi.fn(async (_: any, init: any = {}) => {
    if (init.method === 'PUT') {
      const { values } = JSON.parse(init.body)
      puts.push(values)
      google = { ...google, on: values.GOOGLE_PUBLIC_REDIRECT === 'true', field: field(values.GOOGLE_PUBLIC_REDIRECT ? 'settings' : null) }
    }
    return new Response(JSON.stringify({ publicUrl: { name: 'PUBLIC_URL', label: 'Public URL', secret: false, masked: null, source: address.source }, publicUrlReturns: address.returns, integrations: [], googleRedirect: google }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

async function open() {
  render(<GeneralPane onAuthError={vi.fn()} />)
  // The pane keeps the last answer it had: wait for this one.
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  await new Promise((r) => setTimeout(r))
  return screen.findByRole('switch', { name: 'Google sign-ins finish by themselves' })
}

describe('Google sign-ins finish by themselves', () => {
  it('lists what to add in Google’s console, and switches on and off', async () => {
    const user = userEvent.setup()
    const toggle = await open()
    expect(screen.getByText(/Authorized redirect URIs/)).toBeInTheDocument()
    expect(screen.getByText(ADDRESS)).toBeInTheDocument()
    await user.click(toggle)
    expect(await screen.findByRole('switch', { checked: true, name: /Google/ })).toBeEnabled()
    await user.click(toggle)
    expect(puts).toEqual([{ GOOGLE_PUBLIC_REDIRECT: 'true' }, { GOOGLE_PUBLIC_REDIRECT: null }])
  })

  it.each([
    ['no public address', { addresses: [] }, /needs an https public URL/],
    ['a Desktop client', { client: 'desktop' }, /Web application client/],
    ['the environment', { on: true, field: field('env') }, /change it there/],
    ['the environment and a Desktop client', { on: true, field: field('env'), client: 'desktop' }, /change it there.*Web application client/],
    ['the environment and no public address', { on: true, field: field('env'), addresses: [] }, /change it there.*needs an https public URL/],
  ])('is out of reach with %s, and says why', async (_, patch, why) => {
    Object.assign(google, patch)
    expect(await open()).toBeDisabled()
    expect(screen.getByText(why)).toBeInTheDocument()
  })
})

describe('Public URL', () => {
  it.each([
    ['set to an address sign-ins can’t use', { source: 'settings', returns: false }, true],
    ['set to one they can', { source: 'settings', returns: true }, false],
    ['not set', { source: null, returns: false }, false],
    ['set on a bridge that doesn’t say', { source: 'settings' }, false],
  ])('%s: says so only when it matters', async (_, patch, said) => {
    address = patch
    await open()
    expect(screen.queryAllByText(/so they use localhost/)).toHaveLength(said ? 1 : 0)
  })
})
