// The abort sent as the page goes: a keepalive POST to the same route, with the same
// bearer and approval code an ordinary abort carries.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPROVAL_CODE_HEADER, setApprovalCode } from '../../approvalCode'
import { clearSecret, setSecret } from '../../api'
import { abortFlowOnUnload } from './api'

describe('abortFlowOnUnload', () => {
  afterEach(() => { setApprovalCode(''); clearSecret(); vi.unstubAllGlobals() })

  it('is a keepalive POST to the abort route carrying the bearer and the approval code', () => {
    const fetch = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetch)
    setSecret('bearer-x')
    setApprovalCode('ABCDE-FGHJK-MNPQR-STVWX')
    abortFlowOnUnload('01ABC/x')
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }]
    expect(url).toBe('/api/home/admin/flows/01ABC%2Fx/abort')
    expect(init.method).toBe('POST')
    expect(init.keepalive).toBe(true)
    expect(init.credentials).toBe('same-origin')
    expect(init.headers.Authorization).toBe('Bearer bearer-x')
    expect(init.headers[APPROVAL_CODE_HEADER]).toBe('ABCDE-FGHJK-MNPQR-STVWX')
    expect(init.headers['content-type']).toBe('application/json')
  })

  it('never throws, whatever fetch does', () => {
    vi.stubGlobal('fetch', vi.fn(() => { throw new TypeError('keepalive not supported') }))
    expect(() => abortFlowOnUnload('f1')).not.toThrow()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    expect(() => abortFlowOnUnload('f1')).not.toThrow()
  })
})
