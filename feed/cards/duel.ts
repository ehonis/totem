// Two things and one question: which came first, which is further north (feed/deck/).
import { clip, registerCardType } from './registry.ts'
import { gameData, isGameItem } from './deck-fields.ts'

export default registerCardType({
  type: 'duel',
  label: 'Duel',
  itemKinds: ['duel'],
  admit: (item) => isGameItem(item) && item.data.card.options?.length === 2,
  data: (item) => ({
    ...gameData(item),
    options: item.data.card.options.map((o) => ({ label: clip(o.label, 160), note: o.note ? clip(o.note, 120) : null })),
  }),
})
