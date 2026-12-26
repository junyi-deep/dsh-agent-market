import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-plugin-manager'
import { isAbsolute, join, resolve } from 'node:path'
import { gt, valid } from 'semver'
import type { Plugin, PluginList, PluginRequest } from '../shared/contracts.ts'
import { jsonDocument } from './config-files.ts'
import { entries, readText, record, string, verifyWritePath } from './files.ts'
import type { Roots } from './roots.ts'

type Catalog = Record<string, unknown>
type Reader = (url: string, signal?: AbortSignal) => Promise<Catalog>
const rows = (value: unknown) => Array.isArray(value) ? value.map(record) : []
const readJson = async (path: string) => jsonDocument(await readText(path) ?? '')
const github = (value: unknown) => string(value)?.includes('..') ? undefined : string(value)?.match(/^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1]
const isId = (value: string) => /^[\w-][\w.-]*$/.test(value) && !value.endsWith('.')
const download: Reader = async (url, signal) => {
  const timeout = AbortSignal.timeout(12_000)
  const response = await fetch(url, { redirect: 'error', headers: { Accept: 'application/vnd.github.raw+json' }, signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  if (!response.ok || !response.body) throw new Error('Catalog unavailable')
  const reader = response.body.getReader()
  const bytes: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.length
    if (size > 8_000_000) { await reader.cancel(); throw new Error('Catalog too large') }
    bytes.push(value)
  }
  return record(JSON.parse(Buffer.concat(bytes).toString('utf8')))
}

async function head(root: string) {
  const ref = (await readText(join(root, '.git/HEAD')))?.trim()
  if (!ref?.startsWith('ref: ')) return ref
  const name = ref.slice(5)
  if (!/^refs\/heads\/[\w./-]+$/.test(name) || name.includes('..')) return
  return (await readText(join(root, '.git', name)))?.trim() ??
    (await readText(join(root, '.git/packed-refs')))?.split('\n').find(line => line.endsWith(' ' + name))?.split(' ')[0]
}

async function codexVersion(roots: Roots, id: string) {
  const [name, market] = id.split('@')
  if (!name || !market || !isId(name) || !isId(market)) return
  const versions = (await entries(join(roots.codex, 'plugins/cache', market, name))).filter(entry => entry.isDirectory() && valid(entry.name))
  return versions.length === 1 ? versions[0]?.name : undefined
}

async function limited<T>(items: T[], task: (item: T) => Promise<void>, signal?: AbortSignal) {
  const queue = items.values()
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const item of queue) {
      signal?.throwIfAborted()
      try { await task(item) } catch { signal?.throwIfAborted() }
    }
  }))
}

function manifestReader(root: string, repo: string | undefined, ref: string | undefined, get: Reader, signal?: AbortSignal) {
  return async (file: string) => {
    const parts = file.replace(/^\.\//, '').split('/').filter(Boolean)
    if (parts.some(p => p === '..' || p === '.' || p.includes('\\') || p.includes(':'))) return {}
    if (repo && ref) {
      const path = parts.map(encodeURIComponent).join('/')
      return get('https://api.github.com/repos/' + repo + '/contents/' + path + '?ref=' + encodeURIComponent(ref), signal)
    }
    const path = resolve(root, ...parts)
    await verifyWritePath(root, path)
    return readJson(path)
  }
}

// The CLI can omit installed plugins from "available". Compare the actual
// marketplace entry and its manifest, without refreshing the installed checkout.
async function marketCatalog(root: string, agent: 'claude' | 'codex', repo: string | undefined,
  ref: string | undefined, get: Reader, signal?: AbortSignal) {
  const read = manifestReader(root, repo, ref, get, signal)
  const paths = agent === 'claude' ? ['.claude-plugin/marketplace.json'] : ['.agents/plugins/marketplace.json', '.claude-plugin/marketplace.json']
  for (const path of paths) {
    const catalog = await read(path).catch(() => undefined)
    if (!catalog?.plugins) continue
    const plugins = rows(catalog.plugins)
    return async (name: string) => {
      const entry = plugins.find(row => row.name === name)
      if (!entry) return
      const version = string(entry.version)
      if (valid(version)) return version
      const src = record(entry.source)
      const local = string(entry.source) ?? (src.source === 'local' ? string(src.path) : undefined)
      const remote = src.source === 'github' ? github(src.repo) : github(src.url)
      if (!local && !remote) return
      const load = remote ? manifestReader(root, remote, string(src.sha) ?? string(src.ref) ?? 'HEAD', get, signal) : read
      const folder = (local ?? string(src.path) ?? '').replace(/^\.(?:\/|$)/, '')
      const manifests = agent === 'claude' ? ['.claude-plugin/plugin.json'] : ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json']
      for (const file of manifests) {
        const metadata = await load(folder + '/' + file).catch(() => undefined)
        if (metadata?.version) return string(metadata.version)
      }
    }
  }
  throw new Error('No marketplace manifest')
}

export async function checkPluginUpdates(ctx: Context, roots: Roots, request: PluginRequest, list: PluginList,
  catalogs: Catalog[], signal?: AbortSignal, get: Reader = download) {
  const { agent } = request
  const pending = list.entries.filter(row => row.installed && row.actions.includes('update'))
  const result = { markets: [] as string[], unverified: catalogs.length, checked: 0, unknown: 0 }
  const compared = new Set<Plugin>()
  const compare = (item: Plugin, version: string | undefined) => {
    if (!valid(item.version) || !valid(version)) return
    if (gt(version!, item.version!)) item.latest = version
    compared.add(item)
  }
  if (agent === 'claude' || agent === 'codex') {
    const known = agent === 'claude' ? await readJson(join(roots.claude, 'plugins/known_marketplaces.json')).catch(() => ({} as Catalog)) : {} as Catalog
    await limited(catalogs, async catalog => {
      const name = string(catalog.name)
      if (!name) return
      const info = record(known[name])
      const origin = record(info.source)
      const location = string(catalog.installLocation ?? catalog.root ?? info.installLocation)
      if (!location || !isAbsolute(location)) return
      const root = resolve(location)
      const meta = agent === 'codex' ? await readJson(join(root, '.codex-marketplace-install.json')) : {} as Catalog
      const src = record(catalog.marketplaceSource)
      const repo = github(origin.repo ?? origin.url ?? catalog.repo ?? catalog.url ?? (src.sourceType === 'git' ? src.source : meta.source))
      let sha: string | undefined
      if (repo) {
        const ref = string(origin.ref ?? catalog.ref ?? meta.ref_name) || 'HEAD'
        const remote = await get('https://api.github.com/repos/' + repo + '/commits/' + encodeURIComponent(ref), signal)
        sha = string(remote.sha)
        if (!sha || !/^[a-f0-9]{40}$/i.test(sha)) throw new Error('No revision')
        const current = string(meta.revision) ?? await head(root)
        if (current && /^[a-f0-9]{40}$/i.test(current)) {
          result.unverified--
          if (current !== sha) result.markets.push(name)
        }
      }
      if (!repo && (src.sourceType === 'local' || catalog.source === 'directory')) result.unverified--
      const installed = pending.filter(item => item.id.endsWith('@' + name))
      if (!installed.length) return
      const lookup = await marketCatalog(root, agent, repo, sha, get, signal)
      await limited(installed, async item => {
        if (agent === 'codex' && !item.version) item.version = await codexVersion(roots, item.id)
        compare(item, await lookup(item.id.split('@')[0]!))
      }, signal)
    }, signal)
  } else {
    await limited(pending, async item => {
      if (agent === 'dsh') {
        const versions = await ctx.get('pluginManager')?.listVersions(item.id, {}, signal)
        if (versions?.status !== 'listed') return
        const newest = versions.versions.find(v => v.bundle && !v.incompatible && !v.deprecated && !v.prerelease)
        compare(item, newest?.version ?? versions.installed)
        return
      }
      const match = /^(?:npm:)?((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:@([^/]+))?$/.exec(item.id)
      if (!match || agent === 'pi' && !item.id.startsWith('npm:')) return
      const name = match[1]!
      const root = item.scope === 'project' && request.project ? join(request.project, '.' + agent) : roots[agent]
      if (valid(match[2])) item.version = match[2]
      else {
        const path = join(root, ...(agent === 'pi' ? ['npm'] : []), 'node_modules', name, 'package.json')
        await verifyWritePath(root, path)
        item.version = string((await readJson(path)).version)
      }
      if (valid(item.version)) compare(item, string((await get('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest', signal)).version))
    }, signal)
  }
  signal?.throwIfAborted()
  result.checked = compared.size
  result.unknown = pending.length - compared.size
  list.updates = result
  return list
}
