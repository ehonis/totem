import React, { useState } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/core'
import type { Project } from './types'
import type { Destination } from './destinations'
import type { NewTaskFields } from './newTask'

// The composer's `$` menu in a chat not started yet: folders and tasks first, and
// picking one takes the `$…` out of the words and hands them to the chat view.

const projects = [
  { id: 'lp', name: 'Work - Acme', instructions: '', createdAt: 0, updatedAt: 2 },
  { id: 'harbor', name: 'harbor', parentId: 'lp', instructions: '', createdAt: 0, updatedAt: 1 },
] as Project[]
const work = {
  tasks: [{ ref: 't1', kind: 'local', title: 'Harbor site map fix', dueDate: null, priority: 1, done: false, status: '', updatedAt: 0 }],
  folders: {}, sheetName: '', loaded: true, error: '',
}

const providers = [{ id: 'claude', name: 'Claude', driver: 'claude', supportsModelPicker: true }]
const models = { claude: [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }] }
vi.mock('./store', async (orig) => ({
  ...(await orig<typeof import('./store')>()),
  useChat: (sel: (s: { projects: Project[]; providers: typeof providers; models: typeof models }) => unknown) => sel({ projects, providers, models }),
  ensureModels: () => {},
}))
// An upload that never finishes, for the test that a pick waits for it.
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), uploadFile: () => new Promise(() => {}) }))
vi.mock('../work/state', async (orig) => ({ ...(await orig<typeof import('../work/state')>()), getWork: () => work, subscribeWork: () => () => {} }))

// jsdom lays nothing out; ProseMirror measures when Cancel focuses the box and scrolls the caret into view.
for (const proto of [Element.prototype, Text.prototype, Range.prototype] as unknown as Record<string, unknown>[]) {
  proto.getClientRects ??= () => []
  proto.getBoundingClientRect ??= () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

const { default: Composer } = await import('./Composer')
await import('./editor/PromptEditor')

afterEach(cleanup)

function Harness({ onPick, destinations = true, onNewTask, projectId = null, onSend = () => {}, onModel, onStartOption, valueSpy, ghost, draftKey }: {
  onPick: (d: Destination, text: string) => Promise<boolean> | void; destinations?: boolean
  onNewTask?: (fields: NewTaskFields) => Promise<boolean>; projectId?: string | null; onSend?: () => void
  onModel?: (d: any) => void; onStartOption?: (d: any) => void; valueSpy?: (v: string) => void
  ghost?: { started: boolean; onKeep?: () => void }; draftKey?: string
}) {
  const [value, setValue] = useState('')
  return (
    <Composer value={value} onChange={(v) => { valueSpy?.(v); setValue(v) }} onSend={onSend} onStop={() => {}} busy={false}
      allowCommands={!ghost} ghost={ghost}
      destinations={destinations ? { projectId, taskId: null, onPick: (d, text, caret, token) => (onPick as (...a: unknown[]) => Promise<boolean> | void)(d, text, caret, token), onNewTask, onModel, onStartOption, draftKey } : undefined} />
  )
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

describe('composer $ destinations', () => {
  it('lists the folder and the task for "$harb", and Enter picks the folder with the token taken out', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    const box = await type('fix the map $harb')
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options[0]).toContain('harbor')
    expect(options[0]).toContain('Folder in Work - Acme')
    expect(options[1]).toContain('Harbor site map fix')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'project', name: 'harbor' })
    expect(onPick.mock.calls[0][1]).toBe('fix the map')
  })

  it('picks a task with a click', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    await type('$site')
    fireEvent.mouseDown(screen.getByRole('option', { name: /Harbor site map fix/ }))
    expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'task', task: { ref: 't1' } })
    expect(onPick.mock.calls[0][1]).toBe('')
  })

  it('waits for a file still uploading, since only finished files can move with the chat', async () => {
    const onPick = vi.fn()
    const { container } = render(<Harness onPick={onPick} />)
    const input = container.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } })
    const box = await type('$harb')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Waiting for uploads')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
  })

  it('leaves a price alone, so Enter sends it', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    const box = await type('it costs $4')
    expect(screen.queryAllByRole('option').filter((o) => /Task|Folder|Project/.test(o.textContent || ''))).toHaveLength(0)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
  })

  it('$ghost makes it a ghost chat, keeping the words', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} />)
    const box = await type('just between us $gho')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Ghost chat')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'ghost' })
    expect(onPick.mock.calls[0][1]).toBe('just between us')
  })

  it('in a ghost chat not started, $regular is the only row and moves the words to a regular chat', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} ghost={{ started: false }} />)
    const box = await type('on second thought $regu')
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options).toHaveLength(1)
    expect(options[0]).toContain('Regular chat')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'leave-ghost', started: false })
    expect(onPick.mock.calls[0][1]).toBe('on second thought')
  })

  it('in a started ghost chat, $back keeps it and leaves the words in the box', async () => {
    const onPick = vi.fn()
    const onKeep = vi.fn()
    const valueSpy = vi.fn()
    render(<Harness onPick={onPick} destinations={false} ghost={{ started: true, onKeep }} valueSpy={valueSpy} />)
    const box = await type('one more thing $back')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Keep this chat')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onKeep).toHaveBeenCalledTimes(1)
    expect(onPick).not.toHaveBeenCalled()
    expect(valueSpy).toHaveBeenLastCalledWith('one more thing')
  })

  it('a ghost chat still offers no places, tasks or skills', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} ghost={{ started: false }} />)
    await type('$harb')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })

  it('offers a new folder in the project, and a new project, for a name nothing has, with his capitals', async () => {
    const onPick = vi.fn()
    render(<Harness onPick={onPick} projectId="harbor" />)
    await type('$NYC-trip')
    const options = screen.getAllByRole('option').map((o) => o.textContent)
    expect(options[0]).toContain('New folder “NYC trip”')
    expect(options[0]).toContain('New folder in Work - Acme')
    expect(options[1]).toContain('New project “NYC trip”')
    fireEvent.mouseDown(screen.getAllByRole('option')[1])
    fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
    expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'new-folder', name: 'NYC trip' })
    expect(onPick.mock.calls[0][0].parent).toBeUndefined()
  })

  // #372: a typo ("$taxx") must not make a folder nobody wanted, so a new folder asks first.
  describe('a new folder asks first', () => {
    // As the chat view does (useChatDrafts.pickDestination): a new-folder pick is what makes the folder.
    const harness = () => {
      const create = vi.fn()
      const onPick = vi.fn((d: Destination, _text: string) => { if (d.kind === 'new-folder') create({ name: d.name, ...(d.parent ? { parentId: d.parent.id } : {}) }) })
      return { create, onPick }
    }

    it('picking New project makes nothing until Create, and the question names it', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      await type('sort the 1099s $taxx')
      fireEvent.mouseDown(screen.getByRole('option', { name: /New project “Taxx”/ }))
      expect(create).not.toHaveBeenCalled()
      expect(onPick).not.toHaveBeenCalled()
      expect(screen.getByRole('group', { name: 'Create project “Taxx”?' })).toBeTruthy()
      const name = screen.getByRole('textbox', { name: 'Project name' }) as HTMLInputElement
      expect(document.activeElement).toBe(name)
      expect(name.value).toBe('Taxx')
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))
      expect(create).toHaveBeenCalledWith({ name: 'Taxx' })
      expect(onPick.mock.calls[0][1]).toBe('sort the 1099s')
    })

    it('Cancel (Escape) makes nothing, keeps the $ text and gives the box back with the menu', async () => {
      const { create, onPick } = harness()
      const valueSpy = vi.fn()
      render(<Harness onPick={onPick} valueSpy={valueSpy} />)
      const box = await type('sort the 1099s $taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      const name = await screen.findByRole('textbox', { name: 'Project name' })
      fireEvent.keyDown(name, { key: 'Escape' })
      expect(screen.queryByRole('group')).toBeNull()
      expect(create).not.toHaveBeenCalled()
      expect(onPick).not.toHaveBeenCalled()
      expect(valueSpy).toHaveBeenLastCalledWith('sort the 1099s $taxx')
      await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))
      expect(screen.getByRole('option', { name: /New project “Taxx”/ })).toBeTruthy()
    })

    it('the Cancel button does the same', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
      expect(create).not.toHaveBeenCalled()
      expect(screen.queryByRole('group')).toBeNull()
      await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))
    })

    it('Enter creates the folder in the project under the name as corrected', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} projectId="harbor" />)
      const box = await type('file these $taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(screen.getByRole('group', { name: 'Create folder “Taxx” in Work - Acme?' })).toBeTruthy()
      const name = screen.getByRole('textbox', { name: 'Folder name' })
      fireEvent.change(name, { target: { value: '  Tax  ' } })
      expect(screen.getByRole('group', { name: 'Create folder “Tax” in Work - Acme?' })).toBeTruthy()
      expect(create).not.toHaveBeenCalled()
      fireEvent.keyDown(name, { key: 'Enter' })
      expect(create).toHaveBeenCalledWith({ name: 'Tax', parentId: 'lp' })
      expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'new-folder', name: 'Tax', parent: { id: 'lp' } })
      expect(onPick.mock.calls[0][1]).toBe('file these')
    })

    it('says so while the folder is being made, and stays to try again when it is refused', async () => {
      let settle: (ok: boolean) => void = () => {}
      const onPick = vi.fn(() => new Promise<boolean>((r) => { settle = r }))
      render(<Harness onPick={onPick} />)
      const box = await type('sort the 1099s $taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
      expect(onPick).toHaveBeenCalledTimes(1)
      expect(screen.getByText('Creating “Taxx”…')).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true)
      // Cancel and the name hold still: the folder is already on its way under that name.
      expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByRole('textbox', { name: 'Project name' }) as HTMLInputElement).readOnly).toBe(true)
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.getByRole('group')).toBeTruthy()
      // Create hands on the `$…` as typed, so the words can lose it wherever it stands when the folder lands.
      expect(onPick.mock.calls[0]).toEqual([expect.objectContaining({ kind: 'new-folder', name: 'Taxx' }), 'sort the 1099s', expect.any(Number), '$taxx'])
      await act(async () => { settle(false) })
      expect(screen.getByRole('group', { name: 'Create project “Taxx”?' })).toBeTruthy()
      expect(screen.queryByText('Creating “Taxx”…')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Create' }))
      await act(async () => { settle(true) })
      expect(screen.queryByRole('group')).toBeNull()
    })

    it('a name corrected to one that is there starts the chat there instead of making a second', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} projectId="harbor" />)
      const box = await type('$harborr')
      fireEvent.keyDown(box, { key: 'Enter' })
      fireEvent.change(screen.getByRole('textbox', { name: 'Folder name' }), { target: { value: 'Harbor' } })
      fireEvent.click(screen.getByRole('button', { name: 'Start there' }))
      expect(create).not.toHaveBeenCalled()
      expect(onPick.mock.calls[0][0]).toMatchObject({ kind: 'project', project: { id: 'harbor' } })
    })

    it('an empty name cannot be created', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      const name = screen.getByRole('textbox', { name: 'Project name' })
      fireEvent.change(name, { target: { value: '   ' } })
      expect((screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.keyDown(name, { key: 'Enter' })
      expect(create).not.toHaveBeenCalled()
    })

    it('a press outside lets it go and makes nothing', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      fireEvent.mouseDown(screen.getByRole('textbox', { name: 'Project name' }))
      expect(screen.getByRole('group')).toBeTruthy()
      fireEvent.mouseDown(document.body)
      expect(screen.queryByRole('group')).toBeNull()
      expect(create).not.toHaveBeenCalled()
    })

    it('keys in the box while it asks never reach the menu it hides', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} projectId="harbor" />)
      // "$site" lists the task too; New project is the row picked.
      const box = await type('$site')
      fireEvent.mouseDown(screen.getByRole('option', { name: /New project/ }))
      fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), { target: { value: 'Site fixes' } })
      fireEvent.keyDown(box, { key: 'Tab' })
      fireEvent.keyDown(box, { key: 'ArrowUp' })
      fireEvent.keyDown(box, { key: 'ArrowUp' })
      fireEvent.keyDown(box, { key: 'Tab' })
      expect(onPick).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
      // Still asking, with the name as he edited it.
      expect(screen.getByRole('group', { name: 'Create project “Site fixes”?' })).toBeTruthy()
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(create).toHaveBeenCalledWith({ name: 'Site fixes' })
    })

    it('an Enter that commits an IME word (Safari: keyCode 229) makes nothing', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      const name = screen.getByRole('textbox', { name: 'Project name' })
      fireEvent.keyDown(name, { key: 'Enter', keyCode: 229 })
      expect(create).not.toHaveBeenCalled()
      fireEvent.keyDown(name, { key: 'Enter' })
      expect(create).toHaveBeenCalledWith({ name: 'Taxx' })
    })

    it('another draft on screen drops the question, even with the same words', async () => {
      const { create, onPick } = harness()
      const { rerender } = render(<Harness onPick={onPick} projectId="harbor" draftKey="a" />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(screen.getByRole('group', { name: 'Create folder “Taxx” in Work - Acme?' })).toBeTruthy()
      rerender(<Harness onPick={onPick} projectId={null} draftKey="b" />)
      expect(screen.queryByRole('group')).toBeNull()
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(create).not.toHaveBeenCalled()
    })

    it('typing on in the box drops the question', async () => {
      const { create, onPick } = harness()
      render(<Harness onPick={onPick} />)
      const box = await type('$taxx')
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(screen.getByRole('group')).toBeTruthy()
      act(() => { (box as unknown as { editor: Editor }).editor.commands.insertContent('y') })
      expect(screen.queryByRole('group')).toBeNull()
      expect(create).not.toHaveBeenCalled()
    })
  })

  it('$opus picks the model and leaves the words in the box', async () => {
    const onPick = vi.fn()
    const onModel = vi.fn()
    const box = await (async () => { render(<Harness onPick={onPick} onModel={onModel} />); return type('plan the week $opus') })()
    expect(screen.getAllByRole('option')[0].textContent).toContain('Claude Opus 5.5')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onModel.mock.calls[0][0]).toMatchObject({ kind: 'model', modelId: 'claude-opus-5-5' })
    expect(onPick).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(0))
  })

  it('offers no models where the chat view cannot take one', async () => {
    render(<Harness onPick={vi.fn()} />)
    await type('$opus')
    expect(screen.queryAllByRole('option').map((o) => o.textContent).join()).not.toContain('Opus 5.5')
  })

  it('$pin and $snooze-tom hand the option over', async () => {
    const onStartOption = vi.fn()
    render(<Harness onPick={vi.fn()} onStartOption={onStartOption} />)
    const box = await type('$pin')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onStartOption.mock.calls[0][0]).toMatchObject({ kind: 'pin' })
    cleanup()
    render(<Harness onPick={vi.fn()} onStartOption={onStartOption} />)
    const again = await type('ask about the lease $snooze-tom')
    expect(screen.getAllByRole('option')[0].textContent).toContain('Snooze · Tomorrow')
    fireEvent.keyDown(again, { key: 'Enter' })
    expect(onStartOption.mock.calls[1][0]).toMatchObject({ kind: 'snooze' })
  })

  it('offers nothing of the kind in a chat already started', async () => {
    render(<Harness onPick={vi.fn()} destinations={false} />)
    await type('$harb')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
  })
})

describe('composer $task', () => {
  it('turns the box into a task line, reads its hints and makes the task on Enter', async () => {
    const onPick = vi.fn()
    const onSend = vi.fn()
    const onNewTask = vi.fn(async () => true)
    render(<Harness onPick={onPick} onSend={onSend} onNewTask={onNewTask} projectId="harbor" />)
    const box = await type('$task')
    expect(screen.getAllByRole('option')[0].textContent).toContain('New task')
    expect(screen.getAllByRole('option')[0].textContent).toContain('filed in harbor')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
    expect(screen.getByLabelText('New task')).toBeTruthy()
    // The folder chip says where it goes before anything is typed.
    expect(screen.getByLabelText('New task').textContent).toContain('Work - Acme / harbor')
    await type('Renew passport p1')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByLabelText('New task').textContent).toContain('P1')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(onSend).not.toHaveBeenCalled()
    expect(onNewTask).toHaveBeenCalledWith({ title: 'Renew passport', dueDate: null, dueWhen: null, priority: 4, folderId: 'harbor' })
    expect(screen.queryByLabelText('New task')).toBeNull()
  })

  it('takes the words already typed as the title, and a #folder over where the chat is', async () => {
    const onNewTask = vi.fn(async () => true)
    render(<Harness onPick={vi.fn()} onNewTask={onNewTask} />)
    const box = await type('Fix the site map #harbor $new')
    fireEvent.keyDown(box, { key: 'Enter' })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(onNewTask).toHaveBeenCalledWith({ title: 'Fix the site map', dueDate: null, dueWhen: null, priority: null, folderId: 'harbor' })
  })

  it('keeps the task line when the bridge refuses it, and Escape makes it a message again', async () => {
    const onSend = vi.fn()
    const onNewTask = vi.fn(async () => false)
    render(<Harness onPick={vi.fn()} onSend={onSend} onNewTask={onNewTask} />)
    const box = await type('$task')
    fireEvent.keyDown(box, { key: 'Enter' })
    await type('Call the bank')
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(onNewTask).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('New task')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(screen.queryByLabelText('New task')).toBeNull()
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  describe('the due date chip', () => {
    // Thursday, Dec 10 2026: tomorrow is the 11th, next week Monday the 14th.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 10, 15, 0)) })
    afterEach(() => { vi.useRealTimers() })

    const startTask = async (title: string, onNewTask: (fields: NewTaskFields) => Promise<boolean>) => {
      render(<Harness onPick={vi.fn()} onNewTask={onNewTask} />)
      const box = await type('$task')
      fireEvent.keyDown(box, { key: 'Enter' })
      await type(title)
      return box
    }
    const pick = (name: RegExp) => {
      const menu = screen.getByRole('menu', { name: 'Due date for the new task' })
      fireEvent.click([...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) => name.test(el.textContent ?? ''))!)
    }

    it('offers Add date before any is typed, and files the task on the day picked', async () => {
      const onNewTask = vi.fn(async () => true)
      const box = await startTask('Call the bank', onNewTask)
      fireEvent.click(screen.getByRole('button', { name: 'Add a due date' }))
      pick(/^Tomorrow/)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(box === document.activeElement || box.contains(document.activeElement)).toBe(true)
      expect(screen.getByRole('button', { name: /^Due Tomorrow/ })).toBeTruthy()
      await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
      expect(onNewTask).toHaveBeenCalledWith({ title: 'Call the bank', dueDate: '2026-12-11', dueWhen: null, priority: null, folderId: null })
    })

    it('a picked day wins over a typed one, and its × goes back to the typed day', async () => {
      const onNewTask = vi.fn(async () => true)
      const box = await startTask('Call the bank tomorrow', onNewTask)
      fireEvent.click(screen.getByRole('button', { name: /^Due Tomorrow/ }))
      pick(/^Next week/)
      fireEvent.click(screen.getByRole('button', { name: 'Clear the picked date' }))
      expect(screen.getByRole('button', { name: /^Due Tomorrow/ })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /^Due Tomorrow/ }))
      pick(/^Next week/)
      await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
      expect(onNewTask).toHaveBeenCalledWith({ title: 'Call the bank', dueDate: '2026-12-14', dueWhen: null, priority: null, folderId: null })
    })

    it('a part of the day with no date means today; Remove due date drops a typed day and keeps its words', async () => {
      const onNewTask = vi.fn(async () => true)
      const box = await startTask('Call the bank tomorrow', onNewTask)
      fireEvent.click(screen.getByRole('button', { name: /^Due Tomorrow/ }))
      pick(/^Remove due date/)
      expect(screen.getByRole('button', { name: 'Add a due date' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Add a due date' }))
      pick(/^Morning/)
      await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
      expect(onNewTask).toHaveBeenCalledWith({ title: 'Call the bank tomorrow', dueDate: '2026-12-10', dueWhen: 'morning', priority: null, folderId: null })
    })

    it('Remove due date drops every typed day, not just the first one read', async () => {
      const onNewTask = vi.fn(async () => true)
      const box = await startTask('Send the agenda tomorrow for next week', onNewTask)
      fireEvent.click(screen.getByRole('button', { name: /^Due Tomorrow/ }))
      pick(/^Remove due date/)
      expect(screen.getByRole('button', { name: 'Add a due date' })).toBeTruthy()
      await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
      expect(onNewTask).toHaveBeenCalledWith({ title: 'Send the agenda tomorrow for next week', dueDate: null, dueWhen: null, priority: null, folderId: null })
    })
  })

  it('offers no New task where the chat view cannot make one', async () => {
    render(<Harness onPick={vi.fn()} />)
    await type('$task')
    expect(screen.queryAllByRole('option').map((o) => o.textContent).join()).not.toContain('New task')
  })
})
