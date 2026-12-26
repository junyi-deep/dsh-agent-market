import { readSkillDigests, summarizeChanges } from '../src/client/resource-results.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSkillSource, skillSourceWithOverrides } from '../src/shared/skill-source.ts'
import { command, outcome, type Location, type SkillCheck } from '../src/shared/contracts.ts'
import { needsSkillReview, runSkillUpgrades } from '../src/client/skill-upgrades.ts'

const root = 'https://github.com/my-team/kit'
const git = { kind: 'git', url: root, ref: '', directory: '' }

test('repository links, GitHub shorthand and raw file links fill in Git details', () => {
  for (const input of [root, 'my-team/kit', 'github.com/my-team/kit', root + '/?tab=readme-ov-file#intro', '  ' + root + '  ']) {
    assert.deepEqual(parseSkillSource(input), git)
  }
  assert.deepEqual(parseSkillSource(root + '.git'), { ...git, url: root + '.git' })
  assert.deepEqual(parseSkillSource(root + '/tree/develop/skills/my%20tool?plain=1'), { ...git, ref: 'develop', directory: 'skills/my tool' })
  for (const input of [root + '/blob/main/plugins/one/SKILL.md#L1', root + '/raw/main/plugins/one/SKILL.md',
    'https://raw.githubusercontent.com/my-team/kit/refs/heads/main/plugins/one/SKILL.md?token=discarded']) {
    assert.deepEqual(parseSkillSource(input), { ...git, ref: 'main', directory: 'plugins/one' })
  }
  assert.deepEqual(parseSkillSource(root + '/blob/v1/SKILL.md'), { ...git, ref: 'v1' })
  assert.deepEqual(parseSkillSource(root + '/tree/release%2Fv2/dev'), { ...git, ref: 'release/v2', directory: 'dev' })
})

test('typed overrides take precedence, including deliberately cleared fields', () => {
  const url = root + '/tree/feature/one/path'
  assert.deepEqual(skillSourceWithOverrides(url, ' feature/one ', ' path '), { ...git, ref: 'feature/one', directory: 'path' })
  assert.deepEqual(skillSourceWithOverrides(url, '', ''), git)
  assert.equal(skillSourceWithOverrides(url, '-option').kind, 'invalid')
  assert.equal(skillSourceWithOverrides(url, 'main', '../secret').kind, 'invalid')
  assert.equal(skillSourceWithOverrides(url, 'main', 'C:\\private').kind, 'invalid')
  assert.ok(command.safeParse({ action: 'gitSkill', url: root, ref: 'feature/one', directory: 'path' }).success)
  assert.deepEqual(outcome.parse({ skillDirectories: ['a', 'b'] }).skillDirectories, ['a', 'b'])
})

test('existing HTTPS Git remotes and absolute paths still work', () => {
  const url = 'https://git.example.org/group/subgroup/kit.git'
  assert.deepEqual(parseSkillSource(url), { ...git, url })
  for (const path of ['/Users/test/tools', 'D:\\workspace\\tools', '\\\\server\\share\\tools']) {
    assert.deepEqual(skillSourceWithOverrides(path, 'main', 'subdir'), { kind: 'local', path })
  }
})

test('invalid sources, credentials and path escapes are rejected before a request', () => {
  for (const input of ['http://github.com/my-team/kit', 'git@github.com:my-team/kit.git', 'file:///tmp/repo',
    'https://user:pass@github.com/my-team/kit', 'https://git.example.org/repo?token=bad',
    root + '/issues/1', root + '/tree', root + '/tree/-c/tools', root + '/blob/main/example.md',
    root + '/tree/main/%2E%2E', root + '/tree/main/a/%5Cevil', root + '/tree/main/%2fetc',
    root + '/tree/main/.git/config', root + '/tree/main/%00', root + '/tree/main/%zz']) {
    assert.equal(parseSkillSource(input).kind, 'invalid', input)
  }
})

const pending: SkillCheck = { id: 'tool', token: 'a'.repeat(64), paths: ['/tools/tool'], status: 'available' }
const installed: Location = { id: 'one', name: 'tool', kind: 'skill', agent: 'claude', scope: 'user', path: '/tools/tool/SKILL.md',
  status: 'configured', managed: true, assetId: 'tool', direct: true }

test('one-click updates are limited to verified direct copies in the current scope', () => {
  assert.equal(needsSkillReview(pending, [installed]), false)
  assert.equal(needsSkillReview({ ...pending, paths: [] }, []), false)
  assert.equal(needsSkillReview({ ...pending, paths: ['C:\\tools\\tool'] }, [{ ...installed, path: 'C:\\tools\\tool\\SKILL.md' }]), false)
  assert.equal(needsSkillReview(pending, [installed, { ...installed, agent: 'codex', direct: false }]), true)
  assert.equal(needsSkillReview(pending, [{ ...installed, managed: false }]), true)
  assert.equal(needsSkillReview(pending, [{ ...installed, assetId: 'other' }]), true)
  assert.equal(needsSkillReview(pending, []), true)
})

test('batch updates keep individual failures visible, continue in order and invalidate tokens', async () => {
  const results: SkillCheck[] = []
  const failed = await runSkillUpgrades([pending, { ...pending, id: 'next' }], async (id, token, index) => {
    assert.equal(index, results.length)
    assert.equal(token, pending.token)
    if (id === 'tool') throw new Error('local changes')
  }, result => results.push(result))
  assert.equal(failed, 1)
  assert.deepEqual(results.map(item => [item.id, item.status, item.message, item.token]), [
    ['tool', 'failed', 'local changes', undefined], ['next', 'current', undefined, undefined],
  ])
})

test('resource writes report updated and unchanged totals and retain every failed path and reason', () => {
  const failed = [{ path: '/a', status: 'failed' as const, message: 'changed' }, { path: '/b', status: 'failed' as const }]
  const result = summarizeChanges([{ path: '/c', status: 'updated' }, { path: '/d', status: 'unchanged' }, ...failed])
  assert.deepEqual(result, { updated: 1, unchanged: 1, failures: failed })
})

test('skill digest batches respect the wire size and stop on cancellation', async () => {
  const ids = Array.from({ length: 201 }, (_, i) => String(i))
  const signal = new AbortController()
  const sizes: number[] = []
  const output = await readSkillDigests(ids, signal.signal, async group => {
    sizes.push(group.length)
    return Object.fromEntries(group.map(id => [id, id]))
  })
  assert.deepEqual(sizes, [100, 100, 1])
  assert.equal(Object.keys(output).length, ids.length)
  let called = 0
  await assert.rejects(readSkillDigests(ids, signal.signal, async () => {
    called++
    signal.abort()
    return {}
  }), { name: 'AbortError' })
  assert.equal(called, 1)
})
