import { useCallback, useState } from 'react'
import type { Agent, PluginMutation } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentLabel, agentLabels, agentOptions, Button, Checkbox, Dialog, EffectiveMark, Empty, Feedback, Input, Search, Select, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

export function NativePlugins({ remote, project, scope, version, active, t, openDshPlugins }: {
  remote: MarketRemote; project: string | null; scope: 'user' | 'project'; version: number; active: boolean; t: T; openDshPlugins?: () => void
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
  const apply = async (input: PluginMutation) => {
    setBusy(true)
    setMessage(undefined)
    try {
      const outcome = await unwrap(remote.plugin(input))
      if (input.action !== 'enable' && input.action !== 'disable') setMessage({ value: outcome.message ?? t('Completed', '已完成') })
      setEditing(undefined)
      setReload(value => value + 1)
    } catch (error) { setMessage({ value: showError(error), error: true }) }
    finally { setBusy(false) }
  }
  return <section className="am-section">
    <div className="am-toolbar">
      <Select value={agent} label={t('Target Agent', '目标 Agent')} options={agentOptions()} disabled={busy} change={id => { setAgent(id); setMessage(undefined) }} />
      <Search label={t('Search plugins', '搜索插件')} change={setQuery} value={query} />
      <div className="am-actions">
        {agent === 'dsh' && openDshPlugins && <Button variant="outline" type="button" onClick={openDshPlugins}>{t('Open DSH Plugins', '打开 DSH 插件页')}</Button>}
        {value?.installable && <Button variant="primary" type="button" onClick={() => edit('install', '')}>{t('Install plugin', '安装插件')}</Button>}
      </div>
    </div>
    <Tabs id="am-plugin-list" label={t('Plugin sources', '插件来源')} value={discovery ? 'sources' : 'installed'} change={id => setDiscovery(id === 'sources')}
      options={[{ id: 'installed', label: t('Installed', '已安装') }, { id: 'sources', label: t('Browse sources', '浏览来源') }]} />
    <div id="am-plugin-list-panel" role="tabpanel" aria-labelledby={'am-plugin-list-' + (discovery ? 'sources' : 'installed')}>
    {data.loading && !value && <Feedback>{t('Reading native plugins…', '正在读取原生插件…')}</Feedback>}
    {data.error && <Feedback error>{data.error}</Feedback>}
    {message && !editing && <Feedback error={message.error}>{message.value}</Feedback>}
    {value?.message && <p className="am-muted">{value.message}</p>}
    <ul className="am-list">
      {value?.entries.filter(item => (item.title + ' ' + (item.source ?? '')).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(item => {
        const toggle = item.enabled ? 'disable' : 'enable'
        return <li key={item.id + ':' + item.scope}>
          <div className="am-list-row am-plugin-row"><span><strong>{item.title}</strong><small>{[item.version, item.source, item.scope === 'project' ? t('Project', '项目级') : t('User / profile', '用户级／Profile')].filter(Boolean).join(' · ')}</small>{item.path && <code>{item.path}</code>}</span>
            <div className="am-actions">
              {item.enabled && <EffectiveMark t={t} />}
              {item.actions.includes(toggle) ? <Switch checked={item.enabled} disabled={busy || data.loading} label={t('Enable ', '启用 ') + item.title}
                onChange={enabled => void apply({ agent, project, scope: item.scope, id: item.id, action: enabled ? 'enable' : 'disable' })} />
                : <span className="am-muted">{!item.installed ? t('Available', '可安装') : item.enabled ? t('Enabled', '已启用') : t('Disabled', '已停用')}</span>}
              {item.actions.filter(action => action !== 'enable' && action !== 'disable').map(action =>
                <Button size="sm" variant={action === 'install' ? 'outline' : 'ghost'} key={action} disabled={busy} onClick={() => edit(action, item.id, item.scope)}>{label(action)}</Button>)}
            </div>
          </div>
        </li>
      })}
    </ul>
    {value && !value.entries.length && <Empty>{t('No plugins are listed for this Agent and scope.', '此 Agent 和范围下没有插件记录。')}</Empty>}
    {discovery && value && <section className="am-source-list"><div className="am-row"><h2>{t('Native sources', '原生来源')}</h2>
      {scope !== 'project' && (agent === 'claude' || agent === 'codex') && <Button type="button" variant="outline" onClick={() => edit('addSource', '')}>{t('Add source', '添加来源')}</Button>}</div>
      {value.sources.map(source => <div className="am-list-row" key={source}><span>{source}</span>
        {scope !== 'project' && (agent === 'claude' || agent === 'codex') && <div className="am-actions">
          <Button variant="outline" type="button" onClick={() => edit('refreshSource', source)}>{t('Refresh', '刷新')}</Button>
          <Button variant="outline" type="button" onClick={() => edit('removeSource', source)}>{t('Remove', '移除')}</Button>
        </div>}</div>)}
    </section>}
    </div>
    {editing && <Dialog t={t} title={label(editing.action) + ' · ' + agentLabels[editing.agent]} close={() => { if (!busy) setEditing(undefined) }}>
      <form className="am-form" onSubmit={event => { event.preventDefault(); void apply(editing) }}>
        <p className="am-muted am-status-line"><AgentLabel agent={editing.agent} />{editing.scope === 'project' ? (project ?? t('No project selected', '未选择项目')) : t('User / current profile', '用户级／当前 Profile')}</p>
        <label><span>{t('Package or source identifier', '插件或来源标识')}</span><Input value={editing.id} required disabled={busy} data-modal-autofocus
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
