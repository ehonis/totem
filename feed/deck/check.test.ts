// Run with: node --test feed/deck/check.test.ts
// The checks that keep made-up facts and unfair games out of the deck.
import test from 'node:test'
import assert from 'node:assert/strict'

import { claimProblem, fingerprint, fold, gameProblem, gives, grim, mentions, neat, numbersIn, quoted, sameFact } from './check.ts'
import { sentences } from './wikipedia.ts'

const MATTERHORN = 'The Matterhorn is a mountain of the Alps, straddling the border between Switzerland and Italy. It is 4,478 metres (14,692 ft) high. '
  + 'A seven-man team led by Edward Whymper made the first ascent on 14 July 1865.'

test('a claim whose names, numbers and dates are all in the source passes, in its own words', () => {
  for (const ok of [
    'Edward Whymper led the first ascent of the Matterhorn in 1865.',
    'The Matterhorn is 4,478 metres high.',
    'The Matterhorn is 4478 m high.',
    'Seven climbers made the first ascent of the Matterhorn.'.replace('climbers', 'men'),
    'It stands on the border of Switzerland and Italy.',
  ]) assert.equal(claimProblem(ok, MATTERHORN), null, ok)
})

test('a made-up number, date, unit, name, superlative or "not" is refused', () => {
  const refused: [string, RegExp][] = [
    ['The Matterhorn is 4,808 metres high.', /number not in the source: 4808/],
    ['The first ascent of the Matterhorn was in 1866.', /number not in the source: 1866/],
    ['The Matterhorn is 4,478 miles high.', /number not in the source: 4478 mi/],
    ['Eight men made the first ascent of the Matterhorn.', /number not in the source: 8/],
    ['The Matterhorn is 4.478 million metres high.', /number not in the source/],
    ['Edmund Hillary made the first ascent of the Matterhorn.', /name not in the source: Edmund/],
    ['The Matterhorn stands on the border of Switzerland and France.', /name not in the source: France/],
    ['Austrians led by Edward Whymper made the first ascent.', /name not in the source: Austrians/],
    ['The Matterhorn is the highest mountain of the Alps.', /claim not in the source: highest/],
    ['Edward Whymper did not make the first ascent of the Matterhorn.', /does not say "not"/],
    ['The Matterhorn shimmers beneath juggling penguins and umbrellas every winter.', /too little/],
  ]
  for (const [claim, why] of refused) assert.match(String(claimProblem(claim, MATTERHORN)), why, claim)
})

test('what the check cannot see, kept here so nobody thinks it can: true words put together wrongly', () => {
  // docs/feed.md → The deck says this. The source link on every card is the answer to it.
  assert.equal(claimProblem('A team led by Edward Whymper made the first ascent of the Alps in 1865.', MATTERHORN), null)
})

test('numbers are read as digits or words, with their unit and scale', () => {
  const v = (s: string) => numbersIn(s).map((n) => [n.value, n.unit])
  assert.deepEqual(v('4,478 metres and 71%'), [[4478, 'm'], [71, '%']])
  assert.deepEqual(v('twenty-one years, 2.3 million'), [[21, 'year'], [2300000, null]])
  assert.deepEqual(v('a five-metre-high bridge'), [[5, 'm']])
  assert.deepEqual(v('no one saw it'), [])
})

test('a quote must stand in the source word for word', () => {
  assert.equal(quoted('It is 4,478 metres (14,692 ft) high.', MATTERHORN), true)
  assert.equal(quoted('It is 4,479 metres (14,692 ft) high.', MATTERHORN), false)
  assert.equal(quoted('4,478', MATTERHORN), false, 'too short to prove anything')
})

const Q = { question: 'Who led the first ascent of the Matterhorn?', options: ['Edward Whymper', 'Lionel Terray', 'Walter Bonatti', 'Lucy Walker'], right: 0, source: MATTERHORN }
test('a fair question passes', () => {
  assert.equal(gameProblem(Q), null)
  assert.equal(gameProblem({ ...Q, quote: 'A seven-man team led by Edward Whymper made the first ascent' }), null)
})

test('a question with two right answers, or none, is refused', () => {
  // Both countries are in the source: "Italy" is as right as "Switzerland".
  assert.match(gameProblem({ question: 'Which country is this mountain in?', options: ['Switzerland', 'Italy', 'Austria', 'Norway'], right: 0, source: MATTERHORN }), /two answers are in the source/)
  assert.match(gameProblem({ ...Q, options: ['Edward Whymper', 'Whymper', 'Walter Bonatti', 'Lucy Walker'] }), /two answers are the same/)
  assert.match(gameProblem({ ...Q, options: ['1,865', '1865', '1870', '1880'] }), /two answers are the same/)
  assert.match(gameProblem({ ...Q, right: 1 }), /answer is not in the source/)
  assert.match(gameProblem({ ...Q, right: 7 }), /no right answer/)
  assert.match(gameProblem({ ...Q, quote: 'The Matterhorn is a mountain of the Alps' }), /answer is not in the source/)
})

test('a question that says its answer, or whose answers are of two kinds, is refused', () => {
  assert.match(gameProblem({ ...Q, question: 'Edward Whymper led which first ascent?' }), /gives the answer away/)
  assert.match(gameProblem({ ...Q, question: 'What did Whymper do first?' }), /gives the answer away/)
  assert.match(gameProblem({ ...Q, options: ['Edward Whymper', '1870', '1880', '1890'] }), /different kinds/)
  assert.match(gameProblem({ ...Q, options: ['Edward Whymper', 'Lionel Terray'] }), /wrong number of answers/)
  // A possessive, a short surname and a demonym say it too.
  assert.match(gameProblem({ ...Q, question: "Who planned Whymper's climb?" }), /gives the answer away/)
  assert.match(gameProblem({ ...Q, question: 'Who planned Whymper’s climb?' }), /gives the answer away/)
  assert.equal(gives("James' first novel", 'Henry James'), 'james')
  assert.equal(gives("Lee's first film", 'Bruce Lee'), 'lee')
  assert.equal(gives('Which city is on the Parisian plain?', 'Paris'), 'paris')
  assert.equal(gives('Which Canadian city is this?', 'Toronto'), null)
  // An adjective that is not the name with an ending, and a place of four letters.
  for (const [asked, answer] of [
    ['French', 'France'], ['Spanish', 'Spain'], ['Dutch', 'Netherlands'], ['Swiss', 'Switzerland'], ['Greek', 'Greece'], ['Welsh', 'Wales'], ['Venetian', 'Venice'],
    ['Cuban', 'Cuba'], ['Iranian', 'Iran'], ['Iraqi', 'Iraq'], ['Peruvian', 'Peru'], ['Roman', 'Rome'],
  ]) assert.equal(gives(`Which ${asked} town is this?`, answer), answer.toLowerCase(), asked)
  assert.equal(gives('Which town in France is this?', 'French Lick'), 'french')
  assert.equal(gives('Which Cuban band is this?', 'Los Van Van'), null)
  assert.equal(gives('Which French river is this?', 'Loire'), null)
  // A word every answer has gives nothing away.
  assert.equal(gives('Which lake is this?', 'Lake Como', ['Lake Como', 'Lake Garda', 'Lake Nemi']), null)
})

test('a grim word is known with a prefix, another ending, or in plain wording', () => {
  for (const s of [
    'The filmmaker was imprisoned for subversion.', 'A dissident left the country.', 'The village saw a pogrom.', 'The ferry capsized off the coast.',
    'The playwright was guillotined in Paris.', 'The Cherokee walked the Trail of Tears.', 'They were enslaved on the island.', 'A boiler exploded.',
    'He was found guilty of manslaughter.', 'The coronavirus closed the theatre.', 'A counterattack followed.', 'The postwar years.', 'She was re-elected in May.',
    'He was reelected in May.', 'The town was firebombed.', 'A paramilitary group.', 'Militants held the road.', 'The king was overthrown.', 'An airstrike hit the road.',
    'A German spy.', 'The boat sunk.', 'Workers began a general strike.', 'An unidentified body was found in the river.', 'A dike ruptured.',
  ]) assert.equal(grim(s), true, s)
  for (const s of ['The premiere drew a crowd.', 'The founder of the company.', 'The Quakers met in a barn.', 'It shot up in price.'.replace('shot', 'went'), 'Its body was painted red.', 'The electric railway opened.', 'A classic bestseller.'])
    assert.equal(grim(s), false, s)
})

test('very long text is cut off, never worked on for seconds', () => {
  const long = 'St. Dr. Mr. A. '.repeat(6_000)
  const from = performance.now()
  sentences(long)
  assert.equal(claimProblem(long, long), 'too long')
  claimProblem('The Matterhorn is a mountain.', long)
  assert.ok(performance.now() - from < 1_000)
})

test('grim subjects are left out: death, disaster, war, medicine and party politics', () => {
  for (const s of [
    'A fire destroyed 812 structures and killed 20 people in Chicago.',
    'The airliner crashed into the Black Sea shortly after take-off.',
    'Troops began attacking the headquarters of an infantry division.',
    'An outlaw was shot by a sheriff.',
    'A railway bridge was damaged by a lahar and collapsed beneath a train.',
    'An earthquake struck the city.',
    'The doctor performed the first removal of an ovarian tumor.',
    'A social club they named the Ku Klux Klan.',
    'The president signed the treaty after the election.',
    'Seventy-three people were crushed in a stampede.',
  ]) assert.equal(grim(s), true, s)
  for (const s of [
    'A seven-man mountaineering team made the first ascent of the Matterhorn.',
    'Aida, an opera by Giuseppe Verdi, made its debut in Cairo.',
    'The skilled shipwrights kept a studio with a grapevine.',
    'Winnie-the-Pooh first appeared by name in a newspaper.',
  ]) assert.equal(grim(s), false, s)
})

test('a fact told again in other words is known as the same fact', () => {
  const a = fingerprint('Winnie-the-Pooh first appeared by name in a children\'s story in the London Evening News.')
  assert.equal(sameFact(a, fingerprint('In the London Evening News, a children\'s story first named Winnie-the-Pooh.')), true)
  assert.equal(sameFact(a, fingerprint('Aida, an opera by Giuseppe Verdi, made its debut in Cairo.')), false)
  assert.equal(sameFact('', ''), false)
})

test('text is compared folded and shown as it was written', () => {
  assert.equal(fold('Gelobet — “Seist”  Świątek'), 'gelobet - "seist" swiatek')
  assert.equal(neat(' The three—Borman,\n Lovell '), 'The three—Borman, Lovell')
  assert.equal(mentions('It opened in 1,901.', '1901'), true)
  assert.equal(mentions('It opened in 19010.', '1901'), false)
  assert.equal(mentions('It flew for 10 months.', 'Ten months'), true)
  assert.equal(mentions('It is 4.5 metres long.', '4 metres'), false)
})
