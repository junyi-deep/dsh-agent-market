import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { jsonDocument, tomlDocument } from '../src/host/config-files.ts'
import { directory, record } from '../src/host/files.ts'
import { Plugins } from '../src/host/plugins.ts'
import { getRoots } from '../src/host/roots.ts'

test('native plugin changes are scoped and preserve settings and filters', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'agent-market-plugins-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const root = await directory(temp)
  const project = join(root, 'Project A')
  const codex = join(project, '.codex')
  const pi = join(project, '.pi')
  await mkdir(codex, { recursive: true })
  await mkdir(pi)
  const paths = { codex: join(codex, 'config.toml'), pi: join(pi, 'settings.json'), opencode: join(project, 'opencode.jsonc') }
  const input = { project, scope: 'project' as const }
  const plugin = new Plugins({ get: () => undefined } as unknown as Context, getRoots({}, root))
  await writeFile(paths.codex, '# keep comments\nmodel = "example"\n')
  await writeFile(paths.pi, JSON.stringify({ theme: 'default', packages: [{ source: 'npm:sample', skills: ['one'] }] }))
  await writeFile(paths.opencode, '{\n  // keep comments\n  "plugins": [ { "package": "market-fixture", "options": { "setting": "original" } } ],\n}\n')
  await plugin.mutate({ ...input, agent: 'codex', id: 'fixture@marketplace', action: 'disable' })
  await plugin.mutate({ ...input, agent: 'pi', id: 'npm:sample', action: 'disable' })
  await plugin.mutate({ ...input, agent: 'opencode', id: 'market-fixture', action: 'disable' })
  const config = await readFile(paths.codex, 'utf8')
  assert.match(config, /# keep comments/)
  assert.deepEqual(tomlDocument(config).plugins, { 'fixture@marketplace': { enabled: false } })
  const disabled = jsonDocument(await readFile(paths.pi, 'utf8')).packages as unknown[]
  assert.deepEqual(record(disabled[0]).skills, [])
  await plugin.mutate({ ...input, agent: 'pi', id: 'npm:sample', action: 'enable' })
  const restored = jsonDocument(await readFile(paths.pi, 'utf8')).packages as unknown[]
  assert.deepEqual(restored, [{ source: 'npm:sample', skills: ['one'] }])
  const open = await readFile(paths.opencode, 'utf8')
  assert.match(open, /\/\/ keep comments/)
  assert.deepEqual(jsonDocument(open).plugins, [{ package: 'market-fixture', options: { setting: 'original' } }, '-market-fixture'])
})
