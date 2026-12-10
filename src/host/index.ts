import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway'
import type {} from '@deepseek-ai/dsh-typert-registry'
import { RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import * as c from '../shared/contracts.ts'
import { bundleName, contribution, namespace, serviceKey } from '../shared/remote.ts'
import { Changes } from './changes.ts'
import { cliEnvironment } from './cli.ts'
import { ProjectMcp } from './dsh.ts'
import { directory, readText, record } from './files.ts'
import { Inventory, openCodeMajor } from './inventory.ts'
import { importMcpText, mcpDisplay, renderMcp, resolveMcpCwd, resolveRefs } from './mcp.ts'
import { Plugins } from './plugins.ts'
import { dshProjectFile, getRoots } from './roots.ts'
import { Sessions } from './sessions.ts'
import { digestBundle, importGitSkill, saveBundle, skillManifest } from './skills.ts'
import { declarations, type MarketStore } from './storage.ts'

export const name = 'agent-market'
export const inject = ['storageDomain', 'typert']

class AgentMarket extends TypertRemoteService {
  private readonly roots = getRoots()
  private readonly dataDir = join(this.roots.dsh, 'agent-market')
  private readonly inventory: Inventory
  private readonly changes: Changes
  private readonly scoped: ProjectMcp
  private readonly nativePlugins: Plugins
  private readonly history: Sessions
  private version?: { at: number; value: 1 | 2 }
  private mutation = Promise.resolve()

  constructor(ctx: Context, private readonly store: MarketStore) {
    super(ctx, serviceKey, { namespace })
    this.inventory = new Inventory(ctx, this.roots)
    this.scoped = new ProjectMcp(ctx, this.roots, store)
    this.changes = new Changes(ctx, this.inventory, store, this.dataDir, this.scoped)
    this.nativePlugins = new Plugins(ctx, this.roots)
    this.history = new Sessions(ctx, this.roots, store, join(this.dataDir, 'session-index.sqlite'))
    ctx.effect(() => () => this.history.close())
  }

  private owner(action: string) {
    const invocation = this.ctx.invocation
    if (invocation?.peer.principal.kind !== 'owner' || invocation.peer.signal.aborted) {
      throw new RemoteError('gateway/invocation-unavailable', 'Agent Market is available to the authenticated local DSH owner', { endpoint: namespace + '/' + action })
    }
  }

  private async openVersion(signal?: AbortSignal) {
    if (this.version && this.version.at > Date.now()) return this.version.value
    const value = await openCodeMajor(signal)
    this.version = { at: Date.now() + 60_000, value }
    return value
  }

  async snapshot(request: c.Selection, signal?: AbortSignal): Promise<c.Snapshot> {
    this.owner('snapshot')
    const { project, values, errors } = await this.inventory.collect(c.selection.parse(request), await this.openVersion(signal), signal)
    const workspaces = this.ctx.get('workspaceRegistry')?.list().map(ws => ({ path: ws.path, title: ws.title })) ?? []
    const trusted = project ? this.scoped.isTrusted(project, await readText(dshProjectFile(project)).catch(() => null)) : false
    const assets = [...this.store.table('assets').entries()].map(([, item]) => item.kind === 'mcp'
      ? { ...item, spec: c.mcp.parse(mcpDisplay(item.spec)) } : item)
    const locations = values.map(({ view }) => ({
      ...view,
      conflict: view.kind === 'mcp' && this.inventory.conflicts(values, view.name),
      status: view.agent === 'dsh' && view.kind === 'mcp' && view.scope === 'project' && !trusted && view.status === 'configured' ? 'pending' as const : view.status,
      assetId: view.kind === 'skill'
        ? this.store.table('skills').get(join(view.path, '..'))?.assetId ?? assets.find(item => item.kind === 'skill' && item.name === view.name)?.id
        : view.kind === 'mcp' ? assets.find(item => item.kind === 'mcp' && item.name === view.name)?.id : undefined,
    }))
    return { project, workspaces, locations, assets, errors, bodySearch: this.history.indexing, projectMcpTrusted: trusted }
  }

  async preview(request: c.PreviewRequest, signal?: AbortSignal) {
    this.owner('preview')
    return this.changes.preview(c.previewRequest.parse(request), await this.openVersion(signal), signal)
  }

  async command(request: c.Command, signal?: AbortSignal): Promise<c.Outcome> {
    this.owner('command')
    const input = c.command.parse(request)
    if (input.action === 'inspect' || input.action === 'testMcp' || input.action === 'exportSession' || input.action === 'resumeSession') return this.execute(input, signal)
    return this.serialize(() => this.execute(input, signal))
  }

  async plugins(request: c.PluginRequest, signal?: AbortSignal) {
    this.owner('plugins')
    return this.nativePlugins.list(c.pluginRequest.parse(request), signal)
  }

  async plugin(request: c.PluginMutation, signal?: AbortSignal) {
    this.owner('plugin')
    return this.serialize(async () => ({ message: await this.nativePlugins.mutate(c.pluginMutation.parse(request), signal) }))
  }

  async sessions(request: c.SessionQuery, signal?: AbortSignal) {
    this.owner('sessions')
    return this.history.list(c.sessionQuery.parse(request), signal)
  }

  async session(request: { key: string }, signal?: AbortSignal) {
    this.owner('session')
    return this.history.read(c.sessionKey.parse(request).key, signal)
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutation.then(work)
    this.mutation = run.then(() => {}, () => {})
    return run
  }

  private async execute(input: c.Command, signal?: AbortSignal): Promise<c.Outcome> {
    signal?.throwIfAborted()
    const assets = this.store.table('assets')
    switch (input.action) {
      case 'saveMcp': {
        const existing = input.id ? assets.get(input.id) : undefined
        if (input.id && existing?.kind !== 'mcp') throw new Error('MCP definition was removed')
        const spec = existing?.kind === 'mcp' ? rehydrate(input.spec, existing.spec) : input.spec
        await this.saveMcp(input.name, spec, true, input.id)
        return { message: 'MCP saved to the library' }
      }
      case 'importText': {
        const items = importMcpText(input.body)
        let imported = 0
        for (const item of items) if (await this.saveMcp(item.name, item.spec, input.overwrite)) imported++
        return { message: String(imported) + ' MCP definition(s) imported' }
      }
      case 'importNative': {
        const entry = await this.inventory.locate(input.id, input.project, await this.openVersion(signal), signal)
        if (entry.mcp?.spec) await this.saveMcp(c.name.parse(entry.mcp.name), entry.mcp.spec, false)
        else if (entry.skillDirectory) await this.storeSkill(await directory(entry.skillDirectory), entry.skillDirectory)
        else if (entry.view.kind === 'prompt') {
          const body = await readText(entry.view.path, 512_000)
          if (body === null) throw new Error('Instruction file is missing')
          const id = randomUUID()
          await assets.put(id, { id, kind: 'prompt', name: entry.view.name, body })
        } else throw new Error('This resource does not support import')
        return { message: 'Resource imported into the library' }
      }
      case 'importSkill': {
        const dir = await directory(input.path)
        return { message: 'Skill imported: ' + await this.storeSkill(dir, dir) }
      }
      case 'gitSkill': {
        const skill = await importGitSkill(input.url, input.ref, input.directory, (folder, revision) =>
          this.storeSkill(folder, input.url, { ref: input.ref, directory: input.directory, revision }), signal)
        return { message: 'Skill imported: ' + skill }
      }
      case 'updateSkill': {
        const existing = assets.get(input.id)
        if (existing?.kind !== 'skill') throw new Error('Skill is missing from the library')
        if (existing.gitRef !== undefined) {
          await importGitSkill(existing.source, existing.gitRef, existing.gitDirectory ?? '', (folder, revision) =>
            this.storeSkill(folder, existing.source, { ref: existing.gitRef ?? '', directory: existing.gitDirectory ?? '', revision }), signal)
        } else await this.storeSkill(await directory(existing.source), existing.source)
        return { message: 'Library updated. Preview a new publication to update installed copies.' }
      }
      case 'savePrompt': {
        const id = input.id ?? randomUUID()
        if (input.id && assets.get(input.id)?.kind !== 'prompt') throw new Error('Template was removed')
        await assets.put(id, { kind: 'prompt', id, name: input.title, body: input.body })
        return { message: 'Template saved' }
      }
      case 'deleteAsset': {
        const existing = assets.get(input.id)
        if (existing?.kind === 'skill') {
          if ([...this.store.table('skills').entries()].some(([, item]) => item.assetId === input.id)) throw new Error('Remove managed skill copies before removing this library entry')
          await assets.delete(input.id)
          await rm(join(this.dataDir, 'skills', existing.id), { recursive: true, force: true })
        } else await assets.delete(input.id)
        return { message: 'Removed from the library' }
      }
      case 'inspect': {
        const entry = await this.inventory.locate(input.id, input.project, await this.openVersion(signal), signal)
        if (entry.mcp) return { body: renderMcp(entry.mcp.raw) }
        return { body: entry.view.path === 'DSH profile' ? '' : (await readText(entry.view.path, 512_000)) ?? '' }
      }
      case 'testMcp': {
        const asset = input.assetId ? assets.get(input.assetId) : undefined
        const entry = input.locationId ? await this.inventory.locate(input.locationId, input.project, await this.openVersion(signal), signal) : undefined
        const spec = entry?.mcp?.spec ?? (asset?.kind === 'mcp' ? asset.spec : undefined)
        if (!spec) throw new Error('Select a supported MCP definition')
        if (input.project) await directory(input.project)
        return { message: await probe(spec, input.project ?? this.roots.home, signal) }
      }
      case 'trustProjectMcp': {
        await this.scoped.authorize(await directory(input.project), input.enabled)
        return { message: input.enabled ? 'Project MCP enabled locally' : 'Project MCP disabled locally' }
      }
      case 'bodySearch': {
        await this.history.setIndex(input.enabled)
        return { message: input.enabled ? 'Local session body search enabled' : 'Local session index removed' }
      }
      case 'resumeSession': {
        await this.history.launch(input.key)
        return { message: 'Opened the original Agent in Terminal' }
      }
      case 'exportSession': return this.history.export(input.key, input.offset, signal)
      case 'apply': return { results: await this.changes.apply(input.id, signal) }
    }
  }

  private async saveMcp(name: string, spec: c.Mcp, overwrite: boolean, id?: string) {
    const assets = this.store.table('assets')
    const match = [...assets.entries()].find(([, entry]) => entry.kind === 'mcp' && entry.name === name)?.[1]
    if (match && !overwrite) return false
    if (match && id && match.id !== id) throw new Error('Name already exists in the library')
    const key = id ?? match?.id ?? randomUUID()
    await assets.put(key, { kind: 'mcp', id: key, name, spec })
    return true
  }

  private async storeSkill(folder: string, source: string, git?: { ref: string; directory: string; revision: string }): Promise<string> {
    const assets = this.store.table('assets')
    const manifest = await skillManifest(join(folder, 'SKILL.md'))
    const digest = await digestBundle(folder)
    if (!digest) throw new Error('Skill is missing')
    const existing = [...assets.entries()].find(([, item]) => item.kind === 'skill' && item.name === manifest.name)?.[1]
    if (existing?.kind === 'skill' && (existing.source !== source || existing.gitDirectory !== git?.directory)) {
      throw new Error('The library already contains a skill of the same name from another source')
    }
    const key = existing?.id ?? randomUUID()
    const destination = join(this.dataDir, 'skills', key, digest)
    await mkdir(this.dataDir, { recursive: true, mode: 0o700 })
    if (await digestBundle(destination) === null) {
      const copied = await saveBundle(folder, destination)
      if (copied.digest !== digest) throw new Error('Source changed during import')
    }
    await assets.put(key, { kind: 'skill', id: key, name: manifest.name, description: manifest.description,
      digest, source, gitRef: git?.ref, gitDirectory: git?.directory, gitRevision: git?.revision })
    return manifest.name
  }
}

function rehydrate(incoming: c.Mcp, original: c.Mcp): c.Mcp {
  const merge = (updated: Record<string, string> | undefined, previous: Record<string, string> | undefined) =>
    updated && Object.fromEntries(Object.entries(updated).map(([k, v]) => [k, v === '[redacted]' && previous?.[k] !== undefined ? previous[k] : v]))
  if (incoming.transport === 'stdio' && original.transport === 'stdio') {
    const preview = c.mcp.parse(mcpDisplay(original))
    const args = preview.transport === 'stdio' && JSON.stringify(incoming.args) === JSON.stringify(preview.args) ? original.args : incoming.args
    return { ...incoming, args, env: merge(incoming.env, original.env) }
  }
  if (incoming.transport === 'http' && original.transport === 'http') {
    return { ...incoming, url: incoming.url === record(mcpDisplay(original)).url ? original.url : incoming.url, headers: merge(incoming.headers, original.headers) }
  }
  return incoming
}

async function probe(spec: c.Mcp, cwd: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12_000)
  const control = signal ? AbortSignal.any([signal, timeout]) : timeout
  const client = new Client({ name: 'dsh-agent-market', version: '0.1.0' })
  const env = (source: Record<string, string> | undefined) => Object.fromEntries(Object.entries(source ?? {}).map(([key, value]) => [key, resolveRefs(value)]))
  const transport = spec.transport === 'stdio' ? new StdioClientTransport({
    command: resolveRefs(spec.command), args: spec.args?.map(resolveRefs), cwd: resolveMcpCwd(spec.cwd, cwd),
    env: { ...Object.fromEntries(Object.entries(cliEnvironment()).filter(([key, value]) => ['path', 'pathExt', 'systemroot', 'comspec', 'home', 'userprofile', 'temp', 'tmp'].some(entry => entry.toLowerCase() === key.toLowerCase()) && typeof value === 'string')) as Record<string, string>, ...env(spec.env) },
    stderr: 'pipe',
  }) : new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: {
    ...env(spec.headers), ...(spec.bearerEnv ? { Authorization: 'Bearer ' + resolveRefs('$' + '{' + spec.bearerEnv + '}') } : {}),
  } } })
  const cancel = () => { void transport.close().catch(() => {}) }
  control.addEventListener('abort', cancel, { once: true })
  try {
    control.throwIfAborted()
    if (transport instanceof StdioClientTransport) transport.stderr?.on('data', () => {})
    await client.connect(transport, { signal: control, timeout: 12_000 })
    const name = client.getServerVersion()?.name
    let suffix = ''
    if (client.getServerCapabilities()?.tools) {
      const tools = await client.listTools(undefined, { signal: control, timeout: 4000 })
      suffix = ' · ' + tools.tools.length + ' tools'
    }
    return 'Connected' + (name ? ' · ' + name : '') + suffix
  } catch {
    throw new Error('MCP connection failed or was cancelled. Check the native configuration and credentials.')
  } finally {
    control.removeEventListener('abort', cancel)
    await client.close().catch(() => {})
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { agentMarketRemote: AgentMarket }
}

export async function apply(ctx: Context) {
  const store = await ctx.storageDomain.open(declarations)
  ctx.effect(() => () => store.close())
  const fiber = ctx.plugin(class extends AgentMarket { constructor(owner: Context) { super(owner, store) } })
  ctx.inject([serviceKey], scope => {
    scope.effect(() => scope.typert.register({
      package: bundleName, face: 'host', schemas: [], model: { services: [], events: [], objects: [] }, invocations: contribution.descriptors,
    }))
  })
  await fiber
}
