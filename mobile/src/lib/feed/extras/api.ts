// The card extras' calls (feed/extras/http.ts), the web's web/src/feed/extras/api.ts.
// None spends a refresh or makes a card.
import { api } from '../../api'
import type { CardExtras } from '../types'

const card = (id: string, what: string) => `/api/feed/cards/${encodeURIComponent(id)}/${what}`

/** One paragraph, asked once per card and kept. */
export const explainCard = (id: string) => api<CardExtras>(card(id, 'explain'), { method: 'POST' })
/** Three key points of a long post, thread, read or video, asked once and kept. */
export const collapseCard = (id: string) => api<CardExtras>(card(id, 'collapse'), { method: 'POST' })
/** Appends the card to the notes repo's feed/saved.md, once, because he asked. */
export const saveCardToMemory = (id: string) => api<CardExtras>(card(id, 'memory'), { method: 'POST' })
/** Makes a task from the card, once, because he asked. */
export const saveCardAsTask = (id: string) => api<CardExtras & { taskId: string }>(card(id, 'task'), { method: 'POST' })
