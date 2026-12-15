import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = path => readFileSync(path, 'utf8')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const manifest = JSON.parse(read('package.json'))
const { name, version, engines } = manifest
const sdk = manifest.devDependencies['@deepseek-ai/dsh-app-boot']
assert.match(sdk, /^\d+\.\d+\.\d+(-[\w.-]+)?$/)
for (const section of ['dependencies', 'peerDependencies', 'devDependencies']) {
  for (const [pkg, spec] of Object.entries(manifest[section])) {
    if (pkg.startsWith('@deepseek-ai/dsh-')) {
      assert.equal(spec, section === 'peerDependencies' ? engines.dsh : sdk, section + ' 中的 ' + pkg + ' 版本与兼容范围或 SDK 不一致')
    }
  }
}
const parts = value => {
  assert.match(value, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, '请使用稳定版本 X.Y.Z')
  return value.split('.').map(BigInt)
}
const current = parts(version)
const readme = read('README.md')
assert(readme.includes('Agent Market `' + version + '` 对应 DSH `' + engines.dsh + '`'), '请同步 README 的插件和 DSH 版本')
assert.equal(read('CHANGELOG.md').match(/^## (\S+)/m)?.[1], version, '请在更新日志首项记录本次版本')
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, 'v' + version, '标签与插件版本不一致')

const base = process.env.RELEASE_BASE
if (base && !/^0+$/.test(base)) {
  assert.match(base, /^[a-f0-9]{40}$/i)
  const previous = JSON.parse(git('show', base + ':package.json')).version
  const old = parts(previous)
  const changed = git('diff', '--name-only', base, '--', 'lib', 'src', 'locale', 'icon.svg',
    'cordis.patch.yml', 'package.json', 'pnpm-lock.yaml', 'scripts/build-client.mjs', 'tsconfig.build.json')
  if (changed) {
    const index = current.findIndex((part, i) => part !== old[i])
    assert(index >= 0 && current[index] > old[index], '插件变更需要升级版本，基线为 ' + previous)
  }
}
console.log(name + '@' + version + ' 发布信息校验通过')
