import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { NativeResources } from '../src/host/native-resources.ts'
import { getRoots } from '../src/host/roots.ts'
import { jsonDocument } from '../src/host/config-files.ts'
import type { NativeQuery } from '../src/shared/contracts.ts'

async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'market-native-')))
  t.after(() => rm(home, { recursive: true, force: true }))
  const roots = getRoots({ CLAUDE_CONFIG_DIR: join(home, 'custom-claude') }, home)
  const project = join(home, 'repo')
  await mkdir(project)
  const services: Record<string, unknown> = {}
  const api = new NativeResources({ get: (name: string) => services[name] } as Context, roots)
  const user = (agent: NativeQuery['agent'], kind: NativeQuery['kind']): NativeQuery => ({ agent, kind, scope: 'user', project: null })
  const local = (agent: NativeQuery['agent'], kind: NativeQuery['kind']): NativeQuery => ({ agent, kind, scope: 'project', project })
  const seed = async (path: string, body: string) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  return { api, roots, project, home, seed, user, local, services }
}

test('Claude commands and invocable skills stay separate and only the command file can be edited', async t => {
  const { api, user, local, roots, seed } = await fixture(t)
  const query = user('claude', 'commands')
  const target = { ...query, file: 'commands/team/review.md' }
  await api.write({ ...target, revision: null, body: '---\ndescription: Review changes\n---\nInspect' })
  await seed(join(roots.claude, 'skills/check/SKILL.md'), '---\nname: verify\n---\nCheck')
  await seed(join(roots.claude, 'skills/internal/SKILL.md'), '---\nuser-invocable: false\n---\nPrivate')
  const { entries } = await api.list(query)
  assert.deepEqual(entries.map(row => [row.name, row.file]), [['/review', target.file], ['/verify', undefined]])
  assert.equal((await api.list(local('claude', 'commands'))).entries.length, 0)
  const { revision } = await api.read(target)
  await assert.rejects(api.write({ ...target, revision: null, body: 'duplicate' }), /changed/)
  await api.write({ ...target, revision, body: 'changed' })
  await assert.rejects(api.write({ ...target, revision, body: null }), /changed/)
  await api.write({ ...target, revision: (await api.read(target)).revision, body: null })
  assert.equal((await api.read(target)).revision, null)
})

test('project hooks only expose and replace the hooks section, retaining siblings and local settings', async t => {
  const { api, local, project, seed } = await fixture(t)
  const target = { ...local('claude', 'hooks'), file: 'settings.json' }
  const path = join(project, '.claude/settings.json')
  const marker = join(project, 'ran')
  const config = '{\n  // keep this\n  "env":{"PRIVATE":"hidden"}\n}\n'
  await seed(path, config)
  await seed(join(project, '.claude/settings.local.json'), '{"hooks":{"SessionStart":[]}}')
  const hooks = { PreToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'touch ' + marker }] }] }
  const body = JSON.stringify(hooks)
  const { revision, body: original } = await api.read(target)
  assert.equal(original, '{}')
  await assert.rejects(api.write({ ...target, revision, body: '{"Stop":[{}]}' }), /hook group/)
  await api.write({ ...target, revision, body })
  const current = await readFile(path, 'utf8')
  assert.match(current, /keep this/)
  assert.deepEqual(jsonDocument(current), { env: { PRIVATE: 'hidden' }, hooks })
  const list = await api.list(target)
  assert.deepEqual(list.entries.map(item => item.detail), ['PreToolUse', 'SessionStart'])
  assert.doesNotMatch(JSON.stringify(list), /hidden|touch/)
  const edit = await api.read(target)
  assert.deepEqual(JSON.parse(edit.body), hooks)
  await seed(path, current + '\n')
  await assert.rejects(api.write({ ...target, revision: edit.revision, body: null }), /changed/)
  await api.write({ ...target, revision: (await api.read(target)).revision, body: null })
  assert.deepEqual(jsonDocument(await readFile(path, 'utf8')), { env: { PRIVATE: 'hidden' } })
  await assert.rejects(access(marker))
})

test('Codex user prompts, standalone TOML agents and JSON hooks are distinct from config.toml references', async t => {
  const { api, user, local, project, seed } = await fixture(t)
  await api.write({ ...user('codex', 'commands'), file: 'prompts/check.md', revision: null, body: 'Check' })
  assert.equal((await api.list(user('codex', 'commands'))).entries[0]?.name, '/prompts:check')
  assert.equal((await api.list(local('codex', 'commands'))).folder, undefined)
  await seed(join(project, '.codex/config.toml'), '[agents.legacy]\nconfig_file="legacy.toml"\n[[hooks.Stop]]\nhooks=[]\n[hooks.state]\n')
  const agent = { ...local('codex', 'agents'), file: 'agents/helper.toml', revision: null }
  const body = 'name="helper"\ndescription="review"\n'
  await assert.rejects(api.write({ ...agent, body }), /developer_instructions/)
  await api.write({ ...agent, body: body + 'developer_instructions="Review"' })
  assert.deepEqual((await api.list(agent)).entries.map(row => [row.name, row.file]), [['helper', agent.file], ['legacy', undefined]])
  const hooks = local('codex', 'hooks')
  await api.write({ ...hooks, file: 'hooks.json', body: '{"PreToolUse":[]}', revision: null })
  assert.deepEqual((await api.list(hooks)).entries.map(row => row.name), ['hooks.json', 'Stop'])
})

test('OpenCode native namespaces, inline references and plugin candidates never import code', async t => {
  const { api, project, local, seed } = await fixture(t)
  await seed(join(project, 'opencode.jsonc'), '{"command":{"review":{"template":"hidden"}}, "plugin":["plugin-a"]}')
  await seed(join(project, '.opencode/opencode.json'), '{"agents":{"demo":{"description":"Demo"}}}')
  await seed(join(project, '.opencode/plugins/review.ts'), 'throw new Error("not imported"); export const hooks = { "tool.execute.before": true }')
  const commands = local('opencode', 'commands')
  await api.write({ ...commands, file: 'commands/team/check.md', body: 'Check', revision: null })
  const { entries } = await api.list(commands)
  assert.deepEqual(entries.map(row => [row.name, row.file]), [['/team/check', 'commands/team/check.md'], ['/review', undefined]])
  assert.doesNotMatch(JSON.stringify(entries), /hidden/)
  assert.equal((await api.list(local('opencode', 'agents'))).entries[0]?.name, 'demo')
  const hooks = await api.list(local('opencode', 'hooks'))
  assert.deepEqual(hooks.hookFiles, [])
  assert.equal(hooks.entries.find(row => row.format === 'extension')?.detail, 'tool.execute.before')
})

test('Pi prompt files are editable but registrations and extension agent conventions are only discovered', async t => {
  const { api, project, local, seed } = await fixture(t)
  const marker = join(project, 'invoked')
  await seed(join(project, '.pi/extensions/demo/index.js'), 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "ran"); pi.on("turn_start", fn); pi.registerCommand("run", {})')
  await seed(join(project, '.pi/agents/check.md'), '---\nname: helper\n---\nCheck')
  const query = local('pi', 'commands')
  await api.write({ ...query, file: 'prompts/review.md', body: 'Review', revision: null })
  assert.deepEqual((await api.list(query)).entries.map(row => [row.name, row.file]), [['/review', 'prompts/review.md'], ['/run', undefined]])
  assert.equal((await api.list(local('pi', 'hooks'))).entries[0]?.name, 'turn_start')
  assert.equal((await api.list(local('pi', 'agents'))).entries[0]?.file, undefined)
  await assert.rejects(access(marker))
})

test('DSH observes live commands for this project only and lists shared services without creating agents', async t => {
  const { api, services, local, project, home } = await fixture(t)
  services.agents = { list: () => [project, project, home].map(cwd => ({ session: { header: { cwd } } })) }
  services.commands = { list: (agent: { session: { header: { cwd: string } } }) => [{ name: agent.session.header.cwd === home ? 'other' : 'here', description: 'command' }] }
  services.agentPresets = { list: async () => [{ id: 'helper' }] }
  services.configEditor = { entries: () => [{ options: { name: '@deepseek-ai/dsh-hooks-codex', config: { configPath: 'hooks.json' } } }] }
  assert.deepEqual((await api.list(local('dsh', 'commands'))).entries.map(row => row.name), ['/here'])
  services.workingDirectory = { get: () => project, host: () => ({ id: 'remote', cwd: project }) }
  assert.deepEqual((await api.list(local('dsh', 'commands'))).entries, [])
  assert.equal((await api.list(local('dsh', 'agents'))).entries[0]?.format, 'preset')
  assert.equal((await api.list(local('dsh', 'hooks'))).entries[0]?.source, 'hooks.json')
})

test('host blocks forged native edits, links and illegal scope combinations', async t => {
  const { api, local, user, project, home } = await fixture(t)
  for (const file of ['commands/../x.md', 'commands/x\\y.md', 'commands//evil.md', 'commands/CON.md', 'commands/x:alt.md', 'agents/x.md', '/commands/x.md']) {
    await assert.rejects(api.read({ ...local('claude', 'commands'), file }), /editable/)
  }
  for (const target of [
    { ...local('pi', 'agents'), file: 'agents/x.md' }, { ...local('codex', 'commands'), file: 'prompts/x.md' },
    { ...user('dsh', 'hooks'), file: 'hooks.json' }, { ...user('opencode', 'hooks'), file: 'opencode.json' },
  ]) await assert.rejects(api.write({ ...target, revision: null, body: 'bad' }), /editable/)
  await assert.rejects(api.list({ ...user('claude', 'agents'), project }), /scope/)
  await symlink(home, join(project, '.claude'), 'junction')
  await assert.rejects(api.write({ ...local('claude', 'agents'), file: 'agents/a.md', revision: null, body: 'bad' }), /Linked/)
  assert.ok((await api.list(local('claude', 'agents'))).errors.length > 0)
})
