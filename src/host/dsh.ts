import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-mcp-manager'
import type {} from '@deepseek-ai/dsh-workspace'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { dirname } from 'node:path'
import { directory, errorText, hash, inside, projectRoot, readText, record, verifyWritePath } from './files.ts'
import { nativeEntries, nativeValue, readMcpDocument, resolveMcpCwd, validProjectDsh, type McpDocument } from './mcp.ts'
import { dshProjectFile, type Roots } from './roots.ts'
import type { MarketStore } from './storage.ts'

function managerEntry(ctx: Context) {
  return ctx.get('configEditor')?.entries().find(entry => entry.options.name === '@deepseek-ai/dsh-mcp-manager')
}

export function readDshUser(ctx: Context): McpDocument | undefined {
  const editor = ctx.get('configEditor')
  const entry = managerEntry(ctx)
  if (!editor || !entry) return
  const entries = record(record(entry.options.config).servers)
  return {
    agent: 'dsh', scope: 'user', path: editor.documentPath, root: dirname(editor.documentPath), entries,
    revision: JSON.stringify(entries), writable: true, version: 1, keys: ['servers'],
    update: (name, value) => {
      const next = { ...entries }
      if (value === undefined) delete next[name]
      else next[name] = value
      return JSON.stringify(next)
    },
  }
}

export function readDshLegacy(ctx: Context): McpDocument[] {
  const editor = ctx.get('configEditor')
  if (!editor) return []
  return editor.entries().flatMap(entry => {
    const raw = record(entry.options.config)
    if (entry.options.name !== '@deepseek-ai/dsh-mcp-client' || typeof raw.serverName !== 'string') return []
    return [{
      agent: 'dsh' as const, scope: 'user' as const, path: editor.documentPath, root: dirname(editor.documentPath),
      revision: null, entries: { [raw.serverName]: raw }, writable: false, version: 1 as const, keys: ['servers'],
      update() { throw new Error('Manage this legacy MCP row in the DSH profile') },
    }]
  })
}

export function dshServerNames(ctx: Context) {
  return new Set([
    ...(ctx.get('mcpManager')?.list().map(item => item.name) ?? []),
    ...Object.keys(readDshUser(ctx)?.entries ?? {}),
    ...readDshLegacy(ctx).flatMap(item => Object.keys(item.entries)),
  ])
}

export async function writeDshUser(ctx: Context, document: McpDocument, after: string) {
  const editor = ctx.get('configEditor')
  const entry = managerEntry(ctx)
  if (!editor || !entry) throw new Error('DSH MCP ConfigEditor is unavailable for this profile')
  await editor.edit(entry, current => {
    if (!isDeepStrictEqual(record(current.servers), document.entries)) throw new Error('DSH profile MCP changed since preview')
    return { ...current, servers: JSON.parse(after) as unknown }
  })
}

interface Mounted { digest: string; fibers: Fiber[] }
export class ProjectMcp {
  private readonly active = new Map<Agent, Mounted>()
  private readonly queues = new Map<Agent, Promise<void>>()
  private readonly live = new Set<Agent>()
  private readonly switching = new Set<Agent>()
  private closed = false
  private clientModule?: Promise<typeof import('@deepseek-ai/dsh-mcp-client')>

  private client() {
    const anchor = this.ctx.get('profileContext')?.installAnchor
    if (!anchor) throw new Error('Project MCP requires a DSH profile runtime')
    // Scope identity lives in the running DSH installation, including its MCP client.
    this.clientModule ??= import(pathToFileURL(createRequire(anchor).resolve('@deepseek-ai/dsh-mcp-client')).href) as Promise<typeof import('@deepseek-ai/dsh-mcp-client')>
    return this.clientModule
  }

  constructor(private readonly ctx: Context, private readonly roots: Roots, private readonly store: MarketStore) {
    ctx.on('agent/created', async ({ agent }) => {
      this.live.add(agent)
      await this.refresh(agent)
      return undefined
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.live.delete(agent)
      void this.refresh(agent)
    })
    ctx.on('working-directory/access', async ({ agent, path, host }, next) => {
      if (!this.live.has(agent) || (path === null && host === undefined)) return next()
      // setHost can change the execution target without changing the local path.
      this.switching.add(agent)
      try {
        await this.enqueue(agent, () => this.unmount(agent))
        return await next()
      } finally {
        this.switching.delete(agent)
        await this.refresh(agent)
      }
    })
    ctx.on('agent/request', async ({ agent }, next) => {
      if (this.live.has(agent)) await this.refresh(agent)
      return next()
    })
    ctx.effect(() => async () => {
      this.closed = true
      this.live.clear()
      await Promise.all([...this.active.keys(), ...this.queues.keys()].map(agent => this.refresh(agent)))
    })
  }

  async authorize(project: string, state: boolean) {
    if (!state) await this.store.table('trusted').delete(project)
    else {
      await verifyWritePath(project, dshProjectFile(project))
      const body = await readText(dshProjectFile(project))
      if (body === null) throw new Error('Publish a DSH project MCP first')
      const doc = await readMcpDocument(this.roots, 'dsh', project, 1)
      for (const entry of nativeEntries(doc)) {
        if (!entry.spec) throw new Error('Unsupported server: ' + entry.name)
        validProjectDsh(entry.spec)
      }
      await this.store.table('trusted').put(project, { digest: hash(body) })
    }
    await this.refreshAll()
  }

  isTrusted(project: string, body: string | null) {
    return body !== null && this.store.table('trusted').get(project)?.digest === hash(body)
  }

  refreshAll() {
    return Promise.all([...this.live].map(agent => this.refresh(agent)))
  }

  private enqueue(agent: Agent, action: () => Promise<void>) {
    const run = (this.queues.get(agent) ?? Promise.resolve()).then(action)
    const clean = run.catch(error => {
      this.ctx.logger.warn('Agent Market project MCP: %s', errorText(error).replace(/https?:\/\/\S+/g, '[URL]'))
    })
    this.queues.set(agent, clean)
    void clean.then(() => { if (this.queues.get(agent) === clean) this.queues.delete(agent) })
    return clean
  }

  private refresh(agent: Agent) {
    return this.enqueue(agent, async () => {
      let next: Awaited<ReturnType<ProjectMcp['resolve']>>
      try { next = this.closed || !this.live.has(agent) || this.switching.has(agent) ? undefined : await this.resolve(agent) }
      catch (error) { await this.unmount(agent); throw error }
      if (!next || this.active.get(agent)?.digest !== next.digest) {
        await this.unmount(agent)
        if (next && this.live.has(agent) && !this.closed) await this.mount(agent, next)
      }
    })
  }

  private async resolve(agent: Agent) {
    const initial = agent.session.header.cwd
    const working = this.ctx.get('workingDirectory')
    if (!working || working.host(agent.session)) return
    const cwd = working.get(agent.session)
    if (!initial || !cwd) return
    const [canonical, current, initialRepo, currentRepo] = await Promise.all([directory(initial), directory(cwd), projectRoot(initial), projectRoot(cwd)])
    const project = [...this.store.table('trusted').entries()]
      .map(([path]) => path)
      .filter(path => inside(path, canonical))
      .sort((left, right) => right.length - left.length)[0]
    if (!project || !inside(project, current) || initialRepo !== currentRepo) return
    await verifyWritePath(project, dshProjectFile(project))
    const doc = await readMcpDocument(this.roots, 'dsh', project, 1)
    if (!this.isTrusted(project, doc.revision)) return
    const global = dshServerNames(this.ctx)
    const entries = nativeEntries(doc).filter(entry => entry.enabled && !global.has(entry.name))
    return { project, entries, digest: hash((doc.revision ?? '') + '\0' + project + '\0' + [...global].sort().join(',')) }
  }

  private async mount(agent: Agent, next: NonNullable<Awaited<ReturnType<ProjectMcp['resolve']>>>) {
    const fibers: Fiber[] = []
    this.active.set(agent, { fibers, digest: next.digest })
    try {
      if (!next.entries.length) return
      const McpClient = await this.client()
      for (const item of next.entries) {
        if (!item.spec) continue
        validProjectDsh(item.spec)
        const converted = nativeValue({ agent: 'dsh', scope: 'user', version: 1 }, item.spec, true, {})
        if (item.spec.transport === 'stdio') converted.cwd = resolveMcpCwd(item.spec.cwd, next.project)
        const fiber = agent.ctx.plugin(McpClient, McpClient.Config({
          serverName: item.name, expandTemplates: true, failOnStartupError: false,
          ...(item.spec.transport === 'stdio' ? { transport: 'stdio' as const, command: item.spec.command, args: item.spec.args, cwd: String(converted.cwd), env: record(converted.env) as Record<string, string> }
            : { transport: 'streamable-http' as const, url: item.spec.url, headers: record(converted.headers) as Record<string, string> }),
        }))
        fibers.push(fiber)
        await fiber
      }
    } catch (error) { await this.unmount(agent); throw error }
  }

  private async unmount(agent: Agent) {
    const active = this.active.get(agent)
    if (!active) return
    this.active.delete(agent)
    await Promise.allSettled(active.fibers.map(fiber => fiber.dispose()))
  }
}
