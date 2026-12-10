import { useCallback, useState } from 'react'
import { agents, type Agent, type PluginMutation } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { agentLabels, Dialog, Empty, Feedback, Search, showError, unwrap, useRead, type T } from './ui.tsx'

export function NativePlugins({ remote, project, scope, version, active, t, openDshPlugins }: {
  remote: MarketRemote; project: string | null; scope: 'user' | 'project' | 'effective'; version: number; active: boolean; t: T; openDshPlugins?: () => void
}) {
  const [agent, setAgent] = useState<Agent>('dsh')
  const [discovery, setDiscovery] = useState(false)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<PluginMutation>()
  const [message, setMessage] = useState<{ value: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const load = useCallback(async (signal: AbortSignal) => {
    void version; void reload
    return { agent, result: await unwrap(remote.plugins({ agent, project, scope, discovery }, signal)) }
  }, [remote, agent, project, scope, discovery, version, reload])
  const data = useRead(active ? load : null)
  const value = data.value?.agent === agent ? data.value.result : undefined
  const writeScope = scope === 'project' ? 'project' : 'user'
  const label = (action: PluginMutation['action']) => ({
    install: t('Install', '安装'), remove: t('Uninstall', '卸载'), update: t('Update', '更新'),
    enable: t('Enable', '启用'), disable: t('Disable', '停用'), addSource: t('Add source', '添加来源'),
    removeSource: t('Remove source', '移除来源'), refreshSource: t('Refresh source', '刷新来源'),
  })[action]
  const edit = (action: PluginMutation['action'], id: string, location: 'user' | 'project' = writeScope) =>
    setEditing({ agent, action, project, scope: location, id })
  const apply = async () => {
    if (!editing) return
    setBusy(true)
    setMessage(undefined)
    try {
      const outcome = await unwrap(remote.plugin(editing))
      setMessage({ value: outcome.message ?? t('Completed', '已完成') })
      setEditing(undefined)
      setReload(value => value + 1)
    } catch (error) { setMessage({ value: showError(error), error: true }) }
    finally { setBusy(false) }
  }
  return <section className="am-section">
    <div className="am-toolbar">
      <select aria-label={t('Target Agent', '目标 Agent')} value={agent} onChange={event => { setAgent(event.target.value as Agent); setMessage(undefined) }}>
        {agents.map(id => <option key={id} value={id}>{agentLabels[id]}</option>)}
      </select>
      <Search label={t('Search plugins', '搜索插件')} change={setQuery} value={query} />
      <div className="am-actions">
        <button className="am-button" type="button" aria-pressed={discovery} onClick={() => setDiscovery(value => !value)}>{discovery ? t('Show installed', '只看已安装') : t('Browse sources', '浏览来源')}</button>
        {agent === 'dsh' && openDshPlugins && <button className="am-button" type="button" onClick={openDshPlugins}>{t('Open DSH Plugins', '打开 DSH 插件页')}</button>}
        {value?.installable && <button className="am-button am-primary" type="button" onClick={() => edit('install', '')}>{t('Install plugin', '安装插件')}</button>}
      </div>
    </div>
    {data.loading && !value && <Feedback>{t('Reading native plugins…', '正在读取原生插件…')}</Feedback>}
    {data.error && <Feedback error>{data.error}</Feedback>}
    {message && !editing && <Feedback error={message.error}>{message.value}</Feedback>}
    {value?.message && <p className="am-muted">{value.message}</p>}
    <ul className="am-list">
      {value?.entries.filter(item => (item.title + ' ' + (item.source ?? '')).toLocaleLowerCase().includes(query.toLocaleLowerCase())).map(item => <li key={item.id + ':' + item.scope}>
        <div className="am-list-row am-plugin-row"><span><strong>{item.title}</strong><small>{[item.version, item.source, item.scope === 'project' ? t('Project', '项目级') : t('User / profile', '用户级／Profile')].filter(Boolean).join(' · ')}</small>{item.path && <code>{item.path}</code>}</span>
          <div className="am-actions"><span className="am-state" data-state={item.enabled ? 'configured' : 'disabled'}>{!item.installed ? t('Available', '可安装') : item.enabled ? t('Enabled', '已启用') : t('Disabled', '已停用')}</span>
            {item.actions.filter(action => action !== 'enable' && action !== 'disable' || (action === 'enable') !== item.enabled).map(action => <button type="button" className="am-button" key={action} onClick={() => edit(action, item.id, item.scope)}>{label(action)}</button>)}</div>
        </div>
      </li>)}
    </ul>
    {value && !value.entries.length && <Empty>{t('No plugins are listed for this Agent and scope.', '此 Agent 和范围下没有插件记录。')}</Empty>}
    {discovery && value && <section className="am-source-list"><div className="am-row"><h2>{t('Native sources', '原生来源')}</h2>
      {scope !== 'project' && (agent === 'claude' || agent === 'codex') && <button type="button" className="am-button" onClick={() => edit('addSource', '')}>{t('Add source', '添加来源')}</button>}</div>
      {value.sources.map(source => <div className="am-list-row" key={source}><span>{source}</span>
        {scope !== 'project' && (agent === 'claude' || agent === 'codex') && <div className="am-actions">
          <button className="am-button" type="button" onClick={() => edit('refreshSource', source)}>{t('Refresh', '刷新')}</button>
          <button className="am-button" type="button" onClick={() => edit('removeSource', source)}>{t('Remove', '移除')}</button>
        </div>}</div>)}
    </section>}
    {editing && <Dialog title={label(editing.action) + ' · ' + agentLabels[editing.agent]} close={() => { if (!busy) setEditing(undefined) }}>
      <form className="am-form" onSubmit={event => { event.preventDefault(); void apply() }}>
        <p className="am-muted">{editing.scope === 'project' ? (project ?? t('No project selected', '未选择项目')) : t('User / current profile', '用户级／当前 Profile')}</p>
        <label><span>{t('Package or source identifier', '插件或来源标识')}</span><input value={editing.id} required disabled={busy}
          onChange={event => setEditing({ ...editing, id: event.target.value })} /></label>
        {editing.action === 'update' && (agent === 'dsh' || agent === 'opencode') && <label><span>{t('Target version', '目标版本')}</span><input required={agent === 'dsh'} value={editing.version ?? ''} onChange={event => setEditing({ ...editing, version: event.target.value })} /></label>}
        {editing.agent === 'pi' && editing.scope === 'project' && ['install', 'remove', 'update'].includes(editing.action) &&
          <label className="am-check"><input type="checkbox" checked={editing.approveProject ?? false} onChange={event => setEditing({ ...editing, approveProject: event.target.checked })} />{t('Trust Pi project files for this operation', '本次操作允许 Pi 使用项目配置')}</label>}
        {editing.action === 'install' && <p className="am-muted">{t('This operation installs code through the selected Agent.', '安装会通过目标 Agent 加载插件代码。')}</p>}
        {message && <Feedback error={message.error}>{message.value}</Feedback>}
        <div className="am-actions am-end"><button type="button" className="am-button" disabled={busy} onClick={() => setEditing(undefined)}>{t('Cancel', '取消')}</button>
          <button type="submit" className="am-button am-primary" disabled={busy}>{busy ? t('Working…', '处理中…') : label(editing.action)}</button></div>
      </form>
    </Dialog>}
  </section>
}
