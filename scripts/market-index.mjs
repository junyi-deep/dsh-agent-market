// The index lives on main after the release tag, so its entries can pin real commits.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const url = 'https://github.com/junyi-deep/dsh-agent-market'
const name = 'dsh-agent-market'
const tags = git('tag', '--merged', 'HEAD', '--sort=-version:refname', '--list', 'v*')
  .split('\n').filter(tag => /^v\d+\.\d+\.\d+$/.test(tag))
assert(tags.includes('v0.6.1'), '缺少已发布的版本标签，请获取完整历史和标签')
const versions = tags.map(tag => {
  const commit = git('rev-parse', 'refs/tags/' + tag + '^{commit}')
  const manifest = JSON.parse(git('show', commit + ':package.json'))
  assert.equal(manifest.name, name)
  assert.equal(tag, 'v' + manifest.version)
  assert(manifest.engines.dsh, tag + ' 缺少 DSH 兼容版本')
  for (const path of [manifest.exports['.'], manifest.exports['./client'], manifest.dsh.bundle.patch]) {
    git('cat-file', '-e', commit + ':' + path.replace(/^\.\//, ''))
  }
  return {
    version: manifest.version,
    publishTimestamp: Number(git('for-each-ref', '--format=%(creatordate:unix)', 'refs/tags/' + tag)),
    engines: { dsh: manifest.engines.dsh },
    source: { type: 'git', url, commit },
  }
})
const index = {
  format: 1,
  title: 'Agent Market',
  plugins: [{
    name, title: 'Agent Market', author: 'junyi-deep', homepage: url,
    description: {
      zh: '集中管理本机智能体的 MCP、技能、插件、提示词和会话。',
      en: 'Manage MCP servers, skills, plugins, prompts and sessions across local agents.',
    },
    versions,
  }],
}
if (process.argv[2] === '--write') {
  writeFileSync('index.json', JSON.stringify(index, null, 2) + '\n')
} else {
  assert.deepEqual(JSON.parse(readFileSync('index.json', 'utf8')), index, '请运行 node scripts/market-index.mjs --write 同步已发布标签')
}
console.log('DSH 市场索引版本', versions.map(item => item.version).join(', '))
