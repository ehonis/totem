// home/mcp.ts — Home Assistant for agents: totem_home_* on /mcp, home__* in the gateway.
//
// Agents control devices and edit automations (docs/home-design.md invariant 6);
// they get no admin power: no pairing, integrations, areas or HA config. Service
// calls go through the same allowlist as the dashboard's (home/allowlist.ts),
// and so do the service calls inside an automation an agent writes. The bridge
// lists these only while HA_URL and HA_TOKEN are set.
import { brownNoise } from './brown-noise.ts'

const stamp = (payload) => ({ fetchedAt: new Date().toISOString(), ...payload })

/** Handlers take `(args, ctx)`: ctx is { actor, channel } for the audit the service writes. */
export function createHomeMcpTools({ service, alarms = null }) {
  const engine = () => {
    if (!alarms) throw new Error('alarms are not available')
    return alarms
  }
  return {
    totem_home_list_alarms: async () => {
      const { alarms: list, nextAlarm, orphans } = engine().list()
      return stamp({ alarms: list, nextAlarm, orphans })
    },
    // A spec, never HA config: the engine checks it and compiles the automation itself.
    totem_home_set_alarm: async ({ alarm }: Record<string, any> = {}, ctx?) => {
      if (!alarm || typeof alarm !== 'object' || Array.isArray(alarm)) throw new Error('alarm must be an object')
      return stamp(await engine().set(alarm, ctx))
    },
    totem_home_delete_alarm: async ({ id }: Record<string, any> = {}, ctx?) => stamp(await engine().remove(id, ctx)),
    totem_home_dismiss_alarm: async ({ id }: Record<string, any> = {}, ctx?) => {
      if (id === undefined) return stamp(await engine().dismissAll(ctx))
      if (typeof id !== 'string' || !id) throw new Error('id must be an alarm id; omit it to stop every ring')
      return stamp(await engine().dismiss(id, ctx))
    },
    totem_home_get_state: async ({ entityId }: { entityId?: string } = {}) => stamp({ entity: await service.getState(entityId) }),
    totem_home_list_entities: async (args = {}) => stamp(await service.listEntities(args)),
    totem_home_call_service: async ({ domain, service: name, target, data }: Record<string, any> = {}, ctx?) => stamp(await service.callService({ domain, service: name, target, data }, ctx)),
    totem_home_play_noise: async ({ action, sound = 'brown' }: Record<string, any> = {}, ctx?) => {
      if (action !== 'start' && action !== 'stop') throw new Error('action must be start or stop')
      if (!['brown', 'rain', 'ocean'].includes(sound)) throw new Error('sound must be brown, rain or ocean')
      return stamp(await brownNoise(service, { on: action === 'start', sound }, ctx))
    },
    totem_home_list_automations: async ({ withConfig = false } = {}) => {
      const automations = await service.listAutomations()
      if (withConfig) {
        await Promise.all(automations.filter((a) => a.editable).map(async (a) => {
          try { a.config = (await service.getAutomation(a.id)).config } catch (e) { a.configError = e?.message || 'could not read' }
        }))
      }
      return stamp({ automations, count: automations.length })
    },
    totem_home_save_automation: async ({ id, config }: Record<string, any> = {}, ctx?) => stamp(await service.upsertAutomation({ id: id || null, config }, ctx)),
    totem_home_set_automation_enabled: async ({ id, enabled }: Record<string, any> = {}, ctx?) => {
      if (typeof enabled !== 'boolean') throw new Error('enabled must be true or false')
      return stamp(await service.runAutomation(id, enabled ? 'enable' : 'disable', ctx))
    },
  }
}
