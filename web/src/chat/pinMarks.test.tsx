import React, { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { usePinMarks } from './pinMarks'

// `data-pins` on the chat stands in for three :has() rules work.css had:
//   .vc:has(> .vc-pins > .vc-pcard)                 → pcard
//   .vc:has(> .vc-pins > .vc-pin:not(.folded))      → open
// and must say the same thing at every step as the cards fold, unfold, come and go.

afterEach(() => { cleanup() })

function Chat({ pins }: { pins: null | Array<{ project?: boolean; folded?: boolean }> }) {
  const ref = useRef<HTMLDivElement>(null)
  usePinMarks(ref)
  return (
    <div ref={ref} className="vc">
      <header />
      {pins && (
        <div className="vc-pins">
          {pins.map((p, i) => <div key={i} className={['wk-card', p.project ? 'vc-pcard' : '', 'vc-pin', p.folded ? 'folded' : ''].filter(Boolean).join(' ')} />)}
        </div>
      )}
      <div className="vc-scroll" />
    </div>
  )
}

const marks = (el: Element) => (el.getAttribute('data-pins') || '').split(' ').filter(Boolean).sort().join(' ')
const hasRules = (el: Element) => [
  [...el.querySelectorAll(':scope > .vc-pins > .vc-pcard')].length ? 'pcard' : '',
  [...el.querySelectorAll(':scope > .vc-pins > .vc-pin:not(.folded)')].length ? 'open' : '',
].filter(Boolean).sort().join(' ')

it('marks the chat as the :has() rules matched it', async () => {
  const steps: Array<Array<{ project?: boolean; folded?: boolean }> | null> = [
    null,
    [{ folded: true }],
    [{}],
    [{ project: true, folded: true }, { folded: true }],
    [{ project: true }, { folded: true }],
    [{ project: true, folded: true }, {}],
    [{ project: true }],
    null,
  ]
  const { container, rerender } = render(<Chat pins={steps[0]} />)
  const vc = container.querySelector('.vc')!
  for (const pins of steps) {
    rerender(<Chat pins={pins} />)
    await act(async () => {})
    expect(marks(vc), JSON.stringify(pins)).toBe(hasRules(vc))
  }
  // A card folding itself (its own class, not a re-render of the chat).
  rerender(<Chat pins={[{ folded: true }]} />)
  await act(async () => {})
  vc.querySelector('.vc-pin')!.classList.remove('folded')
  await act(async () => {})
  expect(marks(vc)).toBe('open')
})
