// A short post: someone's words, drawn from data (never the site's own embed).
// Wave 2's X reader makes these; a prompt run can too.
import { clip, registerCardType } from './registry.ts'

export default registerCardType({
  type: 'post',
  label: 'Post',
  itemKinds: ['post'],
  data: (item) => ({
    text: clip(item.data.text || item.title, 600),
    handle: item.data.handle ? clip(item.data.handle, 60) : null,
    platform: item.data.platform ? clip(item.data.platform, 30) : null,
  }),
})
