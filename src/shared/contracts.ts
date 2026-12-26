import { z } from 'zod'

export const agents = ['dsh', 'claude', 'codex', 'opencode', 'pi'] as const
export const agent = z.enum(agents)
export type Agent = z.infer<typeof agent>
export const scope = z.enum(['user', 'project', 'effective'])
export const writeScope = z.enum(['user', 'project'])
export const pathText = z.string().min(1).max(4096)
export const project = pathText.nullable()
export const selection = z.strictObject({ project, scope })
export type Selection = z.infer<typeof selection>
export const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
  .refine(value => !['constructor', 'prototype', '__proto__'].includes(value), 'Reserved name')
export const text = z.string().max(512_000)
const fields = z.record(z.string().max(240), z.string().max(16_384)).optional()
export const mcp = z.discriminatedUnion('transport', [
  z.strictObject({
    transport: z.literal('stdio'), command: z.string().min(1).max(4096),
    args: z.array(z.string().max(8192)).max(128).optional(), env: fields, cwd: pathText.optional(),
  }),
  z.strictObject({
    transport: z.literal('http'), url: z.url({ protocol: /^https?$/ }).max(8192), headers: fields,
    bearerEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
  }),
])
const recordScope = { project: project.optional() }
export const asset = z.discriminatedUnion('kind', [
  z.strictObject({ ...recordScope, kind: z.literal('mcp'), id: z.string(), name, spec: mcp }),
  z.strictObject({ ...recordScope, kind: z.literal('skill'), id: z.string(), name, description: z.string(), source: z.string(), digest: z.string(), gitRef: z.string().optional(), gitDirectory: z.string().optional(), gitRevision: z.string().optional() }),
  z.strictObject({ ...recordScope, kind: z.literal('prompt'), id: z.string(), name: z.string().min(1).max(160), body: text }),
])
export type Mcp = z.infer<typeof mcp>
export type Asset = z.infer<typeof asset>
export const location = z.object({
  id: z.string(), agent, scope: writeScope, path: z.string(), name: z.string(), kind: z.enum(['mcp', 'skill', 'prompt']),
  status: z.enum(['configured', 'disabled', 'inherited', 'overridden', 'pending', 'unsupported']),
  description: z.string().optional(), assetId: z.string().optional(), active: z.boolean().optional(),
  backup: pathText.optional(), direct: z.boolean().optional(), managed: z.boolean().optional(), link: z.string().optional(),
  runtime: z.string().optional(), conflict: z.boolean().optional(), writable: z.boolean().optional(),
})
export type Location = z.infer<typeof location>
export const workspace = z.object({ path: z.string(), title: z.string() })
export const snapshot = z.object({
  project, workspaces: z.array(workspace), locations: z.array(location), assets: z.array(asset),
  errors: z.array(z.object({ agent, message: z.string() })), bodySearch: z.boolean(),
  projectMcpTrusted: z.boolean(),
})
export type Snapshot = z.infer<typeof snapshot>
export const targets = z.array(agent).min(1).max(5)
const previewBase = { project, scope: writeScope, agents: targets }
export const previewRequest = z.discriminatedUnion('kind', [
  z.strictObject({ ...previewBase, kind: z.literal('mcp'), name, assetId: z.string().optional(), locationId: z.string().optional(), draft: mcp.optional(), action: z.enum(['publish', 'enable', 'disable', 'remove']) }),
  z.strictObject({ ...previewBase, kind: z.literal('skill'), assetId: z.string(), locationIds: z.array(z.string()).optional(), shared: z.boolean().optional(), resync: z.boolean().optional(), action: z.enum(['publish', 'remove']) }),
  z.strictObject({ ...previewBase, kind: z.literal('prompt'), assetId: z.string(), draft: text.optional(), action: z.enum(['apply', 'remove', 'replace', 'undo']), locationId: z.string().optional() }),
])
export type PreviewRequest = z.infer<typeof previewRequest>
export const change = z.object({
  agents: targets, path: z.string(), before: z.string(), after: z.string(), label: z.string(), error: z.string().optional(),
})
export const preview = z.object({ id: z.string(), changes: z.array(change) })
export type Preview = z.infer<typeof preview>
export const result = z.object({ path: z.string(), status: z.enum(['updated', 'unchanged', 'failed']), message: z.string().optional() })
export type Result = z.infer<typeof result>
const skillCheck = z.object({
  id: z.string(), status: z.enum(['available', 'current', 'failed']), message: z.string().optional(),
  revision: z.string().optional(), token: z.string().optional(), paths: z.array(pathText),
})
export type SkillCheck = z.infer<typeof skillCheck>
export const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('resolveProject'), project: pathText }),
  z.strictObject({ ...recordScope, action: z.literal('saveMcp'), id: z.string().optional(), name, spec: mcp }),
  z.strictObject({ ...recordScope, action: z.literal('importText'), body: text, overwrite: z.boolean() }),
  z.strictObject({ action: z.literal('importNative'), id: z.string(), project }),
  z.strictObject({ ...recordScope, action: z.literal('importSkill'), path: pathText }),
  z.strictObject({ ...recordScope, action: z.literal('gitSkill'), url: z.string().max(2048), ref: z.string().max(255), directory: z.string().max(512) }),
  z.strictObject({ action: z.literal('skillDigests'), project, ids: z.array(z.string()).max(100) }),
  z.strictObject({ action: z.literal('checkSkills'), ids: z.array(z.string()).max(1000) }),
  z.strictObject({ action: z.literal('updateSkill'), id: z.string(), token: z.string().length(64) }),
  z.strictObject({ ...recordScope, action: z.literal('savePrompt'), id: z.string().optional(), title: z.string().trim().min(1).max(160), body: text }),
  z.strictObject({ action: z.literal('deleteAsset'), id: z.string() }),
  z.strictObject({ action: z.literal('openResource'), project, assetId: z.string().optional(), locationId: z.string().optional(), folder: z.boolean() }),
  z.strictObject({ action: z.literal('inspect'), id: z.string(), project }),
  z.strictObject({ action: z.literal('testMcp'), project, assetId: z.string().optional(), locationId: z.string().optional() }),
  z.strictObject({ action: z.literal('trustProjectMcp'), project: pathText, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('bodySearch'), enabled: z.boolean() }),
  z.strictObject({ action: z.literal('resumeSession'), key: z.string().max(128) }),
  z.strictObject({ action: z.literal('exportSession'), key: z.string().max(128), offset: z.int().nonnegative() }),
  z.strictObject({ action: z.literal('apply'), id: z.string() }),
])
export type Command = z.infer<typeof command>
export const outcome = z.object({
  skillDirectories: z.array(z.string().max(512)).optional(),
  digests: z.record(z.string(), z.string()).optional(),
  skills: z.array(skillCheck).optional(),
  message: z.string().optional(), body: z.string().optional(), id: z.string().optional(), next: z.number().nullable().optional(), results: z.array(result).optional(),
})
export type Outcome = z.infer<typeof outcome>
export const plugin = z.object({
  latest: z.string().optional(),
  description: z.string().optional(),
  id: z.string(), title: z.string(), source: z.string().optional(), version: z.string().optional(),
  enabled: z.boolean(), installed: z.boolean(), scope: writeScope, path: z.string().optional(),
  actions: z.array(z.enum(['install', 'remove', 'enable', 'disable', 'update'])),
})
export const pluginRequest = z.strictObject({ agent, project, scope, discovery: z.boolean(), check: z.boolean().optional() })
export const pluginList = z.object({
  updates: z.object({ markets: z.array(z.string()), unverified: z.number(), checked: z.number(), unknown: z.number() }).optional(),
  entries: z.array(plugin), installed: z.boolean(), installable: z.boolean(), sources: z.array(z.string()), message: z.string().optional(),
})
export const pluginMutation = z.strictObject({
  agent, project, scope: writeScope, id: z.string().min(1).max(1024),
  action: z.enum(['install', 'remove', 'enable', 'disable', 'update', 'addSource', 'removeSource', 'refreshSource']),
  version: z.string().max(100).optional(),
  approveProject: z.boolean().optional(),
})
export const session = z.object({
  key: z.string(), id: z.string(), agent, title: z.string(), summary: z.string(), cwd: z.string().nullable(),
  updatedAt: z.number(), archived: z.boolean().nullable(),
})
export const sessionQuery = z.strictObject({
  agent: agent.nullable(), project, query: z.string().max(512), archive: z.enum(['all', 'active', 'archived']), offset: z.int().nonnegative(), refresh: z.boolean(), byProject: z.boolean().optional(), directory: project.optional(),
})
export const sessionList = z.object({
  items: z.array(session), projects: z.array(z.object({ path: project, count: z.int().positive() })), selectedProject: project.optional(), next: z.number().nullable(), bodySearch: z.boolean(),
  errors: z.array(z.object({ agent, message: z.string() })),
})
export const sessionKey = z.strictObject({ key: z.string().min(1).max(128) })
export const message = z.object({ role: z.enum(['user', 'assistant', 'tool', 'change', 'system']), text: z.string(), label: z.string().optional() })
export const transcript = z.object({
  session, messages: z.array(message), command: z.string().nullable(), nativeId: z.string().nullable(),
  markdown: z.string(), truncated: z.boolean(), canLaunch: z.boolean(),
})
export type Plugin = z.infer<typeof plugin>
export type PluginRequest = z.infer<typeof pluginRequest>
export type PluginMutation = z.infer<typeof pluginMutation>
export type PluginList = z.infer<typeof pluginList>
export type Session = z.infer<typeof session>
export type SessionQuery = z.infer<typeof sessionQuery>
export type SessionList = z.infer<typeof sessionList>
export type Message = z.infer<typeof message>
export type Transcript = z.infer<typeof transcript>

export const nativeKind = z.enum(['commands', 'hooks', 'agents'])
export const nativeQuery = z.strictObject({ agent, kind: nativeKind, project, scope: writeScope })
export const nativeTarget = nativeQuery.extend({ file: pathText })
export const nativeWrite = nativeTarget.extend({
  revision: z.string().length(64).nullable(), body: text.nullable(),
})
export const nativeDocument = z.object({ path: pathText, revision: z.string().nullable(), body: text })
export const nativeEntry = z.object({
  name: z.string(), source: z.string(), detail: z.string(),
  format: z.enum(['markdown', 'toml', 'json', 'runtime', 'extension', 'preset', 'bridge', 'skill', 'reference']),
  file: pathText.optional(),
})
export const nativeList = z.object({
  entries: z.array(nativeEntry), errors: z.array(z.string()),
  folder: pathText.optional(), suffix: z.enum(['.md', '.toml']).optional(),
  hookFiles: z.array(z.object({ file: pathText, path: pathText })),
})
export type NativeQuery = z.infer<typeof nativeQuery>
export type NativeTarget = z.infer<typeof nativeTarget>
export type NativeWrite = z.infer<typeof nativeWrite>
export type NativeDocument = z.infer<typeof nativeDocument>
export type NativeEntry = z.infer<typeof nativeEntry>
export type NativeList = z.infer<typeof nativeList>
