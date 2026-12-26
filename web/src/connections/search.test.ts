import { describe, expect, it } from 'vitest'
import { accountMatches, appFields, claudeMatches, customFrom, hostOf, matches } from './search'

const vercel = { id: 'vercel', name: 'Vercel', url: 'https://mcp.vercel.com/', category: 'Developer', description: 'Deploys and logs' }

describe('what a search finds', () => {
  it('matches a server by name, id and host', () => {
    const wiki = { id: 'wk1', name: 'team-wiki', url: 'https://wiki.example.com:8443/mcp?key=abc' }
    for (const q of ['Team wiki', 'WK1', 'wiki.example', '']) expect(matches(q, appFields(wiki, 'Team wiki')), q).toBe(true)
    expect(matches('vercel', appFields(wiki, 'Team wiki'))).toBe(false)
  })
  it('never matches a secret in an address, and shows only its host', () => {
    expect(hostOf({ url: 'https://user:pass@wiki.example.com/mcp?key=abc' })).toBe('wiki.example.com')
    expect(matches('abc', appFields({ id: 'w', url: 'https://wiki.example.com/mcp?key=abc' }, 'W'))).toBe(false)
  })
  it('needs every word, in any order, and takes a pasted address by its host', () => {
    expect(matches('calendar google', ['Google Calendar'])).toBe(true)
    expect(matches('calendar notion', ['Google Calendar'])).toBe(false)
    expect(matches('https://mcp.vercel.com/some/path', appFields(vercel, 'Vercel'))).toBe(true)
    for (const q of ['mcp.vercel.com/mcp', 'mcp.vercel.com/', 'mcp.vercel.com?x=1']) expect(matches(q, appFields(vercel, 'Vercel')), q).toBe(true)
    expect(matches('localhost:3000/mcp', appFields({ id: 'dev', url: 'http://localhost:3000/mcp' }, 'Dev'))).toBe(true)
  })
  it('finds a catalog app by what it is for, an installed one only by what it is', () => {
    expect(matches('deploys', appFields(vercel, 'Vercel', true))).toBe(true)
    expect(matches('deploys', appFields(vercel, 'Vercel'))).toBe(false)
  })
  it('finds a local server by its command', () => {
    expect(matches('npx', appFields({ id: 'inv', command: 'npx', package: 'inventory-mcp' }, 'Inv'))).toBe(true)
  })
  it('finds accounts by the words people use', () => {
    expect(accountMatches('email', 'Gmail')).toBe(true)
    expect(accountMatches('sheets', 'Google Drive')).toBe(true)
    expect(accountMatches('sheets', 'Gmail')).toBe(false)
    expect(accountMatches('x', 'Nothing')).toBe(false)
  })
  it('keeps every tool of a Claude server found by name, only the matching ones otherwise', () => {
    const servers = [{ name: 'claude.ai Figma', tools: [{ name: 'get_design' }, { name: 'export_frame' }] }, { name: 'claude.ai Docs', tools: [{ name: 'search' }] }]
    const shown = (s: { name: string }) => s.name.replace('claude.ai ', '')
    expect(claudeMatches('figma', servers, shown)).toEqual([servers[0]])
    expect(claudeMatches('export', servers, shown).map((s) => s.tools)).toEqual([[{ name: 'export_frame' }]])
    expect(claudeMatches(' ', servers, shown)).toBe(servers)
  })
})

describe('a search that found nothing, as a custom server', () => {
  it('takes an address as the URL and names it after its host', () => {
    expect(customFrom('mcp.acme.com')).toEqual({ id: 'acme', name: '', url: 'https://mcp.acme.com' })
    expect(customFrom('https://api.acme.co/mcp ')).toEqual({ id: 'acme', name: '', url: 'https://api.acme.co/mcp' })
    expect(customFrom('localhost:3000/mcp')).toEqual({ id: 'localhost', name: '', url: 'http://localhost:3000/mcp' })
    expect(customFrom('10.0.0.5:8080')).toEqual({ id: '10-0-0-5', name: '', url: 'http://10.0.0.5:8080' })
  })
  it('looks past an ending of two labels, and a host many apps share', () => {
    const id = (address: string) => customFrom(address).id
    expect(id('api.example.co.uk')).toBe('example')
    expect(id('example.com.au/mcp')).toBe('example')
    expect(id('acme.vercel.app')).toBe('acme')
    // The endings themselves, and a company that is only two letters.
    expect(id('co.uk')).toBe('co')
    expect(id('vercel.app')).toBe('vercel')
    expect(id('api.acme.io')).toBe('acme')
  })
  it('takes anything else as the name', () => {
    expect(customFrom('Team wiki')).toEqual({ id: 'team-wiki', name: 'Team wiki', url: '' })
  })
})
