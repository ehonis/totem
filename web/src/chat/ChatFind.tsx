import { useCallback, useEffect, useState, type RefObject } from 'react'
import { COMMANDS } from '../shortcuts'
import { useCommand } from '../useShortcuts'
import ThreadFindBar from './ThreadFindBar'

/**
 * Holds the find bar for the chat on screen. Mounted only while a chat with messages is
 * open, and keyed by it: that is what claims ⌘/Ctrl+F (shortcuts.ts `onlyClaimed`), and
 * another chat starts with no find open.
 */
export default function ChatFind({ scroller, earlier, onLoadEarlier, onOpenChange }: {
  scroller: RefObject<HTMLElement>
  earlier?: 'more' | 'loading' | 'error'
  onLoadEarlier: () => void
  /** The chat stops following its end while he looks for something. */
  onOpenChange: (open: boolean) => void
}) {
  const [focusId, setFocusId] = useState(0)
  const open = focusId > 0
  useCommand(COMMANDS.chatFind, () => setFocusId((n) => n + 1))
  useEffect(() => { onOpenChange(open) }, [open, onOpenChange])
  const close = useCallback(() => { setFocusId(0); document.querySelector<HTMLElement>('.vc-dock .vc-ed')?.focus() }, [])
  // Sending or the jump arrow follows the end again with find still open; a match gone to holds the view once more.
  const onMatch = useCallback(() => onOpenChange(true), [onOpenChange])
  return open ? <ThreadFindBar scroller={scroller} focusId={focusId} earlier={earlier} onLoadEarlier={onLoadEarlier} onMatch={onMatch} onClose={close} /> : null
}
