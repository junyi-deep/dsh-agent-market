import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { pluginSource } from '../src/client/plugin-sources.ts'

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
