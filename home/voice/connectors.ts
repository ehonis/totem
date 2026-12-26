import { nameSaysWrite, readOnlyTool } from '../../chat/waits.ts'
import { toolNamed } from '../../mcp/registry/index.ts'
import { currentName, gatewayNameOf } from '../../mcp/registry/names.ts'
import { toolJson } from './dev-status.ts'

const privateTool = /password|credential|secret|token|private.?key|api.?key|cookie|approval|read_logs|get_output|screenshot|get_attachment|get_photo$|list_connections|call_connection|totems_wait/i

const words = (text) => String(text).toLowerCase().split(/[^a-z0-9]+/).filter((s) => s.length > 1)

// `gateway()` answers the connected gateway (mcp-gateway.ts). Another server's tool is judged
// as `targetTool` gives it, under its server's own name; `disabled` takes a gateway name.
export function createVoiceReads({ local, invoke, gateway, callRemote, disabled }) {
  function allowed(tool, builtin) {
    // Totem's own: only what its entry opens to the speaker, all of it reads (bind.ts).
    if (builtin) return !!toolNamed(tool.name)?.tool.voice?.speaker && !disabled(gatewayNameOf(tool.name) ?? tool.name)
    if (!tool || privateTool.test(tool.name) || tool.annotations?.destructiveHint || nameSaysWrite(tool.name)) return false
    return !disabled(tool.name) && readOnlyTool(tool)
  }

  async function find(query, signal) {
    const keywords = [...new Set<string>(words(query).slice(0, 10))]
    const topics = keywords.filter((w, i) => !(i === 0 && w === 'list') && !['get', 'find', 'read', 'search'].includes(w))
    const terms = topics.length ? topics : keywords
    if (!terms.length || signal?.aborted) return []
    const ranked = (tools, may) => tools.filter(may).map((t) => {
      const name = words(t.name)
      const description = words(String(t.description || '').slice(0, 300))
      const score = terms.reduce((n, term) => {
        if (term === 'list' && name.includes('list')) return n + 2
        if (name.includes(term) || name.includes(term + 's')) return n + 5
        if (term === 'email' && name.includes('gmail')) return n + 4
        return description.includes(term) ? n + 1 : n
      }, 0)
      const operation = keywords.some((term) => !terms.includes(term) && name.includes(term))
      return { t, score: score && operation ? score + 2 : score }
    }).filter(({ score }) => score > 0)
    const matches = ranked(local(), (t) => allowed(t, true))
    if (!matches.some(({ t }) => terms.every((term) => words(t.name).includes(term)))) {
      let timer
      try {
        const pool = matches.length ? await Promise.race([
          gateway(), new Promise((resolve) => { timer = setTimeout(resolve, 750, null) }),
        ]) : await gateway()
        if (signal?.aborted) return []
        if (pool) matches.push(...ranked(pool.tools, (t) => allowed(pool.targetTool(t.name, {}), false)))
      } catch {
        // Local results still work when the gateway is off or unreachable.
      } finally {
        clearTimeout(timer)
      }
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, 5).map(({ t }) => ({
      name: t.name, description: String(t.description || '').slice(0, 140),
      required: t.inputSchema?.required || [],
      inputs: Object.fromEntries(Object.entries<any>(t.inputSchema?.properties || {}).slice(0, 16)
        .map(([key, p]) => [key, p?.enum || p?.type || 'any'])),
    }))
  }

  async function read(name, args, signal) {
    if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args) || signal?.aborted) return null
    const own = currentName(name)
    const builtin = local().find((t) => t.name === own)
    if (builtin) {
      if (!allowed(builtin, true)) return null
      return invoke(own, args)
    }
    if (!name.includes('__')) return null
    const result = await callRemote(name, args, { timeoutMs: 2000, signal, allowTool: (tool) => allowed(tool, false) })
    if (result?.isError) return null
    return toolJson(result) ?? result?.content?.find((p) => p.type === 'text')?.text ?? null
  }

  return { find, read }
}
