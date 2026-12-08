import { describe, it, expect } from 'vitest'
import { rankDestinations, type Destination } from './destinations'
import { cleanFolderName, destDesc, destGroup, destTitle, folderPick, folderQuestion, menuRows, placeHeldBy, sameNamed, stays, type NewFolder } from './destinationRows'
import type { Project } from './types'
import type { WorkTask } from '../work/groups'

const project = (id: string, name: string, updatedAt: number, parentId?: string): Project =>
  ({ id, name, instructions: '', createdAt: 0, updatedAt, ...(parentId ? { parentId } : {}) }) as Project
const task = (ref: string, title: string, extra: Partial<WorkTask> = {}): WorkTask =>
  ({ ref, kind: 'local', title, dueDate: null, priority: 1, done: false, status: '', updatedAt: 0, ...extra })

const acme = project('lp', 'Work - Acme', 30)
const harbor = project('harbor', 'Harbor', 1, 'lp')
const projects = [acme, harbor, project('wp', 'Ballpark', 20)]
const now = new Date(2026, 10, 25, 10, 0)

describe('the $ menu’s rows', () => {
  const ctx = { projects, tasks: [task('t1', 'Update expense report', { dueDate: '2026-11-26' }), task('sheet:1:2:ab', 'Waiver copy', { kind: 'sheet' })], projectId: 'harbor', taskId: null, startOptions: true, now }

  it('groups rows under the web’s headings, in the order the list draws them', () => {
    const rows = rankDestinations({ ...ctx, projectId: null }, '')
    expect(rows.map(destGroup)).toEqual(['Start it in', 'Start it in', 'Start it in', 'Quick actions', 'Quick actions', 'Start it for a task', 'Start it for a task'])
    expect(destGroup(rankDestinations(ctx, 'snooze-tom')[0])).toBe('Send it, back later')
    expect(destGroup(rankDestinations(ctx, 'taxx').find((d) => d.kind === 'new-folder')!)).toBe('Make a folder')
  })

  it('names and describes each row as the web does', () => {
    const rows = rankDestinations(ctx, '')
    const home = rows.find((d) => d.kind === 'home')!
    expect([destTitle(home), destDesc(home)]).toEqual(['Home', 'Chats in no project'])
    const due = rows.find((d) => d.key === 't:t1')!
    expect(destDesc(due, { now })).toBe('Task · Tomorrow')
    expect(destDesc(rows.find((d) => d.key === 't:sheet:1:2:ab')!, { sheetName: 'Ops HQ' })).toBe('Ops HQ')
    expect(destDesc(rows.find((d) => d.key === 'p:lp')!)).toBe('Project')
    const ghost = rows.find((d) => d.kind === 'ghost')!
    expect(destDesc(ghost, { here: harbor })).toBe('Not kept: moves to Home, gone at midnight')
    expect(destDesc(ghost)).toBe('Not kept: gone at midnight, or as soon as you settle it')
    const [inFolder, asProject] = rankDestinations(ctx, 'taxx')
    expect([destTitle(inFolder), destDesc(inFolder)]).toEqual(['New folder “Taxx”', 'New folder in Work - Acme, then start the chat in it'])
    expect([destTitle(asProject), destDesc(asProject)]).toEqual(['New project “Taxx”', 'New project, then start the chat in it'])
    const snooze = rankDestinations(ctx, 'snooze-tom')[0]
    expect(destTitle(snooze)).toBe('Snooze · Tomorrow')
    expect(destDesc(snooze)).toMatch(/^Sends now; stays in Snoozed until /)
  })

  it('holds only picks that move the draft while files upload', () => {
    expect(placeHeldBy(true, false)).toBe('Waiting for uploads')
    expect(placeHeldBy(false, true)).toBe('Retry or remove failed uploads first')
    expect(placeHeldBy(false, false)).toBe('')
    const kinds = (term: string) => rankDestinations(ctx, term)
    expect(stays(kinds('snooze-tom')[0])).toBe(true)
    expect(stays(kinds('pin')[0])).toBe(true)
    expect(stays(kinds('')[0])).toBe(false)
    expect(stays({ kind: 'leave-ghost', key: 'leave-ghost', name: 'Keep this chat', started: true })).toBe(true)
    expect(stays({ kind: 'leave-ghost', key: 'leave-ghost', name: 'Regular chat', started: false })).toBe(false)
  })
})

describe('the $ menu’s order with skills', () => {
  const skills = [{ cmd: '$morning' }, { cmd: '$morning-brief' }]
  const ctx = { projects, tasks: [], projectId: null, taskId: null }

  it('lists places, then skills', () => {
    const rows = menuRows(rankDestinations(ctx, 'ball'), skills.slice(1), 'ball')
    expect(rows.map((r) => (r.kind === 'dest' ? r.d.key : r.c.cmd))).toEqual(['p:wp', '$morning-brief'])
  })

  it('puts a skill named exactly as typed before the offer to make a folder by that name', () => {
    const places = rankDestinations(ctx, 'morning')
    expect(places.map((d) => d.key)).toEqual(['new-project'])
    const rows = menuRows(places, skills, 'morning')
    expect(rows.map((r) => (r.kind === 'dest' ? r.d.key : r.c.cmd))).toEqual(['$morning', '$morning-brief', 'new-project'])
    // Not exact: the folder offer keeps its place ahead of the skills.
    expect(menuRows(rankDestinations(ctx, 'mornin'), skills, 'mornin').map((r) => r.kind)).toEqual(['dest', 'cmd', 'cmd'])
  })
})

describe('New folder asks first', () => {
  const inAcme: NewFolder = { kind: 'new-folder', key: 'new-folder:lp', name: 'Taxx', parent: acme }
  const top: NewFolder = { kind: 'new-folder', key: 'new-project', name: 'Taxx' }

  it('cleans the name as it will be made', () => {
    expect(cleanFolderName('  Tax   receipts \n')).toBe('Tax receipts')
    expect(cleanFolderName('x'.repeat(90))).toHaveLength(80)
  })

  it('asks the question for the name as it stands', () => {
    expect(folderQuestion(inAcme, ' Tax  receipts', undefined)).toMatchObject({ question: 'Create folder “Tax receipts” in Work - Acme?', action: 'Create', label: 'Folder name', ready: true })
    expect(folderQuestion(top, 'Taxx', undefined)).toMatchObject({ question: 'Create project “Taxx”?', label: 'Project name', ready: true })
    expect(folderQuestion(top, '   ', undefined)).toMatchObject({ question: 'Name the new project', ready: false })
    expect(folderQuestion(inAcme, 'Taxx', undefined, 'Waiting for uploads').ready).toBe(false)
  })

  it('offers Start there for a name a place beside it already has', () => {
    const existing = sameNamed(projects, inAcme, ' harbor ')
    expect(existing?.id).toBe('harbor')
    expect(folderQuestion(inAcme, 'harbor', existing)).toMatchObject({ question: '“Harbor” is already in Work - Acme. Start the chat there?', action: 'Start there' })
    // A project called that is not beside a folder, and the other way round.
    expect(sameNamed(projects, top, 'Harbor')).toBeUndefined()
    expect(sameNamed(projects, inAcme, 'Ballpark')).toBeUndefined()
    expect(folderQuestion(top, 'ballpark', sameNamed(projects, top, 'ballpark')).question).toBe('“Ballpark” is already a project. Start the chat there?')
  })

  it('hands Create the place that is there, else the folder to make under the cleaned name', () => {
    expect(folderPick(projects, inAcme, '  Tax receipts ')).toEqual({ ...inAcme, name: 'Tax receipts' })
    const there = folderPick(projects, inAcme, 'HARBOR') as Extract<Destination, { kind: 'project' }>
    expect([there.kind, there.key, there.project.id, there.parent?.id]).toEqual(['project', 'p:harbor', 'harbor', 'lp'])
    expect(folderPick(projects, top, ' ')).toBeNull()
  })
})
