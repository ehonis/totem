// Where the "could not be loaded" line goes for the two lazy pages that are not
// drawn in the page column (pages.ts). As a bare block they would land in the
// shell's grid as an extra track, squeezing everything into one-word lines.
// Their classes come from the first sheet (App.tsx's ?page-css imports).
import React, { useEffect, type ReactNode } from 'react'
import { TI } from './chat/ui'
import { IconX } from './chat/icons'

/** Settings: the line inside the dialog's own frame, which still closes with ×, Esc or the backdrop. */
export function SettingsLoadFailed({ onClose, narrow, children }: { onClose: () => void; narrow?: boolean; children?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    <div className="stg-root" onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`stg${narrow ? ' stg-narrow' : ''}`} role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1}>
        <div className="stg-main">
          <header className="stg-head">
            <strong>Settings</strong>
            <span style={{ flex: 1 }} />
            <button type="button" className="stg-icon-btn stg-close" aria-label="Close settings" title="Close (Esc)" onClick={onClose}>
              <TI icon={IconX} size={17} />
            </button>
          </header>
          <div className="stg-body">{children}</div>
        </div>
      </div>
    </div>
  )
}

/** The terminal: the line inside its panel, the shell's grid track, with a close button. */
export function TerminalLoadFailed({ onClose, children }: { onClose: () => void; children?: ReactNode }) {
  return (
    <aside className="term-panel" data-shortcuts-off>
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 6 }}>
        <button type="button" className="btn compact ghost" aria-label="Close the terminal" onClick={onClose}>
          <TI icon={IconX} size={15} />
        </button>
      </div>
      {children}
    </aside>
  )
}
