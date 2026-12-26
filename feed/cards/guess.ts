// Guess a year or a number on a slider, scored by how close (feed/deck/).
import { registerCardType } from './registry.ts'
import { gameData, isGameItem } from './deck-fields.ts'

export default registerCardType({
  type: 'guess',
  label: 'Guess the number',
  itemKinds: ['guess'],
  admit: (item) => {
    const { min, max, step } = item.data.card || {}
    return isGameItem(item) && [min, max, step].every(Number.isFinite) && min < max && step > 0
  },
  data: (item) => {
    const { min, max, step, unit } = item.data.card
    return { ...gameData(item), min, max, step, unit: String(unit || '') }
  },
})
