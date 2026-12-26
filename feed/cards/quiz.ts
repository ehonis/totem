// A question with three or four answers, one right (feed/deck/).
import { registerCardType } from './registry.ts'
import { gameData, isGameItem, optionList } from './deck-fields.ts'

export default registerCardType({
  type: 'quiz',
  label: 'Quiz',
  itemKinds: ['quiz'],
  admit: (item) => isGameItem(item) && Boolean(optionList(item)),
  data: (item) => ({ ...gameData(item), options: optionList(item) }),
})
