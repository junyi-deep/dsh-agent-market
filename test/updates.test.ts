import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { GitSkillUpdates } from '../src/host/skill-updates.ts'
import { digestBundle, saveBundle } from '../src/host/skills.ts'
import { checkPluginUpdates } from '../src/host/plugin-updates.ts'
import type { PluginList, PluginRequest } from '../src/shared/contracts.ts'
import { getRoots } from '../src/host/roots.ts'
import { memoryStore } from './support.ts'

async function sandbox(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'market-update-')))
  t.after(() => rm(dir, { force: true, recursive: true }))
  return dir
}

const body = (desc: string) => '---\nname: example\ndescription: ' + desc + '\n---\nHello'
async function skill(t: TestContext) {
  const root = await sandbox(t)
  const repo = join(root, 'checkout')
  const folder = join(repo, 'examples/one')
  await mkdir(folder, { recursive: true })
  const file = join(folder, 'SKILL.md')
  await writeFile(file, body('original'))
  const digest = (await digestBundle(folder))!
  const store = memoryStore()
  await saveBundle(folder, join(root, 'skills/id', digest))
  await store.table('assets').put('id', { kind: 'skill', id: 'id', name: 'example', description: 'original',
    source: 'https://github.com/example/example', digest, gitRef: 'main', gitDirectory: 'examples/one', gitRevision: 'a'.repeat(40) })
  const paths = [join(root, 'project/.claude/skills/example'), join(root, 'project/.pi/skills/example')]
  for (const path of paths) {
    await cp(folder, path, { recursive: true })
    await store.table('skills').put(path, { digest, assetId: 'id' })
  }
  const api = new GitSkillUpdates(store, root, async (url, ref, dir, accept) => {
    assert.equal(url, 'https://github.com/example/example')
    assert.equal(ref, 'main')
    assert.equal(dir, '')
    return accept(repo, 'b'.repeat(40))
  })
  return { api, repo, paths, store, file, digest }
}

test('Git skill scan ignores other folders, updates only tracked copies and never writes during scan', async t => {
  const { api, repo, paths, store, file, digest } = await skill(t)
  await writeFile(join(repo, 'unrelated'), 'new commit')
  assert.equal((await api.check(['id']))[0]?.status, 'current')
  await writeFile(file, body('new'))
  const [result] = await api.check(['id'])
  assert.equal(result?.status, 'available')
  assert.deepEqual(result.paths, paths)
  for (const path of paths) assert.equal(await digestBundle(path), digest)
  await api.upgrade('id', result.token!)
  for (const path of paths) {
    assert.equal(await readFile(join(path, 'SKILL.md'), 'utf8'), body('new'))
    assert.equal(store.table('skills').get(path)?.digest, await digestBundle(path))
  }
  assert.equal((await api.check(['id']))[0]?.status, 'current')
})

test('Git skill upgrades reject local edits, stale previews and renamed sources', async t => {
  const { api, paths, file, digest } = await skill(t)
  await writeFile(file, body('new'))
  const [scan] = await api.check(['id'])
  await writeFile(join(paths[1]!, 'notes'), 'local')
  await assert.rejects(api.upgrade('id', scan!.token!), /Local changes/)
  assert.equal(await digestBundle(paths[0]!), digest)
  await writeFile(file, body('newer'))
  await assert.rejects(api.upgrade('id', scan!.token!), /changed/)
  await writeFile(file, body('newer').replace('name: example', 'name: surprise'))
  assert.equal((await api.check(['id']))[0]?.status, 'failed')
})

test('Git skill rollback restores files and digests after the second target fails', async t => {
  const { api, paths, store, file, digest } = await skill(t)
  await writeFile(file, body('new'))
  const [scan] = await api.check(['id'])
  const table = store.table.bind(store)
  const skills = table('skills')
  const put = skills.put.bind(skills)
  let count = 0
  skills.put = async (...args) => {
    if (++count === 2) throw new Error('write failure')
    return put(...args)
  }
  store.table = ((name: 'skills') => name === 'skills' ? skills : table(name)) as typeof store.table
  await assert.rejects(api.upgrade('id', scan!.token!), /write failure/)
  for (const path of paths) {
    assert.equal(await digestBundle(path), digest)
    assert.equal(skills.get(path)?.digest, digest)
  }
})

const list = (): PluginList => ({
  installed: true, installable: true, sources: ['demo'],
  entries: ['1.9.0', '3.0.0', 'unknown'].map((version, i) => ({
    id: 'item' + i + '@demo', title: 'item' + i, version, enabled: true, scope: 'user', installed: true, actions: ['update'],
  })),
})
const request: PluginRequest = { agent: 'claude', scope: 'user', project: null, discovery: false, check: true }

test('Claude compares semantic versions, market changes and unknown versions separately', async t => {
  const root = await sandbox(t)
  const first = 'a'.repeat(40)
  const next = 'b'.repeat(40)
  await mkdir(join(root, '.git'))
  await writeFile(join(root, '.git/HEAD'), first)
  const result = await checkPluginUpdates({} as Context, getRoots({}, root), request, list(),
    [{ name: 'demo', installLocation: root, repo: 'example/market' }], undefined, async url => {
      if (url.endsWith('/commits/HEAD')) return { sha: next }
      if (url.includes('marketplace.json?ref=' + next)) return { plugins: [
        { name: 'item0', source: './plugins/item0' }, { name: 'item1', version: '2.1.0' }, { name: 'item2', version: '5.0.0' },
      ] }
      assert.ok(url.includes('plugins/item0/.claude-plugin/plugin.json?ref=' + next))
      return { version: '1.10.0' }
    })
  assert.deepEqual(result.updates, { markets: ['demo'], checked: 2, unknown: 1, unverified: 0 })
  assert.deepEqual(result.entries.map(row => row.latest), ['1.10.0', undefined, undefined])
  assert.equal(await readFile(join(root, '.git/HEAD'), 'utf8'), first)
})

test('Codex checks a local marketplace without updating it or escaping a relative plugin folder', async t => {
  const root = await sandbox(t)
  const dir = join(root, '.agents/plugins')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'marketplace.json'), JSON.stringify({ plugins: [
    { name: 'item0', version: '2.0.0' }, { name: 'item1', source: { source: 'local', path: '../outside' } },
  ] }))
  const result = await checkPluginUpdates({} as Context, getRoots({}, root), { ...request, agent: 'codex' }, list(),
    [{ name: 'demo', root, marketplaceSource: { sourceType: 'local' } }])
  assert.deepEqual(result.updates, { markets: [], checked: 1, unknown: 2, unverified: 0 })
  assert.equal(result.entries[0]?.latest, '2.0.0')
})

test('local Claude catalog accepts absolute roots with redundant path components', async t => {
  const root = await sandbox(t)
  await mkdir(join(root, '.claude-plugin'))
  await writeFile(join(root, '.claude-plugin/marketplace.json'), JSON.stringify({
    plugins: [{ name: 'item0', version: '2.0.0' }],
  }))
  const result = await checkPluginUpdates({} as Context, getRoots({}, root), request, list(),
    [{ name: 'demo', source: 'directory', installLocation: root + '/cache/../' }])
  assert.equal(result.entries[0]?.latest, '2.0.0')
  assert.equal(result.updates?.checked, 1)
})

test('DSH only suggests compatible non-deprecated stable registry bundles', async t => {
  const ctx = { get: () => ({ listVersions: async () => ({ status: 'listed', installed: '1.9.0', versions: [
    { version: '4.0.0', bundle: true, incompatible: {} }, { version: '3.2.0', bundle: true, deprecated: 'moved' },
    { version: '3.1.0-rc.1', bundle: true, prerelease: true }, { version: '2.0.0', bundle: true },
  ] }) }) } as unknown as Context
  const result = await checkPluginUpdates(ctx, getRoots({}, await sandbox(t)), { ...request, agent: 'dsh' }, list(), [])
  assert.deepEqual(result.entries.map(row => row.latest), ['2.0.0', undefined, undefined])
})

test('Unavailable remote marketplace is reported as unknown and never triggers an update', async t => {
  const root = await sandbox(t)
  const result = await checkPluginUpdates({} as Context, getRoots({}, root), request, list(),
    [{ name: 'demo', installLocation: root, repo: 'example/market' }], undefined, async () => { throw new Error('offline') })
  assert.deepEqual(result.updates, { markets: [], checked: 0, unknown: 3, unverified: 1 })
  assert.ok(result.entries.every(row => !row.latest))
})

test('Pi and OpenCode compare pinned npm versions without guessing versions for Git sources', async t => {
  const roots = getRoots({}, await sandbox(t))
  for (const agent of ['pi', 'opencode'] as const) {
    const plugins = list()
    plugins.entries[0]!.id = (agent === 'pi' ? 'npm:' : '') + '@example/plugin@1.8.0'
    plugins.entries[1]!.id = 'git:github.com/example/other'
    plugins.entries.length = 2
    const result = await checkPluginUpdates({} as Context, roots, { ...request, agent }, plugins, [], undefined, async url => {
      assert.equal(url, 'https://registry.npmjs.org/%40example%2Fplugin/latest')
      return { version: '1.9.1' }
    })
    assert.deepEqual(result.updates, { markets: [], checked: 1, unknown: 1, unverified: 0 })
    assert.equal(result.entries[0]?.latest, '1.9.1')
  }
})
