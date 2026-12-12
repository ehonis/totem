import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openArtifact, openFile, openResource, getState } from './store'
import { artifactKind, archiveEntries, textOrHexDump, parseDelimited, TEXT_LIMIT } from './filePreview'
import { readPreview } from './readPreview'

// The bug: a reply's file link opened `/api/chat/files/raw?path=…` in the canvas,
// read with a bare fetch(). A dashboard unlocked with BRIDGE_SECRET has no session
// cookie, so that answered 401 and the canvas showed `{"error":"unauthorized"}` as
// the page. Every opener now asks the bridge for the file's signed link (sent with
// the bearer through api()), and the canvas reads that.

const FILE = '/Users/owner/apps/totem/data/chat-outputs/t1/stays.html'
const SIGNED = `/api/chat/files/raw?path=${encodeURIComponent(FILE)}&exp=99&sig=${'s'.repeat(43)}`
let calls: { url: string; init?: RequestInit }[]

function respond(handler: (url: string, init?: RequestInit) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, init }); return handler(url, init) }))
}

beforeEach(() => {
  calls = []
  localStorage.setItem('bridge_secret', 'the-bearer')
})
afterEach(() => {
  openArtifact(null)
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('openFile', () => {
  it('opens the file by its signed link, asked for with the bearer', async () => {
    respond(() => Response.json({ path: FILE, name: 'stays.html', mime: 'text/html', size: 12, url: SIGNED }))
    const pending = openFile(FILE)
    expect(getState().artifact).toMatchObject({ uploadId: `file:${FILE}`, name: 'stays.html', path: FILE })
    expect(getState().artifact?.url).toBeUndefined()
    await pending
    expect(calls[0].url).toBe(`/api/chat/files/link?path=${encodeURIComponent(FILE)}`)
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer the-bearer')
    expect(getState().artifact).toMatchObject({ url: SIGNED, mime: 'text/html', size: 12 })
  })

  it('says why in the canvas when the bridge refuses the path', async () => {
    respond(() => Response.json({ error: 'outside the folders Totem shares' }, { status: 403 }))
    await openFile('/etc/passwd')
    expect(getState().artifact?.url).toBeUndefined()
    expect(getState().artifact?.error).toMatch(/does not share/)
  })

  it('a lapsed sign-in says so instead of leaving the canvas loading', async () => {
    respond(() => Response.json({ error: 'unauthorized' }, { status: 401 }))
    await openFile(FILE)
    expect(getState().artifact?.error).toMatch(/Sign in/)
  })

  it('a slow answer for a file closed since does not reopen it', async () => {
    let release!: () => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { release = () => r(Response.json({ path: FILE, name: 'stays.html', mime: 'text/html', size: 1, url: SIGNED })) })))
    const pending = openFile(FILE)
    openArtifact(null)
    release()
    await pending
    expect(getState().artifact).toBeNull()
  })
})

describe('openResource', () => {
  it('a chart page served under its own sandbox is framed by URL', async () => {
    respond(() => new Response(null, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-disposition': 'inline; filename="chart.html"', 'content-security-policy': "sandbox allow-scripts; default-src 'none'" } }))
    await openResource('/api/chat/uploads/abc12345?sig=x')
    expect(calls[0].init?.method).toBe('HEAD')
    expect(getState().artifact).toMatchObject({ name: 'chart.html', mime: 'text/html', frame: true })
  })

  it('an HTML upload served as a download is not framed (the canvas sandboxes its text)', async () => {
    respond(() => new Response(null, { headers: { 'content-type': 'text/html', 'content-disposition': 'attachment; filename="page.html"' } }))
    await openResource('/api/chat/uploads/abc12345?sig=x')
    expect(getState().artifact).toMatchObject({ name: 'page.html', frame: false })
  })
})

describe('openResource refusals', () => {
  it('a 401 on the HEAD says sign in, not a blank canvas', async () => {
    respond(() => new Response(null, { status: 401 }))
    await openResource('/api/chat/uploads/abc12345?sig=x')
    expect(getState().artifact?.url).toBeUndefined()
    expect(getState().artifact?.error).toMatch(/Sign in/)
  })
})

describe('readPreview', () => {
  const readArtifactText = async (url: string) => {
    const result = await readPreview({ url, uploadId: 'a', name: 'a.txt', mime: 'text/plain' }, new AbortController().signal)
    return result.kind === 'text' && result.text
  }
  it('reads a 200 with the bearer on Totem’s origin', async () => {
    respond(() => new Response('<h1>Stays</h1>'))
    expect(await readArtifactText(SIGNED)).toBe('<h1>Stays</h1>')
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBe('Bearer the-bearer')
  })

  it('never hands back an error body as the file', async () => {
    respond(() => Response.json({ error: 'unauthorized' }, { status: 401 }))
    await expect(readArtifactText(SIGNED)).rejects.toThrow(/Sign in/)
  })

  it('sends no bearer to another origin', async () => {
    respond(() => new Response('x'))
    await readArtifactText('https://elsewhere.example/a.txt')
    expect(new Headers(calls[0].init?.headers).get('authorization')).toBeNull()
  })
})

describe('file previews', () => {
  it('recognises files from old uploads with generic MIME types', () => {
    const formats = { 'a.DOCX': 'doc', 'b.ods': 'sheet', 'c.ppt': 'slides', 'd.tsx': 'text', 'e.MOV': 'video', 'f.m4a': 'audio', 'g.zip': 'archive' }
    for (const [name, kind] of Object.entries(formats)) expect(artifactKind('application/octet-stream', name)).toBe(kind)
  })

  it('bounds source even when a server ignores the range and avoids rendering partial HTML', async () => {
    respond(() => new Response('x'.repeat(TEXT_LIMIT + 20)))
    const preview = await readPreview({ name: 'large.html', mime: 'text/html', url: SIGNED, uploadId: 'large' }, new AbortController().signal)
    expect(preview.kind === 'text' && preview.truncated && preview.text.length).toBe(TEXT_LIMIT)
  })

  it('reads unknown text, inspects binary bytes and rejects broken archives', () => {
    expect(textOrHexDump(new TextEncoder().encode('hello'), true)).toEqual({ text: 'hello', binary: false, truncated: false })
    const bytes = new Uint8Array([0, 65, 66])
    expect(textOrHexDump(bytes, true).text).toContain('00 41 42')
    expect(() => archiveEntries(bytes)).toThrow(/directory/)
    const empty = new Uint8Array(22)
    empty.set([80, 75, 5, 6])
    expect(archiveEntries(empty)).toEqual({ entries: [], truncated: false })
  })

  it('rejects an oversized archive from its range headers before reading any bytes', async () => {
    const body = new Response('partial archive', { status: 206, headers: { 'content-range': 'bytes 0-14/104857600' } })
    const read = vi.spyOn(body.body!, 'getReader')
    respond(() => body)
    await expect(readPreview({ name: 'bundle.zip', mime: '', uploadId: 'zip', url: SIGNED }, new AbortController().signal)).rejects.toThrow(/32 MB/)
    expect(read).not.toHaveBeenCalled()
  })

  it('reads a tar long name from the local header and skips metadata', () => {
    const bytes = new Uint8Array(3072)
    const write = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset)
    const path = 'a'.repeat(120)
    write(0, '././@PaxHeader')
    write(124, '00000000202')
    write(156, 'x')
    write(257, 'ustar')
    write(512, '130 path=' + path + '\n')
    write(1024, path.slice(0, 100))
    write(1024 + 124, '00000000000')
    expect(archiveEntries(bytes).entries).toEqual([{ name: path, size: 0 }])
    expect(archiveEntries(new Uint8Array(1024)).entries).toEqual([])
  })

  it('keeps quoted fields together and bounds wide tables', () => {
    expect(parseDelimited('a,b\n"two\nlines","c,d"', ',').rows).toEqual([['a', 'b'], ['two\nlines', 'c,d']])
    expect(parseDelimited(','.repeat(5000), ',').truncated).toBe(true)
  })
})
