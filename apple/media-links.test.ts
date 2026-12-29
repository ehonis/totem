// Signed links for Messages pictures: each opens one thing, for a day at most.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createMediaLinks, mediaIn } from './media-links.ts'

const HOUR = 3_600_000
const url = (what, { exp, sigs }, sig = sigs[what]) => new URL(`http://x/api/apple/${what}${what.includes('?') ? '&' : '?'}exp=${exp}&sig=${sig}`)

test('an answer names every picture in it, wherever it sits', () => {
  const body = {
    chat: { id: 3, isGroup: true, photo: true, participants: [{ handle: '+15550101001', photo: true }, { handle: '+15550101002', photo: false }] },
    messages: [
      { id: 90, attachments: [{ id: 12 }], reactions: [{ stickerId: 13 }], link: { imageId: 14, iconId: 15 }, replyTo: { attachment: { id: 16 } } },
    ],
    media: [{ id: 17 }],
    contacts: [{ photo: true, phones: [{ number: '+1 555' }], emails: [{ address: 'a@b.co' }] }],
  }
  assert.deepEqual([...mediaIn(body)].sort(), [
    'attachments/12', 'attachments/13', 'attachments/14', 'attachments/15', 'attachments/16', 'attachments/17',
    'avatar?handle=%2B1%20555', 'avatar?handle=%2B15550101001', 'avatar?handle=a%40b.co', 'chats/3/photo',
  ])
})

test('a link opens exactly what it was signed for, until it expires', () => {
  let now = Date.UTC(2026, 11, 29, 15)
  const links = createMediaLinks({ secret: 's', now: () => now })
  const { mediaLinks } = links.withLinks({ attachments: [{ id: 12 }, { id: 13 }], handle: '+1555', photo: true })
  assert.equal(links.verify(url('attachments/12', mediaLinks)), true)
  assert.equal(links.verify(url('avatar?handle=%2B1555', mediaLinks)), true)
  // Another file, another kind, a changed expiry, no signature, and any other route.
  assert.equal(links.verify(url('attachments/13', mediaLinks, mediaLinks.sigs['attachments/12'])), false)
  assert.equal(links.verify(url('chats/12/photo', mediaLinks, mediaLinks.sigs['attachments/12'])), false)
  assert.equal(links.verify(url('attachments/12', { ...mediaLinks, exp: mediaLinks.exp + 1 })), false)
  assert.equal(links.verify(url('attachments/12', mediaLinks, '')), false)
  assert.equal(links.verify(url('chats/12', mediaLinks, mediaLinks.sigs['attachments/12'])), false)
  assert.equal(createMediaLinks({ secret: 'other', now: () => now }).verify(url('attachments/12', mediaLinks)), false)
  // The same for hours, so a refetch reloads no picture, and still good after a restart.
  now += HOUR
  assert.deepEqual(createMediaLinks({ secret: 's', now: () => now }).withLinks({ attachments: [{ id: 12 }] }).mediaLinks.sigs['attachments/12'], mediaLinks.sigs['attachments/12'])
  now += 24 * HOUR
  assert.equal(links.verify(url('attachments/12', mediaLinks)), false)
})
