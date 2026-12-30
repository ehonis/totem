import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'

// Sending from a thread, end to end through the component: a send that comes back
// after its view was replaced (he left the chat and returned) still shows, and Try
// again cannot be pressed twice.

const calls: string[] = []
let rows: unknown[] = []
let reacted: unknown = null
let loadGate: Promise<void> = Promise.resolve()
let next: { resolve: (v: unknown) => void; reject: (e: unknown) => void } | null = null
const chat: Record<string, unknown> = { id: 7, title: 'Maya', guid: 'iMessage;-;+15550100', service: 'iMessage', participants: [], isGroup: false }
const row = { id: 100, at: '2026-11-28T10:00:00Z', fromMe: false, sender: '+15550100', senderName: 'Maya', text: 'hi', service: 'iMessage', attachments: [], reactions: [] }

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  getThread: vi.fn(async (_id: number, opts: { around?: number } = {}) => {
    await loadGate
    // Opened at a search hit far back: newer messages are not in this window.
    if (reacted && opts.around) return { chat, chatId: 7, messages: [{ ...row, id: opts.around, reactions: [reacted] }], hasMore: true, hasNewer: true }
    return opts.around ? { chat, chatId: 7, messages: [row], hasMore: false, hasNewer: true, around: opts.around } : { chat, chatId: 7, messages: rows, hasMore: false }
  }),
  markSeen: vi.fn(async () => ({})),
  sendReaction: vi.fn(async () => { reacted = { type: 'love', fromMe: true, sender: null, emoji: null, part: 0 }; return { ok: true } }),
  sendReadReceipt: vi.fn(async () => { delete chat.receiptDue; return { ok: true } }),
  sendMessage: vi.fn(({ text }: { text: string }) => {
    calls.push(text)
    return new Promise((resolve, reject) => { next = { resolve, reject } })
  }),
}))
vi.mock('./live', () => ({ onMessagesChanged: () => () => {}, onLiveState: () => () => {} }))
const pushError = vi.fn()
vi.mock('../toast', () => ({ pushError, pushSuccess: vi.fn() }))

const { default: Thread } = await import('./Thread')
const { AppleError } = await import('./api')
const { AuthError } = await import('../api')
const { updatePending, pendingFor, resetPendingForTests } = await import('./pendingStore')
const { getDraft } = await import('./drafts')

const view = () => <Thread chatId={7} summary={null} narrow={false} onBack={() => {}} onAuthError={() => {}} onChanged={() => {}} onTogglePin={() => {}} />
const box = () => screen.getByPlaceholderText('iMessage') as HTMLTextAreaElement
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const type = (text: string) => {
  fireEvent.change(box(), { target: { value: text } })
  fireEvent.keyDown(box(), { key: 'Enter' })
}

beforeEach(() => { calls.length = 0; next = null; rows = [row]; loadGate = Promise.resolve(); pushError.mockClear(); resetPendingForTests(); localStorage.clear() })
afterEach(cleanup)

describe('Read receipt', () => {
  const thread = (available: boolean) => <Thread chatId={7} summary={null} narrow={false} onBack={() => {}} onAuthError={() => {}} onChanged={() => {}} reactions={{ available }} />
  afterEach(() => { delete chat.receiptDue })
  it('is his to send: reading sends nothing, and the button goes once it is sent', async () => {
    const { sendReadReceipt } = await import('./api')
    chat.receiptDue = true
    render(thread(true))
    await flush()
    expect(sendReadReceipt).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Send read receipt'))
    await flush()
    expect(sendReadReceipt).toHaveBeenCalledWith(7)
    expect(screen.queryByText('Send read receipt')).toBeNull()
  })
  it('is not offered without the helper, or with nothing to say', async () => {
    chat.receiptDue = true
    const first = render(thread(false))
    await flush()
    expect(screen.queryByText('Send read receipt')).toBeNull()
    first.unmount()
    delete chat.receiptDue
    render(thread(true))
    await flush()
    expect(screen.queryByText('Send read receipt')).toBeNull()
  })
})

describe('React', () => {
  it('is offered on every message but an older reply, which says why', async () => {
    const replyTo = { id: 1, guid: 'G1', fromMe: true, senderName: 'Me', text: 'lunch?' }
    rows = [
      { ...row, id: 101, text: 'older' },
      { ...row, id: 102, text: 'older reply', replyTo },
      { ...row, id: 103, text: 'newest reply', replyTo },
    ]
    render(<Thread chatId={7} summary={null} narrow={false} onBack={() => {}} onAuthError={() => {}} onChanged={() => {}} onTogglePin={() => {}} reactions={{ available: true }} />)
    await flush()
    const at = (id: number) => within(document.querySelector<HTMLElement>(`[data-msg="${id}"]`)!)
    expect(at(101).getByRole('button', { name: 'React' })).toBeTruthy()
    expect(at(102).queryByRole('button', { name: 'React' })).toBeNull()
    expect(at(103).getByRole('button', { name: 'React' })).toBeTruthy()
    fireEvent.click(at(101).getByRole('button', { name: 'React' }))
    expect(screen.getByRole('menuitemradio', { name: 'Love' })).toBeTruthy()
    fireEvent.click(at(102).getByRole('button', { name: 'More' }))
    expect(screen.queryByRole('menuitemradio', { name: 'Love' })).toBeNull()
    expect(screen.getByText(/react to a reply only while it is the newest message/)).toBeTruthy()
  })
})

describe('React to an old message', () => {
  afterEach(() => { reacted = null })
  it('shows the badge on one the refresh does not reach', async () => {
    rows = [{ ...row, id: 101, text: 'far up' }, { ...row, id: 900, text: 'latest' }]
    render(<Thread chatId={7} summary={null} narrow={false} onBack={() => {}} onAuthError={() => {}} onChanged={() => {}} onTogglePin={() => {}} reactions={{ available: true }} />)
    await flush()
    rows = [{ ...row, id: 900, text: 'latest' }]
    fireEvent.click(within(document.querySelector<HTMLElement>('[data-msg="101"]')!).getByRole('button', { name: 'React' }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Love' }))
    await flush()
    expect(document.querySelector('[data-msg="101"]')!.querySelector('.msgs-tapbacks')).toBeTruthy()
  })
})

describe('Draft with Totem', () => {
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Draft with Totem' }))
    return screen.getByLabelText('What should the text say?')
  }
  afterEach(() => vi.unstubAllGlobals())

  it('uses the brief alongside unsent text, keeps it out of saved drafts and clears it on send', async () => {
    const post = vi.fn(async () => Response.json({ text: 'night, loved our walk today' }))
    vi.stubGlobal('fetch', post)
    render(view())
    await flush()
    fireEvent.change(box(), { target: { value: 'night' } })
    const brief = open()
    expect(brief).toHaveFocus()
    const context = 'Write a good night text. We went on a walk after dinner.'
    fireEvent.change(brief, { target: { value: context } })
    expect(getDraft(7)).toBe('night')
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(calls).toEqual([])
    fireEvent.keyDown(brief, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(brief, { key: 'Enter', isComposing: true })
    expect(post).not.toHaveBeenCalled()
    fireEvent.keyDown(brief, { key: 'Enter' })
    await flush()
    expect(post).toHaveBeenCalledWith('/api/apple/chats/7/draft', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ hint: 'night', context }),
    }))
    expect(box()).toHaveValue('night, loved our walk today')
    fireEvent.keyDown(box(), { key: 'Enter', repeat: true })
    expect(box()).toHaveFocus()
    expect(calls).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(box()).toHaveValue('night')
    expect(open()).toHaveValue(context)
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }))
    await flush()
    type('good night!')
    await flush()
    expect(calls).toEqual(['good night!'])
    expect(open()).toHaveValue('')
  })

  it('keeps a refused send and its warning when closing Draft', async () => {
    render(view())
    await flush()
    type('see you at 7')
    await flush()
    const brief = open()
    await act(async () => { next!.reject(new AppleError('Enter the approval code to send.', 403, 'approval_required')) })
    fireEvent.change(brief, { target: { value: 'confirm the time' } })
    fireEvent.keyDown(brief, { key: 'Escape' })
    expect(box()).toHaveValue('see you at 7')
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the approval code')
    expect(open()).toHaveValue('confirm the time')
  })

  it('keeps a failed brief for retry and ignores a late result after Cancel', async () => {
    let finish: (response: Response) => void
    const late = new Promise<Response>((resolve) => { finish = resolve })
    const post = vi.fn().mockResolvedValueOnce(Response.json({ error: 'Try again' }, { status: 502 })).mockReturnValueOnce(late)
    vi.stubGlobal('fetch', post)
    render(view())
    await flush()
    const brief = open()
    fireEvent.change(brief, { target: { value: 'wish them luck' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate draft' }))
    await flush()
    expect(screen.getByRole('alert')).toHaveTextContent('Try again')
    expect(brief).toHaveValue('wish them luck')
    fireEvent.change(brief, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft a reply' }))
    expect(post.mock.calls[1][1].body).toBe(JSON.stringify({ hint: '', context: '' }))
    fireEvent.keyDown(screen.getByLabelText('Message Maya'), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(post.mock.calls[1][1].signal.aborted).toBe(true)
    finish(Response.json({ text: 'late' }))
    await flush()
    expect(box()).toHaveValue('')
    expect(calls).toEqual([])
  })
})

describe('sending from a thread', () => {
  it('a refusal that comes back after he left and returned puts the words in the box now showing the chat', async () => {
    const first = render(view())
    await flush()
    type('see you at 7')
    await flush()
    expect(calls).toEqual(['see you at 7'])
    first.unmount()
    render(view())
    await flush()
    await act(async () => { next!.reject(new AppleError('Enter the approval code to send.', 403, 'approval_required')) })
    await flush()
    expect(box().value).toBe('see you at 7')
    expect(screen.queryByText('Not Delivered', { exact: false })).toBeNull()
  })

  it('a failure after he left and returned shows its bubble there, and the words are not also put in the box', async () => {
    const first = render(view())
    await flush()
    type('running late')
    await flush()
    first.unmount()
    render(view())
    await flush()
    await act(async () => { next!.reject(new AppleError('Messages is not running.', 502, null)) })
    await flush()
    expect(screen.getByText('running late')).toBeInTheDocument()
    expect(screen.getByText('Not Delivered', { exact: false })).toBeInTheDocument()
    expect(box().value).toBe('')
    expect(pushError).not.toHaveBeenCalled()
  })

  it('a failure while no view shows the chat only says so: the bubble waits there, the words are not copied to its draft', async () => {
    const first = render(view())
    await flush()
    type('call me')
    await flush()
    first.unmount()
    await act(async () => { next!.reject(new AppleError('Messages is not running.', 502, null)) })
    await flush()
    expect(pushError).toHaveBeenCalledWith(expect.stringContaining('waiting in that chat with Try again'))
    expect(getDraft(7)).toBe('')
    expect(pendingFor(7).map((p) => [p.text, p.state])).toEqual([['call me', 'failed']])
  })

  it('signed out mid-send: the sign-in screen replaces the page, and the message waits as a failed bubble for when he is back', async () => {
    // As App does: onAuthError swaps the page for the sign-in gate, unmounting the thread.
    let first: ReturnType<typeof render> | null = null
    first = render(<Thread chatId={7} summary={null} narrow={false} onBack={() => {}} onAuthError={() => first!.unmount()} onChanged={() => {}} onTogglePin={() => {}} />)
    await flush()
    type('dinner at 8?')
    await flush()
    await act(async () => { next!.reject(new AuthError()) })
    await flush()
    expect(pendingFor(7).map((p) => [p.text, p.state])).toEqual([['dinner at 8?', 'failed']])
    // Signed in again: the bubble is there with Try again, and nothing was sent twice.
    render(view())
    await flush()
    expect(screen.getByText('dinner at 8?')).toBeInTheDocument()
    expect(screen.getByText('Signed out. Sign in, then Try again.', { exact: false })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(calls).toEqual(['dinner at 8?'])
  })

  it('Try again on a Not Delivered row stays hidden while its retry is on its way, so a double click sends once', async () => {
    rows = [row, { ...row, id: 101, fromMe: true, sender: null, senderName: null, text: 'on my way', failed: true }]
    render(view())
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    // A browser's second click lands after the first one's work has started.
    await flush()
    expect(calls).toEqual(['on my way'])
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    await act(async () => { next!.resolve({ sent: true, recorded: true, failed: false, messageId: 102 }) })
    await flush()
    expect(calls).toEqual(['on my way'])
  })

  it('a row retry that fails leaves one Try again (its bubble\'s) and one Remove', async () => {
    rows = [row, { ...row, id: 101, fromMe: true, sender: null, senderName: null, text: 'on my way', failed: true }]
    render(view())
    await flush()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await flush()
    await act(async () => { next!.reject(new AppleError('Messages is not running.', 502, null)) })
    await flush()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(1)
    // Remove gives the row its own Try again back.
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
  })

  it('only the newest Not Delivered row with the same words offers Try again', async () => {
    rows = [row, { ...row, id: 101, fromMe: true, text: 'on my way', failed: true }, { ...row, id: 102, fromMe: true, text: 'on my way', failed: true }]
    render(view())
    await flush()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
  })

  it('at an old search hit, a line says a send is not delivered and goes to it', async () => {
    Element.prototype.scrollIntoView = Element.prototype.scrollIntoView || (() => {})
    act(() => updatePending(7, () => [{ tempId: 'x', text: 'see you there', at: Date.now(), state: 'failed', after: 100, error: 'x' }]))
    render(<Thread chatId={7} summary={null} narrow={false} landOn={100} onBack={() => {}} onAuthError={() => {}} onChanged={() => {}} onTogglePin={() => {}} />)
    await flush()
    expect(screen.queryByText('see you there')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '1 not delivered · Show' }))
    await flush()
    expect(screen.getByText('see you there')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '1 not delivered · Show' })).toBeNull()
  })

  it('while words are on their way, no Not Delivered row with them offers Try again', async () => {
    rows = [row, { ...row, id: 101, fromMe: true, text: 'on my way', failed: true }]
    render(view())
    await flush()
    type('on my way')
    await flush()
    expect(calls).toEqual(['on my way'])
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('a fresh send of a Not Delivered row\'s words that fails leaves one Try again, on its bubble', async () => {
    rows = [row, { ...row, id: 101, fromMe: true, text: 'on my way', failed: true }]
    render(view())
    await flush()
    type('on my way')
    await flush()
    await act(async () => { next!.reject(new AppleError('Messages is not running.', 502, null)) })
    await flush()
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1)
  })

  it('a Not Delivered row retried an hour later offers no Try again once the retry is delivered', async () => {
    rows = [row, { ...row, id: 101, at: '2026-11-28T10:00:00Z', fromMe: true, text: 'on my way', failed: true }, { ...row, id: 102, at: '2026-11-28T11:00:00Z', fromMe: true, text: 'on my way' }]
    render(view())
    await flush()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('a retry whose bubble is gone by its turn is not sent', async () => {
    render(view())
    await flush()
    type('first')
    await flush()
    // "first" is still going; meanwhile a failed bubble is retried, then removed before its turn.
    act(() => updatePending(7, (list) => [...list, { tempId: 'old', text: 'old words', at: Date.now(), state: 'failed', after: 100, error: 'x' }]))
    const again = screen.getAllByRole('button', { name: 'Try again' })[0]
    fireEvent.click(again)
    act(() => updatePending(7, (list) => list.filter((p) => p.tempId !== 'old')))
    await act(async () => { next!.resolve({ sent: true, recorded: true, failed: false, messageId: 200 }) })
    await flush()
    expect(calls).toEqual(['first'])
  })

  it('two quick sends before the thread has loaded go out in the order he sent them', async () => {
    let release: (() => void) | null = null
    loadGate = new Promise<void>((r) => { release = r })
    render(view())
    type('one')
    type('two')
    await act(async () => { release!() })
    await flush()
    expect(calls).toEqual(['one'])
    await act(async () => { next!.resolve({ sent: true, recorded: true, failed: false, messageId: 201 }) })
    await flush()
    expect(calls).toEqual(['one', 'two'])
  })

  it('Try again turns the bubble to Sending at once, so a second press cannot send it twice', async () => {
    render(view())
    await flush()
    type('ok')
    await flush()
    await act(async () => { next!.reject(new AppleError('Messages is not running.', 502, null)) })
    await flush()
    const again = screen.getByRole('button', { name: 'Try again' })
    fireEvent.click(again)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    await flush()
    expect(calls).toEqual(['ok', 'ok'])
  })
})
