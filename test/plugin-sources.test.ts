import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { pluginSource, filterPlugins, pluginGroups, pluginUpdates } from '../src/client/plugin-sources.ts'
import type { Plugin, PluginList } from '../src/shared/contracts.ts'

test('marketplace grouping prefers native metadata and preserves missing sources', () => {
  assert.equal(pluginSource('claude', { id: 'tool@old', source: 'current' }), 'current')
  assert.equal(pluginSource('codex', { id: 'tool@catalog' }), 'catalog')
  assert.equal(pluginSource('dsh', { id: '@scope/tool' }), '')
})

test('source groups distinguish native directories, package specs and Git', () => {
  assert.equal(pluginSource('opencode', { id: 'tool.js', source: 'Native plugin directory' }), 'Local directory')
  assert.equal(pluginSource('pi', { id: 'C:\\plugins\\tool' }), 'Local directory')
  assert.equal(pluginSource('pi', { id: 'git:github.com/org/tool' }), 'Git')
  assert.equal(pluginSource('opencode', { id: '@org/tool@1.0' }), 'npm')
})

const item: Plugin = {
  id: 'editor@tools', title: 'Editor', description: 'Inline completions', version: '1.0.0',
  enabled: false, installed: true, scope: 'user', actions: ['update'],
}
const catalog: PluginList = { entries: [item], sources: ['empty', 'tools'], installed: true, installable: true }

test('plugin browser keeps empty markets and searches descriptions and versions inside a single source', () => {
  const groups = pluginGroups('claude', catalog)
  assert.deepEqual([...groups.keys()], ['empty', 'tools'])
  assert.deepEqual(groups.get('empty'), [])
  for (const query of ['   ', ' EDITOR ', 'toolS', 'completions', '1.0.0']) {
    assert.deepEqual(filterPlugins(groups.get('tools')!, query), [item])
  }
  assert.deepEqual(filterPlugins([item], '1.0.1'), [])
})

test('direct plugin updates exclude uninstalled, changed, read-only and cross-scope rows', () => {
  const report = { ...catalog, entries: [{ ...item, latest: '1.1.0' }] }
  assert.equal(pluginUpdates([item, item], report, 'user').size, 1)
  assert.equal(pluginUpdates([item], catalog, 'user').size, 0)
  assert.equal(pluginUpdates([item], report, 'project').size, 0)
  for (const diff of [{ installed: false }, { actions: [] }, { version: '1.2.0' }, { scope: 'project' as const }]) {
    assert.equal(pluginUpdates([{ ...item, ...diff }], report, 'user').size, 0)
  }
})

test('only the matching installation gets an update when multiple rows share a plugin ID', () => {
  const installed = { ...item, path: '/work/plugins/editor', source: 'tools' }
  const checked = { ...installed, latest: '1.1.0' }
  const rows: Plugin[] = [
    { ...installed, actions: [] },
    { ...installed, source: 'mirror' },
    { ...installed, path: '/other/plugins/editor' },
    { ...installed, scope: 'project' },
    installed, { ...installed },
  ]
  const updates = pluginUpdates(rows, { ...catalog, entries: [checked] }, 'user')
  assert.equal(updates.size, 1)
  assert.equal(updates.get(installed), checked)
})
