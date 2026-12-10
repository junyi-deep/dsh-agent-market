import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconFolderCloseRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { agents, type Asset, type Command, type Location, type Outcome, type PreviewRequest, type Snapshot } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AssetForm, Publish, type FormKind } from './forms.tsx'
import { NativePlugins } from './plugins.tsx'
import { SessionsView } from './sessions.tsx'
import { AgentLabel, Button, Confirm, Dialog, EffectiveMark, Empty, Feedback, Icon, Input, Search, Select, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

export interface PanelProps {
  remote: MarketRemote
  language?: string
  active?: boolean
  pickDirectory: () => Promise<string | null>
  openSession: (id: string) => void
  openDshPlugins?: () => void
}

type Tab = 'mcp' | 'skill' | 'plugins' | 'prompt' | 'sessions'
const tabs = ['mcp', 'skill', 'plugins', 'prompt', 'sessions'] as const
type Scope = 'user' | 'project'
const empty: Snapshot = { project: null, workspaces: [], assets: [], locations: [], errors: [], bodySearch: false, projectMcpTrusted: false }
export type Action = (command: Command, refresh?: boolean) => Promise<Outcome | undefined>
export type Publisher = { input: PreviewRequest; title: string }

export function MarketPanel({ remote, language = 'en', active = true, pickDirectory, openSession, openDshPlugins }: PanelProps) {
  const t: T = (en, zh) => language.startsWith('zh') ? zh : en
  const [tab, setTab] = useState<Tab>('mcp')
  const [project, setProject] = useState<string | null>(null)
  const [scope, setScope] = useState<Scope>('user')
  const [projectSearch, setProjectSearch] = useState('')
  const [assetFilter, setAssetFilter] = useState('all')
  const [manualProjects, setManualProjects] = useState<Snapshot['workspaces']>([])
  const [confirmTrust, setConfirmTrust] = useState(false)
  const activeProject = scope === 'project' ? project : null
  const [manual, setManual] = useState(false)
  const [manualPath, setManualPath] = useState('')
  const [revision, setRevision] = useState(0)
  const [form, setForm] = useState<{ kind: FormKind; asset?: Asset }>()
  const [templateId, setTemplateId] = useState<string>()
  const [detail, setDetail] = useState<{ kind: 'asset' | 'location'; id: string }>()
  const [publish, setPublish] = useState<Publisher>()
  const [status, setStatus] = useState<{ message: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const detailTrigger = useRef<HTMLElement | null>(null)
  const receive = useCallback(async (signal: AbortSignal) => {
    void revision
    const snapshot = await unwrap(remote.snapshot({ project: activeProject, scope: activeProject ? 'effective' : 'user' }, signal))
    return { ...snapshot, requestedProject: activeProject }
  }, [remote, activeProject, revision])
  const inventory = useRead(active ? receive : null)
  const view = inventory.value ?? empty
  const refresh = () => setRevision(value => value + 1)
  const changeContext = (next: string | null, view: Scope) => {
    if (busy || form || publish || confirmTrust) return
    setDetail(undefined)
    setForm(undefined)
    setPublish(undefined)
    setStatus(undefined)
    setAssetFilter('all')
    setScope(view)
    setProject(next)
  }
  const act: Action = async (command, reload = true) => {
    setBusy(true)
    setStatus(undefined)
    try {
      const outcome = await unwrap(remote.command(command))
      if (outcome.message) setStatus({ message: outcome.message })
      if (scope === 'project' && ['saveMcp', 'importText', 'importSkill', 'gitSkill'].includes(command.action)) setAssetFilter('library')
      if (reload) refresh()
      return outcome
    } catch (error) {
      setStatus({ message: showError(error), error: true })
      return undefined
    } finally { setBusy(false) }
  }
  const sameProject = inventory.value?.requestedProject === activeProject
  const visibleView = sameProject ? { ...view, locations: view.locations.filter(item => item.scope === scope) } : empty
  const title = { mcp: 'MCP', skill: 'Skills', plugins: t('Plugins', '插件'), prompt: t('Prompts', '提示词'), sessions: t('Sessions', '会话') }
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

  const openDetail = (kind: 'asset' | 'location', id: string) => {
    if (!detail && document.activeElement instanceof HTMLElement) detailTrigger.current = document.activeElement
    setTemplateId(undefined)
    setDetail({ kind, id })
  }
  const closeDetail = () => {
    setDetail(undefined)
    setTemplateId(undefined)
    requestAnimationFrame(() => {
      const trigger = detailTrigger.current
      if (trigger?.isConnected) { trigger.focus({ preventScroll: true }); trigger.scrollIntoView({ block: 'nearest' }) }
    })
  }
  const selected = detail?.kind === 'asset' ? view.assets.find(item => item.id === detail.id) : undefined
  const location = detail?.kind === 'location' ? view.locations.find(item => item.id === detail.id) : undefined
  const associated = selected ?? (location ? view.assets.find(item => item.id === (templateId ?? location.assetId)) : undefined)
  const scopeFor = location?.scope ?? scope
  const inspecting = Boolean((selected || location) && !form && !publish)

  return <div className="am-page" lang={language}>
    <div className="am-content">
      <header className="am-page-header">
        <div className="am-row">
          <div className="am-heading">
            <h1>Agent Market</h1>
          </div>
          <Button variant="outline" type="button" onClick={refresh} disabled={inventory.loading}><Icon kind="refresh" />{t('Refresh', '刷新')}</Button>
        </div>
        <Tabs id="am-scope" label={t('Configuration scope', '配置范围')} value={scope} change={next => changeContext(project, next)}
          options={[{ id: 'user', label: t('User', '用户级') }, { id: 'project', label: t('Project', '项目级') }]} />
      </header>
      <div id="am-scope-panel" role="tabpanel" aria-labelledby={'am-scope-' + scope} className="am-scope" data-project={scope === 'project' || undefined}>
        {scope === 'project' && <aside className="am-projects" aria-label={t('Projects', '项目')}>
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
                onClick={() => changeContext(item.path, 'project')} aria-label={item.title + ' · ' + item.path} title={item.path}>
                <span>{item.title}<small>{shortPath}</small></span></Button></li>
            })}
          </ul>
          {!matchingProjects.length &&
            <p className="am-muted">{projectSearch ? t('No matching projects.', '没有匹配的项目。') : t('No workspaces yet.', '暂无工作区。')}</p>}
        </aside>}
        <div className="am-scope-main">
        {activeProject && <div className="am-project-heading">
          <h2>{projectOptions.find(item => item.path === activeProject)?.title ?? activeProject}</h2>
          <span className="am-muted" title={activeProject}>{activeProject}</span>
        </div>}
        {!pending && <div className="am-tabs">
          <Tabs id="am-resources" label={t('Agent Market sections', 'Agent Market 功能')} value={tab}
            options={[{ id: 'mcp', label: title.mcp }, ...tabs.slice(1).map(id => ({ id, label: title[id] }))]}
            change={value => { if (!busy) { setDetail(undefined); setTab(value); setStatus(undefined); setAssetFilter('all') } }} />
        </div>}
      {status && <Feedback error={status.error}>{status.message}</Feedback>}
      {inventory.error && <Feedback error>{inventory.error}</Feedback>}
      <div id={pending ? undefined : "am-resources-panel"} role={pending ? undefined : "tabpanel"} aria-labelledby={pending ? undefined : "am-resources-" + tab} className="am-view" data-inspecting={inspecting || undefined}><div className="am-list-column">
      {pending ? <Empty>{t('Select a project to view its configuration.', '选择项目后查看该项目的配置。')}</Empty>
        : tab === 'plugins' ? <NativePlugins key={String(project) + scope} remote={remote} project={activeProject} scope={scope} active={active} version={revision} t={t} openDshPlugins={openDshPlugins} />
          : tab === 'sessions' ? <SessionsView key={activeProject ?? 'user'} remote={remote} project={activeProject} active={active} version={revision} t={t} indexEnabled={view.bodySearch} changeIndex={enabled => act({ action: 'bodySearch', enabled })} openSession={openSession} />
            : <>
              <AssetInventory t={t} key={tab} kind={tab} snapshot={visibleView} scope={scope} filter={assetFilter} setFilter={setAssetFilter}
                loading={inventory.loading || (Boolean(activeProject) && !sameProject && !inventory.error)}
                onNew={() => setForm({ kind: tab })}
                onImport={() => setForm({ kind: tab === 'mcp' ? 'paste' : 'skill' })}
                onSelect={openDetail} />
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
      {inspecting && <ResourceDetail t={t} remote={remote} project={activeProject} asset={associated} location={location} busy={busy || inventory.loading}
        close={closeDetail} sources={view.locations.filter(item => item.kind === (location?.kind ?? selected?.kind) && item.name === (location?.name ?? selected?.name))} selectSource={id => openDetail('location', id)} templates={view.assets.filter(item => item.kind === 'prompt')} pickTemplate={setTemplateId} edit={asset => setForm({ kind: asset.kind, asset })} act={act}
        choose={(kind, action) => {
          const target = location ? [location.agent] : [...agents]
          const core = { project: activeProject, agents: target, scope: scopeFor }
          if (kind === 'mcp') setPublish({ title: associated?.name ?? location?.name ?? 'MCP',
            input: { ...core, kind, action: action as 'publish' | 'enable' | 'disable' | 'remove', name: location?.name ?? associated!.name, assetId: associated?.id, locationId: location?.id } })
          else if (kind === 'skill' && associated) setPublish({ title: associated.name, input: { ...core, kind, action: action as 'publish' | 'remove', assetId: associated.id } })
          else if (associated) setPublish({ title: associated.name, input: { ...core, kind: 'prompt', action: action as 'apply' | 'replace' | 'undo', assetId: associated.id, locationId: location?.id } })
        }} />}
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
      {form && <AssetForm key={form.asset?.id ?? form.kind} t={t} kind={form.kind} asset={form.asset} busy={busy} close={() => setForm(undefined)} act={act} pickDirectory={pickDirectory} />}
      {publish && <Publish t={t} remote={remote} model={publish} busy={busy} act={act} close={() => setPublish(undefined)} />}
    </div>
  </div>
}

type InventoryKind = 'mcp' | 'skill' | 'prompt'
function AssetInventory({ kind, snapshot, scope, filter, setFilter, loading, t, onNew, onImport, onSelect }: {
  kind: InventoryKind; snapshot: Snapshot; scope: Scope; loading: boolean; t: T; onNew: () => void; onImport: () => void
  filter: string; setFilter: (value: string) => void
  onSelect: (kind: 'asset' | 'location', id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [promptView, setPromptView] = useState<'library' | 'files'>('library')
  const assets = snapshot.assets.filter(item => item.kind === kind)
  const locations = snapshot.locations.filter(item => item.kind === kind)
  const label = kind === 'mcp' ? 'MCP' : kind === 'skill' ? 'Skills' : t('Prompts', '提示词')
  const groups = useMemo(() => {
    const entries = new Map<string, { name: string; asset?: Asset; locations: Location[] }>()
    for (const item of assets) entries.set(item.name, { name: item.name, asset: item, locations: [] })
    for (const item of locations) {
      const found = entries.get(item.name)
      if (found) found.locations.push(item)
      else entries.set(item.name, { name: item.name, locations: [item] })
    }
    return [...entries.values()].sort((left, right) => left.name.localeCompare(right.name))
  }, [assets, locations])
  const matches = (value: string) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
  const filtered = groups.filter(row => {
    if (!matches(row.name)) return false
    if (filter === 'library') return Boolean(row.asset)
    if (filter === 'all') return scope === 'user' || row.locations.length > 0
    return row.locations.some(item => item.status === filter)
  })
  return <section className="am-section" aria-label={label} aria-busy={loading}>
    {kind === 'prompt' && <Tabs id="am-prompts" label={label} value={promptView} change={setPromptView}
      options={[{ id: 'library', label: t('Template library', '模板库') }, { id: 'files', label: t('Instruction files', '指令文件') }]} />}
    <div className="am-toolbar">
      <Search label={t('Search ', '搜索 ') + label} value={query} change={setQuery} />
      {kind !== 'prompt' && <Select label={t('Filter by status', '按状态筛选')} value={filter} change={setFilter}
        options={[{ id: 'all', label: t('All statuses', '全部状态') }, { id: 'library', label: t('Asset library', '资产库') },
          ...(['configured', 'disabled', 'overridden', 'pending', 'unsupported'] as const).map(id => ({ id, label: statusLabel(id, t) }))]} />}
      <div className="am-actions">
        {kind !== 'prompt' && <Button variant="outline" type="button" onClick={onImport}>{t('Import', '导入')}</Button>}
        {kind !== 'skill' && <Button variant="primary" type="button" onClick={onNew}>{kind === 'mcp' ? t('New MCP', '新建 MCP') : t('New template', '新建模板')}</Button>}
      </div>
    </div>
    <div id={kind === 'prompt' ? 'am-prompts-panel' : undefined} role={kind === 'prompt' ? 'tabpanel' : undefined} aria-labelledby={kind === 'prompt' ? 'am-prompts-' + promptView : undefined}>
    {loading && !filtered.length ? <Loading t={t} /> : kind === 'prompt' ? <>
      {promptView === 'library' ? <ul className="am-list">
        {assets.filter(item => matches(item.name)).map(item => <li key={item.id}><Button className="am-list-row" onClick={() => onSelect('asset', item.id)} type="button"><strong>{item.name}</strong><Icon kind="chevron" /></Button></li>)}
      </ul> : <ul className="am-list">
        {locations.filter(item => matches(item.path)).map(item => <li key={item.id}><Button className="am-list-row" onClick={() => onSelect('location', item.id)} type="button"><span><strong>{item.name}</strong><code>{item.path}</code></span><span className="am-status-line"><AgentLabel agent={item.agent} />{isEffective(item) && <EffectiveMark t={t} />}</span></Button></li>)}
      </ul>}
      {!(promptView === 'library' ? assets.some(item => matches(item.name)) : locations.some(item => matches(item.path))) &&
        <Empty>{t('No matching prompts or instruction files.', '没有匹配的提示词或指令文件。')}</Empty>}
    </> : filtered.length ? <table className="am-matrix">
      <thead><tr><th scope="col">{t('Name', '名称')}</th>{agents.map(agent => <th scope="col" key={agent}><AgentLabel agent={agent} /></th>)}</tr></thead>
      <tbody>{filtered.map(row => {
        const conflict = kind === 'mcp' && row.locations.some(item => item.conflict)
        return <tr key={row.name}>
          <th scope="row"><Button type="button" className="am-row-name" onClick={() => {
            if (row.asset) onSelect('asset', row.asset.id)
            else if (row.locations[0]) onSelect('location', row.locations[0].id)
          }}><span>{row.name}</span>{row.asset && <small>{t('In library', '已入库')}</small>}
            {conflict && <small>{t('Conflict', '冲突')}</small>}</Button></th>
          {agents.map(agent => {
            const items = row.locations.filter(item => item.agent === agent)
            const active = items.findLast(item => item.status !== 'overridden') ?? items.at(-1)
            return <td key={agent}><span className="am-mobile-agent"><AgentLabel agent={agent} /></span>
              {active ? <Button type="button" className="am-state" data-state={active.status} title={active.path} onClick={() => onSelect('location', active.id)}>
                {isEffective(active) && <EffectiveMark t={t} />}
                {active.conflict ? t('Conflict', '冲突') + ' · ' : ''}{statusLabel(active.status, t)}{items.length > 1 && <small> +{items.length - 1}</small>}
              </Button> : <span className="am-missing">{t('Not published', '未发布')}</span>}
            </td>
          })}
        </tr>
      })}</tbody>
    </table> : <Empty>{query || filter !== 'all' ? t('No resources match this filter.', '没有符合筛选条件的资源。')
      : kind === 'mcp' ? t('Create an MCP entry or import one from your agents to get started.', '新建 MCP，或从已有 Agent 配置导入。') : t('Import a skill directory or a Git repository to get started.', '导入本地技能目录或 Git 仓库。')}</Empty>}
    </div>
    {!!snapshot.errors.length && <details className="am-diagnostics"><summary>{t('Configuration diagnostics', '配置诊断')} ({snapshot.errors.length})</summary>
      <ul>{snapshot.errors.map((failure, index) => <li key={index}><AgentLabel agent={failure.agent} /> {failure.message}</li>)}</ul>
    </details>}
  </section>
}

function Loading({ t }: { t: T }) {
  return <div className="am-skeleton" aria-label={t('Loading', '正在加载')} role="status"><span /><span /><span /></div>
}

function statusLabel(status: Location['status'], t: T) {
  return {
    configured: t('Configured', '已配置'), disabled: t('Disabled', '已停用'), overridden: t('Overridden', '已覆盖'),
    inherited: t('Inherited', '继承'), pending: t('Local approval', '待本机启用'), unsupported: t('Unsupported', '不支持'),
  }[status]
}

function isEffective(location: Location) {
  return location.status === 'configured' || location.status === 'inherited'
}

function ResourceDetail({ t, remote, project, asset, location, busy, close, sources, selectSource, templates, pickTemplate, edit, act, choose }: {
  t: T; remote: MarketRemote; project: string | null; asset?: Asset; location?: Location; busy: boolean; close: () => void
  sources: Location[]; selectSource: (id: string) => void; templates: Asset[]; pickTemplate: (id: string | undefined) => void; edit: (asset: Asset) => void; act: Action; choose: (kind: InventoryKind, action: string) => void
}) {
  const id = location?.id
  const load = useCallback((signal: AbortSignal) => unwrap(remote.command({ action: 'inspect', id: id!, project }, signal)), [remote, id, project])
  const details = useRead(id ? load : null)
  const kind = location?.kind ?? asset?.kind
  const canToggle = location?.kind === 'mcp' && location.writable && location.agent !== 'claude' &&
    location.status !== 'unsupported' && location.status !== 'overridden'
  const [message, setMessage] = useState<string>()
  const [confirmation, setConfirmation] = useState<'connection' | 'remove'>()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [id, asset?.id])
  const body = location ? details.value?.body : asset?.kind === 'prompt' ? asset.body : asset?.kind === 'mcp' ? JSON.stringify(asset.spec, null, 2) : undefined
  const perform = async (command: Command, refresh?: boolean) => {
    const value = await act(command, refresh)
    if (value?.message) setMessage(value.message)
  }
  return <section className="am-inspector" aria-label={asset?.name ?? location?.name}>
    <header className="am-row"><div><h2 ref={heading} tabIndex={-1}>{location?.name ?? asset?.name}</h2>
      {location && <p className="am-muted am-status-line"><AgentLabel agent={location.agent} /> · {location.scope === 'user' ? t('User', '用户级') : t('Project', '项目级')} · {statusLabel(location.status, t)}{isEffective(location) && <EffectiveMark t={t} />}</p>}
    </div><Button variant="outline" type="button" onClick={close}>{t('Close', '关闭')}</Button></header>
    {location && <code className="am-path">{location.path}</code>}
    {location?.kind === 'mcp' && <div className="am-row">
      <p className="am-muted">{t('Runtime', '运行状态')} · {location.runtime ?? t('Connection not checked', '连接状态未知')}</p>
      {canToggle && <Switch label={t('Enable MCP declaration', '启用 MCP 声明')} checked={location.status !== 'disabled'} disabled={busy}
        onChange={enabled => choose('mcp', enabled ? 'enable' : 'disable')} />}
    </div>}
    {details.error && <Feedback error>{details.error}</Feedback>}
    {message && <Feedback>{message}</Feedback>}
    {asset?.kind === 'skill' && <p className="am-muted">{asset.description} · {asset.source}{asset.gitRevision && ' · ' + (asset.gitRef || 'HEAD') + ' · ' + asset.gitRevision.slice(0, 8)}</p>}
    {body && <pre className="am-code">{body}</pre>}
    {kind !== 'prompt' && <section className="am-native-sources" aria-label={t('Agent sources', 'Agent 配置来源')}>
      <h3>{t('Agent sources', 'Agent 配置来源')}</h3>
      {kind === 'mcp' && <small className="am-muted">{t('Highest priority first within each Agent', '每个 Agent 内按优先级从高到低排列')}</small>}
      <ul>{agents.map(agent => {
        const entries = sources.filter(item => item.agent === agent).reverse()
          .sort((left, right) => Number(left.status === 'overridden') - Number(right.status === 'overridden'))
        return <li key={agent}><strong><AgentLabel agent={agent} /></strong>
          {entries.length ? entries.map(item => <Button className="am-source" type="button" aria-current={location?.id === item.id ? 'true' : undefined} key={item.id} onClick={() => selectSource(item.id)}>
            <span className="am-status-line">{item.scope === 'project' ? t('Project', '项目级') : t('User', '用户级')} · {statusLabel(item.status, t)}{item.conflict ? ' · ' + t('Conflict', '冲突') : ''}{isEffective(item) && <EffectiveMark t={t} />}</span><code>{item.path}</code>
          </Button>) : <small className="am-muted">{t('Not published', '未发布')}</small>}
        </li>
      })}</ul>
    </section>}
    <div className="am-actions">
      {location && !asset && <Button type="button" variant="outline" disabled={busy || location.status === 'unsupported'} onClick={() => void perform({ action: 'importNative', id: location.id, project })}>{t('Add to library', '加入资产库')}</Button>}
      {asset && asset.kind !== 'skill' && <Button type="button" variant="outline" onClick={() => edit(asset)}>{t('Edit library entry', '编辑库条目')}</Button>}
      {asset?.kind === 'skill' && <Button type="button" variant="outline" disabled={busy} onClick={() => void perform({ action: 'updateSkill', id: asset.id })}>{t('Refresh source', '更新技能来源')}</Button>}
      {asset?.kind === 'prompt' && <Button type="button" variant="outline" onClick={() => void navigator.clipboard.writeText(asset.body).then(() => setMessage(t('Copied', '已复制')), error => setMessage(showError(error)))}>{t('Copy template', '复制模板')}</Button>}
      {kind === 'mcp' && <>
        <Button variant="outline" disabled={busy || location?.status === 'unsupported' || location?.path === 'DSH profile'}
          onClick={() => setConfirmation('connection')}>{t('Test connection', '测试连接')}</Button>
        {location?.writable && <Button type="button" variant="outline" onClick={() => choose('mcp', 'remove')}>{t('Remove declaration', '移除声明')}</Button>}
      </>}
      {asset && !location && <Button variant="outline" disabled={busy}
        onClick={() => setConfirmation('remove')}>{t('Remove from library', '移出资产库')}</Button>}
      {asset?.kind === 'skill' && <Button type="button" variant="outline" onClick={() => choose('skill', 'remove')}>{t('Remove installed copies', '移除已安装副本')}</Button>}
      {asset?.kind === 'prompt' && <>
        <Button type="button" variant="outline" onClick={() => choose('prompt', 'replace')}>{t('Replace file', '替换文件')}</Button>
        <Button type="button" variant="outline" onClick={() => choose('prompt', 'undo')}>{t('Undo previous change', '撤销最近写入')}</Button>
      </>}
      {location?.kind === 'prompt' && templates.length > 0 && <Select value={asset?.id ?? ''} label={t('Choose a template', '选择模板')}
        options={[{ id: '', label: t('Choose a template', '选择模板') }, ...templates.map(item => ({ id: item.id, label: item.name }))]}
        change={id => pickTemplate(id || undefined)} />}
      {kind && (asset || (kind === 'mcp' && location?.writable && location.status !== 'unsupported')) &&
        <Button type="button" variant="primary" onClick={() => choose(kind, kind === 'prompt' ? 'apply' : 'publish')}>{t('Preview changes', '预览变更')}</Button>}
    </div>
    {confirmation && <Confirm t={t} close={() => setConfirmation(undefined)}
      title={confirmation === 'connection' ? t('Connect to this MCP server now?', '现在连接此 MCP 服务？') : t('Remove this entry from the library?', '从资产库移除此条目？')}
      label={confirmation === 'connection' ? t('Test connection', '测试连接') : t('Remove', '移除')}
      confirm={() => {
        if (confirmation === 'connection') void perform({ action: 'testMcp', project, assetId: asset?.id, locationId: location?.id }, false)
        else if (asset) void act({ action: 'deleteAsset', id: asset.id }).then(value => { if (value) close() })
      }} />}
  </section>
}
