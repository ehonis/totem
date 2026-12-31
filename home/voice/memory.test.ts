// Run with: node --test home/voice/memory.test.ts
//
// "Remember that…" by voice (home/voice/memory.ts): the line written, what is refused, and
// what counts as asking for a memory and as claiming one was kept.
import test from 'node:test'
import assert from 'node:assert/strict'
import { asksToRemember, claimsRemembered, createVoiceMemory, holdsSecret, MEMORY_MAX, memoryEntry, SECRET_REFUSED, withLine } from './memory.ts'

// 23:30 on the 31st in New York, already the next year in UTC.
const AT = Date.parse('2027-01-01T04:30:00Z')
const NY = { at: AT, tz: 'America/New_York' }

test('each kind goes to its own note, dated in his time zone, in that note\'s format', () => {
  assert.deepEqual(memoryEntry({ text: ' The spare key is with\nSam | next door. ', topic: 'Spare Key', kind: 'fact' }, NY), { path: 'profile/facts.md', title: '# Facts', line: '- 2026-12-31 | spare key | The spare key is with Sam, next door.', text: 'The spare key is with Sam, next door.' })
  assert.equal(memoryEntry({ text: 'Likes oat milk.', topic: 'milk', kind: 'preference' }, NY).path, 'profile/preferences.md')
  const event = memoryEntry({ text: 'Ran 5 miles.', topic: 'run', kind: 'event' }, NY)
  assert.equal(event.path, 'events/2026-12.md')
  assert.equal(event.line, '2026-12-31 23:30 EST | voice | run | reported | Ran 5 miles.')
  for (const bad of [{ text: '', kind: 'fact' }, { text: 'x y z', kind: '../../etc' }, { text: 'x'.repeat(MEMORY_MAX + 1), kind: 'fact' }]) assert.ok(memoryEntry(bad, NY).error)
})

test('a line joins the list it belongs to, starts a new note under its title, and is never written twice', () => {
  const line = '- 2026-12-31 | milk | Likes oat milk.'
  assert.equal(withLine('', line, '# Preferences'), `# Preferences\n\n${line}\n`)
  assert.equal(withLine('# P\n\n- 2026-01-01 | a | b\n\n', line, '# P'), `# P\n\n- 2026-01-01 | a | b\n${line}\n`)
  assert.equal(withLine('# P\n\nSome prose.\n', line, '# P'), `# P\n\nSome prose.\n\n${line}\n`)
  assert.equal(withLine(`# P\n\n${line}\n- 2026-12-31 | x | y\n`, line, '# P'), null)
})

test('passwords, codes and card numbers are refused, in his words or the model\'s', async () => {
  for (const t of ['The wifi password is hunter two', 'my pin is 4 4 1 1', 'my PIN number is four four one one', 'the garage code is 4411', 'door code four one two two', 'the password for the bank is swordfish', 'my card is 4111 1111 1111 1111', 'API key is abc', 'my social security number is 1', 'sk-abcdefghijklmnopqrstuvwxyz123456',
    'the code for the garage is 4411', 'the code to the front door is 4411', 'the combination to the safe is 12 34 56', 'my locker combination is 12 24 36', 'my combination is 12 24 36', 'the keypad code is 4411',
    'my new PIN 1234', 'my debit card pin 4821', '4411 is my PIN', "my pin's 4411", 'the wifi password hunter2', "the wifi password's sunshine", 'the wifi key is sunshine42', 'the password I use for the bank is hunter2', 'I changed my password to hunter2', 'I changed my password to the bank yesterday', 'I use sunshine for my wifi password', 'I changed my WiFi password from rain to sunshine', 'I use sunshine for my wifi key', 'my Netflix login is sam and sunshine12', 'the wifi passkey is sunshine', 'my wifi pass is sunshine', 'the combo is 12 24 36',
    'my social is 123-45-6789', 'my social security number 123-45-6789', 'my SSN is 123 45 6789', '123-45-6789', 'my bank account number is 12345678',
    'sunshine is my wifi password', 'use sunshine as my password', 'twenty two eleven is my gate code', 'the garage code is twenty two eleven', 'the gate code is open sesame', 'four one one one one one one one one one one one one one one one']) assert.ok(holdsSecret(t), t)
  for (const t of ['The spare key is with Sam', 'My login is on a sticky note', 'The login page has 404 errors', 'I applied for my social security card today', 'Sam asked for the network key', 'The bank password reset is on Friday', 'His password manager is Bitwarden', 'Sam is at 216 555 0142', 'The coat has a silver pin on it', 'The zip code is 44044', 'Gate 12 is the closest one', 'The pin is on the map', 'The access key for the shed is with Sam', 'The area code is 216', 'Sam is at +44 20 7946 0958', 'I have two bikes and one car', 'The garage door is blue', 'The gate code is with Sam', '216 is my area code', 'Bitwarden is my password manager', 'My shoe size is 11']) assert.ok(!holdsSecret(t), t)
  // A long text takes no longer than its length.
  const started = Date.now()
  for (const t of ['1 ', 'one ', 'garage code ', 'password ', '1', 'a']) holdsSecret(t.repeat(50_000))
  assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`)
  const written = []
  const m = createVoiceMemory({ append: async (...a) => { written.push(a); return { added: true } } })
  assert.deepEqual(await m.save({ text: 'Wifi: hunter two', topic: 'wifi', kind: 'fact', heard: 'remember that the wifi password is hunter two' }), { error: SECRET_REFUSED })
  assert.deepEqual(written, [])
})

test('saving writes once, and logs where but not what', async () => {
  const audits = []
  let added = true
  const m = createVoiceMemory({ append: async () => ({ added }), audit: (e) => audits.push(e), now: () => AT })
  assert.deepEqual(await m.save({ text: 'Likes oat milk.', topic: 'milk', kind: 'preference' }), { ok: true, saved: 'Likes oat milk.' })
  assert.deepEqual(audits, [{ action: 'note.write', target: 'profile/preferences.md', status: 'ok', summary: 'Voice added a memory to profile/preferences.md' }])
  added = false
  assert.deepEqual(await m.save({ text: 'Likes oat milk.', topic: 'milk', kind: 'preference' }), { ok: true, saved: 'Likes oat milk.', already: true })
  assert.equal(audits.length, 1)
})

test('what counts as asking to remember, and as claiming it was kept', () => {
  for (const t of ['remember that the spare key is with Sam', 'Can you remember I like oat milk', 'add to my memory that I like oat milk', 'save this to memory', 'make a note that Sam called', 'hey totem, remember my shoe size is 11', 'please note that I like tea', 'note that I changed the filter', "don't forget that Sam is away", 'keep in mind that I hate cilantro', 'turn off the lights and remember that I like tea', 'What is on my calendar and remember that I like tea', "I'd like you to remember that I like tea"]) assert.ok(asksToRemember(t), t)
  for (const t of ['remember to call Sam', 'do you remember my shoe size', 'remind me to call Sam', 'remember when we went to Moab', 'did you save that to memory', 'check my calendar and do not save anything to memory', 'have you got that in your memory', "don't forget to call Sam", 'add milk to my list']) assert.ok(!asksToRemember(t), t)
  assert.ok(claimsRemembered("Got it. I'll remember that."))
  assert.ok(claimsRemembered('Saved: the spare key is with Sam.'))
  for (const t of ['Done.', 'Saved. Anything else?', "Got it, I'll remember that. Anything else?", "I've made a note of that.", 'Recorded.', "It's in your notes now.", 'Noted.']) assert.ok(claimsRemembered(t), t)
  for (const t of ['That sounds like a password, so it was not saved.', 'Got it. Whose key is it?', 'Should I save that as a preference?', 'It was Luca, on Fifth.']) assert.ok(!claimsRemembered(t), t)
  for (const t of ["I saved it, but I didn't add a task.", "I didn't add a task but I saved it.", "I've noted that, anything else?", "That's saved, anything else?"]) assert.ok(claimsRemembered(t), t)
  for (const t of ["I didn't save it, but the lights are off.", 'Should it be added to a list, or saved as a note?', 'Got it, should it be saved as a fact, or noted as an event?', "It wasn't saved, sorry."]) assert.ok(!claimsRemembered(t), t)
  for (const t of ["Got it, I'll remember that you don't like cilantro.", 'Saved: the spare key is not under the mat.']) assert.ok(claimsRemembered(t), t)
})
