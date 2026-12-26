// One surprising fact that turns over to its story, with its source (feed/deck/).
import { registerCardType } from './registry.ts'
import { factData } from './deck-fields.ts'

export default registerCardType({
  type: 'fact',
  label: 'Fact',
  itemKinds: ['fact'],
  admit: (item) => Boolean(item.data.card?.source?.url),
  data: factData,
})
