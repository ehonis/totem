// A line counted from his own data, linking to the page it came from (feed/deck/own.ts).
import { clip, registerCardType } from './registry.ts'

export default registerCardType({
  type: 'you',
  label: 'You',
  itemKinds: ['you'],
  // A page of the dashboard, never an address.
  admit: (item) => /^\/[a-z/]+$/.test(String(item.data.card?.page || '')),
  data: ({ data: { card } }) => ({ text: clip(card.text, 300), site: 'Totem', page: card.page, pageLabel: clip(card.pageLabel, 40) }),
})
