// A picture that starts close in: what or where is it? (feed/deck/)
import { registerCardType } from './registry.ts'
import { gameData, isGameItem, optionList } from './deck-fields.ts'

export default registerCardType({
  type: 'spot',
  label: 'Spot it',
  itemKinds: ['spot'],
  admit: (item) => isGameItem(item) && Boolean(optionList(item)) && Boolean(item.data.card.picture) && item.data.card.zoom?.length > 0,
  data: (item) => ({ ...gameData(item), options: optionList(item), zoom: item.data.card.zoom, focus: item.data.card.focus }),
})
