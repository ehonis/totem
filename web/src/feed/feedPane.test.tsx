// Settings → Feed › What the deck is made of, against a mocked bridge.
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  getFeedSettings: vi.fn(), saveFeedSettings: vi.fn(), getFeedProfile: vi.fn(), saveFeedProfile: vi.fn(), getFeedPrompts: vi.fn(),
  addFeedPrompt: vi.fn(), removeFeedPrompt: vi.fn(), getTasteSettings: vi.fn(), saveTasteSettings: vi.fn(),
}))
vi.mock('./api', () => ({ FEED_SETTINGS_SAVED: 'totem:feed-settings-saved', ...api }))
vi.mock('../components/settings/FeedSourcesSection', () => ({ default: () => null }))
const toast = vi.hoisted(() => ({ pushError: vi.fn(), pushSuccess: vi.fn() }))
vi.mock('../toast', () => toast)
import FeedPane from '../components/settings/FeedPane'

const settings = (over = {}) => ({ enabled: true, refreshesPerDay: 5, pending: null, mix: 'balanced', ...over })
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  api.getFeedSettings.mockResolvedValue(settings())
  api.getFeedProfile.mockResolvedValue({ text: '', by: null, at: null })
  api.getFeedPrompts.mockResolvedValue({ prompts: [] })
  api.getTasteSettings.mockResolvedValue({ enabled: false })
  toast.pushError.mockReset()
})
afterEach(cleanup)
const mix = async () => (await screen.findByRole('combobox', { name: 'What the deck is made of' })) as HTMLSelectElement
const show = () => render(<FeedPane onAuthError={() => {}} onNavigate={() => {}} />)

it('offers the three mixes, saves the one he picks and says what it deals', async () => {
  api.saveFeedSettings.mockResolvedValue(settings({ mix: 'news' }))
  show()
  const box = await mix()
  expect([...box.options].map((o) => o.text)).toEqual(['Mostly fun', 'Balanced', 'Mostly news'])
  expect(box.value).toBe('balanced')
  fireEvent.change(box, { target: { value: 'news' } })
  expect(api.saveFeedSettings).toHaveBeenCalledWith({ mix: 'news' })
  expect(await screen.findByText('Seven stories, a few facts and games')).toBeTruthy()
  expect(box.value).toBe('news')
})

it('keeps the old mix when the save fails', async () => {
  api.saveFeedSettings.mockRejectedValue(new Error('no'))
  show()
  const box = await mix()
  fireEvent.change(box, { target: { value: 'fun' } })
  await waitFor(() => expect(toast.pushError).toHaveBeenCalled())
  expect(box.value).toBe('balanced')
})

it('reads an older bridge that names no mix as Balanced', async () => {
  api.getFeedSettings.mockResolvedValue(settings({ mix: undefined }))
  show()
  expect((await mix()).value).toBe('balanced')
})
