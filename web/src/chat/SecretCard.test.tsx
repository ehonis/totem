import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import SecretCard from './SecretCard'
import { answerSecret } from './api'
import type { SecretPart } from './types'
import { applyEvent } from './reduce'
import { attentionOf } from './attention'

vi.mock('./api', () => ({ answerSecret: vi.fn(async () => ({ ok: true })) }))
vi.mock('./store', () => ({ getState: () => ({ activeId: 'chat' }) }))
afterEach(() => { cleanup(); vi.clearAllMocks() })

const part: SecretPart = {
  type: 'secret', id: 'p', status: 'pending', label: 'Connect account', delivery: 'file', reason: 'Check access',
  url: 'https://example.org/keys',
  fields: [
    { name: 'key', label: 'Key', placeholder: '', secret: true, optional: false },
    { name: 'name', label: 'Account', placeholder: '', secret: false, optional: true },
  ],
}

it('masks by default, omits blank optional fields and clears immediately on submission', async () => {
  render(<SecretCard live part={part} messageId="m" />)
  const input = screen.getByLabelText('Key')
  expect(input).toHaveAttribute('type', 'password')
  const submit = screen.getByText('Provide privately')
  expect(submit).toBeDisabled()
  fireEvent.change(input, { target: { value: 'test-value' } })
  fireEvent.click(screen.getByLabelText('Show Key'))
  expect(input).toHaveAttribute('type', 'text')
  fireEvent.click(submit)
  expect(input).toHaveValue('')
  expect(answerSecret).toHaveBeenCalledWith('chat', 'm', 'p', { key: 'test-value' })
  await screen.findByText(/Provided/)
})

it('declines without sending typed input and closes the card when the run ends', () => {
  const view = render(<SecretCard live part={part} messageId="m" />)
  fireEvent.change(screen.getByLabelText('Key'), { target: { value: 'test-value' } })
  fireEvent.click(screen.getByText('Decline'))
  expect(answerSecret).toHaveBeenCalledWith('chat', 'm', 'p', undefined)
  view.rerender(<SecretCard live={false} part={part} messageId="m" />)
  expect(screen.queryByLabelText('Key')).toBeNull()
  expect(screen.getByText(/Expired/)).toBeInTheDocument()
})

it('replaces the pending part and clears its badge on another device’s answer', () => {
  const msg = applyEvent({ id: 'm', content: '', role: 'assistant', status: 'streaming', createdAt: 1 }, { type: 'secret', secret: part })
  expect(attentionOf({ messages: [msg] })).toEqual({ kind: 'secret' })
  const done = applyEvent(msg, { type: 'secret', secret: { ...part, status: 'provided' } })
  expect(done.parts).toHaveLength(1)
  expect(attentionOf({ messages: [done] })).toBeNull()
})
