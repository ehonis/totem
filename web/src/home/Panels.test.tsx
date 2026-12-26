import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextAlarm, NowPlaying } from './Panels'

const speaker = (id: string, name: string, state = 'idle') => ({ media: { id: `media_player.${id}`, name, state, volume: 0.4 }, name })

describe('Home\'s cards', () => {
  afterEach(cleanup)

  it('fold the offline speakers into one row that opens to their names, with nothing to press on them', () => {
    render(<NowPlaying speakers={[speaker('a', 'Desk')]} offline={[speaker('b', 'Hall', 'unavailable'), speaker('c', 'Patio', 'unavailable')]} change={vi.fn()} disabled={false} />)
    expect(screen.getByRole('group', { name: 'Desk' })).toBeInTheDocument()
    const fold = screen.getByRole('button', { name: '2 offline' })
    expect(screen.queryByText('Hall')).not.toBeInTheDocument()
    fireEvent.click(fold)
    expect(fold).toHaveAttribute('aria-expanded', 'true')
    expect(within(screen.getByRole('list')).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['Hall', 'Patio'])
    expect(screen.queryByRole('group', { name: 'Hall' })).not.toBeInTheDocument()
  })

  it('show no offline row while every speaker answers, and no card with none at all', () => {
    const { container, rerender } = render(<NowPlaying speakers={[speaker('a', 'Desk', 'off')]} offline={[]} change={vi.fn()} disabled={false} />)
    expect(screen.queryByRole('button', { name: /offline/ })).not.toBeInTheDocument()
    // Turned off is not out of reach: brown noise still starts on it.
    expect(screen.getByRole('button', { name: 'Play brown noise' })).toBeEnabled()
    rerender(<NowPlaying speakers={[]} offline={[]} change={vi.fn()} disabled={false} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('say there is no alarm when there is none', () => {
    render(<NextAlarm alarm={null} onOpen={() => {}} />)
    expect(screen.getByText('No alarm set')).toBeInTheDocument()
  })
})
