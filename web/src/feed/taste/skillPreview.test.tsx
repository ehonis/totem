// The Feed's proposed skill edit is shown exactly as it will be written (docs/feed.md →
// Taste training): never through Markdown, so a hidden comment, a hidden span or an
// image in the section shows as its literal text. And Settings → Feed says so when the
// taste setting could not be read, with a Retry. All text is invented.
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api', async (orig) => {
  const real: any = await orig()
  return {
    ...real,
    getFeedSettings: vi.fn(async () => ({ enabled: true, refreshesPerDay: 5, pending: null, left: 5, curator: true })),
    getFeedProfile: vi.fn(async () => ({ text: '', updatedAt: null })),
    getFeedPrompts: vi.fn(async () => ({ prompts: [] })),
    getTasteSettings: vi.fn(),
  }
})

import { InboxDetails } from '../../components/InboxView'
import FeedPane from '../../components/settings/FeedPane'
import { getTasteSettings } from '../api'

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('skill proposal preview', () => {
  const section = '## Taste notes from the Feed\n\n[//]: # (hidden)\n<span style="display:none">hidden span</span>\n![](https://example.com/x.png)\n- Prefers dense tables.'
  const previous = '## Taste notes from the Feed\n\n<!-- an older note -->\n- Likes air.'
  const item = { id: 'P1', kind: 'skill', meta: { skill: 'design' }, preview: { skill: { name: 'design', section, previous } } }

  it('shows the section and what it replaces as literal text', () => {
    const { container } = render(<InboxDetails item={item} />)
    const blocks = [...container.querySelectorAll('pre')].map((p) => p.textContent)
    expect(blocks).toContain(section)
    expect(blocks).toContain(previous)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('span[style]')).toBeNull()
    expect(container.querySelector('h2')).toBeNull()
    expect(screen.getByText(/exactly as it will be written/)).toBeTruthy()
  })
})

describe('Settings → Feed taste row', () => {
  it('offers a Retry when the setting could not be read, and shows the switch once it can', async () => {
    ;(getTasteSettings as any).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ enabled: false })
    render(<FeedPane onAuthError={() => {}} onNavigate={() => {}} />)
    const retry = await screen.findByRole('button', { name: /Couldn't load · Retry/ })
    fireEvent.click(retry)
    await waitFor(() => expect(screen.queryByRole('button', { name: /Couldn't load · Retry/ })).toBeNull())
    expect(getTasteSettings).toHaveBeenCalledTimes(2)
    expect(screen.getByText('Taste training')).toBeTruthy()
  })
})
