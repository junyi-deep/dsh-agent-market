import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { cli, decodeDiagnostic } from '../src/host/cli.ts'
import { fetchSkill, importGitSkill, skillManifest } from '../src/host/skills.ts'

const target = ['fetch', '--depth=1', '--quiet', 'https://example.org/tools.git', 'main']
const unavailable = 'git exited with status 128: schannel: next InitializeSecurityContext failed: CRYPT_E_NO_REVOCATION_CHECK (0x80092012)'

test('Windows retries an unavailable Schannel check once with verified OpenSSL and a temporary CA file', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'market-git-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  await mkdir(join(repo, '.git'))
  let calls = 0
  const env = { GIT_TERMINAL_PROMPT: '0' }
  await fetchSkill(repo, ['-C', repo], target, { env }, async (name, args, options) => {
    assert.equal(name, 'git')
    assert.deepEqual(args.slice(-target.length), target)
    if (++calls === 1) throw new Error(unavailable)
    assert.deepEqual(args.slice(0, -target.length), ['-C', repo, '-c', 'http.sslBackend=openssl', '-c', 'http.sslVerify=true'])
    assert.match(await readFile(options!.env!.GIT_SSL_CAINFO!, 'utf8'), /BEGIN CERTIFICATE/)
    return ''
  }, true)
  assert.equal(calls, 2)
  assert.deepEqual(env, { GIT_TERMINAL_PROMPT: '0' })
})

test('offline revocation retry preserves the supplied CA and stops on failure', async () => {
  let calls = 0
  await assert.rejects(fetchSkill('.', [], target, { env: { GIT_SSL_CAINFO: 'trusted.pem' } }, async (_, args, options) => {
    assert.equal(options?.env?.GIT_SSL_CAINFO, 'trusted.pem')
    calls++
    throw new Error(args.includes('http.sslBackend=openssl') ? 'untrusted issuer' : 'schannel: 0x80092013')
  }, true), /untrusted issuer/)
  assert.equal(calls, 2)
})

test('ordinary failures, revoked certificates, cancellations and other platforms never switch backend', async () => {
  for (const reason of ['authentication failed', 'schannel: CERT_E_REVOKED', 'schannel: SEC_E_UNTRUSTED_ROOT', 'cancelled', unavailable]) {
    let calls = 0
    const error = new Error(reason)
    await assert.rejects(fetchSkill('.', [], target, {}, async () => { calls++; throw error }, reason !== unavailable), error)
    assert.equal(calls, 1)
  }
})

test('temporary checkout survives asynchronous import and is removed after success or failure', async () => {
  const run: typeof cli = async (_, args) => {
    if (args.includes('checkout')) {
      const folder = join(args[1]!, 'skills', 'tty7')
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'SKILL.md'), '---\nname: tty7\ndescription: Example\n---\n')
    }
    return args.includes('rev-parse') ? 'a'.repeat(40) : ''
  }
  for (const fail of [false, true]) {
    let source = ''
    const outcome = importGitSkill(target[3]!, 'main', 'skills/tty7', async (path, rev) => {
      source = path
      await delay(30)
      assert.equal(rev, 'a'.repeat(40))
      const manifest = await skillManifest(join(path, 'SKILL.md'))
      if (fail) throw new Error('save failed')
      return manifest.name
    }, undefined, run)
    if (fail) await assert.rejects(outcome, /save failed/)
    else assert.equal(await outcome, 'tty7')
    assert.ok(source)
    await assert.rejects(readFile(join(source, 'SKILL.md')), { code: 'ENOENT' })
  }
})

test('Windows diagnostics retain UTF-8 and decode GBK without lossy streaming', () => {
  assert.equal(decodeDiagnostic(Buffer.from('无法检查证书'), true), '无法检查证书')
  assert.equal(decodeDiagnostic(Buffer.from('d6d0cec4', 'hex'), true), '中文')
})
