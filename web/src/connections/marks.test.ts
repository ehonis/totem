// The brand marks are generated for the web and the app (scripts/build-connection-marks.ts).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as icons from 'simple-icons'
import { describe, expect, it } from 'vitest'
import { letterHue, markInk } from './ink'
import { MARKS } from './marks.gen'

const repo = join(process.cwd(), '..')

describe('brand marks', () => {
  it('are simple-icons’ own, unchanged', () => {
    const paths = new Map(Object.values(icons).map((i: any) => [i.path, i.hex]))
    for (const [id, mark] of Object.entries(MARKS)) expect(paths.get(mark.path), id).toBe(mark.hex)
  })
  it('are the same file in the app', () => {
    expect(readFileSync(join(repo, 'mobile/src/lib/connections/marks.gen.ts'), 'utf8')).toBe(readFileSync(join(repo, 'web/src/connections/marks.gen.ts'), 'utf8'))
  })
  it('cover the catalog, but for apps with a bundled logo', () => {
    const catalog = readFileSync(join(repo, 'bridge.ts'), 'utf8').split('const MCP_CATALOG')[1].split('\n]')[0]
    const ids = [...catalog.matchAll(/\{\s*id: '([\w-]+)',\s*name:/g)].map((m) => m[1])
    expect(ids.length).toBeGreaterThan(10)
    const logos = ['google-calendar', 'plaud', 'slack', 'canva']
    expect(ids.filter((id) => !MARKS[id] && !logos.includes(id))).toEqual([])
  })
  it('are drawn dark when the brand colour would vanish on white', () => {
    expect(markInk('FFFFFF')).toBe('#1c1d22')
    expect(markInk('000000')).toBe('#000000')
  })
  it('a letter keeps its colour', () => { expect(letterHue('krakatoa')).toBe(letterHue('krakatoa')) })
})
