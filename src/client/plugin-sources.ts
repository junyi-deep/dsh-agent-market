import type { Agent, Plugin } from '../shared/contracts.ts'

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
