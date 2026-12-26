import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codexGatewayArgs } from './codex-gateway.ts'

const runEnv = ['TOTEM_RUN_TOKEN', 'TOTEM_RUN_VOICE']
const stdio = { command: '/usr/bin/node', args: ['/app/mcp-gateway.ts'] }

test('a stdio gateway gets the start-up wait and list deadline on every run, approval only when asked', () => {
  const servers = { 'totem-gateway': stdio }
  assert.deepEqual(codexGatewayArgs(servers, ['totem-gateway'], { approve: false, runEnv }), [
    '-c', 'mcp_servers.totem-gateway.startup_timeout_sec=60',
    '-c', 'mcp_servers.totem-gateway.env.MCP_GATEWAY_LIST_MS="50000"',
  ])
  assert.deepEqual(codexGatewayArgs(servers, ['totem-gateway'], { approve: true, runEnv }), [
    '-c', 'mcp_servers.totem-gateway.startup_timeout_sec=60',
    '-c', 'mcp_servers.totem-gateway.env.MCP_GATEWAY_LIST_MS="50000"',
    '-c', 'mcp_servers.totem-gateway.default_tools_approval_mode="approve"',
    '-c', 'mcp_servers.totem-gateway.env_vars=["TOTEM_RUN_TOKEN","TOTEM_RUN_VOICE"]',
  ])
})

test('a gateway the config does not define gets nothing, and a url one no env', () => {
  assert.deepEqual(codexGatewayArgs({ mine: stdio }, ['totem-gateway', 'vesper-gateway'], { approve: true, runEnv }), [])
  assert.deepEqual(codexGatewayArgs({ 'vesper-gateway': { url: 'http://127.0.0.1:1/mcp' } }, ['totem-gateway', 'vesper-gateway'], { approve: true, runEnv }), [
    '-c', 'mcp_servers.vesper-gateway.default_tools_approval_mode="approve"',
  ])
})

test('a run that takes no tools switches the gateway off', () => {
  assert.deepEqual(codexGatewayArgs({ 'totem-gateway': stdio }, ['totem-gateway', 'vesper-gateway'], { approve: false, runEnv, off: true }), [
    '-c', 'mcp_servers.totem-gateway.enabled=false',
  ])
})
