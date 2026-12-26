import { useEffect, useRef, useState } from 'react'
import IconArrowUp from '@tabler/icons-react/dist/esm/icons/IconArrowUp.mjs'
import IconBookmark from '@tabler/icons-react/dist/esm/icons/IconBookmark.mjs'
import IconBookmarkFilled from '@tabler/icons-react/dist/esm/icons/IconBookmarkFilled.mjs'
import IconRefresh from '@tabler/icons-react/dist/esm/icons/IconRefresh.mjs'
import IconSettings from '@tabler/icons-react/dist/esm/icons/IconSettings.mjs'
import IconSparkles from '@tabler/icons-react/dist/esm/icons/IconSparkles.mjs'
import { TI } from '../chat/ui'
import { leftLabel, refreshDots } from './model'
import type { FeedState } from './types'
import { WeekBanner, WrapChips, type useWrapped } from './wrapped/Wrapped'
import { wrapIntent } from './wrapped/model'

/**
 * Everything that is not the deck, behind one button: ask for something, the saved
 * chips, another round, the wraps and the settings. Escape or a click outside closes it.
 */
export default function AskPanel({ state, busy, wrapped, onAsk, onRound, onSettings, onClose }: {
  state: FeedState
  busy: null | 'open' | 'refresh' | 'prompt'
  wrapped: ReturnType<typeof useWrapped>
  /** Resolves true once the cards are in. */
  onAsk: (text: string, save: boolean) => Promise<boolean>
  onRound: () => void
  onSettings: () => void
  /** `refocus` when he closed it, so the button that opened it has the focus again. */
  onClose: (refocus?: boolean) => void
}) {
  const [prompt, setPrompt] = useState('')
  const [save, setSave] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const left = state.refreshes.left
  const spent = left <= 0
  const wantsWrap = wrapIntent(prompt)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    field.current?.focus({ preventScroll: true })
    const outside = (e: Event) => { if (!(e.target as Element)?.closest?.('.deck-ask-panel, .deck-ask-button')) close.current() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); close.current(true) } }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc) }
  }, [])

  const dots = refreshDots(state.refreshes)
  return (
    <div ref={box} className="deck-ask-panel" role="dialog" aria-label="Ask the Feed">
      <WeekBanner state={wrapped.state} onOpen={wrapped.openWeek} />
      <form
        className={`feed-prompt${spent ? ' spent' : ''}`}
        onSubmit={(e) => {
          e.preventDefault()
          if (wantsWrap) { void wrapped.ask(wantsWrap); setPrompt(''); setSave(false) }
          else if (prompt.trim() && !spent) void onAsk(prompt.trim(), save).then((ok) => { if (ok) { setPrompt(''); setSave(false) } })
        }}
      >
        <TI icon={IconSparkles} size={16} />
        <input
          ref={field}
          value={prompt}
          maxLength={300}
          disabled={Boolean(busy)}
          placeholder={spent ? 'No refreshes left · a wrap is free' : 'Ask for something, like “AI news”'}
          aria-label="Ask the Feed for something (costs one refresh; a wrap is free)"
          onChange={(e) => setPrompt(e.target.value)}
        />
        {!spent && prompt.trim() && !wantsWrap && (
          <button type="button" className={`feed-icon-btn${save ? ' on' : ''}`} aria-pressed={save} title={save ? 'Will be saved as a chip' : 'Save as a chip'} aria-label="Save as a chip" onClick={() => setSave(!save)}>
            <TI icon={save ? IconBookmarkFilled : IconBookmark} size={16} />
          </button>
        )}
        <button type="submit" className="feed-send" disabled={!prompt.trim() || Boolean(busy) || (spent && !wantsWrap)} aria-label={wantsWrap ? 'Wrap (free)' : 'Ask (one refresh)'}>
          <TI icon={IconArrowUp} size={16} />
        </button>
      </form>
      {state.prompts.length > 0 && (
        <div className="feed-chips" role="list">
          {state.prompts.map((p) => (
            <button key={p.id} type="button" role="listitem" className="feed-chip" disabled={spent || Boolean(busy)} title={spent ? 'No refreshes left today' : `Ask “${p.text}” (one refresh)`}
              onClick={() => void onAsk(p.text, false)}>{p.text}</button>
          ))}
        </div>
      )}
      <p className="deck-ask-status" role="status">{busy === 'prompt' ? 'Searching the web…' : busy === 'refresh' ? 'Dealing another round…' : ''}</p>
      <div className="deck-ask-row">
        <button type="button" className="pk-btn" disabled={spent || Boolean(busy)} onClick={onRound}><TI icon={IconRefresh} size={16} />Another round</button>
        <span className="deck-ask-left" aria-label={`${left} of ${state.refreshes.perDay} refreshes left today`}>
          {dots.length > 0 && <span className="feed-dots" aria-hidden>{dots.map((on, i) => <i key={i} className={on ? '' : 'off'} />)}</span>}
          {leftLabel(left)}
        </span>
      </div>
      <hr />
      <h2>Wrap your week</h2>
      <WrapChips asking={wrapped.asking} refused={wrapped.refused} onAsk={wrapped.ask} onDismiss={wrapped.dismissRefusal} />
      <hr />
      <button type="button" className="deck-ask-settings" onClick={onSettings}><TI icon={IconSettings} size={16} />What the Feed deals you</button>
    </div>
  )
}
