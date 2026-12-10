import { join, dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Agent, Mcp } from '../shared/contracts.ts'
import { mcp, name as mcpName } from '../shared/contracts.ts'
import { jsonDocument, jsonEdit, tomlDocument, tomlEntry } from './config-files.ts'
import { readText, record, string } from './files.ts'
import { dshProjectFile, openCodeFile, type Roots, type WriteScope } from './roots.ts'

export interface McpDocument {
  agent: Agent
  scope: WriteScope
  path: string
  root: string
  revision: string | null
  entries: Record<string, unknown>
  version: 1 | 2
  keys: string[]
  writable: boolean
  update(name: string, value: Record<string, unknown> | undefined): string
}
export interface NativeMcp {
  document: McpDocument
  name: string
  spec?: Mcp
  raw: Record<string, unknown>
  enabled: boolean
}

const dollars = '$' + '{'
const reference = /\$\{(?:credential:)?([A-Za-z_][A-Za-z0-9_]*)\}|\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g
function refFor(agent: Agent, key: string): string {
  if (agent === 'opencode') return '{env:' + key + '}'
  return dollars + (agent === 'dsh' ? 'credential:' : '') + key + '}'
}
export function convertRefs(value: string, agent: Agent) {
  return value.replace(reference, (_, a: string | undefined, b: string | undefined) => refFor(agent, a ?? b!))
}
export function resolveRefs(value: string): string {
  return value.replace(reference, (_, a: string | undefined, b: string | undefined) => {
    const key = a ?? b!
    const resolved = process.env[key]
    if (resolved === undefined) throw new Error('Missing environment reference ' + key)
    return resolved
  })
}
function stringFields(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).filter((item): item is [string, string] => typeof item[1] === 'string'))
}
function argsFrom(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string') ? value : undefined
}
const normalized = (entries: Record<string, string>) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.replace(reference, (_, a, b) => dollars + (a ?? b) + '}')]))

export function nativeSpec(input: unknown): Mcp | undefined {
  const data = record(input)
  if (['sse', 'ws', 'sdk'].includes(String(data.type ?? data.transport))) return
  const url = string(data.url)
  const command = Array.isArray(data.command) ? string(data.command[0]) : string(data.command)
  const stdio = command ? {
    transport: 'stdio', command,
    args: argsFrom(Array.isArray(data.command) ? data.command.slice(1) : data.args),
    env: normalized(stringFields(data.env ?? data.environment)),
    cwd: string(data.cwd) || undefined,
  } : undefined
  const http = url ? {
    transport: 'http', url, headers: normalized(stringFields(data.headers ?? data.http_headers)),
    bearerEnv: string(data.bearer_token_env_var ?? data.bearerEnv),
  } : undefined
  const parsed = mcp.safeParse(http ?? stdio)
  return parsed.success ? parsed.data : undefined
}

export function enabled(agent: Agent, input: unknown, version: 1 | 2) {
  const data = record(input)
  return agent === 'opencode' && version === 2 ? data.disabled !== true : data.enabled !== false
}

export function nativeEntries(doc: McpDocument): NativeMcp[] {
  return Object.entries(doc.entries).map(([id, raw]) => ({
    document: doc, name: id, raw: record(raw), enabled: enabled(doc.agent, raw, doc.version), spec: nativeSpec(raw),
  }))
}

export function openCodeVersion(data: Record<string, unknown>, fallback: 1 | 2): 1 | 2 {
  if (Object.hasOwn(record(data.mcp), 'servers') || Array.isArray(data.plugins)) return 2
  if (Object.keys(record(data.mcp)).some(key => record(record(data.mcp)[key]).type !== undefined) || Array.isArray(data.plugin)) return 1
  return fallback
}

export async function readMcpDocument(
  roots: Roots, agent: Agent, project: string | null, fallback: 1 | 2, options: { path?: string; privateClaude?: boolean; readOnly?: boolean } = {},
): Promise<McpDocument> {
  if (agent === 'dsh' && !project) throw new Error('DSH user MCP is managed by ConfigEditor')
  const scope = project ? 'project' : 'user'
  const path = options.path ?? await configPath(roots, agent, project)
  const root = options.privateClaude || options.readOnly ? dirname(path) : project ?? (agent === 'claude' ? dirname(roots.claudeJson) : roots[agent])
  const revision = await readText(path)
  const body = revision ?? ''
  const data = agent === 'codex' ? tomlDocument(body) : jsonDocument(body)
  const version = agent === 'opencode' ? openCodeVersion(data, fallback) : 1
  const keys = agent === 'codex' ? ['mcp_servers'] : agent === 'opencode' ? (version === 2 ? ['mcp', 'servers'] : ['mcp']) : ['mcpServers']
  if (options.privateClaude && project) keys.unshift('projects', project)
  const entries = keys.reduce((value, key) => record(value[key]), data)
  return {
    agent, scope, path, root, revision, entries, version, keys, writable: !options.readOnly,
    update: (name, value) => agent === 'codex' ? tomlEntry(body, keys[0]!, name, value) : jsonEdit(body, [...keys, name], value),
  }
}

async function configPath(roots: Roots, agent: Agent, project: string | null) {
  switch (agent) {
    case 'dsh': return dshProjectFile(project!)
    case 'claude': return project ? join(project, '.mcp.json') : roots.claudeJson
    case 'codex': return join(project ? join(project, '.codex') : roots.codex, 'config.toml')
    case 'opencode': return openCodeFile(roots, project)
    case 'pi': return join(project ? join(project, '.pi') : roots.pi, 'mcp.json')
  }
}

export const inactiveWithoutRemoval = (agent: Agent) => agent !== 'claude'
export function nativeValue(doc: Pick<McpDocument, 'agent' | 'version' | 'scope'>, spec: Mcp, active: boolean, existing: unknown): Record<string, unknown> {
  const ag = doc.agent
  const preserve = { ...record(existing) }
  for (const key of ['type', 'transport', 'command', 'args', 'env', 'environment', 'cwd', 'url', 'headers', 'http_headers', 'bearer_token_env_var', 'bearerEnv', 'enabled', 'disabled']) {
    delete preserve[key]
  }
  const mapped = (source: Record<string, string> | undefined) =>
    Object.fromEntries(Object.entries(source ?? {}).map(([key, value]) => [key, convertRefs(value, ag)]))
  if (!active && ag === 'claude') throw new Error('Disable this server in Claude Code, or remove its declaration')
  const state = ag === 'claude' || active ? {} : ag === 'opencode' && doc.version === 2 ? { disabled: true } : { enabled: false }
  const binding = ag === 'dsh' && doc.scope === 'user'
  if (spec.transport === 'stdio') {
    const args = spec.args ?? []
    let env = mapped(spec.env)
    if (ag === 'codex') {
      const toInherit = new Set(argsFrom(preserve.env_vars) ?? [])
      for (const [key, value] of Object.entries(env)) {
        if (value === refFor('codex', key)) { toInherit.add(key); delete env[key] }
        else if (value.includes(dollars)) throw new Error('Codex can inherit same-name environment variables. Adjust ' + key + ' in the Codex target.')
      }
      if (toInherit.size) preserve.env_vars = [...toInherit]
    }
    const cwd = spec.cwd ? { cwd: spec.cwd } : {}
    if (ag === 'opencode') return { ...preserve, type: 'local', command: [spec.command, ...args], ...cwd, ...(Object.keys(env).length ? { environment: env } : {}), ...state }
    return {
      ...preserve, ...(binding ? { transport: 'stdio' } : {}),
      command: spec.command, ...(args.length ? { args } : {}), ...cwd,
      ...(Object.keys(env).length ? { env } : {}), ...state,
    }
  }
  const headers = mapped(spec.headers)
  if (spec.bearerEnv && ag !== 'codex') headers.Authorization = 'Bearer ' + refFor(ag, spec.bearerEnv)
  let auth: Record<string, unknown> = Object.keys(headers).length ? { headers } : {}
  if (ag === 'codex') {
    const refs = { ...stringFields(preserve.env_http_headers) }
    let bearer = spec.bearerEnv
    for (const [key, value] of Object.entries(headers)) {
      const match = /^\$\{([A-Za-z_]\w*)\}$/.exec(value)
      const bearerMatch = /^Bearer \$\{([A-Za-z_]\w*)\}$/i.exec(value)
      if (match?.[1]) { refs[key] = match[1]; delete headers[key] }
      else if (key.toLowerCase() === 'authorization' && bearerMatch?.[1]) { bearer = bearerMatch[1]; delete headers[key] }
      else if (value.includes(dollars)) throw new Error('Codex requires a direct environment reference for an HTTP header')
    }
    delete preserve.env_http_headers
    auth = { ...(Object.keys(headers).length ? { http_headers: headers } : {}), ...(Object.keys(refs).length ? { env_http_headers: refs } : {}), ...(bearer ? { bearer_token_env_var: bearer } : {}) }
  }
  const type = binding ? { transport: 'streamable-http' } : ag === 'opencode' ? { type: 'remote' } : ag === 'claude' ? { type: 'http' } : {}
  return { ...preserve, ...type, url: spec.url, ...auth, ...state }
}

export function validProjectDsh(spec: Mcp): void {
  const values = Object.values(spec.transport === 'stdio' ? spec.env ?? {} : spec.headers ?? {})
  if (values.some(value => !/^(?:Bearer )?\$\{(?:credential:)?[A-Za-z_][A-Za-z0-9_]*\}$/.test(value))) {
    throw new Error('DSH project MCP environment and headers require environment references such as ' + dollars + 'TOKEN}')
  }
  if (spec.transport === 'http') {
    const url = new URL(spec.url)
    if (url.username || url.password || url.search || url.hash) throw new Error('Keep credentials out of project MCP URLs')
  }
}

export function importMcpText(body: string): Array<{ name: string; spec: Mcp }> {
  const source = body.trim()
  const json = source.startsWith('{') || source.startsWith('//') || source.startsWith('/*')
  const data = json ? jsonDocument(source) : tomlDocument(source)
  const open = record(data.mcp)
  const candidates = record(data.mcpServers ?? data.mcp_servers ?? open.servers ?? data.mcp ?? data)
  const converted = Object.entries(candidates).map(([name, data]) => ({ name: mcpName.parse(name), spec: nativeSpec(data) }))
  if (!converted.length) throw new Error('No MCP servers found')
  const unsupported = converted.filter(item => item.spec === undefined).map(item => item.name)
  if (unsupported.length) throw new Error('Unsupported MCP entries: ' + unsupported.join(', '))
  return converted as Array<{ name: string; spec: Mcp }>
}

const secretKey = /secret|token|password|credential|authorization|api.?key/i
function safeUrl(value: string) {
  try { const url = new URL(value); return url.origin + url.pathname + (url.search ? '?[redacted]' : '') }
  catch { return '[invalid URL]' }
}
export function mcpDisplay(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    if (key === 'url') return safeUrl(value)
    if (secretKey.test(key) && !/^\$\{(?:credential:)?[\w]+\}$/.test(value)) return '[redacted]'
    return value.replace(/(bearer\s+)[^\s]+/gi, '$1[redacted]')
  }
  if (Array.isArray(value)) {
    let nextSecret = false
    return value.map(item => {
      const previous = nextSecret
      nextSecret = typeof item === 'string' && item.startsWith('-') && secretKey.test(item) && !item.includes('=')
      return previous ? '[redacted]' : typeof item === 'string' && item.startsWith('-') && secretKey.test(item) && item.includes('=')
        ? item.split('=')[0] + '=[redacted]' : mcpDisplay(item, key)
    })
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([field, entry]) => {
      if (['headers', 'http_headers', 'env', 'environment'].includes(field)) {
        return [field, Object.fromEntries(Object.entries(record(entry)).map(([k, v]) => [k, typeof v === 'string' && /^\$\{(?:credential:)?\w+\}$/.test(v) ? v : '[redacted]']))]
      }
      return [field, mcpDisplay(entry, field)]
    }))
  }
  return value
}

export const renderMcp = (entry: unknown) => entry === undefined ? '' : JSON.stringify(mcpDisplay(entry), null, 2)
function portable(spec: Mcp | undefined) {
  if (!spec) return
  return spec.transport === 'stdio' ? { ...spec, args: spec.args ?? [], env: spec.env ?? {}, cwd: spec.cwd || undefined }
    : { ...spec, headers: spec.headers ?? {} }
}
export const sameMcp = (a: Mcp | undefined, b: Mcp | undefined) => isDeepStrictEqual(portable(a), portable(b))
export const resolveMcpCwd = (value: string | undefined, base: string) => value ? resolve(base, resolveRefs(value)) : base
