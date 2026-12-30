import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { WorkingDirectoryHost } from '@deepseek-ai/dsh-working-directory'
import { ProjectMcp } from '../src/host/dsh.ts'
import { dshProjectFile, getRoots } from '../src/host/roots.ts'
import { memoryStore } from './support.ts'

test('DSH withdraws trusted local MCP before a host-only switch and rechecks trust on return', async t => {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'market-host-')))
  t.after(() => rm(project, { recursive: true, force: true }))
  const file = dshProjectFile(project)
  await mkdir(dirname(file), { recursive: true })
  const spec = JSON.stringify({ mcpServers: { docs: { url: 'https://example.invalid/mcp' } } })
  await writeFile(file, spec)
  let host: WorkingDirectoryHost | undefined
  const remote = { id: 'remote', cwd: project }
  const trace: string[] = []
  const agent = {
    session: { header: { cwd: project } },
    ctx: {
      // Resolve the real DSH client and validate its config without launching a server.
      plugin(_client: unknown, config: { serverName: string }) {
        trace.push('mount ' + config.serverName)
        return { dispose: async () => { trace.push('unmount') } }
      },
    },
  }
  type Listener = (event: { agent: typeof agent; path?: null; host?: WorkingDirectoryHost | null }, next?: () => Promise<string>) => Promise<void>
  const listeners: Record<string, Listener> = {}
  const services: Record<string, unknown> = {
    workingDirectory: { get: () => project, host: () => host },
    profileContext: { installAnchor: join(process.cwd(), 'package.json') },
  }
  const ctx = {
    get: (name: string) => services[name],
    on: (event: string, listener: Listener) => { listeners[event] = listener },
    effect: () => {},
    logger: { warn: (_format: string, message: string) => assert.fail(message) },
  } as unknown as Context
  const scoped = new ProjectMcp(ctx, getRoots({}, project), memoryStore())
  const select = (target: WorkingDirectoryHost | null) =>
    listeners['working-directory/access']!({ agent, path: null, host: target }, async () => {
      // A simultaneous change to the trust store must not remount the previous host's tools.
      await scoped.refreshAll()
      trace.push(target ? 'remote' : 'local')
      host = target ?? undefined
      return project
    })
  await scoped.authorize(project, true)
  await listeners['agent/created']!({ agent })
  await listeners['working-directory/access']!({ agent, path: null }, async () => project)
  await select(remote)
  await listeners['agent/request']!({ agent }, async () => project)
  assert.deepEqual(trace, ['mount docs', 'unmount', 'remote'])
  await select(null)
  assert.deepEqual(trace.slice(3), ['local', 'mount docs'])
  await select(remote)
  await writeFile(file, spec + '\n')
  await select(null)
  assert.deepEqual(trace.slice(5), ['unmount', 'remote', 'local'])
})
