// The admin page against a mocked bridge: newly paired devices show up while the
// countdown runs (the poll must not restart on each tick), and a flow runs from
// search to its form, with HA's labels, and back.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import recorded from './fixtures/flows.json'
import type { AdminRegistry, FlowAnswer, Integrations, ZigbeeState } from './types'

vi.mock('../../toast', () => ({ pushToast: vi.fn() }))

const registry: AdminRegistry = { areas: [{ id: 'bedroom', name: 'Bedroom' }], devices: [], entities: [] }
const bulb = { id: 'dev_bulb', name: 'TRADFRI bulb', ownName: null, areaId: null, manufacturer: 'IKEA', model: 'LED2201G8', integration: 'zha', entityIds: [] }
let zigbeeCalls = 0
const flows = (recorded as unknown as { flows: Record<string, FlowAnswer> }).flows
const api = {
  getAdminRegistry: vi.fn(async () => registry),
  getZigbee: vi.fn(async (): Promise<ZigbeeState> => {
    zigbeeCalls += 1
    const until = new Date(Date.now() + 60_000).toISOString()
    return zigbeeCalls < 3 ? { available: true, until: zigbeeCalls === 1 ? null : until, joined: [] } : { available: true, until, joined: [bulb] }
  }),
  permitZigbee: vi.fn(async () => ({ ok: true, until: new Date(Date.now() + 60_000).toISOString(), joined: [] })),
  getIntegrations: vi.fn(async (): Promise<Integrations> => ({ available: [{ domain: 'hue', name: 'Philips Hue' }, { domain: 'met', name: 'Meteorologisk institutt (Met.no)' }], configured: [], discovered: [] })),
  startFlow: vi.fn(async () => flows['hue.manual']),
  stepFlow: vi.fn(async () => flows['hue.cannot_connect']),
  getFlow: vi.fn(), abortFlow: vi.fn(async () => ({ ok: true })), abortFlowOnUnload: vi.fn(),
  getSystem: vi.fn(async () => ({ components: [], updates: [], backup: { error: null, state: 'idle', last: null, count: 0, lastAutomatic: null, nextAutomatic: null } })),
  getVoice: vi.fn(async () => ({ pipelines: [], preferred: null, conversation: [], stt: [], tts: [] })),
  getVoices: vi.fn(async () => ({ voices: [] })),
  backupNow: vi.fn(), createArea: vi.fn(), deleteArea: vi.fn(), renameArea: vi.fn(), updateDevice: vi.fn(), updateEntity: vi.fn(), updatePipeline: vi.fn(),
}
vi.mock('./api', () => api)
const { default: AdminView, setBackupPollMs } = await import('./AdminView')
const { ApiError } = await import('../../api')

describe('Home admin page', () => {
  beforeEach(() => { zigbeeCalls = 0; vi.clearAllMocks() })
  afterEach(cleanup)

  it('shows a device that joins while the countdown runs', async () => {
    render(<AdminView onBack={() => {}} disabled={false} />)
    await screen.findByText('Let a device join', {}, { timeout: 3000 })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '1 minute' })) })
    expect(api.permitZigbee).toHaveBeenCalledWith(60)
    await screen.findByText('Looking for new devices')
    await waitFor(() => expect(screen.getByLabelText('Name for TRADFRI bulb')).toBeTruthy(), { timeout: 6000 })
  }, 10_000)

  it('runs a flow from the search to its form, then shows why it stopped', async () => {
    render(<AdminView onBack={() => {}} disabled={false} />)
    const integrations = await screen.findByRole('region', { name: 'Integrations' }, { timeout: 3000 })
    fireEvent.click(within(integrations).getByRole('button', { name: /Add$/ }))
    fireEvent.change(screen.getByLabelText('Search integrations'), { target: { value: 'hue' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Philips Hue/ })) })
    expect(api.startFlow).toHaveBeenCalledWith('hue')
    await screen.findByText('Manually configure a Hue bridge')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Host is needed')).toBeTruthy()
    expect(api.stepFlow).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: ' 192.0.2.10 ' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    expect(api.stepFlow).toHaveBeenCalledWith(flows['hue.manual'].step.flowId, { host: '192.0.2.10' })
    expect(await screen.findByText('Failed to connect')).toBeTruthy()
  })

  const openHue = async () => {
    const integrations = await screen.findByRole('region', { name: 'Integrations' }, { timeout: 3000 })
    fireEvent.click(within(integrations).getByRole('button', { name: /Add$/ }))
    fireEvent.change(screen.getByLabelText('Search integrations'), { target: { value: 'hue' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Philips Hue/ })) })
    await screen.findByText('Manually configure a Hue bridge')
  }

  it('leaving a flow any way but Cancel still ends it in Home Assistant', async () => {
    const view = render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    expect(api.abortFlow).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to admin' })) })
    expect(api.abortFlow).toHaveBeenCalledWith(flows['hue.manual'].step.flowId)
    view.unmount()
  })

  it('a flow that ended is not aborted again when the page goes', async () => {
    const view = render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: '192.0.2.10' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    await screen.findByText('Failed to connect')
    view.unmount()
    expect(api.abortFlow).not.toHaveBeenCalled()
  })

  it('closing or reloading the page aborts a flow Totem started, once, as a keepalive request', async () => {
    const view = render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(api.abortFlowOnUnload).toHaveBeenCalledTimes(1)
    expect(api.abortFlowOnUnload).toHaveBeenCalledWith(flows['hue.manual'].step.flowId)
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    view.unmount()
    expect(api.abortFlowOnUnload).toHaveBeenCalledTimes(1)
    expect(api.abortFlow).not.toHaveBeenCalled()
  })

  it('a page shown again from the back/forward cache after that goes back to the list', async () => {
    const view = render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    const shown = Object.assign(new Event('pageshow'), { persisted: true })
    await act(async () => { window.dispatchEvent(shown) })
    expect(screen.queryByText('Manually configure a Hue bridge')).toBeNull()
    view.unmount()
    expect(api.abortFlow).not.toHaveBeenCalled()
  })

  it('closing the page never aborts a flow HA found itself, nor one that ended', async () => {
    api.getIntegrations.mockResolvedValueOnce({ available: [], configured: [], discovered: [{ flowId: 'f_found', domain: 'hue', name: 'Philips Hue', title: 'Bridge', source: 'zeroconf' }] })
    api.getFlow.mockResolvedValueOnce({ ...flows['hue.manual'], step: { ...flows['hue.manual'].step, flowId: 'f_found' } })
    const found = render(<AdminView onBack={() => {}} disabled={false} />)
    await screen.findByText('Philips Hue: Bridge', {}, { timeout: 3000 })
    await act(async () => { fireEvent.click(screen.getByText('Set up')) })
    await screen.findByText('Manually configure a Hue bridge')
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    found.unmount()
    const ended = render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: '192.0.2.10' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    await screen.findByText('Failed to connect')
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    ended.unmount()
    expect(api.abortFlowOnUnload).not.toHaveBeenCalled()
  })

  it('HA’s 400 lands on the field it names, and what was typed stays', async () => {
    api.stepFlow.mockRejectedValueOnce(new Error("Home Assistant answered 400: User input malformed: expected str @ data['host']"))
    render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: 'bridge.local' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    expect(await screen.findByText(/expected str @ data\['host'\]/)).toBeTruthy()
    expect((screen.getByLabelText(/^Host/) as HTMLInputElement).value).toBe('bridge.local')
  })

  it('back up now finishes when HA is idle with a new backup, though retention kept the count', async () => {
    setBackupPollMs(10)
    const old = { id: 'old', name: 'old', at: '2026-11-26T00:00:00.000Z', size: 1024, agents: 1, failed: false }
    const sys = (state: string, last: typeof old) => ({ components: [], updates: [], backup: { error: null, state, last, count: 3, lastAutomatic: null, nextAutomatic: null } })
    api.getSystem.mockResolvedValueOnce(sys('idle', old)).mockResolvedValueOnce(sys('create_backup', old)).mockResolvedValueOnce(sys('idle', { ...old, id: 'new', at: '2026-11-27T00:00:00.000Z' }))
    const { pushToast } = await import('../../toast')
    render(<AdminView onBack={() => {}} disabled={false} />)
    await screen.findByText('Last backup', {}, { timeout: 3000 })
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Back up now' }, { timeout: 3000 })) })
    await waitFor(() => expect(pushToast).toHaveBeenCalledWith('Home Assistant is backed up', 'success'))
    expect(api.getSystem).toHaveBeenCalledTimes(3)
  })

  it('an engine change on a fallback pipeline asks first, and goes with confirm', async () => {
    const pipeline = { id: 'pl_totem', name: 'Totem', language: 'en', conversationEngine: 'conversation.totem', conversationLanguage: 'en', sttEngine: 'stt.whisper', sttLanguage: 'en', ttsEngine: null, ttsLanguage: null, ttsVoice: null, preferLocalIntents: true, wakeWord: false, role: 'main' as const }
    const settings = { pipelines: [pipeline], preferred: 'pl_totem', conversation: [{ id: 'conversation.totem', name: 'Totem', languages: '*' as const }], stt: [{ id: 'stt.whisper', name: 'whisper', languages: [] }, { id: 'stt.phrase', name: 'Speech-to-Phrase', languages: [] }], tts: [] }
    api.getVoice.mockResolvedValueOnce(settings)
    api.updatePipeline.mockRejectedValueOnce(new ApiError('Totem is one of the voice fallback\'s two pipelines (with Local only): change its speech to text?', 409, 'confirm_fallback'))
      .mockResolvedValueOnce({ ok: true, ...settings, pipelines: [{ ...pipeline, sttEngine: 'stt.phrase' }] })
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<AdminView onBack={() => {}} disabled={false} />)
    const stt = await screen.findByLabelText('Speech to text', {}, { timeout: 3000 })
    expect(within(stt).queryByText('None')).toBeNull()
    await act(async () => { fireEvent.change(stt, { target: { value: 'stt.phrase' } }) })
    expect(ask).toHaveBeenCalledWith(expect.stringMatching(/Local only/))
    expect(api.updatePipeline).toHaveBeenLastCalledWith('pl_totem', { sttEngine: 'stt.phrase', confirm: true })
    ask.mockRestore()
  })

  it('a flow HA found itself is left in HA, never aborted, and its button says Close', async () => {
    api.getIntegrations.mockResolvedValueOnce({ available: [], configured: [], discovered: [{ flowId: 'f_found', domain: 'hue', name: 'Philips Hue', title: 'Bridge', source: 'zeroconf' }] })
    api.getFlow.mockResolvedValueOnce({ ...flows['hue.manual'], step: { ...flows['hue.manual'].step, flowId: 'f_found' } })
    const view = render(<AdminView onBack={() => {}} disabled={false} />)
    await screen.findByText('Philips Hue: Bridge', {}, { timeout: 3000 })
    await act(async () => { fireEvent.click(screen.getByText('Set up')) })
    await screen.findByText('Manually configure a Hue bridge')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close' })) })
    expect(screen.queryByText('Manually configure a Hue bridge')).toBeNull()
    view.unmount()
    expect(api.abortFlow).not.toHaveBeenCalled()
  })

  it('HA 2026.11’s refusal lands on its field in words, never as JSON', async () => {
    api.stepFlow.mockRejectedValueOnce(new ApiError("Home Assistant didn't accept that: expected str", 400, 'invalid_input', { errors: { host: ['expected str'] } }))
    render(<AdminView onBack={() => {}} disabled={false} />)
    await openHue()
    fireEvent.change(screen.getByLabelText(/^Host/), { target: { value: 'bridge.local' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next' })) })
    const said = await screen.findByText('Enter some text')
    expect(said.getAttribute('role')).toBe('alert')
    expect(screen.queryByText(/\{"errors"/)).toBeNull()
    // Focus moves to the field HA refused.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/^Host/)))
    expect((screen.getByLabelText(/^Host/) as HTMLInputElement).value).toBe('bridge.local')
  })

  it('Local only’s agent is shown with why it cannot change', async () => {
    const local = { id: 'pl_local', name: 'Local only', language: 'en', conversationEngine: 'conversation.home_assistant', conversationLanguage: 'en', sttEngine: 'stt.phrase', sttLanguage: 'en', ttsEngine: null, ttsLanguage: null, ttsVoice: null, preferLocalIntents: false, wakeWord: false, role: 'local' as const }
    api.getVoice.mockResolvedValueOnce({ pipelines: [local], preferred: null, conversation: [{ id: 'conversation.home_assistant', name: 'Home Assistant', languages: ['en'] }], stt: [{ id: 'stt.phrase', name: 'Speech-to-Phrase', languages: [] }], tts: [] })
    render(<AdminView onBack={() => {}} disabled={false} />)
    expect(await screen.findByText(/Local only always uses Home Assistant's own agent/, {}, { timeout: 3000 })).toBeTruthy()
    expect(screen.getByLabelText(/Prefer handling commands locally on Local only/).closest('label')).toBeTruthy()
  })
})

