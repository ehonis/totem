import { useState } from 'react'
import { NOTE_MAX } from './model'

/** A note under a taste card, wrapping as it grows, saved on Enter or Save; Escape or Cancel closes it. */
export default function NoteBox({ initial, placeholder, onSave, onClose }: {
  initial: string
  placeholder: string
  onSave: (text: string) => Promise<void> | void
  onClose: () => void
}) {
  const [text, setText] = useState(initial)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    // A refused save was already shown on the page; the box stays open with his words.
    try { await onSave(text); onClose() } catch { /* shown by the page */ } finally { setBusy(false) }
  }
  return (
    <form className="taste-note" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <textarea
        autoFocus rows={1} value={text} maxLength={NOTE_MAX} placeholder={placeholder} aria-label={placeholder}
        onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
        onKeyDown={(e) => {
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
          // A note is one line: Enter saves it, as it did in a one-line box.
          else if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) void save() }
        }}
      />
      <button type="button" className="taste-ghost" onClick={onClose}>Cancel</button>
      <button type="submit" className="taste-solid" disabled={busy}>Save</button>
    </form>
  )
}
