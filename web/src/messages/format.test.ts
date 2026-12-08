import { describe, expect, it } from 'vitest'
import { attachmentWord } from './Actions'
import type { Message } from './api'
import { badgeLabel, displayTitle, firstName, formatHandle, highlightParts, initials, joinWords, jumboEmoji, layoutThread, listTime, mergeLatest, prependOlder, previewText, reactionLabel, receiptText, settlePending, snippetAround, tapbackBadges, upsertPending } from './format'

const NOW = new Date(2026, 9, 5, 15, 0) // Mon 5 Oct 2026, 3 pm local

let nextId = 1
function msg(at: Date, over: Partial<Message> = {}): Message {
  return {
    id: nextId++, at: at.toISOString(), fromMe: false, sender: '+15550001', senderName: 'Ada', text: 'hi',
    service: 'iMessage', attachments: [], reactions: [], ...over,
  }
}
const at = (h: number, m = 0, dayOffset = 0) => new Date(2026, 9, 5 + dayOffset, h, m)

describe('listTime', () => {
  it('shows a clock time for today and words for the recent past', () => {
    expect(listTime(at(9, 5).toISOString(), NOW)).toMatch(/9.*05/)
    expect(listTime(at(23, 0, -1).toISOString(), NOW)).toBe('Yesterday')
    const fourDaysAgo = at(12, 0, -4)
    expect(listTime(fourDaysAgo.toISOString(), NOW)).toBe(fourDaysAgo.toLocaleDateString(undefined, { weekday: 'long' }))
  })
  it('is empty for nothing', () => {
    expect(listTime(null, NOW)).toBe('')
    expect(listTime('not a date', NOW)).toBe('')
  })
})

describe('previewText', () => {
  it('prefixes the owner\'s own messages and names a bare attachment', () => {
    expect(previewText({ at: NOW.toISOString(), fromMe: true, text: 'on my way' })).toBe('You: on my way')
    expect(previewText({ at: NOW.toISOString(), fromMe: false, text: '' })).toBe('Attachment')
    expect(previewText({ at: NOW.toISOString(), fromMe: false, text: 'a\n\nb' })).toBe('a b')
    expect(previewText(null)).toBe('')
  })
})

describe('layoutThread', () => {
  it('puts a timestamp line at the start and after an hour of quiet', () => {
    const items = layoutThread([msg(at(9)), msg(at(9, 2)), msg(at(11))], false, NOW)
    expect(items.map((i) => !!i.divider)).toEqual([true, false, true])
    expect(items[0].divider).toMatch(/^Today /)
  })

  it('groups one sender\'s close messages into a run', () => {
    const items = layoutThread([
      msg(at(9)), msg(at(9, 1)), msg(at(9, 2), { fromMe: true, sender: 'me' }), msg(at(9, 3)), msg(at(9, 20)),
    ], true, NOW)
    expect(items.map((i) => [i.first, i.last])).toEqual([
      [true, false], [false, true], [true, true], [true, true], [true, true],
    ])
    // Sender names only on others' runs in a group chat.
    expect(items.map((i) => i.showSender)).toEqual([true, false, false, true, true])
  })

  it('never names the sender in a one-to-one chat', () => {
    expect(layoutThread([msg(at(9))], false, NOW)[0].showSender).toBe(false)
  })
})

describe('mergeLatest / prependOlder', () => {
  it('keeps older pages a poll does not cover and takes the poll for the rest', () => {
    const a = msg(at(8)), b = msg(at(9)), c = msg(at(10))
    const cFresh = { ...c, reactions: [{ by: 'Ada', kind: 'loved' }] }
    const d = msg(at(11))
    const merged = mergeLatest([a, b, c], [b, cFresh, d])
    expect(merged.map((m) => m.id)).toEqual([a.id, b.id, c.id, d.id])
    expect(merged[2].reactions).toHaveLength(1)
    expect(mergeLatest([a], [])).toEqual([a])
  })
  it('prepends without duplicates', () => {
    const a = msg(at(8)), b = msg(at(9))
    expect(prependOlder([b], [a, b]).map((m) => m.id)).toEqual([a.id, b.id])
  })
})

describe('small labels', () => {
  it('reads tapbacks and initials naturally', () => {
    expect(reactionLabel({ by: 'Ada', kind: 'loved' })).toBe('Ada loved')
    expect(reactionLabel({ by: 'Me', kind: 'liked' })).toBe('You liked')
    expect(initials('Ada Lovelace')).toBe('AL')
    expect(initials('Ada')).toBe('A')
    expect(initials('+1 (555) 000-1234')).toBe('#')
  })
})


describe('names and numbers', () => {
  it('formats North American numbers and leaves the rest alone', () => {
    expect(formatHandle('+15550101001')).toBe('+1 (555) 010-1001')
    expect(formatHandle('5550101001')).toBe('(555) 010-1001')
    expect(formatHandle('sam@example.com')).toBe('sam@example.com')
    expect(formatHandle('+447700900123')).toBe('+447700900123')
    expect(formatHandle('12345')).toBe('12345')
    expect(displayTitle('+15550107788')).toBe('+1 (555) 010-7788')
    expect(displayTitle('Weekend Climb')).toBe('Weekend Climb')
    expect(firstName('Maya Chen')).toBe('Maya')
    expect(firstName('+15550107788')).toBe('+1 (555) 010-7788')
  })
})

describe('jumboEmoji', () => {
  it('counts one to three emoji and nothing else', () => {
    expect(jumboEmoji('👍')).toBe(1)
    expect(jumboEmoji('🙋‍♀️🔥')).toBe(2)
    expect(jumboEmoji('👍🏽👍🏽👍🏽')).toBe(3)
    expect(jumboEmoji('🇺🇸')).toBe(1)
    expect(jumboEmoji('👍👍👍👍')).toBe(0)
    expect(jumboEmoji('ok 👍')).toBe(0)
    expect(jumboEmoji('1')).toBe(0)
    expect(jumboEmoji('')).toBe(0)
  })
})

describe('tapbackBadges', () => {
  it('one badge per distinct reaction, the owner’s marked', () => {
    const badges = tapbackBadges([
      { by: 'Sofia Alvarez', type: 'love', kind: 'loved' },
      { by: 'Leo Park', type: 'like', kind: 'liked' },
      { by: 'Me', fromMe: true, type: 'like', kind: 'liked' },
      { by: 'Maya Chen', type: 'emoji', emoji: '🔥', kind: 'reacted 🔥 to' },
    ])
    expect(badges.map((b) => [b.key, b.people.length, b.mine])).toEqual([['love', 1, false], ['like', 2, true], ['emoji:🔥', 1, false]])
    expect(badgeLabel(badges[1])).toBe('Liked by Leo and you')
    expect(badgeLabel(badges[2])).toBe('Reacted 🔥 by Maya')
  })
  it('reads an older server’s verbs', () => {
    expect(tapbackBadges([{ by: 'Ada', kind: 'laughed at' }])[0].type).toBe('laugh')
  })
})

describe('receiptText', () => {
  it('Not Delivered, Read (one-to-one only), Sent as Text Message, Delivered', () => {
    expect(receiptText({ failed: true }, false)).toBe('Not Delivered')
    expect(receiptText({ readAt: at(14, 30).toISOString(), deliveredAt: at(14, 0).toISOString() }, false, NOW)).toMatch(/^Read 2.*30/)
    expect(receiptText({ readAt: at(14, 30).toISOString(), deliveredAt: at(14, 0).toISOString() }, true, NOW)).toBe('Delivered')
    expect(receiptText({ downgraded: true, deliveredAt: at(14, 0).toISOString() }, false)).toBe('Sent as Text Message')
    expect(receiptText({}, false)).toBe(null)
  })
})

describe('search helpers', () => {
  it('marks every hit, case-insensitively, and keeps the text whole', () => {
    const parts = highlightParts('New rope came in, rope!', 'ROPE')
    expect(parts.map((p) => p.text).join('')).toBe('New rope came in, rope!')
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['rope', 'rope'])
    expect(highlightParts('a.b', '.')).toEqual([{ text: 'a.b', hit: false }])
  })
  it('starts a long message near its first hit', () => {
    expect(snippetAround(`${'x'.repeat(200)} needle`, 'needle', 10).startsWith('…')).toBe(true)
  })
})

describe('layoutThread with status lines', () => {
  it('a group event or an unsent message ends the run around it', () => {
    const a = msg(at(10, 0))
    const ev = msg(at(10, 1), { event: 'Leo left the conversation.', text: '' })
    const b = msg(at(10, 2))
    const items = layoutThread([a, ev, b], true, NOW)
    expect(items.map((i) => [i.first, i.last, i.showSender])).toEqual([[true, true, true], [true, true, false], [true, true, true]])
  })
})


describe('upsertPending', () => {
  it('keeps a batch in send order while each bubble updates (photo, then words)', () => {
    let list = [{ tempId: 'f1', state: 'sending' }, { tempId: 'f2', state: 'sending' }, { tempId: 't1', state: 'sending' }]
    // The first photo's upload is retried, then the words start: nothing moves.
    list = upsertPending(list, { tempId: 'f1', state: 'sending' })
    list = upsertPending(list, { tempId: 't1', state: 'failed' })
    expect(list.map((p) => p.tempId)).toEqual(['f1', 'f2', 't1'])
    expect(list[2].state).toBe('failed')
    expect(upsertPending(list, { tempId: 'n', state: 'sending' }).map((p) => p.tempId)).toEqual(['f1', 'f2', 't1', 'n'])
  })
})


describe('attachmentWord', () => {
  const base = { id: 1, text: '', attachments: [], reactions: [] } as any
  const file = (mime: string | null, extra = {}) => ({ id: 1, name: 'a.bin', mime, bytes: 1, sticker: false, ...extra })
  it('names a wordless message by what it carries', () => {
    expect(attachmentWord({ ...base, attachments: [file('image/jpeg')] })).toBe('Photo')
    expect(attachmentWord({ ...base, attachments: [file('image/jpeg'), file('image/png')] })).toBe('2 photos')
    expect(attachmentWord({ ...base, attachments: [file('video/mp4')] })).toBe('Video')
    expect(attachmentWord({ ...base, audio: true, attachments: [file('audio/x-caf')] })).toBe('Voice message')
    expect(attachmentWord({ ...base, attachments: [file('application/pdf', { name: 'lease.pdf' })] })).toBe('lease.pdf')
    expect(attachmentWord({ ...base, attachments: [file('image/png', { sticker: true })] })).toBe('Sticker')
  })
})

describe('settlePending', () => {
  const row = (id: number, text: string, extra = {}) => ({ id, fromMe: true, text, attachments: [], reactions: [], ...extra }) as any
  it('an earlier identical message never settles a new bubble', () => {
    const pending = [{ tempId: 'b', text: 'ok', after: 10 }]
    expect(settlePending(pending, [row(9, 'ok'), row(10, 'hi')]).settled).toEqual([])
    expect(settlePending(pending, [row(9, 'ok'), row(11, 'ok')]).settled).toEqual(pending)
  })
  it('two quick identical messages need two rows', () => {
    const pending = [{ tempId: 'a', text: 'ok', after: 10 }, { tempId: 'b', text: 'ok', after: 10 }]
    const one = settlePending(pending, [row(11, 'ok')])
    expect(one.settled.map((p) => p.tempId)).toEqual(['a'])
    expect(one.keep.map((p) => p.tempId)).toEqual(['b'])
  })
  it('a row a send already named is not taken by another bubble', () => {
    const pending = [{ tempId: 'a', text: 'ok', after: 10 }, { tempId: 'b', text: 'ok', after: 10, messageId: 11 }]
    const out = settlePending(pending, [row(11, 'ok')])
    expect(out.settled.map((p) => p.tempId)).toEqual(['b'])
    expect(out.keep.map((p) => p.tempId)).toEqual(['a'])
  })
  it('a bubble whose send named its row waits for that row', () => {
    const pending = [{ tempId: 'a', text: 'ok', after: 10, messageId: 12 }]
    expect(settlePending(pending, [row(11, 'ok')]).settled).toEqual([])
    expect(settlePending(pending, [row(11, 'ok'), row(12, 'ok')]).settled).toEqual(pending)
  })
  it('a file settles by the name the bridge staged', () => {
    const pending = [{ tempId: 'f', text: '', after: 10, file: { name: 'IMG_1.jpg' } }]
    const att = { id: 1, name: 'IMG_1.jpg', mime: 'image/jpeg', bytes: 1, sticker: false }
    expect(settlePending(pending, [row(11, '', { attachments: [att] })]).settled).toEqual(pending)
    expect(settlePending(pending, [row(9, '', { attachments: [att] })]).settled).toEqual([])
  })
})

describe('joinWords', () => {
  it('puts back words that failed without dropping or doubling what was typed since', () => {
    expect(joinWords('A', '')).toBe('A')
    expect(joinWords('A', 'B')).toBe('A\nB')
    expect(joinWords('A', 'A')).toBe('A')
    expect(joinWords('A', 'A\nB')).toBe('A\nB')
    // A short word inside what was typed since is not the same words.
    expect(joinWords('ok', 'okay then')).toBe('ok\nokay then')
  })
})
