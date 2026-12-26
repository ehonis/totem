import React, { createRef, useState } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import type { Project } from './types'
import type { ComposerHandle, SubtaskLine } from './Composer'

// `$sub` in a chat linked to a local task, started or new: the box becomes a follow-up's
// line, and Enter hands it to the chat view, which files it under the chat's task.

const projects = [
  { id: 'lp', name: 'Work - Acme', instructions: '', createdAt: 0, updatedAt: 2 },
  { id: 'harbor', name: 'harbor', parentId: 'lp', instructions: '', createdAt: 0, updatedAt: 1 },
] as Project[]
vi.mock('./store', async (orig) => ({
  ...(await orig<typeof import('./store')>()),
  useChat: (sel: (s: { projects: Project[]; providers: never[]; models: Record<string, never> }) => unknown) => sel({ projects, providers: [], models: {} }),
  ensureModels: () => {},
}))
const work = { tasks: [], folders: {}, sheetName: '', loaded: true, error: '' }
vi.mock('../work/state', async (orig) => ({ ...(await orig<typeof import('../work/state')>()), getWork: () => work, subscribeWork: () => () => {} }))
for (const proto of [Element.prototype, Text.prototype, Range.prototype] as unknown as Record<string, unknown>[]) {
  proto.getClientRects ??= () => []
  proto.getBoundingClientRect ??= () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

const { default: Composer } = await import('./Composer')
await import('./editor/PromptEditor')

afterEach(cleanup)

const line = (over: Partial<SubtaskLine> = {}): SubtaskLine => ({
  key: 'chat-1', title: 'Fix token refresh', parentTitle: null, canComplete: true, projectId: 'harbor',
  onCreate: vi.fn(async () => true), ...over,
})

type Destinations = NonNullable<React.ComponentProps<typeof Composer>['destinations']>

function Harness({ subtask, onSend = () => {}, busy = false, handle, destinations }: { subtask?: SubtaskLine; onSend?: () => void; busy?: boolean; handle?: React.Ref<ComposerHandle>; destinations?: Destinations }) {
  const [value, setValue] = useState('')
  return <Composer ref={handle} value={value} onChange={setValue} onSend={onSend} onStop={() => {}} busy={busy} subtask={subtask} destinations={destinations} />
}

const type = async (text: string) => {
  const box = await waitFor(() => {
    const el = document.querySelector<HTMLElement>('.vc-ed[contenteditable]')
    if (!el) throw new Error('the editor is still loading')
    return el
  })
  act(() => { (box as unknown as { editor: Editor }).editor.commands.insertContent(text) })
  return box
}

describe('composer $sub', () => {
  it('offers a follow-up for $sub, and Enter files it leaving the chat’s task open', async () => {
    const sub = line()
    const onSend = vi.fn()
    render(<Harness subtask={sub} onSend={onSend} />)
    const box = await type('$sub')
    const row = screen.getAllByRole('option')[0]
    expect(row.textContent).toContain('Follow-up task')
    expect(row.textContent).toContain('Fix token refresh')
    fireEvent.keyDown(box, { key: 'Enter' })
    const bar = screen.getByLabelText('New follow-up task')
    expect(bar.textContent).toContain('Done: Fix token refresh')
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    await type('Write the migration p2')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(onSend).not.toHaveBeenCalled()
    expect(sub.onCreate).toHaveBeenCalledWith(
      { title: 'Write the migration', dueDate: null, dueWhen: null, priority: 3, folderId: 'harbor' },
      { completeOriginal: false, parentTitle: undefined, text: 'Write the migration p2' },
    )
    expect(screen.queryByLabelText('New follow-up task')).toBeNull()
  })

  it('takes a name for the new parent', async () => {
    const sub = line()
    render(<Harness subtask={sub} />)
    const box = await type('$follow')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false)
    fireEvent.change(screen.getByLabelText('Name the task they go under'), { target: { value: 'Auth cleanup' } })
    await type('Rotate the keys')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sub.onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Rotate the keys' }), { completeOriginal: false, parentTitle: 'Auth cleanup', text: 'Rotate the keys' })
  })

  it('names the parent a sub-task already has, with nothing to rename', async () => {
    const sub = line({ parentTitle: 'Auth cleanup' })
    render(<Harness subtask={sub} />)
    const box = await type('$sub')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Another part of “Auth cleanup”')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.getByLabelText('New follow-up task').textContent).toMatch(/under\s*Auth cleanup/)
    expect(screen.queryByLabelText('Name the task they go under')).toBeNull()
    fireEvent.click(screen.getByRole('checkbox'))
    await type('Ship it')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sub.onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ship it' }), { completeOriginal: true, parentTitle: undefined, text: 'Ship it' })
  })

  it('leaves out Done when the chat’s task is the parent, and never sends it', async () => {
    const sub = line({ parentTitle: 'Fix token refresh', canComplete: false })
    render(<Harness subtask={sub} />)
    const box = await type('$sub')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(screen.queryByRole('checkbox')).toBeNull()
    await type('Ship it')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sub.onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ship it' }), expect.objectContaining({ completeOriginal: false }))
  })

  it('needs three letters, and a bare $ does not offer it', async () => {
    render(<Harness subtask={line()} />)
    await type('$')
    expect(screen.queryAllByRole('option').map((o) => o.textContent).join()).not.toContain('Follow-up')
    await type('su')
    expect(screen.queryAllByRole('option').map((o) => o.textContent).join()).not.toContain('Follow-up')
  })

  it('opens from the task strip (the handle), even while a reply runs, and Escape makes it a message again', async () => {
    const sub = line()
    const handle = createRef<ComposerHandle>()
    const { rerender } = render(<Harness subtask={sub} busy handle={handle} />)
    await type('')
    act(() => { handle.current!.startFollowUp() })
    expect(screen.getByLabelText('New follow-up task')).toBeTruthy()
    expect(screen.getByLabelText('Add the follow-up and start its chat')).toBeTruthy()
    const box = await type('Next step')
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByLabelText('New follow-up task')).toBeNull()
    expect(sub.onCreate).not.toHaveBeenCalled()
    // Drawn again (a new chat object, a remount of the props), it stays a message.
    rerender(<Harness subtask={{ ...sub }} busy handle={handle} />)
    expect(screen.queryByLabelText('New follow-up task')).toBeNull()
  })

  it('keeps the line when the bridge refuses it', async () => {
    const sub = line({ onCreate: vi.fn(async () => false) })
    render(<Harness subtask={sub} />)
    const box = await type('$sub')
    fireEvent.keyDown(box, { key: 'Enter' })
    await type('Call the bank')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sub.onCreate).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('New follow-up task')).toBeTruthy()
  })

  it('works in a new chat for a task too, first among the places, and moves nothing until Enter', async () => {
    const sub = line({ key: 'new:draft-1' })
    const destinations: Destinations = { projectId: 'harbor', taskId: 't-1', onPick: vi.fn(), onNewTask: vi.fn(async () => true), draftKey: 'new:draft-1' }
    const onSend = vi.fn()
    render(<Harness subtask={sub} destinations={destinations} onSend={onSend} />)
    const box = await type('$sub')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Follow-up task')
    expect(screen.getAllByRole('option')[0].textContent).toContain('and this chat starts on it')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(destinations.onPick).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Add the follow-up and start this chat on it')).toBeTruthy()
    expect(screen.getByLabelText('New follow-up task').textContent).toContain('Done: Fix token refresh')
    await type('Reply to the vendor tomorrow')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(onSend).not.toHaveBeenCalled()
    expect(destinations.onNewTask).not.toHaveBeenCalled()
    expect(sub.onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Reply to the vendor', folderId: 'harbor' }), { completeOriginal: false, parentTitle: undefined, text: 'Reply to the vendor tomorrow' })
    expect(screen.queryByLabelText('New follow-up task')).toBeNull()
  })

  it('takes no file while the follow-up is moving a new chat’s draft', async () => {
    let answer: (v: boolean) => void = () => {}
    const sub = line({ key: 'new:draft-1', onCreate: vi.fn(() => new Promise<boolean>((r) => { answer = r })) })
    const destinations: Destinations = { projectId: 'harbor', taskId: 't-1', onPick: vi.fn(), draftKey: 'new:draft-1' }
    const handle = createRef<ComposerHandle>()
    render(<Harness subtask={sub} destinations={destinations} handle={handle} />)
    await type('')
    act(() => { handle.current!.startFollowUp() })
    const box = await type('Call the bank')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sub.onCreate).toHaveBeenCalledTimes(1)
    act(() => { handle.current!.addFiles([new File(['x'], 'statement.pdf', { type: 'application/pdf' })]) })
    expect(screen.queryByText('statement.pdf')).toBeNull()
    await act(async () => { answer(true) })
  })

  it('offers nothing in a chat with no local task', async () => {
    render(<Harness />)
    await type('$sub')
    expect(screen.queryAllByRole('option').map((o) => o.textContent).join()).not.toContain('Follow-up')
  })
})
