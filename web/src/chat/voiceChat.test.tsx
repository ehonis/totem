// The voice lane on the web (docs/home.md → Voice): a chat a voice hand-off started
// shows its access locked to Supervised and says why, and says a non-Claude pick still
// runs on Claude; a Voice chat answer links to the chat its hand-off started.
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const opened: (string | null)[] = []
vi.mock('./store', async (orig) => {
  const real = await orig<typeof import('./store')>()
  return { ...real, setActive: (id: string | null) => { opened.push(id) } }
})

const { default: ModelPicker, VOICE_ACCESS_WHY, VOICE_CLAUDE_NOTE } = await import('./ModelPicker')
const { AssistantMessage } = await import('./Message')
const { getState } = await import('./store')
import type { ChatMessage, ModelSettings } from './types'

const settings: ModelSettings = { modelId: 'claude-opus-5-5', effort: 'default', speed: 'default', context: 'default', access: 'full' }

describe('a chat a voice hand-off started', () => {
  beforeEach(() => {
    const s = getState() as any
    s.providers = [
      { id: 'claude', name: 'Claude', driver: 'claude', supportsModelPicker: true, default: true },
      { id: 'codex', name: 'Codex', driver: 'codex', supportsModelPicker: true },
    ]
    s.defaultProvider = 'claude'
    s.models = {
      claude: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', favorite: true, efforts: [] }],
      codex: [{ id: 'gpt-6.1-sol', name: 'GPT 6.1 Sol', favorite: true, efforts: [] }],
    }
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => setTimeout(() => f(0), 0))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('shows access locked to Supervised, whatever the settings say, and explains why instead of a menu', () => {
    const onChange = vi.fn()
    render(<ModelPicker provider="claude" settings={settings} onChange={onChange} align="end" traits voiceHandoff />)
    fireEvent.click(screen.getByRole('button', { name: /Opus 5.5/ }))
    const access = screen.getByRole('button', { name: /Supervised \(voice hand-off\)/ })
    expect(screen.queryByRole('button', { name: /Full access/ })).toBeNull()
    fireEvent.click(access)
    expect(screen.queryByRole('menu', { name: 'Access' })).toBeNull()
    expect(screen.getByRole('note', { name: 'Access' })).toHaveTextContent(VOICE_ACCESS_WHY)
    expect(screen.queryByRole('menuitemradio')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('says a non-Claude account still runs on Claude', () => {
    render(<ModelPicker provider="codex" settings={{ ...settings, modelId: 'gpt-6.1-sol' }} onChange={vi.fn()} align="end" traits started voiceHandoff />)
    fireEvent.click(screen.getByRole('button', { name: /GPT 6.1 Sol/ }))
    expect(screen.getByText(VOICE_CLAUDE_NOTE)).toBeInTheDocument()
  })

  it('an ordinary chat keeps its access menu', () => {
    render(<ModelPicker provider="claude" settings={settings} onChange={vi.fn()} align="end" traits />)
    fireEvent.click(screen.getByRole('button', { name: /Opus 5.5/ }))
    fireEvent.click(screen.getByRole('button', { name: /Full access/ }))
    expect(screen.getByRole('menu', { name: 'Access' })).toBeInTheDocument()
    expect(screen.queryByText(VOICE_CLAUDE_NOTE)).toBeNull()
  })
})

describe('a Voice chat answer', () => {
  afterEach(() => { cleanup(); opened.length = 0 })

  it('links to the chat its hand-off started', () => {
    const m: ChatMessage = { id: 'a1', role: 'assistant', content: 'On it, I\'ll send it to your phone.', createdAt: 1, status: 'done', handoffThreadId: 'chat-42' }
    render(<AssistantMessage m={m} live={false} isLast />)
    fireEvent.click(screen.getByRole('button', { name: 'Open the chat it started' }))
    expect(opened).toEqual(['chat-42'])
  })

  it('an answer without a hand-off has no link', () => {
    const m: ChatMessage = { id: 'a2', role: 'assistant', content: 'It is 54 degrees.', createdAt: 1, status: 'done' }
    render(<AssistantMessage m={m} live={false} isLast />)
    expect(screen.queryByRole('button', { name: 'Open the chat it started' })).toBeNull()
  })
})
