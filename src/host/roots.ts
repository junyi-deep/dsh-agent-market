import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { Agent } from '../shared/contracts.ts'
import { readText } from './files.ts'

export type Roots = ReturnType<typeof getRoots>
export type WriteScope = 'user' | 'project'

export function getRoots(env = process.env, home = homedir()) {
  const from = (key: string, fallback: string) => env[key] && isAbsolute(env[key]) ? resolve(env[key]) : fallback
  const config = from('XDG_CONFIG_HOME', join(home, '.config'))
  const shared = from('DSH_AGENTS_HOME', join(home, '.agents'))
  return {
    home,
    shared,
    dsh: from('DSH_HOME', join(home, '.dsh')),
    claude: from('CLAUDE_CONFIG_DIR', join(home, '.claude')),
    claudeJson: env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) ? join(env.CLAUDE_CONFIG_DIR, '.claude.json') : join(home, '.claude.json'),
    codex: from('CODEX_HOME', join(home, '.codex')),
    opencode: from('OPENCODE_CONFIG_DIR', join(config, 'opencode')),
    openConfig: env.OPENCODE_CONFIG && isAbsolute(env.OPENCODE_CONFIG) ? resolve(env.OPENCODE_CONFIG) : undefined,
    openData: join(from('XDG_DATA_HOME', join(home, '.local', 'share')), 'opencode'),
    pi: from('PI_CODING_AGENT_DIR', join(home, '.pi', 'agent')),
  }
}

export async function openCodeFile(roots: Roots, project: string | null) {
  const base = project ?? roots.opencode
  const locations = ['opencode.jsonc', 'opencode.json'].map(file => join(base, file))
  if (project) locations.push(join(base, '.opencode', 'opencode.jsonc'), join(base, '.opencode', 'opencode.json'))
  for (const path of locations) if (await readText(path) !== null) return path
  return locations[0]!
}

export function skillDirectory(roots: Roots, agent: Agent, project: string | null): string {
  if (project) return join(project, { dsh: '.dsh', claude: '.claude', codex: '.agents', opencode: '.opencode', pi: '.pi' }[agent], 'skills')
  return join(agent === 'codex' ? roots.home + '/.agents' : roots[agent], 'skills')
}

export function skillSources(roots: Roots, agent: Agent, project: string | null): string[] {
  const result = [skillDirectory(roots, agent, project)]
  const shared = project ? join(project, '.agents', 'skills') : join(roots.shared, 'skills')
  if (agent !== 'claude' && agent !== 'codex') result.push(shared)
  if (agent === 'opencode') result.push(project ? join(project, '.claude', 'skills') : join(roots.claude, 'skills'))
  if (agent === 'codex' && !project) result.push(join(roots.codex, 'skills'))
  return [...new Set(result)]
}

export function instructions(roots: Roots, agent: Agent, project: string | null): string[] {
  if (project) {
    if (agent === 'claude') return ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].map(file => join(project, file))
    if (agent === 'codex') return ['AGENTS.override.md', 'AGENTS.md'].map(file => join(project, file))
    if (agent === 'dsh') return ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md'].map(file => join(project, file))
    return [join(project, 'AGENTS.md'), join(project, 'CLAUDE.md')]
  }
  if (agent === 'dsh') return [join(roots.dsh, 'AGENTS.md'), join(roots.shared, 'AGENTS.md')]
  if (agent === 'claude') return [join(roots.claude, 'CLAUDE.md')]
  if (agent === 'codex') return [join(roots.codex, 'AGENTS.override.md'), join(roots.codex, 'AGENTS.md')]
  return [join(roots[agent], 'AGENTS.md')]
}

export function instructionTarget(roots: Roots, agent: Agent, project: string | null): string {
  return join(project ?? roots[agent], agent === 'claude' ? 'CLAUDE.md' : 'AGENTS.md')
}

export function dshProjectFile(project: string): string {
  return join(project, '.dsh', 'agent-market', 'mcp.json')
}
