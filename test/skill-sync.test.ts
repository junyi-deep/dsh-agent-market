import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile, lstat, readlink, unlink } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { getRoots } from '../src/host/roots.ts'
import { Inventory } from '../src/host/inventory.ts'
import { Changes } from '../src/host/changes.ts'
import { digestBundle, saveBundle } from '../src/host/skills.ts'
import type { ProjectMcp } from '../src/host/dsh.ts'
import { memoryStore } from './support.ts'
import { GitSkillUpdates } from '../src/host/skill-updates.ts'

const body = (version: string) => '---\nname: demo\ndescription: demo\n---\n' + version
const link = async (source: string, path: string) => {
  await mkdir(dirname(path), { recursive: true })
  await symlink(source, path, process.platform === 'win32' ? 'junction' : 'dir')
}
async function fixture(t: TestContext, project: string | null = null) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'market-sync-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const roots = getRoots({}, root)
  const source = join(root, 'source')
  const file = join(source, 'SKILL.md')
  await mkdir(source)
  await writeFile(file, body('one'))
  const digest = (await digestBundle(source))!
  const cache = join(root, 'skills', 'id', digest)
  await saveBundle(source, cache)
  const store = memoryStore()
  await store.table('assets').put('id', { id:'id', kind:'skill', name:'demo', source, digest, description:'demo', gitRef:'main', project: project && join(root,project) })
  const ctx = { get: () => undefined } as unknown as Context
  const inventory = new Inventory(ctx,roots)
  const changes = new Changes(ctx,inventory,store,root,{} as ProjectMcp)
  const selection = { scope: project ? 'project' as const : 'user' as const, project: project && join(root,project) }
  if (selection.project) await mkdir(selection.project)
  const preview = async (action: 'publish'|'remove', agent: 'codex'|'pi' = 'codex') => {
    const entries = (await inventory.collect(selection,2)).values.filter(e=>e.view.kind==='skill' && e.view.agent===agent)
    return changes.preview({ ...selection, agents:[agent], kind:'skill', assetId:'id', action, locationIds:entries.map(e=>e.view.id) },2)
  }
  const toggle = async (action: 'publish'|'remove') => {
    const plan = await preview(action)
    assert.equal(plan.changes.length,1)
    assert.equal(plan.changes[0]?.error,undefined)
    const [result] = await changes.apply(plan.id)
    assert.equal(result?.status,'updated',result?.message)
  }
  return { root, source, file, cache, codex:join(roots.codex,'skills/demo'), shared:join(roots.shared,'skills/demo'), store, preview, toggle, changes }
}

test('Codex switch preserves a divergent shared skill and restores the exact external link', async t => {
  const { codex, shared, source, toggle } = await fixture(t)
  await mkdir(shared,{recursive:true})
  await writeFile(join(shared,'SKILL.md'),body('shared'))
  await link(source,codex)
  const target = await readlink(codex)
  await toggle('remove')
  await assert.rejects(lstat(codex),{code:'ENOENT'})
  assert.equal(await readFile(join(shared,'SKILL.md'),'utf8'),body('shared'))
  await toggle('publish')
  assert.equal(await readlink(codex),target)
})

test('external folders are parked without overwriting a replacement at restore time', async t => {
  const { codex, toggle, preview } = await fixture(t)
  await mkdir(codex,{recursive:true})
  await writeFile(join(codex,'SKILL.md'),body('custom'))
  await toggle('remove')
  await mkdir(codex)
  await writeFile(join(codex,'SKILL.md'),body('other'))
  assert.ok((await preview('publish')).changes[0]?.error)
  await rm(codex,{recursive:true})
  await toggle('publish')
  assert.equal(await readFile(join(codex,'SKILL.md'),'utf8'),body('custom'))
})

test('managed links follow Git upgrades and a swapped link cannot be removed by stale preview', async t => {
  const { root, cache, file, codex, source, store, toggle, changes, preview } = await fixture(t)
  await toggle('publish')
  assert.equal(await realpath(codex),await realpath(cache))
  await writeFile(file,body('two'))
  const api = new GitSkillUpdates(store,root,async (_,__,___,accept)=>accept(source,'b'.repeat(40)))
  const [scan]=await api.check(['id'])
  await api.upgrade('id',scan!.token!)
  assert.equal(await readFile(join(codex,'SKILL.md'),'utf8'),body('two'))
  assert.ok((await lstat(codex)).isSymbolicLink())
  const plan=await preview('remove')
  await unlink(codex)
  await link(source,codex)
  assert.equal((await changes.apply(plan.id))[0]?.status,'failed')
  assert.equal(await realpath(codex),source)
})

test('project Codex targets only project .agents and displays shared impact', async t => {
  const { root, preview, toggle, shared }=await fixture(t,'project')
  const plan=await preview('publish')
  assert.ok(plan.changes[0]?.agents.includes('pi'))
  await toggle('publish')
  assert.ok((await lstat(join(root,'project/.agents/skills/demo'))).isSymbolicLink())
  await assert.rejects(lstat(shared),{code:'ENOENT'})
  await toggle('remove')
})

test('link creation denied falls back to a verified copy, collisions never overwrite', async t => {
  const { installSkill } = await import('../src/host/skill-sync.ts')
  const { source, codex, root } = await fixture(t)
  const digest = (await digestBundle(source))!
  const denied = async () => { throw Object.assign(new Error('denied'),{code:'EPERM'}) }
  assert.equal(await installSkill(source,codex,root,digest,denied),'copy')
  assert.equal(await digestBundle(codex),digest)
  await assert.rejects(installSkill(source,codex,root,digest,denied), /占用/)
})

test('legacy copies with local edits can be backed up then resynced without losing edits', async t => {
  const { codex, store, toggle, cache, changes } = await fixture(t)
  await mkdir(codex,{recursive:true})
  await writeFile(join(codex,'SKILL.md'),body('edited'))
  await store.table('skills').put(codex,{assetId:'id',digest:(await digestBundle(cache))!})
  await toggle('remove')
  const backup = store.table('skills').get(codex)!.backup!
  const plan = await changes.preview({scope:'user',project:null,agents:['codex'],kind:'skill',action:'publish',resync:true,assetId:'id'},2)
  assert.equal(plan.changes[0]?.label,'resync')
  assert.equal((await changes.apply(plan.id))[0]?.status,'updated')
  assert.equal(await readFile(join(backup,'SKILL.md'),'utf8'),body('edited'))
  assert.equal(await realpath(codex),cache)
})

test('an explicit shared toggle lists all readers, and never changes the private installation', async t => {
  const { codex, source, shared, changes, root } = await fixture(t)
  await link(source,codex)
  await mkdir(shared,{recursive:true})
  await writeFile(join(shared,'SKILL.md'),body('shared'))
  const inventory = new Inventory({get:()=>undefined} as unknown as Context,getRoots({},root))
  const entry = (await inventory.collect({scope:'user',project:null},2)).values.find(e=>e.view.agent==='codex' && e.skillDirectory===shared)!
  const input={scope:'user',project:null,agents:['codex'],kind:'skill',action:'remove',shared:true,assetId:'id',locationIds:[entry.view.id]} as const
  const plan = await changes.preview({...input,agents:['codex'],locationIds:[entry.view.id]},2)
  assert.deepEqual(plan.changes[0]?.agents.sort(),['codex','dsh','opencode','pi'])
  assert.equal((await changes.apply(plan.id))[0]?.status,'updated')
  assert.equal(await realpath(codex),source)
  await assert.rejects(lstat(shared),{code:'ENOENT'})
})
