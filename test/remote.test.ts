import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { TypertRemoteService, type PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { contribution, namespace, serviceKey } from '../src/shared/remote.ts'

class MarketFixture extends TypertRemoteService {
  constructor(ctx: Context) { super(ctx, serviceKey, { namespace }) }

  nativeList(request: unknown) { return request }
  nativeDocument(request: unknown) { return request }
  writeNative(request: unknown) { return request }
  sessions(request: unknown) { return request }
  command(request: unknown) { return request }
}

class GatewayFixture extends TypertGatewayService {
  static inject = ['typert']

  constructor(ctx: Context) {
    super(ctx, {
      websocketHeartbeatIntervalMs: 2000, streamInboxBytes: 262_144,
      streamOutboxBytes: 1_048_576, websocketCompression: 'none',
    })
  }
}

test('the desktop gateway accepts omitted optional fields while retaining an explicit null project', async t => {
  const ctx = new Context()
  const registry = ctx.plugin(TypertRegistry)
  const receiver = ctx.plugin(MarketFixture)
  const gateway = ctx.plugin(GatewayFixture)
  t.after(async () => { await gateway.dispose(); await receiver.dispose(); await registry.dispose() })
  await Promise.all([registry, receiver, gateway])
  const unregister = ctx.typert.register({
    package: contribution.package, face: 'host', schemas: [],
    model: { services: [], events: [], objects: [] }, invocations: contribution.descriptors,
  })
  t.after(unregister)
  const peer: PeerScope = {
    id: 'market-test' as PeerScope['id'], ctx, principal: { kind: 'owner' },
    signal: new AbortController().signal, interactions: 'none', dispose: async () => {},
  }
  const invoke = (method: string, request: unknown) => ctx.typertGateway.invoke({ namespace, method, args: { request }, peer })
  const base = { agent: null, project: null, query: '', archive: 'all', offset: 0, refresh: false }
  const group = { ...base, byProject: true }
  assert.deepEqual(await invoke('sessions', { ...base, byProject: false, directory: undefined }), { ...base, byProject: false })
  assert.deepEqual(await invoke('sessions', { ...group, directory: undefined }), group)
  assert.deepEqual(await invoke('sessions', { ...group, directory: null }), { ...group, directory: null })
  assert.deepEqual(await invoke('sessions', { ...group, directory: '/selected' }), { ...group, directory: '/selected' })

  const native = { agent: 'claude', kind: 'hooks', scope: 'user', project: null }
  assert.deepEqual(await invoke('nativeList', native), native)
  const target = { ...native, file: 'settings.json' }
  assert.deepEqual(await invoke('nativeDocument', target), target)
  const create = { ...target, revision: null, body: '{}' }
  assert.deepEqual(await invoke('writeNative', create), create)
  const remove = { ...target, revision: 'a'.repeat(64), body: null }
  assert.deepEqual(await invoke('writeNative', remove), remove)
  await assert.rejects(invoke('writeNative', { ...create, revision: undefined }), /boundary validation/)

  const spec = { transport: 'stdio', command: 'node' }
  assert.deepEqual(await invoke('command', { action: 'saveMcp', name: 'fixture', id: undefined, spec: { ...spec, cwd: undefined } }),
    { action: 'saveMcp', name: 'fixture', spec })
  await assert.rejects(invoke('sessions', { ...group, directory: 7 }), /wire field "request" failed boundary validation/)
})
