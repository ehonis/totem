// Run with: node --test feed/deck/make.test.ts
// What code alone makes of a day of Wikipedia: no model, nothing invented.
import test from 'node:test'
import assert from 'node:assert/strict'

import { isGame } from '../../web/src/feed/deck.ts'
import { claimProblem, grim } from './check.ts'
import { kindOf, makeEntries, outdated, playPages, slider, storyOf } from './make.ts'
import type { Entry } from './make.ts'
import { entryProblem } from './service.ts'
import { savedDay, wikiPage } from './testing.ts'
import type { SavedDay } from './testing.ts'
import { pageOf, parseDay } from './wikipedia.ts'

const made = (key: SavedDay) => makeEntries(parseDay(savedDay(key)), { onDay: key.slice(5), thisYear: 2026 })
const event = (year: number, text: string, ...pages: any[]) => ({ onthisday: [{ year, text, pages }] })
const from = (json: any, extra: any[] = []) => makeEntries(parseDay(json), { onDay: '01-01', thisYear: 2026, extra: extra.map(pageOf) })
const all = (entries: Entry[]) => entries.flatMap((e) => (e.recall ? [e, e.recall] : [e]))

test('every saved day makes facts, games and dated stories, each one allowed in the pool', () => {
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    const entries = made(key)
    const types = new Set(entries.map((e) => e.type))
    for (const t of ['onthisday', 'quiz', 'guess', 'duel'] as const) assert.ok(types.has(t), `${key} makes a ${t}`)
    if (key !== '2025-07-14') assert.ok(types.has('fact'))
    if (key === '2026-12-25') assert.ok(types.has('spot'))
    for (const e of all(entries)) assert.equal(entryProblem(e), null, `${e.id}: ${e.title}`)
    assert.deepEqual(entries, made(key), 'the same day always makes the same entries')
  }
})

test('every fact links its article, says its licence, and is the source\'s own sentence', () => {
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    const day = parseDay(savedDay(key))
    const sources = [...day.events.map((e) => [String(e.year), e.text, ...e.pages.flatMap((p) => [p.title, p.extract])].join(' ')), ...day.articles.map((p) => `${p.title} ${p.extract}`)]
    const facts = made(key).filter((e) => e.type === 'fact' || e.type === 'onthisday')
    assert.ok(facts.length >= 3)
    for (const f of facts) {
      assert.match(f.url, /^https:\/\/en\.wikipedia\.org\/wiki\//)
      assert.equal(f.data.source.url, f.url)
      assert.equal(f.data.source.license, 'CC BY-SA 4.0')
      assert.ok(sources.some((s) => claimProblem(f.title, s) === null), f.title)
      if (!f.data.source.adapted && f.type === 'fact') assert.ok(sources.some((s) => s.includes(f.title)), f.title)
      if (f.type === 'fact') assert.ok(f.data.story, 'a fact turns over to its story')
    }
  }
})

test('a grim "on this day" makes nothing at all, whatever it is told with', () => {
  const good = wikiPage('Chicago', 'City in Illinois, United States', 'Chicago is the largest city in Illinois. It lies on Lake Michigan and is known for its tall buildings.', { coordinates: { lat: 41.9, lon: -87.6 } })
  assert.deepEqual(from(event(1874, 'A fire destroyed 812 structures and killed 20 people in Chicago, leading to reforms.', good)).filter((e) => e.type === 'onthisday' || e.type === 'quiz' || e.type === 'guess'), [])
  // A harmless line about a grim article is left out too.
  const grimPage = wikiPage('1950 Berlin bombing', 'Terrorist attack in Berlin', 'The 1950 Berlin bombing happened in 1950.')
  assert.deepEqual(from(event(1950, 'A concert was held in the city hall for the first time in years.', grimPage)), [])
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    const day = savedDay(key)
    const left = day.onthisday.filter((o) => grim(o.text)).map((o) => o.text)
    assert.ok(left.length >= 5, 'the saved days do hold grim entries')
    const shown = JSON.stringify(all(made(key)).map((e) => [e.title, e.data, e.secret]))
    for (const text of left) assert.ok(!shown.includes(JSON.stringify(text).slice(1, 60)), text)
    assert.ok(!/massacre|killed|bomb|crash/i.test(shown))
  }
})

test('a page known only for what happened there is no answer to choose, right or wrong', () => {
  assert.ok(!JSON.stringify(made('2026-12-25')).includes('Kizhavenmani'))
  assert.ok(!playPages(parseDay(savedDay('2026-12-25'))).some((p) => p.title === 'Kizhavenmani'), 'nor on a later day')
})

test('a story never opens on a "He" whose sentence was left out', () => {
  const page = (extract: string) => pageOf(wikiPage('Charlemagne', 'King of the Franks', extract))
  assert.equal(storyOf(page('Charlemagne ( SHAR-lə-mayn; ; was a king of the Franks. He united most of western Europe. The Carolingian age is named after his family.')), 'The Carolingian age is named after his family.')
  assert.equal(storyOf(page('Charlemagne was a king of the Franks. He united most of western Europe.')), 'Charlemagne was a king of the Franks. He united most of western Europe.')
})

test('no wrong place holds or stands beside the right one', () => {
  const pic = { originalimage: { source: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Longford.jpg', width: 3000, height: 2000 } }
  const at = (lat: number, lon: number) => ({ coordinates: { lat, lon } })
  const town = wikiPage('Longford', 'Town in Ireland', 'Longford is a town.', { ...at(53.7, -7.8), ...pic })
  const others = [
    wikiPage('Midlands', 'Region in Ireland', 'The Midlands is a region. Its towns include Longford and Tullamore.', at(52.0, -5.0)),
    wikiPage('Newtownforbes', 'Village in Ireland', 'Newtownforbes is a village.', at(53.77, -7.83)),
    wikiPage('Hanoi', 'Capital city of Vietnam', 'Hanoi is a city.', at(21, 105.8)), wikiPage('Cairo', 'Capital city of Egypt', 'Cairo is a city.', at(30, 31.2)), wikiPage('Lima', 'Capital city of Peru', 'Lima is a city.', at(-12, -77)),
  ]
  const spot = from(event(1901, 'A long line about something that opened here.', town), others).find((e) => e.id === 'spot:Longford')
  assert.deepEqual([...spot.data.options].sort(), ['Cairo', 'Hanoi', 'Lima', 'Longford'])
})

test('a close-up offers each place by its name alone, never the bracket that tells two articles apart', () => {
  const pic = { originalimage: { source: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Riverside.jpg', width: 3000, height: 2000 } }
  const at = (lat: number, lon: number) => ({ coordinates: { lat, lon } })
  const town = wikiPage('Longford (town)', 'Town in Ireland', 'Longford is a town.', { ...at(53.7, -7.8), ...pic })
  const others = [
    wikiPage('Hanoi (city)', 'Capital city of Vietnam', 'Hanoi is a city.', at(21, 105.8)), wikiPage('Cairo', 'Capital city of Egypt', 'Cairo is a city.', at(30, 31.2)), wikiPage('Lima (Peru)', 'Capital city of Peru', 'Lima is a city.', at(-12, -77)),
  ]
  const spot = from(event(1901, 'A long line about something that opened here.', town), others).find((e) => e.type === 'spot')
  assert.deepEqual([...spot.data.options].sort(), ['Cairo', 'Hanoi', 'Lima', 'Longford'])
  assert.equal(spot.data.options[spot.secret.choice], 'Longford')
  assert.match(spot.data.text, /^A picture to name: /, 'an older app shows the words with no picture beside them')
  assert.match(spot.secret.why, /^Longford: /)
})

test('a card that says it has a picture has somewhere to fetch it from, and no other does', () => {
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    for (const e of all(made(key))) assert.equal(Boolean(e.data.picture), Boolean(e.pictureUrls?.length), `${e.type} ${e.id}`)
  }
})

test('a game never carries its answer where a client could read it', () => {
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    for (const e of all(made(key))) {
      if (!e.secret) continue
      assert.equal(e.url, null)
      assert.equal(e.data.source.url, null, 'the link names the article')
      assert.equal(e.data.picture?.creditUrl ?? null, null, 'the file is named after it')
      assert.ok(!('secret' in e.data) && !('why' in e.data) && !('value' in e.data) && !('values' in e.data))
      assert.ok(e.secret.url && e.secret.why, 'and afterwards it says why, with its source')
    }
  }
})

test('an entry whose words say its own answer is refused, whoever made it', () => {
  const quiz = made('2026-12-24').find((e) => e.type === 'quiz' && e.id.startsWith('year:'))
  const answer = quiz.data.options[quiz.secret.choice]
  assert.equal(entryProblem(quiz), null)
  assert.match(entryProblem({ ...quiz, title: `${quiz.title} (${answer})` }), /says the answer/)
  assert.match(entryProblem({ ...quiz, url: quiz.secret.url }), /link says the answer/)
  assert.match(entryProblem({ ...quiz, secret: { ...quiz.secret, url: null } }), /no source/)
  assert.match(entryProblem({ ...quiz, data: { ...quiz.data, prompt: 'A bomb killed forty people here.' } }), /leaves out/)
  const guess = made('2026-12-24').find((e) => e.type === 'guess')
  assert.match(entryProblem({ ...guess, secret: { ...guess.secret, value: guess.data.max } }), /not on the slider/)
  const fact = made('2026-12-24').find((e) => e.type === 'fact')
  assert.match(entryProblem({ ...fact, data: { ...fact.data, source: { ...fact.data.source, url: null } } }), /no source/)
})

test('a duel never compares equals or prints a year, and the right side has the value that wins', () => {
  const duels = (['2025-07-14', '2026-12-24', '2026-12-25'] as const).flatMap((k) => made(k)).filter((e) => e.type === 'duel')
  assert.ok(duels.length >= 4)
  for (const d of duels) {
    const [a, b] = d.secret.values.map((v) => (/S$/.test(v) ? -1 : 1) * Number(v.match(/[\d.]+/)[0]))
    assert.notEqual(a, b)
    assert.ok(!/\b\d{3,4}\b/.test(JSON.stringify(d.data.options)))
    const higher = d.data.question.includes('north')
    assert.equal(d.secret.choice, (higher ? a > b : a < b) ? 0 : 1, d.secret.values.join(' / '))
  }
})

test('two people with one surname are never asked who was born first', () => {
  const person = (name: string, born: number) => wikiPage(name, `American actor (born ${born})`, `${name} is an American actor.`)
  const duels = (...people: any[]) => from({}, people).filter((e) => e.type === 'duel').map((e) => e.data.options.map((o) => o.label).sort())
  assert.deepEqual(duels(person('Alan Marsh', 1930), person('Bea Stone', 1960)), [['Alan Marsh', 'Bea Stone']])
  assert.deepEqual(duels(person('Alan Marsh', 1930), person('Bea Marsh', 1960)), [])
  assert.deepEqual(duels(person('Alan Marsh', 1930), person('Alan Marsh Jr.', 1960)), [])
})

test('nobody who died this year or last is in a duel or among a quiz\'s answers', () => {
  const singer = (name: string, dates: string) => wikiPage(name, `American singer (${dates})`, `${name} was an American singer.`)
  const duels = (...people: any[]) => from({}, people).filter((e) => e.type === 'duel').length
  assert.equal(duels(singer('Alan Marsh', '1930–1999'), singer('Bea Stone', 'born 1960')), 1)
  for (const gone of ['1930–2026', '1930–2025', '2005 – 2026', 'c. 1930 – 2026']) assert.equal(duels(singer('Alan Marsh', gone), singer('Bea Stone', 'born 1960')), 0, gone)
  assert.equal(duels(singer('Alan Marsh', '1930–2024'), singer('Bea Stone', 'born 1960')), 1, 'the year before last is long enough')

  const text = (name: string) => `The singer ${name} gives a concert on a frozen lake for two thousand people.`
  const others = [singer('Cy Dunn', 'born 1961'), singer('Di Fox', 'born 1962'), singer('Ed Gray', 'born 1963')]
  const quiz = (right: any, ...more: any[]) => from(event(1988, text(right.titles.normalized), right), [...more, ...others]).find((e) => /^name\b/.test(e.id))
  assert.ok(quiz(singer('Alan Marsh', '1930–1999')))
  assert.equal(quiz(singer('Alan Marsh', '1930–2026')), undefined, 'not as the right answer')
  const wrong = quiz(singer('Alan Marsh', '1930–1999'), singer('Bea Stone', '1960–2026'), singer('Flo Hart', '1959–2025'))
  assert.deepEqual([...wrong.data.options].sort(), ['Alan Marsh', 'Cy Dunn', 'Di Fox', 'Ed Gray'], 'nor as a wrong one')
})

test('a game about people carries the year they were checked in, in its id too; no other game does', () => {
  for (const key of ['2025-07-14', '2026-12-24', '2026-12-25'] as const) {
    const entries = all(made(key))
    for (const e of entries.filter((e) => isGame(e.type))) {
      const people = /^(?:Who goes in the gap\?|Who was born first\?)$/.test(e.data.question)
      assert.equal(e.peopleAsOf, people ? 2026 : undefined, e.id)
      assert.equal(e.id.includes(`@${2026}:`), people, e.id)
      assert.equal(outdated(e.data.question, e.peopleAsOf, 2026), false)
      assert.equal(outdated(e.data.question, e.peopleAsOf, 2027), people, 'a new year asks again')
      assert.equal(outdated(e.data.question, undefined, 2026), people, 'one never checked is not dealt')
    }
  }
})

test('a slider holds its answer, away from both ends and the middle', () => {
  for (const [value, cap] of [[4478, Infinity], [71, 100], [3, Infinity], [98.6, Infinity], [1_250_000, Infinity]] as const) {
    for (let i = 0; i < 20; i += 1) {
      const s = slider(value, `seed${i}`, cap)
      if (!s) continue
      assert.ok(s.min < value && value < s.max && s.max <= cap, `${value} in ${s.min}–${s.max}`)
      assert.ok((s.max - s.min) / s.step >= 10)
    }
  }
  assert.equal(slider(0, 'x'), null)
})

test('people, landmarks, places and works are told apart', () => {
  const k = (d: string, coordinates?: any) => kindOf(pageOf(wikiPage('X', d, '', coordinates ? { coordinates } : {})))
  const at = { lat: 1, lon: 1 }
  assert.equal(k('English computer scientist (born 1955)'), 'person')
  assert.equal(k('Opera by Giuseppe Verdi'), 'work')
  assert.equal(k('Church in Bethlehem', at), 'landmark')
  assert.equal(k('Capital city of Egypt', at), 'place')
  assert.equal(k('Capital city of Egypt'), null, 'a place without coordinates is not one to compare')
})

test('a name in the possessive is an answer given away: no card asks for Halley beside "Halley\'s Comet"', () => {
  const astronomer = (name: string) => wikiPage(name, 'English astronomer and mathematician (1656–1742)', `${name} was an astronomer.`)
  const asked = (text: string) => from(event(1758, text, astronomer('Edmond Halley')), [astronomer('John Flamsteed'), astronomer('James Bradley'), astronomer('Jeremiah Horrocks')])
    .filter((e) => /^name\b/.test(e.id)).map((e) => e.data.options[e.secret.choice])
  assert.deepEqual(asked('Following a prediction by Edmond Halley, a farmer observed a comet that was later named after him.'), ['Edmond Halley'])
  for (const comet of ["Halley's Comet", 'Halley’s Comet']) assert.deepEqual(asked(`Following a prediction by Edmond Halley, a farmer observed a comet that was later named ${comet}.`), [], comet)
})

test('a fact that only says its own name twice is not a fact', () => {
  const theatre = (second: string) => from({ mostread: { articles: [wikiPage('Gaiety Theatre, London', 'Theatre in London, England',
    `The Gaiety Theatre was a West End theatre in London, on Aldwych at the eastern end of the Strand. ${second} It was first lit by electric light on its front.`,
    { coordinates: { lat: 51.5, lon: -0.1 } })] } }).filter((e) => e.type === 'fact').map((e) => e.title)
  assert.deepEqual(theatre('In 1868, it became known as the Gaiety Theatre and was the first to be lit by electricity.').filter((t) => /known as/.test(t)), [])
  assert.deepEqual(theatre('In 1868, it became the first theatre in the city to be lit by electricity.'), ['In 1868, the Gaiety Theatre became the first theatre in the city to be lit by electricity.'])
})

test('a venue in New York City is not a city, and no answer shows its title\'s brackets', () => {
  const at = { coordinates: { lat: 40.7, lon: -74 } }
  assert.equal(kindOf(pageOf(wikiPage('Radio City Music Hall', 'Entertainment venue in New York City', '', at))), null)
  assert.equal(kindOf(pageOf(wikiPage('Leipzig', 'Largest city in Saxony, Germany', '', at))), 'place')
  const opera = (title: string, extract: string) => wikiPage(title, '1871 comic opera by Giuseppe Verdi', extract)
  const entries = from(event(1871, 'Thespis, a comic opera with music by a young composer, was first performed at a theatre in London.',
    opera('Thespis (opera)', 'Thespis is an opera first performed in 1871 in London.')), [opera('Aida', ''), opera('Nabucco (opera)', ''), opera('Rigoletto', '')])
  const quiz = entries.find((e) => /^name\b/.test(e.id))
  assert.deepEqual([...quiz.data.options].sort(), ['Aida', 'Nabucco', 'Rigoletto', 'Thespis'])
  assert.equal(quiz.data.options[quiz.secret.choice], 'Thespis')
})

test('a wrong name the sentence half says is never offered', () => {
  const chemist = (name: string) => wikiPage(name, 'French physicist and chemist (1867–1934)', '')
  const quiz = (extra: any[]) => from(event(1898, 'The physicists Pierre and Marie Curie announced the discovery of a new element, naming it radium.', chemist('Marie Curie')), extra).find((e) => /^name\b/.test(e.id))
  assert.equal(quiz([chemist('Pierre Curie'), chemist('Paul Langevin')]), undefined)
  assert.deepEqual([...quiz([chemist('Pierre Curie'), chemist('Paul Langevin'), chemist('Jean Perrin')]).data.options].sort(), ['Jean Perrin', 'Marie Curie', 'Paul Langevin'])
})

test('a film producer is a person, and a title that lost its bracket is closed up', () => {
  assert.equal(kindOf(pageOf(wikiPage('Someone', 'British actress and film producer (born 2004)', ''))), 'person')
  assert.equal(kindOf(pageOf(wikiPage('Something', '2025 film by a director', ''))), 'work')
  assert.equal(pageOf(wikiPage('X', '', '"Take Me Home " is a song. He said "yes" and "no" twice.')).extract, '"Take Me Home" is a song. He said "yes" and "no" twice.')
})
