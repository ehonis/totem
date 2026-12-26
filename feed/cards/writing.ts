// A taste card: one writing context (a channel and an audience) with two drafts
// to pick from (docs/feed.md → Taste training). Made by feed/taste/service.ts from
// its own pool, never from a source's items.
import { isAudience, isChannel, isSituation, SITUATIONS } from '../taste/contexts.ts'
import { clip, registerCardType } from './registry.ts'

const text = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n)

export default registerCardType({
  type: 'writing',
  label: 'Writing',
  itemKinds: [],
  data: () => ({}),
  compose: ([item]) => {
    const d = item?.data || {}
    if (!isChannel(d.channel) || !isAudience(d.audience)) return null
    const drafts = (Array.isArray(d.drafts) ? d.drafts : [])
      .filter((x) => (x?.id === 'a' || x?.id === 'b') && text(x.text, 1200))
      .map((x) => ({ id: x.id, text: text(x.text, 1200) }))
    if (drafts.length !== 2 || drafts[0].id === drafts[1].id) return null
    const real = d.origin === 'real'
    return {
      tasteId: clip(d.tasteId, 40),
      origin: real ? 'real' : 'generated',
      channel: d.channel,
      audience: d.audience,
      situation: isSituation(d.situation) ? d.situation : null,
      situationLabel: isSituation(d.situation) ? SITUATIONS[d.situation] : null,
      from: real ? clip(d.from, 40) || null : null,
      incoming: text(d.incoming, 600) || null,
      scenario: real ? null : clip(d.scenario, 200) || null,
      drafts,
      differs: clip(d.differs, 140) || null,
    }
  },
})
