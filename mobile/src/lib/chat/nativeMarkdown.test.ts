import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nativeMarkdown } from './nativeMarkdown.ts'

test('a <br> is a new line in its paragraph or cell, but not in code', () => {
  assert.equal(nativeMarkdown('one<br>two<BR />three'), 'one&#8232;two&#8232;three')
  assert.equal(nativeMarkdown('| a<br/>b | `x<br>y` |'), '| a&#8232;b | `x<br>y` |')
  assert.equal(nativeMarkdown('```html\n<br>\n```\n<br>'), '```html\n<br>\n```\n&#8232;')
  assert.equal(nativeMarkdown('- ~~~~\n  <br>\n  ~~~\n  ~~~~\nx<br>y'), '- ~~~~\n  <br>\n  ~~~\n  ~~~~\nx&#8232;y')
})

test('a table right under a line of text gets the blank line md4c needs', () => {
  assert.equal(nativeMarkdown('Prices:\n| a | b |\n|---|--:|\n| 1 | 2 |'), 'Prices:\n\n| a | b |\n|---|--:|\n| 1 | 2 |')
  assert.equal(nativeMarkdown('> Prices:\n> | a | b |\n> |---|---|'), '> Prices:\n>\n> | a | b |\n> |---|---|')
  const apart = 'Prices:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nA line | with a bar\nand another'
  assert.equal(nativeMarkdown(apart), apart)
})

test('a file linked by its path reads as its name; the agent’s own words stay', () => {
  assert.equal(nativeMarkdown('See [/home/me/out/report.pdf](/home/me/out/report.pdf).'), 'See [report.pdf](/home/me/out/report.pdf).')
  assert.equal(nativeMarkdown('[out/report.pdf](file:///home/me/out/report.pdf)'), '[report.pdf](file:///home/me/out/report.pdf)')
  assert.equal(nativeMarkdown('[~/out/report.pdf](/home/me/out/report.pdf)'), '[report.pdf](/home/me/out/report.pdf)')
  assert.equal(nativeMarkdown('[the report](/home/me/out/report.pdf) [a/b](https://x.com/a/b)'), '[the report](/home/me/out/report.pdf) [a/b](https://x.com/a/b)')
})

test('trailing blank lines go, and nothing else changes', () => {
  const text = '# Title\n\n- one\n  - two\n\n> quote\n\n1. a\n2. b'
  assert.equal(nativeMarkdown(`${text}\n\n  \n`), text)
  assert.equal(nativeMarkdown(''), '')
})

test('backticks: a line of inline code opens no fence, and a fence in a quote ends with it', () => {
  assert.equal(nativeMarkdown('```code``` text\na<br>b'), '```code``` text\na&#8232;b')
  assert.equal(nativeMarkdown('> ```\n> <br>\nout<br>side'), '> ```\n> <br>\nout&#8232;side')
  const nested = '```markdown\n- ```\n  a<br>b\n```'
  assert.equal(nativeMarkdown(nested), nested)
  const inItem = '1. > ```sh\n   > a<br>b\n   > ```'
  assert.equal(nativeMarkdown(`${inItem}\n\nc<br>d`), `${inItem}\n\nc&#8232;d`)
  const quoted = '````markdown\n> ````\n> a<br>b\n````'
  assert.equal(nativeMarkdown(`${quoted}\nc<br>d`), `${quoted}\nc&#8232;d`)
  assert.equal(nativeMarkdown('`` a`<br> `` and ` one<br>two'), '`` a`<br> `` and ` one&#8232;two')
})

test('a table under a line that holds a bar is still found, and its own rows are left alone', () => {
  assert.equal(nativeMarkdown('see A|B:\n| a | b |\n|---|---|'), 'see A|B:\n\n| a | b |\n|---|---|')
  const rows = '| a | b |\n|---|---|\n| 1 | 2 |\n| - | - |\n| 3 | 4 |'
  assert.equal(nativeMarkdown(rows), rows)
  const one = '| a | b |\n|---|---|\n| 1 | 2 |'
  assert.equal(nativeMarkdown(`${one}\n## Next\nIntro:\n${one}`), `${one}\n## Next\nIntro:\n\n${one}`)
  assert.equal(nativeMarkdown(`${one}\n- item\nIntro:\n${one}`), `${one}\n- item\nIntro:\n\n${one}`)
  assert.equal(nativeMarkdown(`> | a | b |\n> |---|---|\nIntro:\n${one}`), `> | a | b |\n> |---|---|\nIntro:\n\n${one}`)
})

test('long runs of one thing take no longer than prose', () => {
  const n = 100_000
  const hard = [' '.repeat(n) + 'x', '<br' + ' '.repeat(n) + 'x', 'a | b\n' + ' '.repeat(n) + '|-x', '`'.repeat(n) + 'x', '` `` '.repeat(n / 5), '['.repeat(n), '|-'.repeat(n / 2) + 'x']
  for (const text of hard) {
    const started = process.cpuUsage() // CPU time: a busy runner stretches the clock
    nativeMarkdown(`p\n${text}\nend`)
    const ms = Math.round(process.cpuUsage(started).user / 1000)
    assert.ok(ms < 500, `${JSON.stringify(text.slice(0, 8))} took ${ms} ms of CPU`)
  }
})
