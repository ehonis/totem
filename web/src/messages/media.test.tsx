import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { attachmentUrl, avatarUrl, getThread, renewLinks, type MessageAttachment, type ReactionStatus } from './api'
import { Attachments, LinkCard } from './Media'
import ReactionSetup from './ReactionSetup'

// Pictures load from the signed links the last answer carried (an <img> sends no
// bearer), and a picture that fails is never said to be in iCloud.

const reply = (body: unknown) => vi.fn(async () => Response.json(body))
const photo = (id: number, more: Partial<MessageAttachment> = {}): MessageAttachment => ({ id, name: 'p.jpg', mime: 'image/jpeg', bytes: 9, sticker: false, ...more })
const tiles = (items: MessageAttachment[]) => render(<Attachments items={items} onOpenImage={() => {}} onLoad={() => {}} />)
const signs = async (exp: number, sigs: Record<string, string>) => {
  vi.stubGlobal('fetch', reply({ messages: [], mediaLinks: { exp, sigs } }))
  await getThread(1)
}

beforeEach(() => localStorage.clear())
afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  // The links are kept for the page's life: a renewal that signs none drops them all,
  // the first call only waiting out one already under way.
  vi.stubGlobal('fetch', reply({ mediaLinks: { sigs: {} } }))
  await renewLinks()
  await renewLinks()
  vi.unstubAllGlobals()
})

describe('Messages pictures', () => {
  it('carry the signature the last answer gave them', async () => {
    expect(attachmentUrl(901)).toBe('/api/apple/attachments/901')
    await signs(5, { 'attachments/901': 'abc', 'avatar?handle=%2B1555': 'def' })
    expect(attachmentUrl(901)).toBe('/api/apple/attachments/901?exp=5&sig=abc')
    expect(avatarUrl('+1555')).toBe('/api/apple/avatar?handle=%2B1555&exp=5&sig=def')
  })

  it('try a newer link by themselves, then say the photo did not load and offer again', async () => {
    const now = Date.now() + 60_000
    await signs(now, { 'attachments/902': 'old' })
    tiles([photo(902)])
    const img = () => screen.getByRole('img') as HTMLImageElement
    await signs(now + 1, { 'attachments/902': 'new' })
    const fails = () => act(async () => { fireEvent.error(img()) })
    await fails()
    expect(img().getAttribute('src')).toBe(`/api/apple/attachments/902?exp=${now + 1}&sig=new`)
    await fails()
    expect(screen.queryByText(/iCloud/)).toBeNull()
    const again = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    await again()
    expect(img().getAttribute('src')).toBe(`/api/apple/attachments/902?exp=${now + 1}&sig=new&retry=1`)
    await fails()
    await again()
    expect(img().getAttribute('src')).toMatch(/retry=2$/)
  })

  it('renew every link the page holds when one has run out, and when an answer moves the expiry', async () => {
    const asked: string[][] = []
    let exp = Date.now() - 1000
    vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit) => {
      if (path !== '/api/apple/links') return Response.json({ mediaLinks: { exp, sigs: { 'attachments/905': 'a', 'attachments/906': 'a' } } })
      const { names } = JSON.parse(String(init.body))
      asked.push(names)
      return Response.json({ mediaLinks: { exp, sigs: Object.fromEntries(names.map((n: string) => [n, 'b'])) } })
    }))
    await getThread(1)
    tiles([photo(905)])
    exp = Date.now() + 60_000
    await act(async () => { fireEvent.error(screen.getByRole('img')) })
    expect(screen.getByRole('img').getAttribute('src')).toBe(`/api/apple/attachments/905?exp=${exp}&sig=b`)
    expect(asked.length).toBe(1)
    // The rest were renewed too; a later expiry in any answer does the same by itself.
    expect(attachmentUrl(906)).toMatch(/sig=b$/)
    exp += 1000
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ mediaLinks: { exp, sigs: { 'attachments/907': 'c' } } }))
    await act(async () => { await getThread(1) })
    expect(attachmentUrl(905)).toBe(`/api/apple/attachments/905?exp=${exp}&sig=b`)
    expect(asked.length).toBe(2)
  })

  it('renew on waking, before the next answer', async () => {
    await signs(Date.now() - 1000, { 'attachments/909': 'old' })
    const { container } = tiles([photo(909, { mime: 'application/pdf', name: 'a.pdf' })])
    const exp = Date.now() + 60_000
    vi.stubGlobal('fetch', reply({ mediaLinks: { exp, sigs: { 'attachments/909': 'new' } } }))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(container.querySelector('a')!.getAttribute('href')).toContain('sig=new')
  })

  it('a voice note whose link ran out plays again once its new one loads', async () => {
    await signs(Date.now() - 1000, { 'attachments/910': 'old' })
    const { container } = tiles([photo(910, { mime: 'audio/x-m4a', name: 'v.m4a' })])
    const audio = container.querySelector('audio')!
    vi.stubGlobal('fetch', reply({ mediaLinks: { exp: Date.now() + 60_000, sigs: { 'attachments/910': 'new' } } }))
    vi.spyOn(audio, 'play').mockRejectedValue(new Error('no source'))
    await act(async () => { fireEvent.click(screen.getByRole('button')); fireEvent.error(audio) })
    expect(audio.getAttribute('src')).toContain('sig=new')
    fireEvent.loadedMetadata(audio)
    expect((screen.getByRole('button', { name: 'Play voice message' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('say a sticker did not load, and try it again once the links are renewed', async () => {
    await signs(Date.now() - 1000, { 'attachments/911': 'old' })
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    tiles([photo(911, { sticker: true })])
    await act(async () => { fireEvent.error(screen.getByRole('img')) })
    expect(screen.getByText('This sticker didn’t load')).toBeTruthy()
    vi.stubGlobal('fetch', reply({ mediaLinks: { exp: Date.now() + 60_000, sigs: { 'attachments/911': 'new' } } }))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByRole('img').getAttribute('src')).toContain('sig=new')
  })

  it('follow a link card to its new picture, whatever became of the old one', async () => {
    await signs(Date.now() - 1000, { 'attachments/200': 'old' })
    const card = (imageId: number) => <LinkCard link={{ url: 'https://example.com', title: 'A', site: null, imageId } as React.ComponentProps<typeof LinkCard>['link']} onLoad={() => {}} />
    const { container, rerender } = render(card(200))
    const src = () => container.querySelector('img')?.getAttribute('src')
    // The old picture's renewal answers only after the card has moved on.
    let answer = (_: Response) => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((done) => { answer = done })))
    fireEvent.error(container.querySelector('img')!)
    rerender(card(201))
    expect(src()).toBe('/api/apple/attachments/201')
    await act(async () => { answer(Response.json({ mediaLinks: { exp: Date.now() + 60_000, sigs: { 'attachments/200': 'new' } } })) })
    expect(src()).toBe('/api/apple/attachments/201')
  })

  it('leave a playing video on the link it started with', async () => {
    const exp = Date.now() + 60_000
    await signs(exp, { 'attachments/908': 'one' })
    const video = photo(908, { mime: 'video/quicktime', name: 'v.mov' })
    const { container, rerender } = tiles([video])
    await signs(exp, { 'attachments/908': 'two' })
    rerender(<Attachments items={[{ ...video }]} onOpenImage={() => {}} onLoad={() => {}} />)
    expect(container.querySelector('video')!.getAttribute('src')).toMatch(/sig=one$/)
  })

  it('show a video that is in iCloud as its first frame, never a player', () => {
    const { container } = tiles([photo(903, { mime: 'video/quicktime', name: 'v.mov', preview: true })])
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByText('Video in iCloud')).toBeTruthy()
  })
})

describe('Set up reactions', () => {
  const sheet = (initial: ReactionStatus, onReady = vi.fn()) => { render(<ReactionSetup initial={initial} narrow={false} onReady={onReady} onClose={() => {}} onAuthError={() => {}} />); return onReady }

  it('opened again after an install, picks up where the Mac is, and says what it is waiting on', async () => {
    const reason = 'Allow it under Privacy & Security → Automation on the Mac.'
    vi.stubGlobal('fetch', reply({ enabled: true, state: 'ok', reactions: { available: false, step: 'waiting', reason } }))
    sheet({ available: false, step: 'install' })
    expect(await screen.findByText('Installed.')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe(reason)
    expect(screen.queryByRole('button', { name: 'Install' })).toBeNull()
  })

  it('installs, then waits for the switch on the Mac and says when it is on', async () => {
    vi.useFakeTimers()
    let allowed = false, installed = false
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      const step: ReactionStatus = { available: false, step: installed || path.endsWith('setup') ? 'allow' : 'install' }
      if (path === '/api/apple/reactions/setup') { installed = true; return Response.json({ reactions: step }) }
      if (path === '/api/apple/status?fresh=1') return Response.json({ enabled: true, state: 'ok', reactions: allowed ? { available: true } : step })
      return Response.json({}, { status: 404 })
    }))
    const onReady = sheet({ available: false, step: 'install' })
    await act(async () => { await vi.advanceTimersByTimeAsync(9000) })
    fireEvent.click(screen.getByRole('button', { name: 'Install' }))
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(screen.getByText('Installed.')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(onReady).not.toHaveBeenCalled()
    allowed = true
    await act(async () => { await vi.advanceTimersByTimeAsync(4100) })
    expect(screen.getByText('Reactions are ready.')).toBeTruthy()
    expect(onReady).toHaveBeenCalledTimes(1)
  })
})
