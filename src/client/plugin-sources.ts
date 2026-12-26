import type { Agent, Plugin, PluginList } from '../shared/contracts.ts'

export function pluginGroups(agent: Agent, list?: Pick<PluginList, 'entries' | 'sources'>) {
  const groups = new Map<string, Plugin[]>()
  for (const name of list?.sources ?? []) groups.set(name, [])
  for (const item of list?.entries ?? []) {
    const name = pluginSource(agent, item)
    const group = groups.get(name)
    if (group) group.push(item)
    else groups.set(name, [item])
  }
  return groups
}

export function filterPlugins(entries: Plugin[], query: string) {
  const search = query.trim().toLocaleLowerCase()
  if (!search) return entries
  return entries.filter(item => [item.title, item.id, item.source, item.description, item.version]
    .some(field => field?.toLocaleLowerCase().includes(search)))
}

export function pluginSource(agent: Agent, item: Pick<Plugin, 'id' | 'source'>) {
  if (agent === 'pi' || agent === 'opencode') {
    if (item.source === 'Native plugin directory' || /^(file:|[./~]|[a-z]:[\\/])/i.test(item.id)) return 'Local directory'
    if (/^(git[+:@]|https?:|github:)/i.test(item.id)) return 'Git'
    return 'npm'
  }
  if (item.source) return item.source
  if ((agent === 'codex' || agent === 'claude') && item.id.lastIndexOf('@') > 0) return item.id.split('@').at(-1)!
  return ''
}

// Native catalogs can return a writable declaration and a read-only copy
// under the same ID. Bind each update to the actual row we validated.
export function pluginUpdates(entries: Plugin[], report: PluginList | undefined, scope: Plugin['scope']) {
  const checked = new Map(report?.entries.filter(row =>
    row.scope === scope && row.latest && row.installed && row.actions.includes('update')
  ).map(row => [row.id, row]))
  const matches = new Map<Plugin, Plugin>()
  for (const entry of entries) {
    const row = checked.get(entry.id)
    if (!row || !entry.installed || !entry.actions.includes('update') || entry.scope !== scope) continue
    if (row.version && entry.version && row.version !== entry.version) continue
    if (row.path !== entry.path || row.source !== entry.source) continue
    matches.set(entry, row)
    checked.delete(entry.id)
  }
  return matches
}
