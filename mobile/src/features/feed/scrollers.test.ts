// iOS lets no ScrollView start a drag while a view above it holds the touch
// (`_shouldDisableScrollInteraction` in React Native's RCTScrollViewComponentView), and a
// touchable takes every touch on the words inside it. So in the Feed no touchable stands
// above anything that scrolls. A browser scrolls such a card anyway: only an iPhone
// shows it, so the rule is read out of the source.
// Run with `node --test mobile/src/features/feed/*.test.ts` (also in the root pnpm test).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const TOUCHABLE = /^(?:Pressable|Press|Touchable\w*|Btn|CardBtn|IconBtn|MenuView)$/
const files = readdirSync(here, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
const parse = (name: string, text: string) => ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)

function walk(node: ts.Node, fn: (n: ts.Node) => void) { fn(node); node.forEachChild((c) => walk(c, fn)) }
const tagOf = (n: ts.Node) => (ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : null)

/** Every "touchable > scroller" in a file. JSX kept in a const (`drawn`) counts where it is put. */
function trapped(sf: ts.SourceFile, scrolls: (tag: string) => boolean): string[] {
  const held = new Map<string, string>()
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isIdentifier(n.name)) return
    let e: ts.Expression = n.initializer
    while (ts.isParenthesizedExpression(e)) e = e.expression
    if (!ts.isJsxElement(e) && !ts.isJsxSelfClosingElement(e) && !ts.isJsxFragment(e)) return
    walk(e, (c) => { const tag = tagOf(c); if (tag && scrolls(tag)) held.set((n.name as ts.Identifier).text, tag) })
  })
  const out: string[] = []
  walk(sf, (n) => {
    const tag = tagOf(n)
    const name = tag && scrolls(tag) ? tag : ts.isIdentifier(n) && !ts.isVariableDeclaration(n.parent) ? held.get(n.text) : undefined
    if (!name) return
    for (let up = n.parent; up; up = up.parent) { const over = tagOf(up); if (over && TOUCHABLE.test(over)) out.push(`${over} > ${name}`) }
  })
  return out
}

/** What scrolls: the scrollers themselves, `Body` (any card's), and every component whose file draws one. */
const drawsScroller = (sf: ts.SourceFile, known: Set<string>) => { let yes = false; walk(sf, (n) => { if (known.has(tagOf(n) || '')) yes = true }); return yes }
const sources = files.map((f) => ({ f, sf: parse(f, readFileSync(join(here, f), 'utf8')) }))
const known = new Set(['ScrollView', 'FlatList', 'SectionList', 'WebView', 'BridgeWebView', 'CardScroll', 'Body'])
for (let before = 0; before !== known.size;) {
  before = known.size
  for (const { f, sf } of sources) if (/^[A-Z]/.test(f.split('/').at(-1)!) && drawsScroller(sf, known)) known.add(f.split('/').at(-1)!.slice(0, -4))
}

test('no touchable in the Feed stands above anything that scrolls', () => {
  for (const name of ['FactBody', 'QuizBody', 'GuessBody', 'DuelBody', 'SpotBody', 'YouBody', 'FeedCard', 'DeckEnd', 'Reader']) assert.ok(known.has(name), `${name} scrolls`)
  assert.deepEqual(sources.flatMap(({ f, sf }) => trapped(sf, (t) => known.has(t)).map((t) => `${f}: ${t}`)), [])
})

test('the check sees one directly above, one further up, and one over JSX kept in a const', () => {
  const found = (text: string) => trapped(parse('x.tsx', text), (t) => known.has(t))
  assert.deepEqual(found('const X = () => <Pressable><View><CardScroll /></View></Pressable>'), ['Pressable > CardScroll'])
  assert.deepEqual(found('const X = () => { const drawn = <Body />; return <Press>{deck ? drawn : null}</Press> }'), ['Press > Body'])
  assert.deepEqual(found('const X = () => <CardScroll><Pressable><T>Red</T></Pressable></CardScroll>'), [])
})
