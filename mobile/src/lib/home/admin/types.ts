// What /api/home/admin/* answers (home/admin.ts, docs/home.md § Admin). Shared
// with the iPhone app byte for byte (mobile/src/lib/home/admin/types.ts).

/** `count`: what HA has in it, hidden things too; `hidden`: how many of those no screen here shows. */
export type AdminArea = { id: string; name: string; count?: number; hidden?: number }

export type AdminDevice = {
  id: string
  name: string
  /** The owner's own name for it, or null when HA's is shown. */
  ownName: string | null
  areaId: string | null
  manufacturer: string | null
  model: string | null
  integration: string | null
  entityIds: string[]
}

export type AdminEntity = {
  id: string
  domain: string
  name: string
  ownName: string | null
  /** The entity's own area; null means it follows its device. */
  areaId: string | null
  deviceId: string | null
  disabled: boolean
}

export type AdminRegistry = { areas: AdminArea[]; devices: AdminDevice[]; entities: AdminEntity[] }

export type ZigbeeState = {
  available: boolean
  /** ZHA in HA: set up and running, there but not running (`zhaDetail` says why), or not added. */
  zha?: 'loaded' | 'not_loaded' | 'missing'
  zhaDetail?: string | null
  until: string | null
  /** Seconds left of the window as the bridge counts them (no clock skew). */
  secondsLeft?: number
  joined: AdminDevice[]
}

export type IntegrationChoice = { domain: string; name: string }
/** `needsReauth`: HA has a sign-in waiting for it (a reauth flow), which is finished in HA. */
export type ConfiguredIntegration = { id: string; domain: string; name: string; title: string; state: string | null; disabled: boolean; needsReauth?: boolean }
/** A flow HA started on its own (a dongle or bridge it found), waiting for the owner. */
export type DiscoveredFlow = { flowId: string; domain: string; name: string; title: string | null; source: string | null }
export type Integrations = { available: IntegrationChoice[]; configured: ConfiguredIntegration[]; discovered?: DiscoveredFlow[] }

/** HA's serialized voluptuous schema, one field (data_entry_flow's `data_schema`). */
export type SchemaField = {
  name: string
  type?: string
  required?: boolean
  optional?: boolean
  default?: unknown
  description?: { suggested_value?: unknown } | null
  selector?: Record<string, Record<string, unknown> | null>
  options?: [unknown, string][] | Record<string, string>
  valueMin?: number
  valueMax?: number
  value?: unknown
  schema?: SchemaField[]
  expanded?: boolean
}

/** One config-flow step as the bridge passes it on (HA's own fields, renamed). */
export type FlowStep = {
  type: 'form' | 'menu' | 'external' | 'external_done' | 'progress' | 'progress_done' | 'create_entry' | 'abort' | string
  flowId: string | null
  handler: string
  stepId: string | null
  dataSchema: SchemaField[]
  errors: Record<string, string>
  placeholders: Record<string, unknown>
  menuOptions: string[] | Record<string, string> | null
  url: string | null
  progressAction: string | null
  reason: string | null
  title: string | null
  lastStep: boolean
  translationDomain: string | null
  entry?: { id: string | null; title: string }
  /** Choices the bridge looked up for a field HA leaves to its frontend (a `serial_port`'s ports), by field name. */
  choices?: Record<string, { value: string; label: string }[]>
}

/** A step with HA's English strings for it and the integration's name. */
export type FlowAnswer = { step: FlowStep; strings: Record<string, string>; integration: string }

export type AdminPipeline = {
  id: string
  name: string
  language: string | null
  conversationEngine: string | null
  conversationLanguage: string | null
  sttEngine: string | null
  sttLanguage: string | null
  ttsEngine: string | null
  ttsLanguage: string | null
  ttsVoice: string | null
  preferLocalIntents: boolean
  wakeWord: boolean
  /** One of the voice fallback's two pipelines (totem-home's runbook): `Totem` or `Local only`. */
  role?: 'main' | 'local' | null
}
export type VoiceEngine = { id: string; name: string; languages: string[] | '*' }
export type VoiceSettings = {
  pipelines: AdminPipeline[]
  preferred: string | null
  conversation: VoiceEngine[]
  stt: VoiceEngine[]
  tts: VoiceEngine[]
}
export type PipelineChange = Partial<Pick<AdminPipeline,
  'conversationEngine' | 'conversationLanguage' | 'sttEngine' | 'sttLanguage' | 'ttsEngine' | 'ttsLanguage' | 'ttsVoice' | 'preferLocalIntents'>> & {
  /** The owner confirmed an engine change on one of the fallback's pipelines (409 `confirm_fallback` otherwise). */
  confirm?: boolean
}
export type TtsVoice = { id: string; name: string }

export type SystemComponent = {
  kind: 'ha' | 'music_assistant' | 'satellite'
  name: string
  version: string | null
  latest: string | null
  updateAvailable: boolean
}
export type SystemUpdate = { entityId: string; title: string; installed: string | null; latest: string | null }
export type BackupSummary = { id: string; name: string; at: string; size: number | null; agents: number; failed: boolean }
export type SystemStatus = {
  components: SystemComponent[]
  updates: SystemUpdate[]
  backup: {
    error: string | null
    state: string | null
    last: BackupSummary | null
    count: number
    lastAutomatic: string | null
    nextAutomatic: string | null
    /** HA's last backup job and how it ended ('completed', 'failed', 'in_progress'). */
    lastEvent?: { state: string | null; reason: string | null } | null
  }
}
