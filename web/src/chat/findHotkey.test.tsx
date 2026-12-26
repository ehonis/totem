import React, { useRef } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useShortcuts } from '../useShortcuts'
import ChatFind from './ChatFind'

// ⌘/Ctrl+F is the open chat's, but not from under a dialog (Settings focuses its own search
// with it) nor from the terminal, where it pages down in vim.

globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} } as any
afterEach(cleanup)

function Page({ dialog = false, picture = false }: { dialog?: boolean; picture?: boolean }) {
  useShortcuts(() => {})
  const scroller = useRef<HTMLDivElement>(null)
  return (
    <>
      <div ref={scroller} />
      <ChatFind scroller={scroller} onLoadEarlier={() => {}} onOpenChange={() => {}} />
      <aside data-shortcuts-off><textarea data-testid="term" /></aside>
      {dialog && <div role="dialog" aria-modal="true"><input data-testid="settings" /></div>}
      {picture && <div className="vc-lightbox" role="dialog" />}
    </>
  )
}
const press = (el: Element) => fireEvent.keyDown(el, { key: 'f', code: 'KeyF', ctrlKey: true })

it('opens find from the page, and leaves the keys to a dialog and the terminal', () => {
  const { container, getByTestId, rerender } = render(<Page dialog />)
  expect(press(getByTestId('settings'))).toBe(true)
  expect(press(document.body)).toBe(true)
  expect(container.querySelector('.vc-find')).toBeNull()
  rerender(<Page picture />)
  expect(press(document.body)).toBe(true)
  expect(container.querySelector('.vc-find')).toBeNull()
  rerender(<Page />)
  expect(press(getByTestId('term'))).toBe(true)
  expect(container.querySelector('.vc-find')).toBeNull()
  expect(press(document.body)).toBe(false)
  expect(container.querySelector('.vc-find')).not.toBeNull()
})
