import { describe, expect, it } from 'vitest'
import { displayName } from './names'

describe('displayName', () => {
  it('leaves a real name as written', () => {
    for (const name of ['Google Calendar', 'Vercel', 'my server', 'claude.ai']) expect(displayName(name, 'x')).toBe(name)
  })
  it('turns an id into words', () => {
    expect(displayName('krakatoa', 'krakatoa')).toBe('Krakatoa')
    expect(displayName('team-wiki', 'team-wiki')).toBe('Team wiki')
    expect(displayName('inventory_api')).toBe('Inventory API')
    expect(displayName(null, 'github')).toBe('GitHub')
    expect(displayName('home-assistant')).toBe('Home Assistant')
  })
  it('keeps a known name whole inside a longer id', () => {
    expect(displayName('github-mcp')).toBe('GitHub MCP')
    expect(displayName('home-assistant-mcp')).toBe('Home Assistant MCP')
    expect(displayName('my-github')).toBe('My GitHub')
  })
  it('is not fooled by an id every object has', () => {
    expect(displayName('constructor')).toBe('Constructor')
  })
  it('survives nothing to show', () => {
    expect(displayName(undefined, null)).toBe('')
    expect(displayName('--')).toBe('--')
  })
})
