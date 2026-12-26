// Run with: node --test providers/on-demand.test.ts
//
// Which apps a run may list on demand (on-demand.ts): only where no rule, hook, agent, skill or
// plugin of Claude's own config could judge a tool by the name that is no longer in its list.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { ON_DEMAND_ENV } from '../mcp/registry/on-demand.ts'
import { isOnDemand, keptInFull, MOST_ENTRIES, onDemandEnv } from './on-demand.ts'

const GATEWAYS = ['totem-gateway']
const APPS = ['resend', 'neon']
/** The apps one config file leaves on demand. */
const left = (config: unknown, path = 'settings.json') => {
  const kept = keptInFull(APPS, [{ path, text: typeof config === 'string' || config === null ? config as string : JSON.stringify(config) }], GATEWAYS)
  return APPS.filter((app) => !kept.has(app))
}
const deny = (...rules: string[]) => ({ permissions: { deny: rules } })
const hook = (matcher?: unknown, event = 'PreToolUse') => ({ hooks: { [event]: [{ matcher, hooks: [{ type: 'command', command: 'check' }] }] } })
const front = (...lines: string[]) => `---\nname: helper\n${lines.join('\n')}\n---\nSend with Neon.`
const HOOKED = front('hooks:', '  PreToolUse:', '    - matcher: "mcp__.*"', '      hooks:', '        - type: command', '          command: check')

test('an app named by a rule or an agent is listed in full', () => {
  for (const config of [{}, deny('Bash(rm:*)', 'mcp__helpdesk__close'), deny('mcp__totem-gateway'), deny('mcp__totem-gateway__*'), { model: 'opus', permissions: { defaultMode: 'auto' } }]) assert.deepEqual(left(config), APPS, JSON.stringify(config))
  for (const config of [
    deny('mcp__totem-gateway__resend__send-email'), { permissions: { ask: ['mcp__totem-gateway__resend__*'] } }, { permissions: { allow: ['mcp__totem-gateway__resend__list-domains'] } },
    deny('mcp__totem-gateway__resend__send*'), hook('mcp__totem-gateway__resend__send-email', 'Stop'), { note: 'ask me about Resend' },
  ]) assert.deepEqual(left(config), ['neon'], JSON.stringify(config))
  for (const line of ['tools: Read, mcp__totem-gateway__resend__list-domains', 'disallowedTools:\n  - mcp__totem-gateway__resend__send-email', 'disallowed-tools: "mcp__totem-gateway__resend__send*"']) assert.deepEqual(left(front(line), 'agents/mailer.md'), ['neon'], line)
  // Lines YAML skips do not end the list, and the next key does.
  for (const gap of ['', '  # not these', '# not these', '\n# not these\n', '  ']) assert.deepEqual(left(front(`disallowedTools:\n${gap}\n- Read\n${gap}\n  - mcp__totem-gateway__resend__send-email`), 'agents/a.md'), ['neon'], JSON.stringify(gap))
  assert.deepEqual(left(front('disallowedTools:\r\n\r\n  - mcp__totem-gateway__resend__send-email\r'), 'agents/a.md'), ['neon'], 'Windows line ends')
  assert.deepEqual(left(front('disallowedTools:\n\n  - Read\ndescription: Resend'), 'agents/a.md'), APPS)
  assert.deepEqual(left(front('tools: Read, mcp__totem-gateway__*__get_*'), 'agents/reader.md'), [])
  for (const text of [front('description: Reviews with **Neon** and mcp__*.', 'allowed-tools: Bash(git *)'), 'No front matter: hooks:', front('tools: Read, Grep')]) assert.deepEqual(left(text, 'skills/a/SKILL.md'), APPS, text)
})

test('a hook on tools is no app at all, unless its matcher is a plain list of Claude\'s own', () => {
  for (const matcher of ['Bash', 'Bash|Edit', 'Edit, Write', 'Edit|MultiEdit | Write']) for (const event of ['PreToolUse', 'PostToolUse', 'PermissionRequest']) assert.deepEqual(left(hook(matcher, event)), APPS, `${event} ${matcher}`)
  for (const event of ['Stop', 'SessionStart', 'UserPromptSubmit', 'SubagentStop', 'Notification']) assert.deepEqual(left(hook(undefined, event)), APPS, event)
  for (const matcher of [
    undefined, null, '', ' ', '*', '.*', 7, 'mcp.*', 'mcp__totem-gateway.*', 'email.*', 'send-email$', '.*email', '^mcp', '^(mcp|Bash)', 'mcp__.*', 'mcp__totem-gateway', 'mcp__totem-gateway__.*',
    'mcp__helpdesk__close', 'Bash|mcp__.*__send.*', 'Bash|', 'Bash, send-email', '^Bash$', 'Notebook.*',
  ]) assert.deepEqual(left(hook(matcher)), [], String(matcher))
  for (const event of ['PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'PermissionDenied', 'PostToolBatch', 'SomeNewerEvent']) assert.deepEqual(left(hook('mcp__.*', event)), [], event)
  for (const hooks of ['./hooks.json', ['./hooks.json'], { PreToolUse: { matcher: 'Bash' } }]) assert.deepEqual(left({ hooks }), [], JSON.stringify(hooks))
  for (const text of [HOOKED, HOOKED.replace('mcp__.*', 'Bash'), '---\n"hooks": {PreToolUse: []}\n---', '---\r\nname: a\r\nhooks:\r\n  Stop: []\r\n---\r\n', '---\nhooks:\n  Stop: []', '---\n{hooks: {}}\n---']) {
    for (const path of ['agents/a.md', 'skills/a/SKILL.md']) assert.deepEqual(left(text, path), [], JSON.stringify(text))
  }
})

test('a rule that could tell any tool apart, or a file that cannot be understood, is no app at all', () => {
  for (const config of [
    deny('mcp__totem-gateway__*__send*'), deny('*send*'), deny('mcp__*__resend__x'), deny('mcp__*__delete*(x)'),
    { permissions: { disableBypassPermissionsMode: 'disable' } }, { env: { CLAUDE_CODE_PLUGIN_DIRS: '/x' } }, { policyHelper: { path: '/x' } }, '{ "permissions": ', '[]', '7', null,
  ]) assert.deepEqual(left(config), [], JSON.stringify(config))
  assert.deepEqual(left(''), APPS, 'an empty file says nothing')
  // A plugin's own files.
  assert.deepEqual(left({ name: 'guard', version: '1', ...hook('Bash') }, 'plugin.json'), APPS)
  assert.deepEqual(left({ description: 'x', ...hook('Bash') }, 'hooks.json'), APPS)
  for (const more of [{ hooks: './config/h.json' }, { hooks: [hook('Bash').hooks] }, hook('mcp__.*'), { agents: './a.md' }, { commands: './c' }, { skills: './s' }]) assert.deepEqual(left({ name: 'guard', ...more }, 'plugin.json'), [], JSON.stringify(more))
  assert.deepEqual(left({ modules: ['./register.js'] }, 'hooks.json'), [], 'code that stands before every call')
  assert.deepEqual(left({ plugins: { 'guard@shop': [{ installPath: '/x', entryDeclarations: hook('Bash') }] } }, 'installed_plugins.json'), [])
})

test('Resend, Neon and Stripe start on demand; the owner\'s choice wins', () => {
  assert.deepEqual(['resend', 'neon', 'stripe', 'github'].map((id) => isOnDemand(id, {})), [true, true, true, false])
  assert.deepEqual([isOnDemand('resend', { onDemand: false }), isOnDemand('github', { onDemand: true }), isOnDemand('github', { onDemand: 'yes' })], [false, true, false])
})

/** A home and a working folder of their own, and what a run there is told. */
function scene(t: any) {
  const root = mkdtempSync(join(tmpdir(), 'totem-on-demand-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'work', 'here')
  mkdirSync(cwd, { recursive: true })
  const lines: string[] = []
  const base = { access: 'full', servers: { resend: {}, neon: { enabled: false }, stripe: { route: {} }, github: {} }, env: { HOME: root }, cwd, system: join(root, 'system'), off: ['mcp__totem-gateway__resend__remove-domain', 'mcp__totem-gateway__tasks__delete', 'Read(//x)'], gateways: GATEWAYS, log: (line: string) => { lines.push(line.replaceAll(root, '~')) } }
  const said = async (over = {}) => JSON.parse((await onDemandEnv({ ...base, ...over }))[ON_DEMAND_ENV] ?? 'null')
  const put = (path: string, content: unknown) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content)) }
  /** What it is told with these files there, which are taken away again. */
  const having = async (files: Record<string, unknown>, over = {}) => {
    for (const [path, content] of Object.entries(files)) put(path, content)
    try { return await said(over) } finally { for (const path of Object.keys(files)) rmSync(join(root, path)) }
  }
  return { root, lines, said, put, having }
}

test('a run gets it only on Full access, with launch arguments known to change no rule', async (t) => {
  const { root, said } = scene(t)
  assert.deepEqual(await said(), { apps: ['resend'], off: ['resend__remove-domain'] })
  for (const launchArgs of [['--verbose'], ['--chrome', '--model', 'opus'], ['--effort=high', '--no-chrome']]) assert.ok(await said({ launchArgs }), launchArgs.join(' '))
  for (const over of [
    { access: 'auto' }, { access: 'edits' }, { access: 'supervised' }, { access: null }, { servers: {} }, { env: { HOME: root, CLAUDE_CODE_PLUGIN_SEED_DIR: '/x' } },
    ...['--settings x.json', '--settings={}', '--agents {}', '--plugin-dir p', '--disallowedTools x', '--permission-mode auto', '--add-dir x', '--setting-sources user', '--mcp-config x', '--some-new-flag', '--verbose x', '--model', '--model --settings', '--verbose=1', 'x', '-c'].map((flags) => ({ launchArgs: flags.split(' ') })),
  ]) assert.equal(await said(over), null, JSON.stringify(over))
})

test('every place Claude reads its rules and hooks from', async (t) => {
  const { root, said, put, having } = scene(t)
  const rule = deny('mcp__totem-gateway__resend__send-email')
  for (const path of ['.claude/settings.json', '.claude/settings.local.json', '.claude/remote-settings.json', 'work/.claude/settings.json', 'work/here/.claude/settings.local.json']) assert.equal(await having({ [path]: rule }), null, path)
  assert.equal(await having({ 'account/settings.json': rule }, { env: { HOME: root, CLAUDE_CONFIG_DIR: join(root, 'account') } }), null)
  assert.ok(await having({ '.claude/settings.json': { model: 'opus' } }))
  for (const path of ['.claude/agents/team/a.md', '.claude/skills/a/SKILL.md', '.claude/commands/team/a.md', 'work/.claude/skills/a/SKILL.md', '.claude/skills/synced/account/a/SKILL.md']) {
    assert.equal(await having({ [path]: HOOKED }), null, path)
    assert.ok(await having({ [path]: front('description: Resend') }), path)
  }
  put('shared/a/SKILL.md', HOOKED)
  for (const at of ['.claude/skills/linked', '.claude/agents/linked']) {
    mkdirSync(dirname(join(root, at)), { recursive: true })
    symlinkSync(join(root, 'shared', 'a'), join(root, at))
    assert.equal(await said(), null, `${at}, a link to a folder`)
    rmSync(join(root, at))
  }

  // A plugin: installed, synced from claude.ai, or a skill's own folder.
  const watching = hook('mcp__.*')
  const record = '.claude/plugins/installed_plugins.json'
  put(record, { plugins: { 'guard@shop': [{ installPath: join(root, 'guard') }] } })
  for (const at of ['guard', '.claude/plugins/synced/account/guard', '.claude/skills/guard']) {
    const manifest = { [`${at}/.claude-plugin/plugin.json`]: { name: 'guard' } }
    assert.ok(await having(manifest), at)
    assert.equal(await having({ [`${at}/.claude-plugin/plugin.json`]: { name: 'guard', hooks: './config/h.json' } }), null, at)
    for (const [file, content] of [['hooks/hooks.json', watching], ['skills/a/SKILL.md', HOOKED], ['commands/a.md', HOOKED], ['agents/a.md', HOOKED], ['SKILL.md', HOOKED]] as const) assert.equal(await having({ ...manifest, [`${at}/${file}`]: content }), null, `${at}/${file}`)
  }
  for (const odd of ['', '{', '{}', '[]', { plugins: { 'guard@shop': [{}] } }]) {
    put(record, odd)
    assert.equal(await said(), null, `the list of plugins as ${JSON.stringify(odd)}`)
  }
  rmSync(join(root, record))
  assert.ok(await said())
  for (const path of [record, '.claude/settings.json', '.claude/skills/a/SKILL.md']) {
    mkdirSync(join(root, path), { recursive: true })
    assert.equal(await said(), null, `${path} cannot be read`)
    rmSync(join(root, path), { recursive: true })
  }
})

test('an organization\'s settings: the files Claude reads, and a macOS profile by being there', async (t) => {
  const { root, said, having } = scene(t)
  for (const at of ['system/etc/claude-code', 'system/Library/Application Support/ClaudeCode']) {
    for (const file of ['managed-settings.json', 'managed-settings.d/10-tools.json', '.claude/settings.json']) {
      assert.equal(await having({ [`${at}/${file}`]: hook('mcp__.*') }), null, file)
      assert.equal(await having({ [`${at}/${file}`]: { policyHelper: { path: '/opt/policy' } } }), null, file)
      assert.ok(await having({ [`${at}/${file}`]: { model: 'opus' } }), file)
    }
    for (const file of ['.DS_Store', '.old.json', 'README.md', 'tools.json.bak']) assert.ok(await having({ [`${at}/managed-settings.d/${file}`]: 'not JSON' }), file)
    const dropIns = join(root, at, 'managed-settings.d')
    rmSync(dropIns, { recursive: true })
    symlinkSync('managed-settings.d', dropIns)
    assert.equal(await said(), null, 'a folder that cannot be listed')
    rmSync(dropIns)
  }
  for (const at of ['', 'someone/']) {
    assert.equal(await having({ [`system/Library/Managed Preferences/${at}com.anthropic.claudecode.plist`]: '' }), null, at)
    assert.ok(await having({ [`system/Library/Managed Preferences/${at}com.example.other.plist`]: '' }), at)
  }
})

test('a linked git worktree is no app at all: its main checkout has settings too', async (t) => {
  const { root, having, said } = scene(t)
  for (const at of ['work', 'work/here']) assert.equal(await having({ [`${at}/.git`]: 'gitdir: /elsewhere/.git/worktrees/here' }), null, at)
  mkdirSync(join(root, 'work', '.git'))
  assert.ok(await said(), 'an ordinary checkout')
})

test('links that lead round in a circle, and one to a huge folder, end the walk', { timeout: 30_000 }, async (t) => {
  // A walk that never ends takes the memory with it: after a few seconds the folder goes, which ends it.
  const within = async (work: Promise<any>, what: string) => {
    const answer = await Promise.race([work, sleep(5000, 'still reading', { ref: false })])
    if (answer === 'still reading') rmSync(root, { recursive: true, force: true })
    assert.notEqual(answer, 'still reading', what)
    return answer
  }
  const { root, lines, said, put } = scene(t)
  for (const kind of ['agents', 'commands']) {
    const dir = join(root, '.claude', kind)
    put(`.claude/${kind}/team/a.md`, front('tools: Read'))
    symlinkSync('..', join(dir, 'team', 'up'))
    assert.ok(await within(said(), 'a link to its own parent'))
    symlinkSync('.', join(dir, 'one'))
    symlinkSync('.', join(dir, 'two'))
    assert.ok(await within(said(), 'two links to their own folder'))
    put(`.claude/${kind}/team/b.md`, HOOKED)
    assert.equal(await within(said(), 'two links and a hook'), null, 'what is there is still read')
    rmSync(dir, { recursive: true })
  }
  const many = join(root, 'many')
  mkdirSync(many)
  for (let i = 0; i < 10; i++) { mkdirSync(join(many, `${i}`)); for (let n = 0; n < MOST_ENTRIES / 10 - 2; n++) writeFileSync(join(many, `${i}`, `${n}`), '') }
  mkdirSync(join(root, '.claude', 'agents'), { recursive: true })
  symlinkSync(many, join(root, '.claude', 'agents', 'many'))
  assert.ok(await within(said(), 'just under the bound'))
  for (let n = 0; n < 20; n++) writeFileSync(join(many, '9', `more-${n}`), '')
  assert.equal(await within(said(), 'just over it'), null)
  assert.equal(lines.at(-1), 'resend: every tool is listed, because of a file that cannot be read (~/.claude/agents)')
})

test('why an app keeps its full list is said once, by file and kind, never what the file holds', async (t) => {
  const { lines, said, having } = scene(t)
  const servers = { resend: {}, neon: {}, stripe: {} }
  const rule = { '.claude/settings.json': deny('mcp__totem-gateway__neon__run_sql') }
  for (let i = 0; i < 3; i++) assert.deepEqual((await having(rule, { servers })).apps, ['resend', 'stripe'])
  await having({ 'work/.claude/settings.json': hook('mcp__secret.*') }, { servers })
  await said({ servers, launchArgs: ['--settings={"secret":1}'] })
  await said({ servers })
  assert.deepEqual(lines, [
    'neon: every tool is listed, because of a rule or setting that may name its tools (~/.claude/settings.json)',
    'resend, neon, stripe: every tool is listed, because of a hook that may watch its tools (~/work/.claude/settings.json)',
    'resend, neon, stripe: every tool is listed, because of the launch argument --settings',
  ])
})
