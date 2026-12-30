import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Asset } from '../src/shared/contracts.ts'
import { Changes, applyPrompt } from '../src/host/changes.ts'
import { jsonDocument, jsonEdit, tomlDocument, tomlEntry } from '../src/host/config-files.ts'
import type { ProjectMcp } from '../src/host/dsh.ts'
import { atomicText, directory, hash, verifyWritePath } from '../src/host/files.ts'
import { Inventory } from '../src/host/inventory.ts'
import { importMcpText, nativeValue, readMcpDocument, renderMcp, validProjectDsh } from '../src/host/mcp.ts'
import { dshProjectFile, getRoots } from '../src/host/roots.ts'
import { digestBundle, placeBundle, saveBundle } from '../src/host/skills.ts'
import { memoryStore } from './support.ts'

const confirm = { get: () => undefined } as unknown as Context
const scoped = { refreshAll: async () => [] } as unknown as ProjectMcp

test('JSONC and TOML edits retain unrelated configuration and comments', () => {
  const json = '{\n  // keep\n  "model": "other",\n  "mcp": { "servers": { "docs": { "url": "https://old.example" } } },\n}\n'
  const modified = jsonEdit(json, ['mcp', 'servers', 'docs'], { url: 'https://example.net/mcp' })
  assert.match(modified, /\/\/ keep/)
  assert.equal(jsonDocument(modified).model, 'other')
  const toml = 'model = "example"\r\n\r\n# same note\r\n[mcp_servers.docs]\r\ncommand = "old"\r\n[mcp_servers.docs.env]\r\nTOKEN = "hidden"\r\n\r\n[features]\r\nignored_feature = true\r\n'
  const edited = tomlEntry(toml, 'mcp_servers', 'docs', { url: 'https://example.net/mcp', enabled: false })
  assert.match(edited, /# same note/)
  assert.match(edited, /\[features\]\r\nignored_feature = true/)
  assert.deepEqual(tomlDocument(edited).mcp_servers, { docs: { url: 'https://example.net/mcp', enabled: false } })
  assert.deepEqual(tomlDocument(tomlEntry(edited, 'mcp_servers', 'docs', undefined)).mcp_servers, undefined)
  assert.deepEqual(tomlDocument(tomlEntry('mcp_servers.one.command = "hello"\n[extra]\nz = 1\n', 'mcp_servers', 'one', { command: 'new' })).mcp_servers, { one: { command: 'new' } })
})

test('MCP adapters retain native transport and credential syntax and redact previews', () => {
  const env = '$' + '{TOKEN}'
  const http = { transport: 'http', url: 'https://example.net/mcp', headers: { 'X-Test': env } } as const
  assert.deepEqual(nativeValue({ agent: 'opencode', scope: 'project', version: 2 }, http, false, {}), {
    type: 'remote', url: 'https://example.net/mcp', headers: { 'X-Test': '{env:TOKEN}' }, disabled: true,
  })
  assert.deepEqual(nativeValue({ agent: 'codex', scope: 'project', version: 1 }, http, true, {}), {
    url: 'https://example.net/mcp', env_http_headers: { 'X-Test': 'TOKEN' },
  })
  const sample = [{ name: 'docs', spec: { transport: 'stdio', command: 'node' } }]
  assert.equal(importMcpText('[mcp_servers.docs]\ncommand = "node"\n')[0]?.name, sample[0]?.name)
  assert.doesNotMatch(renderMcp({ url: 'https://name:secret@example.net/api?q=secret', headers: { Authorization: 'secret' }, args: ['--token', 'secret'] }), /secret/)
  assert.throws(() => validProjectDsh({ ...http, headers: { Authorization: 'literal' } }), /references/)
})

test('A/B project publication reaches the five native files and detects a stale preview', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-发布 ')); t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const project = join(root, '项目 A')
  const neighbor = join(root, '项目 B')
  await Promise.all([mkdir(project), mkdir(neighbor)])
  const roots = getRoots({}, root)
  const inventory = new Inventory(confirm, roots)
  const store = memoryStore()
  const item: Asset = { kind: 'mcp', id: 'id', name: 'docs', spec: { transport: 'http', url: 'https://example.net/mcp' } }
  await store.table('assets').put('id', item)
  const changes = new Changes(confirm, inventory, store, root, scoped)
  const input = { project, scope: 'project', kind: 'mcp', action: 'publish', name: 'docs', assetId: 'id',
    agents: ['dsh', 'claude', 'codex', 'opencode', 'pi'] } as const
  const shown = await changes.preview({ ...input, agents: [...input.agents] }, 2)
  assert.equal(shown.changes.length, 5)
  for (const row of shown.changes) assert.equal(row.error, undefined)
  const results = await changes.apply(shown.id)
  assert.deepEqual(results.map(row => row.status), Array(5).fill('updated'))
  for (const agent of input.agents) {
    const sideA = await readMcpDocument(roots, agent, project, 2)
    const sideB = await readMcpDocument(roots, agent, neighbor, 2)
    assert.ok(sideA.entries.docs)
    assert.equal(sideB.entries.docs, undefined)
  }
  const removed = await changes.preview({ ...input, action: 'remove', agents: ['codex'] }, 2)
  const file = removed.changes[0]!.path
  await writeFile(file, '# Another editor wrote after preview\n' + await readFile(file, 'utf8'))
  const stale = await changes.apply(removed.id)
  assert.equal(stale[0]?.status, 'failed')
  assert.match(await readFile(file, 'utf8'), /Another editor/)
})

test('effective MCP sources follow the precedence of each Agent', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-precedence-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const project = join(root, 'project')
  const roots = getRoots({}, root)
  const dshFile = dshProjectFile(project)
  const server = (scope: string) => ({ url: 'https://' + scope + '.example.net/mcp' })
  await mkdir(dirname(dshFile), { recursive: true })
  await Promise.all([
    writeFile(roots.claudeJson, JSON.stringify({ mcpServers: { docs: server('user') } })),
    writeFile(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { docs: server('project') } })),
    writeFile(dshFile, JSON.stringify({ mcpServers: { docs: server('project') } })),
  ])
  const ctx = { get: (service: string) => service === 'mcpManager' ? {
    list: () => [{ name: 'docs', status: { state: 'ready' } }],
  } : undefined } as unknown as Context
  const inventory = new Inventory(ctx, roots)
  const { values, errors } = await inventory.collect({ project, scope: 'effective' }, 2)
  assert.deepEqual(errors, [])
  const status = (agent: 'dsh' | 'claude', scope: 'user' | 'project') =>
    values.find(({ view }) => view.agent === agent && view.name === 'docs' && view.scope === scope)?.view.status
  assert.equal(status('claude', 'user'), 'overridden')
  assert.equal(status('claude', 'project'), 'configured')
  assert.equal(status('dsh', 'user'), 'inherited')
  assert.equal(status('dsh', 'project'), 'overridden')
})

test('MCP switches preview the native flag and do not rewrite the server definition', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-switch-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const project = await directory(tmp)
  const roots = getRoots({}, project)
  const config = join(project, 'opencode.jsonc')
  const original = { type: 'remote', url: 'https://example.net/mcp', extra: { ownedByAgent: true } }
  await writeFile(config, JSON.stringify({ mcp: { servers: { docs: original } } }))
  const inventory = new Inventory(confirm, roots)
  const changes = new Changes(confirm, inventory, memoryStore(), project, scoped)
  const request = { project, kind: 'mcp', scope: 'project', name: 'docs', agents: ['opencode'] } as const
  for (const action of ['disable', 'enable'] as const) {
    const { values } = await inventory.collect({ project, scope: 'effective' }, 2)
    const selected = values.find(({ view }) => view.agent === 'opencode' && view.name === 'docs')!.view
    const disabled = action === 'disable'
    const plan = await changes.preview({ ...request, agents: [...request.agents], action, locationId: selected.id }, 2)
    assert.deepEqual(JSON.parse(plan.changes[0]!.after), { ...original, disabled })
    assert.equal((await changes.apply(plan.id))[0]?.status, 'updated')
    assert.deepEqual((await readMcpDocument(roots, 'opencode', project, 2)).entries.docs, { ...original, disabled })
  }
})

test('prompt applies once and retains existing content', () => {
  const input = { id: 'example', body: 'Use the checks.' }
  const before = '# Project\r\nExample\r\n'
  const once = applyPrompt(before, input)
  assert.equal(once, applyPrompt(once, input))
  assert.match(once, /^# Project\r\nExample\r\n/)
  assert.match(applyPrompt(once, { ...input, body: 'Updated' }), /\r\nUpdated\r\n/)
})

test('skill copies preserve attachments and refuse local edits', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-skill '))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const source = join(root, 'source')
  const target = join(root, 'target')
  await mkdir(join(source, 'notes'), { recursive: true })
  await writeFile(join(source, 'SKILL.md'), '---\nname: checks\ndescription: A sample skill\n---\n# Check\n')
  await writeFile(join(source, 'notes', 'steps.md'), 'Check')
  const asset = await saveBundle(source, target)
  assert.equal(await readFile(join(target, 'notes', 'steps.md'), 'utf8'), 'Check')
  assert.equal(await digestBundle(target), asset.digest)
  await writeFile(join(target, 'notes', 'steps.md'), 'Local edit')
  await assert.rejects(placeBundle(null, target, root, asset.digest, null), /changed/)
  assert.equal(await readFile(join(target, 'notes', 'steps.md'), 'utf8'), 'Local edit')
})

test('direct writes refuse symlink or junction to another project', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-links-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const project = join(root, 'first')
  const target = join(root, 'second')
  await Promise.all([mkdir(project), mkdir(target)])
  const mount = join(project, '.codex')
  await symlink(target, mount, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(verifyWritePath(project, join(mount, 'config.toml')), /Linked path/)
  assert.ok((await readlink(mount)).endsWith('second'))
})

test('unchecking the last prompt restores the original file exactly without discarding later edits', async t => {
  const project = await directory(await mkdtemp(join(tmpdir(), 'market-prompt-roundtrip-')))
  t.after(() => rm(project, { force: true, recursive: true }))
  const store = memoryStore()
  const changes = new Changes(confirm, new Inventory(confirm, getRoots({}, project)), store, project, scoped)
  const path = join(project, 'CLAUDE.md')
  const item = { kind: 'prompt', id: 'notes', name: 'Notes', body: 'Review notes' } as const
  await store.table('assets').put(item.id, item)
  const toggle = async (action: 'apply' | 'remove') => {
    const plan = await changes.preview({ kind: 'prompt', project, scope: 'project', agents: ['claude'], assetId: item.id, action }, 2)
    assert.equal((await changes.apply(plan.id))[0]?.status, 'updated')
  }
  for (const original of ['', 'Notes', 'Notes\r\n', 'Notes\n\n\n']) {
    await writeFile(path, original)
    await toggle('apply')
    await toggle('remove')
    assert.equal(await readFile(path, 'utf8'), original)
  }
  await toggle('apply')
  await writeFile(path, (await readFile(path, 'utf8')) + 'Later edit')
  await toggle('remove')
  assert.equal(await readFile(path, 'utf8'), 'Notes\n\n\nLater edit')
})

test('unchecking a shared prompt preserves native instructions and other managed prompts', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-prompt-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const project = await directory(tmp)
  const roots = getRoots({}, project)
  const store = memoryStore()
  const path = join(project, 'AGENTS.md')
  const unrelated = 'Existing rules\r\n\r\n'
  await writeFile(path, unrelated)
  const changes = new Changes(confirm, new Inventory(confirm, roots), store, project, scoped)
  const first = { kind: 'prompt', id: 'first', name: 'First', body: 'first body' } as const
  const second = { kind: 'prompt', id: 'second', name: 'Second', body: 'second body' } as const
  const target = { project, scope: 'project', agents: ['codex'], kind: 'prompt' } as const
  for (const item of [first, second]) {
    await store.table('assets').put(item.id, item)
    const preview = await changes.preview({ ...target, agents: [...target.agents], assetId: item.id, action: 'apply' }, 2)
    assert.equal(preview.changes.length, 1)
    assert.deepEqual(new Set(preview.changes[0]?.agents), new Set(['codex', 'dsh', 'opencode', 'pi']))
    assert.equal((await changes.apply(preview.id))[0]?.status, 'updated')
  }
  const preview = await changes.preview({ ...target, agents: [...target.agents], assetId: first.id, action: 'remove' }, 2)
  assert.equal((await changes.apply(preview.id))[0]?.status, 'updated')
  const after = await readFile(path, 'utf8')
  assert.ok(after.startsWith(unrelated))
  assert.match(after, /<!-- agent-market:second -->\r\nsecond body\r\n<!-- \/agent-market:second -->/)
  assert.doesNotMatch(after, /first body|agent-market:first/)
})

test('removing a linked skill leaves the original folder and its files intact', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-link-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const root = await directory(tmp)
  const roots = getRoots({}, root)
  const target = join(root, 'original')
  const path = join(roots.claude, 'skills', 'fixture')
  const source = join(target, 'SKILL.md')
  await mkdir(target)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(source, '---\nname: fixture\ndescription: Fixture skill\n---\n# Fixture\n')
  await symlink(target, path, process.platform === 'win32' ? 'junction' : 'dir')
  const inventory = new Inventory(confirm, roots)
  const store = memoryStore()
  await store.table('assets').put('skill-record', { id: 'skill-record', kind: 'skill', name: 'fixture',
    source: target, digest: (await digestBundle(target))!, description: 'Fixture skill' })
  const { values } = await inventory.collect({ project: null, scope: 'user' }, 2)
  const location = values.find(({ view }) => view.kind === 'skill' && view.agent === 'claude')?.view
  assert.ok(location?.writable)
  const changes = new Changes(confirm, inventory, store, root, scoped)
  const preview = await changes.preview({ project: null, scope: 'user', agents: ['claude'], kind: 'skill', assetId: 'skill-record',
    action: 'remove', locationIds: [location.id] }, 2)
  assert.equal(preview.changes[0]?.error, undefined)
  assert.equal((await changes.apply(preview.id))[0]?.status, 'updated')
  await assert.rejects(readlink(path), { code: 'ENOENT' })
  assert.match(await readFile(source, 'utf8'), /Fixture skill/)
})

test('unapplying and reapplying a native MCP retains Agent-specific fields', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'agent-market-mcp-restore-'))
  t.after(() => rm(tmp, { force: true, recursive: true }))
  const project = await directory(tmp)
  const roots = getRoots({}, project)
  const store = memoryStore()
  const path = join(project, '.codex', 'config.toml')
  await mkdir(dirname(path))
  await writeFile(path, '[mcp_servers.docs]\ncommand = "node"\nenabled_tools = ["find"]\n')
  await store.table('assets').put('mcp-record', { kind: 'mcp', id: 'mcp-record', name: 'docs', spec: { transport: 'stdio', command: 'node' } })
  const changes = new Changes(confirm, new Inventory(confirm, roots), store, project, scoped)
  const input = { project, scope: 'project', kind: 'mcp', name: 'docs', assetId: 'mcp-record' } as const
  for (const action of ['remove', 'publish'] as const) {
    const preview = await changes.preview({ ...input, agents: ['codex'], action }, 2)
    assert.equal((await changes.apply(preview.id))[0]?.status, 'updated')
  }
  assert.deepEqual((await readMcpDocument(roots, 'codex', project, 2)).entries.docs, { command: 'node', enabled_tools: ['find'] })
})
