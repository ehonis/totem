// One moment from this date in another year (feed/deck/).
import { registerCardType } from './registry.ts'
import { factData } from './deck-fields.ts'

export default registerCardType({
  type: 'onthisday',
  label: 'On this day',
  itemKinds: ['onthisday'],
  admit: (item) => Boolean(item.data.card?.source?.url) && Number.isInteger(item.data.card?.year),
  data: (item) => ({ ...factData(item), year: item.data.card.year }),
})
