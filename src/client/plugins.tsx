import { filterPlugins, pluginGroups, pluginUpdates } from './plugin-sources.ts'
import { useCallback, useMemo, useState } from 'react'
import { IconPlusOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Agent, Plugin, PluginList, PluginMutation } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentLabel, agentLabels, agentOptions, Button, Checkbox, Dialog, EffectiveMark, Empty, Feedback, Input, Search, Select, Switch, Tabs, pluginResult, showError, unwrap, useRead, type T } from './ui.tsx'

const pageSize = 80
export function NativePlugins({ agent, setAgent, remote, project, scope, version, active, t, openDshPlugins, running, runPlugin }: {
  agent: Agent; setAgent: (agent: Agent) => void; running: boolean; runPlugin: (input: PluginMutation[]) => Promise<void>
  remote: MarketRemote; project: string | null; scope: 'user' | 'project'; version: number; active: boolean; t: T; openDshPlugins?: () => void
}) {
  const [page, setPage] = useState({ key: '', start: 0 })
  const [batch, setBatch] = useState<Plugin[]>()
  const [onlyUpdates, setOnlyUpdates] = useState(false)
  const [initial, setInitial] = useState<PluginMutation>()
  const [discovery, setDiscovery] = useState(false)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<PluginMutation>()
  const [message, setMessage] = useState<{ value: string; error?: boolean }>()
  const [saving, setSaving] = useState(false)
  const [checking, setChecking] = useState(false)
  const [report, setReport] = useState<{ list: PluginList; version: number; agent: Agent }>()
  const busy = checking || saving || running
  const scan = async () => {
    if (busy) return
    setChecking(true)
    setOnlyUpdates(false)
    setMessage(undefined)
    setReport(undefined)
    try {
      const list = await unwrap(remote.plugins({ agent, project, scope, discovery: false, check: true }))
      setReport({ list, version, agent })
    } catch (error) { setMessage({ value: showError(error), error: true }) }
    finally { setChecking(false) }
  }
  const [selected, setSelected] = useState<string>()
  const [reload, setReload] = useState(0)
  const load = useCallback(async (signal: AbortSignal) => {
    void version; void reload
    return { agent, discovery, result: await unwrap(remote.plugins({ agent, project, scope, discovery }, signal)) }
  }, [remote, agent, project, scope, discovery, version, reload])
  const data = useRead(active ? load : null)
  const value = data.value?.agent === agent && data.value.discovery === discovery ? data.value.result : undefined
  const market = agent === 'claude' || agent === 'codex'
  const current = report?.version === version && report.agent === agent ? report.list : undefined
  const updates = current?.updates
  const available = useMemo(() => pluginUpdates(value?.entries ?? [], current, scope), [value, current, scope])
  const direct = agent !== 'pi' || scope !== 'project'
  const target = (item: Plugin): PluginMutation => ({ agent, action: 'update', project, scope: item.scope, id: item.id, version: item.latest })
  const writeScope = scope === 'project' ? 'project' : 'user'
  const projectOverride = agent === 'codex' && scope === 'project'
  const label = (action: PluginMutation['action']) => ({
    install: t('Install', '安装'), remove: projectOverride ? t('Remove project override', '移除项目覆盖') : t('Uninstall', '卸载'), update: t('Update', '更新'),
    enable: t('Enable', '启用'), disable: t('Disable', '停用'), addSource: t('Add marketplace', '添加插件市场'),
    removeSource: t('Remove marketplace', '移除插件市场'), refreshSource: t('Update marketplace', '更新插件市场'),
  })[action]
  const edit = (action: PluginMutation['action'], id: string, location: 'user' | 'project' = writeScope, latest?: string) => {
    const input: PluginMutation = { agent, action, project, scope: location, id, ...(latest ? { version: latest } : {}) }
    setMessage(undefined)
    setInitial(input)
    setEditing(input)
  }
  const apply = async (input: PluginMutation) => {
    if (busy || !input.id.trim()) return
    if (input.action === 'install' || input.action === 'update') {
      setEditing(undefined)
      setMessage(undefined)
      return runPlugin([input])
    }
    setSaving(true)
    setMessage(undefined)
    try {
      const outcome = await unwrap(remote.plugin(input))
      if (input.action !== 'enable' && input.action !== 'disable') setMessage({ value: pluginResult(input, outcome.message, t) })
      setEditing(undefined)
      setReport(undefined)
      setReload(value => value + 1)
    } catch (error) { setMessage({ value: showError(error), error: true }) }
    finally { setSaving(false) }
  }
  const sources = useMemo(() => pluginGroups(agent, value), [agent, value])
  const source = selected !== undefined && sources.has(selected) ? selected : sources.keys().next().value
  const manage = scope === 'user' && (agent === 'claude' || agent === 'codex')
  const sourceLabel = (name: string) => name || t('Unspecified source', '未标明来源')
  const entries = discovery ? sources.get(source ?? '') ?? [] : value?.entries ?? []
  const matches = filterPlugins(entries, query)
  const updatable = matches.filter(row => available.has(row))
  const visibleUpdates = new Set(updatable.map(row => available.get(row)!))
  const filtered = onlyUpdates && updates && available.size ? updatable : matches
  const pageKey = JSON.stringify([agent, discovery, source, query, onlyUpdates])
  const last = Math.max(0, Math.floor((filtered.length - 1) / pageSize) * pageSize)
  const start = page.key === pageKey ? Math.min(last, page.start) : 0
  const destructive = editing?.action === 'removeSource' || editing?.action === 'remove'
  const editable = initial?.id === ''
  const dirty = editing && (editing.id !== initial?.id || editing.version !== initial?.version || editing.approveProject === true)
  const unavailable = busy || data.loading || !!data.error
  const sourceTitle = market ? t('Marketplaces', '插件市场') : t('Sources', '来源')
  const note = (message: string) => ({
    'These DSH bundles are shared by this profile’s projects.': t('DSH plugins are shared across projects in this profile.', 'DSH 插件由当前运行环境的所有项目共享，请在用户级管理。'),
    'Claude Code CLI is unavailable': t('Claude Code CLI is unavailable.', '找不到 Claude Code CLI，请检查安装和 PATH。'),
    'This profile has no Plugin Manager': t('This profile has no Plugin Manager.', '当前 DSH 环境未启用插件管理器。'),
    'This Codex CLI did not return its plugin catalog. Configuration declarations are shown.': t('Only configured Codex plugins are shown.', 'Codex CLI 未返回插件目录，仅显示配置文件中的插件。'),
    'OpenCode CLI is unavailable. Saved declarations are shown.': t('Only configured OpenCode plugins are shown.', '找不到 OpenCode CLI，仅显示配置文件中的插件。'),
  }[message] ?? message)
  const refreshLabel = source && updates?.markets.includes(source) ? label('refreshSource') : t('Refresh marketplace', '刷新插件市场')
  return <section className="am-section am-plugins">
    <div className="am-toolbar am-plugin-toolbar">
      <Select value={agent} label={t('Target Agent', '目标 Agent')} options={agentOptions()} disabled={saving || checking} change={id => { setReport(undefined); setAgent(id); setSelected(undefined); setQuery(''); setMessage(undefined) }} />
      <Tabs id="am-plugin-list" label={t('Plugin sources', '插件来源')} value={discovery ? 'sources' : 'installed'} change={id => { setDiscovery(id === 'sources'); setOnlyUpdates(false); setQuery('') }}
        options={[{ id: 'installed', label: t('Installed', '已安装') }, { id: 'sources', label: market ? t('Marketplaces', '插件市场') : t('Browse sources', '浏览来源') }]} />
      <Search label={t('Search plugins', '搜索插件')} change={setQuery} value={query} />
      <div className="am-actions">
        {!(scope === 'project' && (agent === 'dsh' || agent === 'codex')) &&
          <Button variant="outline" disabled={unavailable || !value || (!value.installed && !value.entries.length)} onClick={() => void scan()}>{checking ? t('Checking…', '检查中…') : t('Check updates', '检查更新')}</Button>}
        {agent === 'dsh' && openDshPlugins && <Button variant="outline" type="button" onClick={openDshPlugins}>{t('Open DSH Plugins', '打开 DSH 插件页')}</Button>}
        {value?.installable && <Button variant="primary" type="button" icon={<IconPlusOutlineRegular size={16} />} data-am-tip={t('Install by identifier', '通过插件标识安装')} disabled={unavailable} onClick={() => edit('install', '')}>{t('Install plugin', '安装插件')}</Button>}
      </div>
    </div>
    <div id="am-plugin-list-panel" role="tabpanel" aria-labelledby={'am-plugin-list-' + (discovery ? 'sources' : 'installed')}>
    {data.loading && <Feedback>{t('Reading native plugins…', '正在读取原生插件…')}</Feedback>}
    {data.error && <Feedback error>{data.error} <Button size="sm" disabled={data.loading} onClick={() => setReload(v => v + 1)}>{t('Retry', '重试')}</Button></Feedback>}
    {message && !editing && <Feedback error={message.error}>{message.value}</Feedback>}
    {updates && <div className="am-row am-update-summary">
      <span className="am-muted" role="status">
        {t('Checked', '已比对')} {updates.checked} · {t('Updates available', '插件可更新')} {available.size} · {t('Unknown', '无法判断')} {updates.unknown}
        {market && <> · {t('Changed marketplaces', '市场有变更')} {updates.markets.length} · {t('Unchecked markets', '市场未核实')} {updates.unverified}</>}
      </span>
      {!!available.size && <div className="am-actions">
        <Button size="sm" variant="outline" aria-pressed={onlyUpdates} onClick={() => setOnlyUpdates(v => !v)}>
          {onlyUpdates ? t('Show all', '显示全部') : t('Updates only', '只看可更新')}
        </Button>
        {direct && visibleUpdates.size > 1 && <Button size="sm" variant="primary" disabled={unavailable}
          onClick={() => setBatch([...visibleUpdates])}>{t('Update listed', '批量更新')} ({visibleUpdates.size})</Button>}
      </div>}
    </div>}
    {current?.message && current.message !== value?.message && <Feedback>{note(current.message)}</Feedback>}
    {value?.message && <p className="am-muted">{note(value.message)}</p>}
    {value && <div className="am-catalog" data-browse={discovery || undefined}>
      {discovery && <aside className="am-sources" aria-label={sourceTitle}>
        <div className="am-row am-source-heading">
          <h3>{sourceTitle}</h3>
          {manage && <Button size="sm" className="am-icon-button" aria-label={label('addSource')} disabled={unavailable}
            onClick={() => edit('addSource', '')}><IconPlusOutlineRegular size={17} /></Button>}
        </div>
        <div className="am-source-options">{[...sources].map(([name, group]) =>
          <Button key={name} className="am-source" data-am-tip={t('Browse · ', '浏览 · ') + sourceLabel(name)}
            aria-current={source === name || undefined} onClick={() => { setSelected(name); setQuery(''); setOnlyUpdates(false) }}>
            <span className="am-source-name">{sourceLabel(name)}</span>
            {updates?.markets.includes(name) && <small className="am-update-tag">{t('Changed', '有变更')}</small>}
            <small className="am-source-count">{group.length}</small>
          </Button>)}</div>
      </aside>}
      <div className="am-catalog-main">
        {discovery && source !== undefined && <div className="am-row am-source-heading">
          <h3>{sourceLabel(source)}</h3>
          <span className="am-source-total">{filtered.length}{(query.trim() || filtered.length !== entries.length) && ' / ' + entries.length} {t(filtered.length === 1 ? 'plugin' : 'plugins', '个插件')}</span>
          {manage && value?.sources.includes(source) && <div className="am-actions">
            <Button size="sm" icon={<IconRefreshOutlineRegular size={15} />} data-am-tip={refreshLabel + ' · ' + source}
              disabled={unavailable} onClick={() => edit('refreshSource', source)}>{updates?.markets.includes(source) ? t('Update market', '更新市场') : t('Refresh', '刷新')}</Button>
            <Button size="sm" className="am-remove" data-am-tip={label('removeSource') + ' · ' + source} aria-label={label('removeSource') + ' · ' + source}
              disabled={unavailable} onClick={() => edit('removeSource', source)}>{t('Remove', '移除')}</Button>
          </div>}
        </div>}
        {filtered.length > 0 && <ul className="am-list" key={pageKey + ':' + start}>
          {filtered.slice(start, start + pageSize).map(item => {
            const update = available.get(item)
            const toggle = item.enabled ? 'disable' : 'enable'
            const version = item.version ?? update?.version
            const scopeLabel = item.scope === 'project' ? t('Project', '项目级') : agent === 'dsh' ? t('Shared profile', '当前环境共享') : t('User', '用户级')
            const origin = item.source && item.source !== item.title && (!discovery || item.source !== source) ? item.source : undefined
            return <li key={JSON.stringify([item.id, item.scope, item.path, item.actions.length > 0])} className="am-plugin-row">
              <div className="am-plugin-info">
                <div className="am-plugin-title">
                  <strong>{item.title}</strong>
                  {item.enabled && <EffectiveMark t={t} />}
                  {version && <span>{version}</span>}
                  {update && <span className="am-update-tag">{t('Update available', '可更新')} · {update.latest}</span>}
                </div>
                {item.description && <p className="am-plugin-description">{item.description}</p>}
                {(item.installed || !item.description) && <p className="am-plugin-meta">
                  {[origin, scopeLabel].filter(Boolean).join(' · ')}
                  {item.path && <span className="am-plugin-path">{item.path}</span>}
                </p>}
              </div>
              <div className="am-actions am-plugin-actions">
                {item.actions.includes(toggle) ? <Switch checked={item.enabled} disabled={unavailable} label={t('Enable ', '启用 ') + item.title}
                  onChange={enabled => void apply({ agent, project, scope: item.scope, id: item.id, action: enabled ? 'enable' : 'disable' })} />
                  : !item.actions.includes('install') && <span className="am-muted">{!item.installed ? t('Available', '可安装') : item.enabled ? t('Enabled', '已启用') : t('Disabled', '已停用')}</span>}
                {item.actions.includes('install') && <Button size="sm" variant="outline" disabled={unavailable}
                  aria-label={label('install') + ' · ' + item.title} onClick={() => edit('install', item.id, item.scope)}>{label('install')}</Button>}
                {item.actions.includes('update') && <Button size="sm" className={update ? undefined : 'am-icon-button'}
                  icon={<IconRefreshOutlineRegular size={16} />}
                  variant={update ? 'outline' : 'ghost'} aria-label={label('update') + ' · ' + item.title} disabled={unavailable}
                  data-am-tip={update && direct ? t('Update now · ', '立即更新 · ') + item.title + ' → ' + update.latest + (market ? t(' · Refreshes the native market', ' · 同步刷新原生市场') : '') : undefined}
                  onClick={() => update && direct ? void runPlugin([target(update)]) : edit('update', item.id, item.scope, update?.latest)}>{update && label('update')}</Button>}
                {item.actions.includes('remove') && <Button size="sm" className="am-icon-button am-remove" disabled={unavailable}
                  aria-label={label('remove') + ' · ' + item.title} onClick={() => edit('remove', item.id, item.scope)}><IconTrashOutlineRegular size={16} /></Button>}
              </div>
            </li>
          })}
        </ul>}
        {last > 0 && <div className="am-actions am-pagination">
          <span className="am-muted" role="status">{start + 1}–{Math.min(start + pageSize, filtered.length)} / {filtered.length}</span>
          <Button size="sm" variant="outline" disabled={!start} onClick={() => setPage({ key: pageKey, start: start - pageSize })}>{t('Previous page', '上一页')}</Button>
          <Button size="sm" variant="outline" disabled={start >= last} onClick={() => setPage({ key: pageKey, start: start + pageSize })}>{t('Next page', '下一页')}</Button>
        </div>}
        {!filtered.length && <Empty>{query.trim() || (onlyUpdates && !!updates && !!available.size) ?
          <>{t('No matching plugins.', '没有匹配的插件。')} <Button size="sm" variant="outline" onClick={() => { setOnlyUpdates(false); setQuery('') }}>{t('Clear filters', '清除筛选')}</Button></> :
          discovery ? t('No plugins from this source.', '此来源暂无插件。') : t('No installed plugins.', '暂无已安装插件。')}</Empty>}
      </div>
    </div>}
    </div>
    {batch && <Dialog t={t} title={t('Update listed plugins', '批量更新插件') + ' · ' + agentLabels[agent]} close={() => setBatch(undefined)}>
      <div className="am-form">
        <p>{project ?? t('User configuration', '用户级配置')}</p>
        <p className="am-muted">{t('Updates run in order. The native manager may install a newer version. If an update fails, the rest will continue.', '按顺序更新下列插件。原生管理器可能安装更新的版本，单项失败不影响后续更新。')}</p>
        <ul className="am-list">{batch.map(item => <li key={item.id} className="am-list-row">
          <span>{item.id}</span><span>{item.version} → {item.latest}</span></li>)}</ul>
        <div className="am-actions am-end"><Button variant="outline" data-am-dismiss>{t('Cancel', '取消')}</Button>
          <Button variant="primary" disabled={unavailable || batch.some(item => !visibleUpdates.has(item))}
            onClick={() => { setBatch(undefined); void runPlugin(batch.map(target)) }}>{t('Update', '更新')} ({batch.length})</Button></div>
      </div>
    </Dialog>}
    {editing && <Dialog t={t} busy={busy} dirty={dirty} warning={destructive} title={label(editing.action) + ' · ' + agentLabels[editing.agent]} close={() => { if (!busy) setEditing(undefined) }}>
      <form className="am-form" onSubmit={event => { event.preventDefault(); void apply(editable ? { ...editing, id: editing.id.trim() } : editing) }}>
        <p className="am-muted am-status-line"><AgentLabel agent={editing.agent} />{editing.scope === 'project' ? (project ?? t('No project selected', '未选择项目')) : agent === 'dsh' ? t('Current profile', '当前 Profile') : t('User', '用户级')}</p>
        {editing.action === 'update' && editing.version && <p>{t('Detected version', '检测到新版')} · {editing.version}</p>}
        {editing.action === 'update' && market && <p className="am-muted">{t('The native CLI will refresh the marketplace and update this plugin.', '将通过原生 CLI 刷新市场并更新此插件。')}</p>}
        <label><span>{editing.action.endsWith('Source') ? t('Marketplace name or repository', '插件市场名称或仓库地址') : t('Package identifier', '插件标识')}</span><Input value={editing.id} required readOnly={!editable} maxLength={1024} disabled={busy} data-modal-autofocus
          placeholder={!editable ? undefined : editing.action === 'addSource' ? 'https://github.com/owner/repo' : market ? 'plugin@marketplace' : agent === 'pi' ? 'npm:package' : '@scope/package'}
          onChange={event => setEditing({ ...editing, id: event.target.value })} /></label>
        {editing.action === 'update' && (agent === 'dsh' || agent === 'opencode') && <label><span>{t('Target version', '目标版本')}</span><Input required={agent === 'dsh'} value={editing.version ?? ''} onChange={event => setEditing({ ...editing, version: event.target.value })} /></label>}
        {editing.agent === 'pi' && editing.scope === 'project' && ['install', 'remove', 'update'].includes(editing.action) &&
          <div className="am-check"><Checkbox label={t('Trust Pi project files for this operation', '本次操作允许 Pi 使用项目配置')} checked={editing.approveProject ?? false} onChange={approveProject => setEditing({ ...editing, approveProject })} />{t('Trust Pi project files for this operation', '本次操作允许 Pi 使用项目配置')}</div>}
        {editing.action === 'removeSource' && <p>{t('Remove this marketplace from the current Agent? This affects its catalog and future updates.', '从当前 Agent 移除此插件市场？这会影响该市场的插件浏览和后续更新。')}</p>}
        {editing.action === 'remove' && <p>{projectOverride ? t('This removes the project override and restores inherited settings. The user plugin stays installed.', '移除此项目的单独配置，恢复继承用户级设置，保留已安装的插件。') : t('The native manager will remove this plugin from the selected scope.', '将使用原生管理器卸载此范围内的插件。')}</p>}
        {editing.action === 'install' && <p className="am-muted">{t('This operation installs code through the selected Agent.', '安装会通过目标 Agent 加载插件代码。')}</p>}
        {message && <Feedback error={message.error}>{message.value}</Feedback>}
        <div className="am-actions am-end"><Button type="button" variant="outline" disabled={busy} data-am-dismiss>{t('Cancel', '取消')}</Button>
          <Button type="submit" variant="primary" disabled={busy || !editing.id.trim()}>{busy ? t('Working…', '处理中…') : label(editing.action)}</Button></div>
      </form>
    </Dialog>}
  </section>
}
