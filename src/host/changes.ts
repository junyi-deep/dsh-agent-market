import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { unlink } from 'node:fs/promises'
import { agents, type Agent, type Asset, type Preview, type PreviewRequest, type Result } from '../shared/contracts.ts'
import { atomicText, directory, errorText, hash, readText, verifyWritePath } from './files.ts'
import { dshServerNames, writeDshUser, type ProjectMcp } from './dsh.ts'
import { Inventory } from './inventory.ts'
import { inactiveWithoutRemoval, nativeSpec, nativeValue, renderMcp, validProjectDsh } from './mcp.ts'
import { instructions, instructionTarget, skillDirectory, skillSources } from './roots.ts'
import { digestBundle, placeBundle } from './skills.ts'
import type { MarketStore } from './storage.ts'

type Line = Preview['changes'][number]
interface Operation { view: Line; commit?: () => Promise<Result> }
const result = (path: string, status: Result['status'], message?: string): Result => ({ path, status, message })

export class Changes {
  private readonly pending = new Map<string, { expires: number; operations: Operation[] }>()
  private queue = Promise.resolve()
  constructor(
    private readonly ctx: Context, private readonly inventory: Inventory, private readonly store: MarketStore,
    private readonly dataDir: string, private readonly scoped: ProjectMcp,
  ) {}

  async preview(input: PreviewRequest, version: 1 | 2, signal?: AbortSignal): Promise<Preview> {
    const project = input.project ? await directory(input.project) : null
    const base = input.scope === 'project' ? project : null
    if (input.scope === 'project' && !base) throw new Error('Select a project directory')
    const id = randomUUID()
    const operations = new Map<string, Operation>()
    for (const agent of new Set(input.agents)) {
      signal?.throwIfAborted()
      try {
        const change = input.kind === 'mcp' ? await this.mcp(input, agent, base, version, signal)
          : input.kind === 'skill' ? await this.skill(input, agent, base)
            : await this.prompt(input, agent, base, version, signal)
        const old = operations.get(change.view.path)
        if (old) old.view.agents.push(agent)
        else operations.set(change.view.path, change)
      } catch (error) {
        operations.set('error:' + agent, { view: { agents: [agent], path: '', before: '', after: '', label: input.action, error: errorText(error) } })
      }
    }
    if (input.kind !== 'mcp') {
      for (const change of operations.values()) {
        if (!change.view.path) continue
        for (const agent of agents) {
          const match = input.kind === 'prompt'
            ? instructions(this.inventory.roots, agent, base).includes(change.view.path)
            : skillSources(this.inventory.roots, agent, base).includes(dirname(change.view.path))
          if (match && !change.view.agents.includes(agent)) change.view.agents.push(agent)
        }
      }
      const { values } = await this.inventory.collect({ project, scope: input.scope }, version, signal)
      for (const change of operations.values()) {
        if (!change.view.path) continue
        for (const { view } of values) {
          if ((view.path === change.view.path || view.path === join(change.view.path, 'SKILL.md')) && !change.view.agents.includes(view.agent)) {
            change.view.agents.push(view.agent)
          }
        }
      }
    }
    for (const [key, item] of this.pending) if (item.expires < Date.now() || this.pending.size > 39) this.pending.delete(key)
    const expires = Date.now() + 5 * 60_000
    this.pending.set(id, { expires, operations: [...operations.values()] })
    return { id, changes: [...operations.values()].map(change => change.view) }
  }

  apply(id: string, signal?: AbortSignal): Promise<Result[]> {
    const planned = this.pending.get(id)
    this.pending.delete(id)
    if (!planned || planned.expires <= Date.now()) throw new Error('Preview expired. Generate a new preview.')
    const run = this.queue.then(async () => {
      const output: Result[] = []
      for (const [index, { view, commit }] of planned.operations.entries()) {
        signal?.throwIfAborted()
        if (!commit) { output.push(result(view.path || view.agents.join(', '), 'failed', view.error)); continue }
        const key = id + ':' + index
        const entry = { at: Date.now(), path: view.path, expected: hash(view.after) }
        try {
          await this.store.table('operations').put(key, { ...entry, status: 'applying' })
          const value = await commit()
          await this.store.table('operations').put(key, { ...entry, status: 'updated' })
          output.push(value)
        } catch (error) {
          await this.store.table('operations').put(key, { ...entry, status: 'failed' })
          output.push(result(view.path, 'failed', errorText(error)))
        }
      }
      const old = [...this.store.table('operations').entries()].filter(([, entry]) => entry.at < Date.now() - 7 * 24 * 60 * 60_000)
      if (old.length) await this.store.table('operations').deleteMany(old.map(([key]) => key))
      return output
    })
    this.queue = run.then(() => {}, () => {})
    return run
  }

  private asset<K extends Asset['kind']>(id: string, kind: K): Extract<Asset, { kind: K }> {
    const asset = this.store.table('assets').get(id)
    if (!asset || asset.kind !== kind) throw new Error('Resource is missing from the library')
    return asset as Extract<Asset, { kind: K }>
  }

  private async mcp(input: Extract<PreviewRequest, { kind: 'mcp' }>, agent: Agent, base: string | null, version: 1 | 2, signal?: AbortSignal): Promise<Operation> {
    const selected = input.locationId ? await this.inventory.locate(input.locationId, base, version, signal) : undefined
    const doc = (selected && selected.mcp) && selected.view.agent === agent && selected.view.scope === input.scope
      ? selected.mcp.document : await this.inventory.target(agent, base, version, input.name)
    if (!doc?.writable) throw new Error('This source is managed by the original Agent')
    const existing = doc.entries[input.name]
    const noOp = input.action !== 'publish' && existing === undefined
    let value: Record<string, unknown> | undefined
    if (input.action === 'publish') {
      const specification = input.assetId ? this.asset(input.assetId, 'mcp').spec : selected?.mcp?.spec
      if (!specification) throw new Error('Select an MCP definition from the library or the native inventory')
      if (agent === 'dsh' && base) {
        validProjectDsh(specification)
        if (dshServerNames(this.ctx).has(input.name)) {
          throw new Error('A user-level DSH MCP already uses this name')
        }
      }
      value = nativeValue(doc, specification, true, existing)
    } else if ((input.action === 'enable' || input.action === 'disable') && !noOp) {
      if (!inactiveWithoutRemoval(agent)) throw new Error('Manage this MCP switch in the original Agent')
      const enabled = input.action === 'enable'
      if (enabled && agent === 'dsh' && base) {
        if (dshServerNames(this.ctx).has(input.name)) throw new Error('A user-level DSH MCP already uses this name')
        const specification = nativeSpec(existing)
        if (!specification) throw new Error('This MCP declaration is unsupported')
        validProjectDsh(specification)
      }
      value = { ...Object(existing) as Record<string, unknown>, ...(agent === 'opencode' && doc.version === 2 ? { disabled: !enabled } : { enabled }) }
    }
    const dshUser = agent === 'dsh' && !base
    if (!dshUser) await verifyWritePath(doc.root, doc.path)
    const after = noOp ? doc.revision : doc.update(input.name, value)
    const before = renderMcp(existing)
    const rendered = renderMcp(value)
    return {
      view: { agents: [agent], path: doc.path, before, after: rendered, label: input.action },
      commit: async () => {
        if (after === doc.revision || after === null) return result(doc.path, 'unchanged')
        if (dshUser) await writeDshUser(this.ctx, doc, after)
        else {
          await verifyWritePath(doc.root, doc.path)
          await atomicText(doc.path, after, doc.revision)
        }
        if (agent === 'dsh') await this.scoped.refreshAll()
        return result(doc.path, 'updated', agent === 'dsh' && base ? 'Review and enable this project MCP locally' : undefined)
      },
    }
  }

  private async skill(input: Extract<PreviewRequest, { kind: 'skill' }>, agent: Agent, base: string | null): Promise<Operation> {
    const item = this.asset(input.assetId, 'skill')
    const path = join(skillDirectory(this.inventory.roots, agent, base), item.name)
    const root = base ?? dirname(skillDirectory(this.inventory.roots, agent, base))
    await verifyWritePath(root, path)
    const before = await digestBundle(path)
    const recorded = this.store.table('skills').get(path)
    const next = input.action === 'remove' ? null : item.digest
    if (before !== null && before !== next && (!recorded || recorded.digest !== before || recorded.assetId !== item.id)) {
      throw new Error('Existing skill has local changes or belongs to a different source')
    }
    const source = next ? join(this.dataDir, 'skills', item.id, next) : null
    if (source && await digestBundle(source) !== next) throw new Error('Library skill files have changed')
    return {
      view: { agents: [agent], path, before: before ? item.name + '\n' + before : '', after: next ? item.name + '\n' + next : '', label: input.action },
      commit: async () => {
        if (before === next) return result(path, 'unchanged')
        await placeBundle(source, path, root, before, next)
        if (next) await this.store.table('skills').put(path, { digest: next, assetId: item.id })
        else await this.store.table('skills').delete(path)
        return result(path, 'updated')
      },
    }
  }

  private async prompt(input: Extract<PreviewRequest, { kind: 'prompt' }>, agent: Agent, base: string | null, version: 1 | 2, signal?: AbortSignal): Promise<Operation> {
    const item = this.asset(input.assetId, 'prompt')
    const chosen = input.locationId ? await this.inventory.locate(input.locationId, base, version, signal) : undefined
    const path = chosen?.view.agent === agent && chosen.view.scope === input.scope && chosen.view.kind === 'prompt'
      ? chosen.view.path : instructionTarget(this.inventory.roots, agent, base)
    const root = base ?? dirname(path)
    await verifyWritePath(root, path)
    const before = await readText(path, 512_000)
    const previous = this.store.table('prompt_undo').get(path)
    if (input.action === 'undo' && (!previous || before === null || hash(before) !== previous.afterHash)) {
      throw new Error('There is no clean previous change to undo')
    }
    const after = input.action === 'undo' ? previous!.before : input.action === 'replace' ? item.body : applyPrompt(before ?? '', item)
    return {
      view: { agents: [agent], path, before: before ?? '', after: after ?? '', label: input.action },
      commit: async () => {
        if (before === after) return result(path, 'unchanged')
        await verifyWritePath(root, path)
        if (after === null) {
          if (await readText(path) !== before) throw new Error('File changed since preview. Generate a new preview.')
          await unlink(path)
        } else await atomicText(path, after, before)
        if (input.action === 'undo') await this.store.table('prompt_undo').delete(path)
        else await this.store.table('prompt_undo').put(path, { before, afterHash: hash(after!) })
        return result(path, 'updated')
      },
    }
  }
}

export function applyPrompt(existing: string, item: Pick<Extract<Asset, { kind: 'prompt' }>, 'id' | 'body'>) {
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  const start = '<!-- agent-market:' + item.id + ' -->'
  const end = '<!-- /agent-market:' + item.id + ' -->'
  if (item.body.includes(start) || item.body.includes(end)) throw new Error('Template contains its own ownership markers')
  const replacement = start + eol + item.body.replace(/\r?\n/g, eol).trimEnd() + eol + end
  const at = existing.indexOf(start)
  const until = existing.indexOf(end)
  if ((at < 0) !== (until < 0) || (at >= 0 && (until < at || existing.indexOf(start, at + start.length) >= 0 || existing.indexOf(end, until + end.length) >= 0))) {
    throw new Error('Conflicting template markers. Review the instruction file.')
  }
  return at >= 0 ? existing.slice(0, at) + replacement + existing.slice(until + end.length)
    : existing + (existing && !existing.endsWith(eol + eol) ? existing.endsWith(eol) ? eol : eol + eol : '') + replacement + eol
}
