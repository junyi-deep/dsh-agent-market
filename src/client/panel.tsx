import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { agents, type Asset, type Command, type Location, type Outcome, type PreviewRequest, type Snapshot } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AssetForm, Publish, type FormKind } from './forms.tsx'
import { NativePlugins } from './plugins.tsx'
import { SessionsView } from './sessions.tsx'
import { agentLabels, Empty, Feedback, Icon, Search, showError, unwrap, useRead, type T } from './ui.tsx'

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
type Scope = 'user' | 'project' | 'effective'
const scopes: Scope[] = ['user', 'project', 'effective']
const empty: Snapshot = { project: null, workspaces: [], assets: [], locations: [], errors: [], bodySearch: false, projectMcpTrusted: false }
export type Action = (command: Command, refresh?: boolean) => Promise<Outcome | undefined>
export type Publisher = { input: PreviewRequest; title: string }

export function MarketPanel({ remote, language = 'en', active = true, pickDirectory, openSession, openDshPlugins }: PanelProps) {
  const t: T = (en, zh) => language.startsWith('zh') ? zh : en
  const [tab, setTab] = useState<Tab>('mcp')
  const [project, setProject] = useState<string | null>(null)
  const [scope, setScope] = useState<Scope>('effective')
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
    const snapshot = await unwrap(remote.snapshot({ project, scope: scope === 'project' && !project ? 'user' : scope }, signal))
    return { ...snapshot, requestedProject: project, requestedScope: scope }
  }, [remote, project, scope, revision])
  const inventory = useRead(active ? receive : null)
  const view = inventory.value ?? empty
  const refresh = () => setRevision(value => value + 1)
  const changeContext = (next: string | null, view: Scope) => {
    if (form && !window.confirm(t('Discard the current edit?', '放弃当前编辑？'))) return
    setDetail(undefined)
    setForm(undefined)
    setPublish(undefined)
    setStatus(undefined)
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
  const sameProject = inventory.value?.requestedProject === project && inventory.value.requestedScope === scope
  const writingScope = scope === 'user' || !project ? 'user' : 'project'
  const title = { mcp: 'MCP', skill: 'Skills', plugins: t('Plugins', '插件'), prompt: t('Prompts', '提示词'), sessions: t('Sessions', '会话') }
  const scopeTitle = { user: t('User', '用户级'), project: t('Project', '项目级'), effective: t('Effective', '生效视图') }
  const pending = tab !== 'sessions' && scope === 'project' && !project
  const projectOptions = [...new Map(view.workspaces.map(item => [item.path, item])).values()]
  const choose = async () => {
    try {
      const next = await pickDirectory()
      if (next) changeContext(next, scope)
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
  const scopeFor = location?.scope ?? writingScope
  const inspecting = Boolean((selected || location) && !form && !publish)

  return <div className="am-page" lang={language}>
    <div className="am-content">
      <header className="am-page-header">
        <div className="am-row">
          <div className="am-heading">
            <h1>Agent Market</h1>
          </div>
          <button className="am-button" type="button" onClick={refresh} disabled={inventory.loading}><Icon kind="refresh" />{t('Refresh', '刷新')}</button>
        </div>
        <div className="am-context">
          <label><span>{t('Project', '项目')}</span><select value={project ?? ''} onChange={event => changeContext(event.target.value || null, scope)}>
            <option value="">{t('Select a workspace', '选择工作区')}</option>
            {projectOptions.map(item => <option key={item.path} value={item.path}>{item.title}</option>)}
            {project && !projectOptions.some(item => item.path === project) && <option value={project}>{project.split(/[\\/]/).filter(Boolean).at(-1) ?? project}</option>}
          </select></label>
          <button className="am-button" type="button" onClick={() => void choose()}>{t('Choose directory', '选择目录')}</button>
          <button className="am-plain" type="button" onClick={() => setManual(value => !value)}>{t('Enter path', '输入路径')}</button>
          <div className="am-segment" aria-label={t('Configuration scope', '配置范围')}>
            {scopes.map(value => <button type="button" key={value} aria-pressed={scope === value} onClick={() => changeContext(project, value)}>{scopeTitle[value]}</button>)}
          </div>
          {project && <code className="am-project-path">{project}</code>}
        </div>
        {manual && <form className="am-row am-manual" onSubmit={event => {
          event.preventDefault()
          if (manualPath.trim()) { changeContext(manualPath.trim(), scope); setManual(false) }
        }}>
          <label><span>{t('Absolute path', '绝对路径')}</span><input required value={manualPath} onChange={event => setManualPath(event.target.value)} /></label>
          <button className="am-button" type="submit">{t('Open project', '打开项目')}</button>
        </form>}
      </header>
      <nav className="am-tabs" aria-label={t('Agent Market sections', 'Agent Market 功能')}>
        {tabs.map(value => <button type="button" key={value} aria-current={tab === value ? 'page' : undefined} onClick={() => {
          if (form && !window.confirm(t('Discard the current edit?', '放弃当前编辑？'))) return
          setDetail(undefined); setForm(undefined); setTab(value); setStatus(undefined)
        }}>{title[value]}</button>)}
      </nav>
      {status && <Feedback error={status.error}>{status.message}</Feedback>}
      {inventory.error && <Feedback error>{inventory.error}</Feedback>}
      <div className="am-view" data-inspecting={inspecting || undefined}><div className="am-list-column">
      {pending ? <Empty>{t('Select a project to view its configuration.', '选择项目后查看该项目的配置。')}</Empty>
        : tab === 'plugins' ? <NativePlugins key={String(project) + scope} remote={remote} project={project} scope={scope} active={active} version={revision} t={t} openDshPlugins={openDshPlugins} />
          : tab === 'sessions' ? <SessionsView remote={remote} project={project} active={active} version={revision} t={t} indexEnabled={view.bodySearch} changeIndex={enabled => act({ action: 'bodySearch', enabled })} openSession={openSession} />
            : <>
              <AssetInventory t={t} key={tab} kind={tab} snapshot={sameProject ? view : empty} loading={inventory.loading}
                onNew={() => setForm({ kind: tab })}
                onImport={() => setForm({ kind: tab === 'mcp' ? 'paste' : 'skill' })}
                onSelect={openDetail} />
              {tab === 'mcp' && project && sameProject && view.locations.some(item => item.agent === 'dsh' && item.scope === 'project' && item.kind === 'mcp') &&
                <div className="am-trust"><span>{view.projectMcpTrusted ? t('DSH project MCP is enabled on this computer.', 'DSH 项目 MCP 已在本机启用。') : t('Review the project’s DSH MCP entries before enabling them on this computer.', '请先查看项目中的 DSH MCP，再在本机启用。')}</span>
                  <button type="button" className="am-button" disabled={busy || inventory.loading || !!inventory.error} onClick={() => {
                    if (view.projectMcpTrusted || window.confirm(t('Enable the MCP commands and endpoints declared by this project?', '允许此项目声明的 MCP 命令和网络地址？'))) {
                      void act({ action: 'trustProjectMcp', project, enabled: !view.projectMcpTrusted })
                    }
                  }}>{view.projectMcpTrusted ? t('Disable locally', '本机停用') : t('Enable locally', '本机启用')}</button>
                </div>}
            </>}
      </div>
      {inspecting && <ResourceDetail t={t} remote={remote} project={project} effective={scope === 'effective'} asset={associated} location={location} busy={busy}
        close={closeDetail} sources={view.locations.filter(item => item.kind === (location?.kind ?? selected?.kind) && item.name === (location?.name ?? selected?.name))} selectSource={id => openDetail('location', id)} templates={view.assets.filter(item => item.kind === 'prompt')} pickTemplate={setTemplateId} edit={asset => setForm({ kind: asset.kind, asset })} act={act}
        choose={(kind, action) => {
          const target = location ? [location.agent] : [...agents]
          const core = { project, agents: target, scope: scopeFor }
          if (kind === 'mcp') setPublish({ title: associated?.name ?? location?.name ?? 'MCP',
            input: { ...core, kind, action: action as 'publish' | 'disable' | 'remove', name: location?.name ?? associated!.name, assetId: associated?.id, locationId: location?.id } })
          else if (kind === 'skill' && associated) setPublish({ title: associated.name, input: { ...core, kind, action: action as 'publish' | 'remove', assetId: associated.id } })
          else if (associated) setPublish({ title: associated.name, input: { ...core, kind: 'prompt', action: action as 'apply' | 'replace' | 'undo', assetId: associated.id, locationId: location?.id } })
        }} />}
      </div>
      {form && <AssetForm key={form.asset?.id ?? form.kind} t={t} kind={form.kind} asset={form.asset} busy={busy} close={() => setForm(undefined)} act={act} pickDirectory={pickDirectory} />}
      {publish && <Publish t={t} remote={remote} model={publish} busy={busy} act={act} close={() => setPublish(undefined)} />}
    </div>
  </div>
}

type InventoryKind = 'mcp' | 'skill' | 'prompt'
function AssetInventory({ kind, snapshot, loading, t, onNew, onImport, onSelect }: {
  kind: InventoryKind; snapshot: Snapshot; loading: boolean; t: T; onNew: () => void; onImport: () => void
  onSelect: (kind: 'asset' | 'location', id: string) => void
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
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
  const filtered = groups.filter(row => matches(row.name) && (filter === 'all' || (filter === 'library' ? row.asset : row.locations.some(item => item.status === filter))))
  return <section className="am-section" aria-label={label} aria-busy={loading}>
    {kind === 'prompt' && <div className="am-segment am-prompt-switch">
      <button type="button" aria-pressed={promptView === 'library'} onClick={() => setPromptView('library')}>{t('Template library', '模板库')}</button>
      <button type="button" aria-pressed={promptView === 'files'} onClick={() => setPromptView('files')}>{t('Instruction files', '指令文件')}</button>
    </div>}
    <div className="am-toolbar">
      <Search label={t('Search ', '搜索 ') + label} value={query} change={setQuery} />
      {kind !== 'prompt' && <select aria-label={t('Filter by status', '按状态筛选')} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">{t('All statuses', '全部状态')}</option><option value="library">{t('In library', '已入库')}</option>
        {(['configured', 'disabled', 'pending', 'unsupported'] as const).map(status => <option key={status} value={status}>{statusLabel(status, t)}</option>)}
      </select>}
      <div className="am-actions">
        {kind !== 'prompt' && <button className="am-button" type="button" onClick={onImport}>{t('Import', '导入')}</button>}
        {kind !== 'skill' && <button className="am-button am-primary" type="button" onClick={onNew}>{kind === 'mcp' ? t('New MCP', '新建 MCP') : t('New template', '新建模板')}</button>}
      </div>
    </div>
    {loading && !filtered.length ? <Loading t={t} /> : kind === 'prompt' ? <>
      {promptView === 'library' ? <ul className="am-list">
        {assets.filter(item => matches(item.name)).map(item => <li key={item.id}><button className="am-list-row" onClick={() => onSelect('asset', item.id)} type="button"><strong>{item.name}</strong><Icon kind="chevron" /></button></li>)}
      </ul> : <ul className="am-list">
        {locations.filter(item => matches(item.path)).map(item => <li key={item.id}><button className="am-list-row" onClick={() => onSelect('location', item.id)} type="button"><span><strong>{item.name}</strong><code>{item.path}</code></span><span>{agentLabels[item.agent]}</span></button></li>)}
      </ul>}
      {!(promptView === 'library' ? assets.some(item => matches(item.name)) : locations.some(item => matches(item.path))) &&
        <Empty>{t('No matching prompts or instruction files.', '没有匹配的提示词或指令文件。')}</Empty>}
    </> : filtered.length ? <table className="am-matrix">
      <thead><tr><th scope="col">{t('Name', '名称')}</th>{agents.map(agent => <th scope="col" key={agent}>{agentLabels[agent]}</th>)}</tr></thead>
      <tbody>{filtered.map(row => {
        const conflict = kind === 'mcp' && row.locations.some(item => item.conflict)
        return <tr key={row.name}>
          <th scope="row"><button type="button" className="am-row-name" onClick={() => {
            if (row.asset) onSelect('asset', row.asset.id)
            else if (row.locations[0]) onSelect('location', row.locations[0].id)
          }}><span>{row.name}</span>{row.asset && <small>{t('In library', '已入库')}</small>}
            {conflict && <small>{t('Conflict', '冲突')}</small>}</button></th>
          {agents.map(agent => {
            const items = row.locations.filter(item => item.agent === agent)
            const active = items.findLast(item => item.status !== 'overridden') ?? items.at(-1)
            return <td key={agent} data-agent={agentLabels[agent]}>
              {active ? <button type="button" className="am-state" data-state={active.status} title={active.path} onClick={() => onSelect('location', active.id)}>
                {active.conflict ? t('Conflict', '冲突') + ' · ' : ''}{statusLabel(active.status, t)}{items.length > 1 && <small> +{items.length - 1}</small>}
              </button> : <span className="am-missing">{t('Not published', '未发布')}</span>}
            </td>
          })}
        </tr>
      })}</tbody>
    </table> : <Empty>{query || filter !== 'all' ? t('No resources match this filter.', '没有符合筛选条件的资源。')
      : kind === 'mcp' ? t('Create an MCP entry or import one from your agents to get started.', '新建 MCP，或从已有 Agent 配置导入。') : t('Import a skill directory or a Git repository to get started.', '导入本地技能目录或 Git 仓库。')}</Empty>}
    {!!snapshot.errors.length && <details className="am-diagnostics"><summary>{t('Configuration diagnostics', '配置诊断')} ({snapshot.errors.length})</summary>
      <ul>{snapshot.errors.map((failure, index) => <li key={index}><strong>{agentLabels[failure.agent]}</strong> {failure.message}</li>)}</ul>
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

function ResourceDetail({ t, remote, project, effective, asset, location, busy, close, sources, selectSource, templates, pickTemplate, edit, act, choose }: {
  t: T; remote: MarketRemote; project: string | null; effective: boolean; asset?: Asset; location?: Location; busy: boolean; close: () => void
  sources: Location[]; selectSource: (id: string) => void; templates: Asset[]; pickTemplate: (id: string | undefined) => void; edit: (asset: Asset) => void; act: Action; choose: (kind: InventoryKind, action: string) => void
}) {
  const id = location?.id
  const load = useCallback((signal: AbortSignal) => unwrap(remote.command({ action: 'inspect', id: id!, project }, signal)), [remote, id, project])
  const details = useRead(id ? load : null)
  const kind = location?.kind ?? asset?.kind
  const [message, setMessage] = useState<string>()
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => { heading.current?.focus() }, [id, asset?.id])
  const body = location ? details.value?.body : asset?.kind === 'prompt' ? asset.body : asset?.kind === 'mcp' ? JSON.stringify(asset.spec, null, 2) : undefined
  const perform = async (command: Command, refresh?: boolean) => {
    const value = await act(command, refresh)
    if (value?.message) setMessage(value.message)
  }
  return <section className="am-inspector" aria-label={asset?.name ?? location?.name}>
    <header className="am-row"><div><h2 ref={heading} tabIndex={-1}>{location?.name ?? asset?.name}</h2>
      {location && <p className="am-muted">{agentLabels[location.agent]} · {location.scope === 'user' ? t('User', '用户级') : t('Project', '项目级')} · {statusLabel(location.status, t)}</p>}
    </div><button className="am-button" type="button" onClick={close}>{t('Close', '关闭')}</button></header>
    {location && <code className="am-path">{location.path}</code>}
    {location?.kind === 'mcp' && <p className="am-muted">{t('Runtime', '运行状态')} · {location.runtime ?? t('Connection not checked', '连接状态未知')}</p>}
    {details.error && <Feedback error>{details.error}</Feedback>}
    {message && <Feedback>{message}</Feedback>}
    {asset?.kind === 'skill' && <p className="am-muted">{asset.description} · {asset.source}{asset.gitRevision && ' · ' + (asset.gitRef || 'HEAD') + ' · ' + asset.gitRevision.slice(0, 8)}</p>}
    {body && <pre className="am-code">{body}</pre>}
    {kind !== 'prompt' && <section className="am-native-sources" aria-label={t('Agent sources', 'Agent 配置来源')}>
      <h3>{t('Agent sources', 'Agent 配置来源')}</h3>
      {effective && kind === 'mcp' && <small className="am-muted">{t('Highest priority first within each Agent', '每个 Agent 内按优先级从高到低排列')}</small>}
      <ul>{agents.map(agent => {
        const entries = sources.filter(item => item.agent === agent).reverse()
          .sort((left, right) => Number(left.status === 'overridden') - Number(right.status === 'overridden'))
        return <li key={agent}><strong>{agentLabels[agent]}</strong>
          {entries.length ? entries.map(item => <button className="am-source" type="button" aria-current={location?.id === item.id ? 'true' : undefined} key={item.id} onClick={() => selectSource(item.id)}>
            <span>{item.scope === 'project' ? t('Project', '项目级') : t('User', '用户级')} · {statusLabel(item.status, t)}{item.conflict ? ' · ' + t('Conflict', '冲突') : ''}</span><code>{item.path}</code>
          </button>) : <small className="am-muted">{t('Not published', '未发布')}</small>}
        </li>
      })}</ul>
    </section>}
    <div className="am-actions">
      {location && !asset && <button type="button" className="am-button" disabled={busy || location.status === 'unsupported'} onClick={() => void perform({ action: 'importNative', id: location.id, project })}>{t('Add to library', '加入资产库')}</button>}
      {asset && asset.kind !== 'skill' && <button type="button" className="am-button" onClick={() => edit(asset)}>{t('Edit library entry', '编辑库条目')}</button>}
      {asset?.kind === 'skill' && <button type="button" className="am-button" disabled={busy} onClick={() => void perform({ action: 'updateSkill', id: asset.id })}>{t('Refresh source', '更新技能来源')}</button>}
      {asset?.kind === 'prompt' && <button type="button" className="am-button" onClick={() => void navigator.clipboard.writeText(asset.body).then(() => setMessage(t('Copied', '已复制')), error => setMessage(showError(error)))}>{t('Copy template', '复制模板')}</button>}
      {kind === 'mcp' && <>
        <button type="button" className="am-button" disabled={busy || location?.status === 'unsupported' || location?.path === 'DSH profile'} onClick={() => {
          if (window.confirm(t('Connect to this MCP server now?', '现在连接此 MCP 服务？'))) void perform({ action: 'testMcp', project, assetId: asset?.id, locationId: location?.id }, false)
        }}>{t('Test connection', '测试连接')}</button>
        {location?.writable && location.agent !== 'claude' && location.status !== 'disabled' && <button type="button" className="am-button" onClick={() => choose('mcp', 'disable')}>{t('Disable', '停用')}</button>}
        {location?.writable && <button type="button" className="am-button" onClick={() => choose('mcp', 'remove')}>{t('Remove declaration', '移除声明')}</button>}
      </>}
      {asset && !location && <button type="button" className="am-button" disabled={busy} onClick={() => {
        if (window.confirm(t('Remove this entry from the library?', '从资产库移除此条目？'))) void perform({ action: 'deleteAsset', id: asset.id }).then(close)
      }}>{t('Remove from library', '移出资产库')}</button>}
      {asset?.kind === 'skill' && <button type="button" className="am-button" onClick={() => choose('skill', 'remove')}>{t('Remove installed copies', '移除已安装副本')}</button>}
      {asset?.kind === 'prompt' && <>
        <button type="button" className="am-button" onClick={() => choose('prompt', 'replace')}>{t('Replace file', '替换文件')}</button>
        <button type="button" className="am-button" onClick={() => choose('prompt', 'undo')}>{t('Undo previous change', '撤销最近写入')}</button>
      </>}
      {location?.kind === 'prompt' && templates.length > 0 && <select value={asset?.id ?? ''} aria-label={t('Choose a template', '选择模板')} onChange={event => pickTemplate(event.target.value || undefined)}>
        <option value="">{t('Choose a template', '选择模板')}</option>{templates.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>}
      {kind && (asset || (kind === 'mcp' && location?.writable && location.status !== 'unsupported')) &&
        <button type="button" className="am-button am-primary" onClick={() => choose(kind, kind === 'prompt' ? 'apply' : 'publish')}>{t('Preview changes', '预览变更')}</button>}
    </div>
  </section>
}
