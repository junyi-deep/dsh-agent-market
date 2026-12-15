import { useCallback, useState } from 'react'
import { IconFolderCloseRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { type PluginMutation, type Agent, type Command, type Outcome, type Snapshot } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { useMarketTips } from './tips.ts'
import { Resources } from './resources.tsx'
import { NativeDefinitions } from './native.tsx'
import { NativePlugins } from './plugins.tsx'
import { SessionsView } from './sessions.tsx'
import { agentLabels, Button, Confirm, Dialog, Empty, Feedback, Icon, Input, Search, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

export interface PanelProps {
  remote: MarketRemote
  language?: string
  active?: boolean
  pickDirectory: () => Promise<string | null>
  openSession: (id: string) => void
  openDshPlugins?: () => void
}

const tabs = ['mcp', 'skill', 'plugins', 'prompt', 'commands', 'hooks', 'agents', 'sessions'] as const
type Tab = typeof tabs[number]
type Scope = 'user' | 'project'
const empty: Snapshot = { project: null, workspaces: [], assets: [], locations: [], errors: [], bodySearch: false, projectMcpTrusted: false }
export type Action = (command: Command, refresh?: boolean) => Promise<Outcome | undefined>

export function MarketPanel({ remote, language = 'en', active = true, pickDirectory, openSession, openDshPlugins }: PanelProps) {
  const t: T = (en, zh) => language.startsWith('zh') ? zh : en
  useMarketTips(language.startsWith('zh'))
  const [nativeAgent, setNativeAgent] = useState<Agent>('dsh')
  const [tab, setTab] = useState<Tab>('mcp')
  const [project, setProject] = useState<string | null>(null)
  const [scope, setScope] = useState<Scope>('user')
  const [showProjects, setShowProjects] = useState(false)
  const [projectSearch, setProjectSearch] = useState('')
  const [manualProjects, setManualProjects] = useState<Snapshot['workspaces']>([])
  const [confirmTrust, setConfirmTrust] = useState(false)
  const activeProject = scope === 'project' ? project : null
  const [manual, setManual] = useState(false)
  const [manualPath, setManualPath] = useState('')
  const [revision, setRevision] = useState(0)
  const [status, setStatus] = useState<{ message: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const receive = useCallback(async (signal: AbortSignal) => {
    void revision
    const snapshot = await unwrap(remote.snapshot({ project: activeProject, scope: activeProject ? 'effective' : 'user' }, signal))
    return { ...snapshot, requestedProject: activeProject }
  }, [remote, activeProject, revision])
  const inventory = useRead(active ? receive : null)
  const view = inventory.value ?? empty
  const refresh = () => setRevision(value => value + 1)
  // Keep the RPC and its result alive when the plugin tab unmounts.
  const [job, setJob] = useState<{ text: string; running?: boolean; error?: boolean }>()
  async function runPlugin(input: PluginMutation) {
    if (job?.running) return
    const id = input.id.replace(/(https?:\/\/)[^/@ ]+@/gi, '$1').split(/[?#]/)[0]
    const name = agentLabels[input.agent] + ' · ' + id
    const action = input.action === 'install' ? t('Installing', '正在安装') : t('Updating', '正在更新')
    setJob({ text: action + ' · ' + name, running: true })
    try {
      const result = await unwrap(remote.plugin(input))
      setJob({ text: name + ' · ' + (result.message || t('Completed', '已完成')) })
      refresh()
    } catch (error) {
      setJob({ text: name + ' · ' + showError(error), error: true })
    }
  }
  const changeContext = (next: string | null, view: Scope) => {
    if (busy || confirmTrust) return
    setStatus(undefined)
    setShowProjects(false)
    setScope(view)
    setProject(next)
  }
  const act: Action = async (command, reload = true) => {
    setBusy(true)
    setStatus(undefined)
    try {
      const outcome = await unwrap(remote.command(command))
      if (outcome.message) setStatus({ message: outcome.message })
      if (reload) refresh()
      return outcome
    } catch (error) {
      setStatus({ message: showError(error), error: true })
      return undefined
    } finally { setBusy(false) }
  }
  const sameProject = inventory.value?.requestedProject === activeProject
  const visibleView = sameProject ? { ...view, locations: view.locations.filter(item => item.scope === scope) } : empty
  const title = { mcp: 'MCP', skill: 'Skills', plugins: t('Plugins', '插件'), prompt: t('Prompts', '提示词'), commands: t('Commands', '命令'), hooks: 'Hooks', agents: language.startsWith('zh') ? <span><span className="am-tab-prefix">自定义</span>代理</span> : 'Agents', sessions: t('Sessions', '会话') }
  const pending = scope === 'project' && !activeProject
  const projectOptions = [...new Map([...manualProjects, ...view.workspaces].map(item => [item.path, item])).values()]
  const projectQuery = projectSearch.trim().toLocaleLowerCase()
  const matchingProjects = projectOptions.filter(item => (item.title + ' ' + item.path).toLocaleLowerCase().includes(projectQuery))
  const pickProject = (path: string) => {
    if (!projectOptions.some(item => item.path === path)) {
      const title = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
      setManualProjects(current => [...current, { path, title }])
    }
    changeContext(path, 'project')
    setProjectSearch('')
  }
  const choose = async () => {
    try {
      const next = await pickDirectory()
      if (next) pickProject(next)
      else setManual(true)
    } catch { setManual(true) }
  }

  return <div className="am-page" lang={language}>
    <div className="am-content">
      <header className="am-page-header">
        <div className="am-row">
          <div className="am-heading">
            <h1>Agent Market</h1>
          </div>
          <Button data-am-tip={t('Refresh local configuration', '重新读取本地配置')} variant="outline" type="button" onClick={refresh} disabled={inventory.loading}><Icon kind="refresh" />{t('Refresh', '刷新')}</Button>
        </div>
        <Tabs id="am-scope" label={t('Configuration scope', '配置范围')} value={scope} change={next => changeContext(project, next)}
          options={[{ id: 'user', label: t('User', '用户级') }, { id: 'project', label: t('Project', '项目级') }]} />
      </header>
      <div id="am-scope-panel" role="tabpanel" aria-labelledby={'am-scope-' + scope} className="am-scope" data-collapsed={!!activeProject && !showProjects || undefined} data-project={scope === 'project' || undefined}>
        {scope === 'project' && <aside id="am-project-picker" className="am-projects" aria-label={t('Projects', '项目')}>
          <Search label={t('Search projects', '搜索项目')} value={projectSearch} change={setProjectSearch} />
          <div className="am-actions">
            <Button size="sm" variant="outline" onClick={() => void choose()}>{t('Choose directory', '选择目录')}</Button>
            <Button size="sm" onClick={() => setManual(true)}>{t('Enter path', '输入路径')}</Button>
          </div>
          <ul className="am-project-list">
            {matchingProjects.map(item => {
              const parts = item.path.split(/[\\/]/).filter(Boolean)
              const shortPath = parts.length > 2 ? ['…', ...parts.slice(-2)].join(item.path.includes('\\') ? '\\' : '/') : item.path
              return <li key={item.path}><Button className="am-project-row" aria-current={project === item.path ? 'true' : undefined}
                icon={project === item.path ? <IconFolderOpenOutlineRegular size={16} /> : <IconFolderCloseRegular size={16} />}
                onClick={() => changeContext(item.path, 'project')} aria-label={item.title + ' · ' + item.path} data-am-tip={t('Select project · ', '选择项目 · ') + item.path}>
                <span>{item.title}<small>{shortPath}</small></span></Button></li>
            })}
          </ul>
          {!matchingProjects.length &&
            <p className="am-muted">{projectSearch ? t('No matching projects.', '没有匹配的项目。') : t('No workspaces yet.', '暂无工作区。')}</p>}
        </aside>}
        <div className="am-scope-main">
        {activeProject && <div className="am-project-heading">
          <Button className="am-project-toggle" size="sm" aria-expanded={showProjects} aria-controls="am-project-picker"
            onClick={() => setShowProjects(open => !open)}>{showProjects ? t('Collapse', '收起') : t('Switch project', '切换项目')}</Button>
          <h2>{projectOptions.find(item => item.path === activeProject)?.title ?? activeProject}</h2>
          <span className="am-muted" title={activeProject}>{activeProject}</span>
        </div>}
        {!pending && <div className="am-tabs">
          <Tabs id="am-resources" label={t('Agent Market sections', 'Agent Market 功能')} value={tab}
            options={[{ id: 'mcp', label: title.mcp }, ...tabs.slice(1).map(id => ({ id, label: title[id] }))]}
            change={value => { if (!busy) { setTab(value); setStatus(undefined) } }} />
        </div>}
      {job && <div className="am-job" role={job.error ? 'alert' : 'status'} data-error={job.error}>
        <span>{job.text}</span>
        {!job.running && <Button size="sm" onClick={() => setJob(undefined)}>{t('Dismiss', '关闭')}</Button>}
      </div>}
      {status && <Feedback error={status.error}>{status.message}</Feedback>}
      {inventory.error && <Feedback error>{inventory.error}</Feedback>}
      <div id={pending ? undefined : "am-resources-panel"} role={pending ? undefined : "tabpanel"} aria-labelledby={pending ? undefined : "am-resources-" + tab} className="am-view"><div className="am-list-column">
      {pending ? <Empty>{t('Select a project to view its configuration.', '选择项目后查看该项目的配置。')}</Empty>
        : tab === 'plugins' ? <NativePlugins running={!!job?.running} runPlugin={runPlugin} key={String(project) + scope} remote={remote} project={activeProject} scope={scope} active={active} version={revision} t={t} openDshPlugins={openDshPlugins} />
          : tab === 'commands' || tab === 'hooks' || tab === 'agents' ? <NativeDefinitions
              key={JSON.stringify([scope, activeProject, tab, nativeAgent])} query={{ scope, project: activeProject, agent: nativeAgent, kind: tab }}
              selectAgent={setNativeAgent} remote={remote} active={active} version={revision} refresh={refresh} t={t} openDshPlugins={openDshPlugins} />
          : tab === 'sessions' ? <SessionsView key={activeProject ?? 'user'} remote={remote} project={activeProject} active={active} version={revision} t={t} indexEnabled={view.bodySearch} changeIndex={enabled => act({ action: 'bodySearch', enabled })} openSession={openSession} />
            : <>
              <Resources key={scope + ':' + (activeProject ?? '') + ':' + tab} kind={tab} snapshot={visibleView}
                project={activeProject ? view.project ?? activeProject : null} scope={scope} remote={remote} t={t} pickDirectory={pickDirectory} refresh={refresh}
                loading={inventory.loading || (Boolean(activeProject) && !sameProject && !inventory.error)} />
              {tab === 'mcp' && activeProject && sameProject && visibleView.locations.some(item => item.agent === 'dsh' && item.kind === 'mcp') &&
                <div className="am-trust"><span>{t('Enable DSH project MCP locally', '在本机启用 DSH 项目 MCP')}</span>
                  <Switch label={t('Enable DSH project MCP locally', '在本机启用 DSH 项目 MCP')} checked={view.projectMcpTrusted}
                    disabled={busy || inventory.loading || !!inventory.error} onChange={enabled => {
                      if (enabled) setConfirmTrust(true)
                      else void act({ action: 'trustProjectMcp', project: activeProject, enabled })
                    }} />
                </div>}
            </>}
      </div>
      </div>
        </div>
      </div>
      {manual && <Dialog t={t} title={t('Open project folder', '打开项目目录')} close={() => setManual(false)}>
        <form className="am-form" onSubmit={event => {
          event.preventDefault()
          if (manualPath.trim()) { pickProject(manualPath.trim()); setManual(false); setManualPath('') }
        }}>
          <label><span>{t('Absolute path', '绝对路径')}</span><Input required data-modal-autofocus value={manualPath} onChange={event => setManualPath(event.target.value)} /></label>
          <div className="am-actions am-end"><Button onClick={() => setManual(false)}>{t('Cancel', '取消')}</Button><Button variant="primary" type="submit">{t('Open project', '打开项目')}</Button></div>
        </form>
      </Dialog>}
      {confirmTrust && activeProject && <Confirm t={t} title={t('Allow this project’s MCP commands and endpoints?', '允许此项目的 MCP 命令和网络地址？')}
        label={t('Enable locally', '本机启用')} close={() => setConfirmTrust(false)} confirm={() => void act({ action: 'trustProjectMcp', project: activeProject, enabled: true })} />}
    </div>
  </div>
}
