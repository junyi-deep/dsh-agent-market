import { pluginSource } from './plugin-sources.ts'
import { useCallback, useState } from 'react'
import type { Agent, PluginList, PluginMutation } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentLabel, agentLabels, agentOptions, Button, Checkbox, Dialog, EffectiveMark, Empty, Feedback, Input, Search, Select, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

export function NativePlugins({ remote, project, scope, version, active, t, openDshPlugins, running, runPlugin }: {
  running: boolean; runPlugin: (input: PluginMutation) => Promise<void>
  remote: MarketRemote; project: string | null; scope: 'user' | 'project'; version: number; active: boolean; t: T; openDshPlugins?: () => void
}) {
  const [agent, setAgent] = useState<Agent>('dsh')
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
  const available = new Map(current?.entries.filter(entry => entry.latest).map(entry => [entry.id, entry]))
  const writeScope = scope === 'project' ? 'project' : 'user'
  const label = (action: PluginMutation['action']) => ({
    install: t('Install', '安装'), remove: t('Uninstall', '卸载'), update: t('Update', '更新'),
    enable: t('Enable', '启用'), disable: t('Disable', '停用'), addSource: t('Add marketplace', '添加插件市场'),
    removeSource: t('Remove marketplace', '移除插件市场'), refreshSource: t('Update marketplace', '更新插件市场'),
  })[action]
  const edit = (action: PluginMutation['action'], id: string, location: 'user' | 'project' = writeScope) =>
    setEditing({ agent, action, project, scope: location, id, ...(action === 'update' && available.has(id) ? { version: available.get(id)?.latest } : {}) })
  const apply = async (input: PluginMutation) => {
    if (busy) return
    if (input.action === 'install' || input.action === 'update') {
      setEditing(undefined)
      setMessage(undefined)
      return runPlugin(input)
    }
    setSaving(true)
    setMessage(undefined)
    try {
      const outcome = await unwrap(remote.plugin(input))
      if (input.action !== 'enable' && input.action !== 'disable') setMessage({ value: outcome.message ?? t('Completed', '已完成') })
      setEditing(undefined)
      setReport(undefined)
      setReload(value => value + 1)
    } catch (error) { setMessage({ value: showError(error), error: true }) }
    finally { setSaving(false) }
  }
  const sources = new Map((value?.sources ?? []).map(name => [name, 0]))
  const entries = value?.entries ?? []
  for (const item of entries) {
    const name = pluginSource(agent, item)
    sources.set(name, (sources.get(name) ?? 0) + 1)
  }
  const source = selected !== undefined && sources.has(selected) ? selected : sources.keys().next().value
  const manage = scope === 'user' && (agent === 'claude' || agent === 'codex')
  const sourceLabel = (name: string) => name || t('Unspecified source', '未标明来源')
  const search = query.trim().toLocaleLowerCase()
  const filtered = entries.filter(item => (!discovery || pluginSource(agent, item) === source) &&
    [item.title, item.id, item.source].join(' ').toLocaleLowerCase().includes(search))
  return <section className="am-section">
    <div className="am-toolbar">
      <Select value={agent} label={t('Target Agent', '目标 Agent')} options={agentOptions()} disabled={saving || checking} change={id => { setReport(undefined); setAgent(id); setSelected(undefined); setQuery(''); setMessage(undefined) }} />
      <Search label={t('Search plugins', '搜索插件')} change={setQuery} value={query} />
      <div className="am-actions">
        {!(scope === 'project' && (agent === 'dsh' || agent === 'codex')) &&
          <Button variant="outline" disabled={busy} onClick={() => void scan()}>{checking ? t('Checking…', '检查中…') : t('Check updates', '检查更新')}</Button>}
        {agent === 'dsh' && openDshPlugins && <Button variant="outline" type="button" onClick={openDshPlugins}>{t('Open DSH Plugins', '打开 DSH 插件页')}</Button>}
        {value?.installable && <Button variant="primary" type="button" disabled={busy} onClick={() => edit('install', '')}>{t('Install plugin', '安装插件')}</Button>}
      </div>
    </div>
    <Tabs id="am-plugin-list" label={t('Plugin sources', '插件来源')} value={discovery ? 'sources' : 'installed'} change={id => setDiscovery(id === 'sources')}
      options={[{ id: 'installed', label: t('Installed', '已安装') }, { id: 'sources', label: market ? t('Marketplaces', '插件市场') : t('Browse sources', '浏览来源') }]} />
    <div id="am-plugin-list-panel" role="tabpanel" aria-labelledby={'am-plugin-list-' + (discovery ? 'sources' : 'installed')}>
    {data.loading && !value && <Feedback>{t('Reading native plugins…', '正在读取原生插件…')}</Feedback>}
    {data.error && <Feedback error>{data.error}</Feedback>}
    {message && !editing && <Feedback error={message.error}>{message.value}</Feedback>}
    {updates && <p className="am-muted" role="status">
      {t('Checked', '已比对')} {updates.checked} · {t('Updates available', '插件可更新')} {available.size} · {t('Unknown', '无法判断')} {updates.unknown}
      {market && <> · {t('Changed marketplaces', '市场有变更')} {updates.markets.length} · {t('Unchecked markets', '市场未核实')} {updates.unverified}</>}
    </p>}
    {current?.message && current.message !== value?.message && <Feedback>{current.message}</Feedback>}
    {value?.message && <p className="am-muted">{value.message}</p>}
    <div className="am-catalog" data-browse={discovery || undefined}>
      {discovery && <aside className="am-sources" aria-label={t('Plugin sources', '插件来源')}>
        <div className="am-row"><h3>{market ? t('Markets', '市场') : t('Sources', '来源')}</h3>
          {manage && <Button size="sm" disabled={busy} onClick={() => edit('addSource', '')}>{label('addSource')}</Button>}
        </div>
        <div className="am-source-options">{[...sources].map(([name, count]) =>
          <Button key={name} className="am-source" title={sourceLabel(name)} aria-current={source === name || undefined}
            onClick={() => { setSelected(name); setQuery('') }}>
            <span>{sourceLabel(name)}</span>{updates?.markets.includes(name) && <small className="am-update-tag">{t('Changed', '有变更')}</small>}<small>{count}</small>
          </Button>)}</div>
      </aside>}
      <div className="am-catalog-main">
        {discovery && source !== undefined && <div className="am-row am-source-heading">
          <h3>{sourceLabel(source)}</h3>
          {manage && value?.sources.includes(source) && <div className="am-actions">
            <Button size="sm" disabled={busy} onClick={() => edit('refreshSource', source)}>{updates?.markets.includes(source) ? t('Update market', '更新市场') : t('Refresh', '刷新')}</Button>
            <Button size="sm" disabled={busy} onClick={() => edit('removeSource', source)}>{t('Remove', '移除')}</Button>
          </div>}
        </div>}
        <ul className="am-list" key={JSON.stringify([agent, discovery, source, query])}>
          {filtered.map(item => {
            const update = available.get(item.id)
            const toggle = item.enabled ? 'disable' : 'enable'
            return <li key={item.id + ':' + item.scope}>
              <div className="am-list-row am-plugin-row"><span><strong>{item.title}</strong>{update && <span className="am-update-tag">{t('Update available', '可更新')} · {update.latest}</span>}<small>{[item.version ?? update?.version, item.source, item.scope === 'project' ? t('Project', '项目级') : t('User / profile', '用户级／Profile')].filter(Boolean).join(' · ')}</small>{item.path && <code>{item.path}</code>}</span>
                <div className="am-actions">
                  {item.enabled && <EffectiveMark t={t} />}
                  {item.actions.includes(toggle) ? <Switch checked={item.enabled} disabled={busy || data.loading} label={t('Enable ', '启用 ') + item.title}
                    onChange={enabled => void apply({ agent, project, scope: item.scope, id: item.id, action: enabled ? 'enable' : 'disable' })} />
                    : <span className="am-muted">{!item.installed ? t('Available', '可安装') : item.enabled ? t('Enabled', '已启用') : t('Disabled', '已停用')}</span>}
                  {item.actions.filter(action => action !== 'enable' && action !== 'disable').map(action =>
                    <Button size="sm" variant={action === 'install' || (action === 'update' && update) ? 'outline' : 'ghost'} key={action} disabled={busy} onClick={() => edit(action, item.id, item.scope)}>{label(action)}</Button>)}
                </div>
              </div>
            </li>
          })}
        </ul>
        {value && !filtered.length && <Empty>{search ? t('No matching plugins.', '没有匹配的插件。') :
          discovery ? t('No plugins from this source.', '此来源暂无插件。') : t('No installed plugins.', '暂无已安装插件。')}</Empty>}
      </div>
    </div>
    </div>
    {editing && <Dialog t={t} title={label(editing.action) + ' · ' + agentLabels[editing.agent]} close={() => { if (!busy) setEditing(undefined) }}>
      <form className="am-form" onSubmit={event => { event.preventDefault(); void apply(editing) }}>
        <p className="am-muted am-status-line"><AgentLabel agent={editing.agent} />{editing.scope === 'project' ? (project ?? t('No project selected', '未选择项目')) : t('User / current profile', '用户级／当前 Profile')}</p>
        {editing.action === 'update' && editing.version && <p>{t('Detected version', '检测到新版')} · {editing.version}</p>}
        {editing.action === 'update' && market && <p className="am-muted">{t('The native CLI will refresh the marketplace and update this plugin.', '将通过原生 CLI 刷新市场并更新此插件。')}</p>}
        <label><span>{editing.action.endsWith('Source') ? t('Marketplace name or repository', '插件市场名称或仓库地址') : t('Package identifier', '插件标识')}</span><Input value={editing.id} required readOnly={!!editing.version} disabled={busy} data-modal-autofocus
          onChange={event => setEditing({ ...editing, id: event.target.value })} /></label>
        {editing.action === 'update' && (agent === 'dsh' || agent === 'opencode') && <label><span>{t('Target version', '目标版本')}</span><Input required={agent === 'dsh'} value={editing.version ?? ''} onChange={event => setEditing({ ...editing, version: event.target.value })} /></label>}
        {editing.agent === 'pi' && editing.scope === 'project' && ['install', 'remove', 'update'].includes(editing.action) &&
          <div className="am-check"><Checkbox label={t('Trust Pi project files for this operation', '本次操作允许 Pi 使用项目配置')} checked={editing.approveProject ?? false} onChange={approveProject => setEditing({ ...editing, approveProject })} />{t('Trust Pi project files for this operation', '本次操作允许 Pi 使用项目配置')}</div>}
        {editing.action === 'install' && <p className="am-muted">{t('This operation installs code through the selected Agent.', '安装会通过目标 Agent 加载插件代码。')}</p>}
        {message && <Feedback error={message.error}>{message.value}</Feedback>}
        <div className="am-actions am-end"><Button type="button" variant="outline" disabled={busy} onClick={() => setEditing(undefined)}>{t('Cancel', '取消')}</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? t('Working…', '处理中…') : label(editing.action)}</Button></div>
      </form>
    </Dialog>}
  </section>
}
