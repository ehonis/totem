// Run with `node --test web/src/components/railFit.test.ts`.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fitRail, slotsIn } from './railFit.ts'

describe('how much of the rail fits', () => {
  it('counts whole buttons and the gaps between them', () => {
    assert.equal(slotsIn(44, 44, 6), 1)
    assert.equal(slotsIn(94, 44, 6), 2)
    assert.equal(slotsIn(93, 44, 6), 1)
    // A half-pixel lost to a zoomed window is not a missing button.
    assert.equal(slotsIn(93.6, 44, 6), 2)
    assert.equal(slotsIn(0, 44, 6), 0)
    assert.equal(slotsIn(20, 44, 6), 0)
  })

  it('leaves the pills alone while every page and More fit', () => {
    assert.deepEqual(fitRail(11, 12, 14), { fold: false, pages: 11 })
  })

  it('folds the pills before a page leaves', () => {
    assert.deepEqual(fitRail(11, 11, 12), { fold: true, pages: 11 })
    assert.deepEqual(fitRail(11, 9, 12), { fold: true, pages: 11 })
  })

  it('then keeps a slot for More, and never asks for fewer than no pages', () => {
    assert.deepEqual(fitRail(11, 8, 10), { fold: true, pages: 9 })
    assert.deepEqual(fitRail(11, 0, 1), { fold: true, pages: 0 })
    assert.deepEqual(fitRail(11, 0, 0), { fold: true, pages: 0 })
  })
})
