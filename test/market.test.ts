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
