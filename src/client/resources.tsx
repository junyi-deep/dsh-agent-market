import { summarizeChanges } from './resource-results.ts'
import { needsSkillReview, runSkillUpgrades } from './skill-upgrades.ts'
import { SkillSources, sources, type Choice } from './skill-sources.tsx'
import { useRef, useState, type ReactNode } from 'react'
import {
  IconDeliverDocRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconFolderOpenOutlineRegular,
  IconTrashOutlineRegular, Menu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { agents, type Agent, type Asset, type Command, type Location, type Preview, type PreviewRequest, type Snapshot, type SkillCheck } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentIcon } from './agent-icons.tsx'
import { ResourceForm, ReviewChanges, type FormKind } from './forms.tsx'
import { AgentLabel, agentLabels, Button, Checkbox, Confirm, Dialog, EffectiveMark, Empty, Feedback, Search, Select, showError, unwrap, type T } from './ui.tsx'

type Kind = Asset['kind']
type Scope = Location['scope']
type Row = { id: string; name: string; asset?: Asset; locations: Location[] }

function shown(locations: Location[], agent: Agent) {
  const items = locations.filter(item => item.agent === agent && (item.kind !== 'skill' || item.direct))
  const live = items.find(item => item.kind === 'skill' && !item.backup)
  if (live) return live
  return items.findLast(item => item.status !== 'overridden') ?? items.at(-1)
}

const applied = (item?: Location) => !!item && (item.active ?? !['disabled', 'unsupported'].includes(item.status))
const effective = (item: Location) => item.status === 'configured' || item.status === 'inherited'
const sourceLocation = (row: Row) => row.locations.find(item => !item.backup && item.status !== 'unsupported' && item.path !== 'DSH profile')

function canToggle(row: Row, agent: Agent, kind: Kind) {
  const item = shown(row.locations, agent)
  if (item) return !!item.writable && (kind !== 'prompt' || !!row.asset) && item.status !== 'unsupported'
  return !!row.asset || (kind !== 'prompt' && !!sourceLocation(row))
}

export function Resources({ kind, snapshot, project, scope, remote, t, pickDirectory, refresh, loading, onBusyChange }: {
  kind: Kind; snapshot: Snapshot; project: string | null; scope: Scope; remote: MarketRemote; t: T
  pickDirectory: () => Promise<string | null>; refresh: () => void; loading: boolean; onBusyChange?: (busy: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const [busy, setWorking] = useState(false)
  const setBusy = (next: boolean) => { setWorking(next); onBusyChange?.(next) }
  const [feedback, setFeedback] = useState<{ message: string; details?: string[]; error?: boolean }>()
  const [announcement, setAnnouncement] = useState('')
  const [form, setForm] = useState<{ kind: FormKind; asset?: Asset; locations?: Location[] }>()
  const [review, setReview] = useState<{ preview: Preview; title: string; deleteId?: string; save?: Command }>()
  const [remove, setRemove] = useState<Row>()
  const [connection, setConnection] = useState<Row>()
  const [testSource, setTestSource] = useState('')
  const [testResult, setTestResult] = useState<{ message: string; error?: boolean }>()
  const [checking, setChecking] = useState(false)
  const [checks, setChecks] = useState<SkillCheck[]>()
  const [onlyUpdates, setOnlyUpdates] = useState(false)
  const [choice, setChoice] = useState<Choice>()
  const [upgrades, setUpgrades] = useState<SkillCheck[]>()
  const records = snapshot.assets.filter(item => item.kind === kind)
  const groups = new Map<string, Row>()
  for (const item of records) {
    const local = (item.project ?? null) === project
    if (!local && !snapshot.locations.some(location => location.assetId === item.id)) continue
    const id = kind === 'prompt' ? item.id : item.name
    const previous = groups.get(id)
    if (!previous || local) groups.set(id, { id, name: item.name, asset: item, locations: [] })
  }
  for (const item of snapshot.locations) {
    if (item.kind !== kind) continue
    const id = kind === 'prompt' ? item.assetId ?? item.path : item.name
    const previous = groups.get(id)
    if (previous) previous.locations.push(item)
    else groups.set(id, { id, name: item.name, locations: [item] })
  }
  const normalized = query.trim().toLocaleLowerCase()
  const checksById = new Map(checks?.map(item => [item.id, item]))
  const updatesCount = checks?.filter(item => item.status === 'available').length ?? 0
  const restricted = onlyUpdates && updatesCount > 0
  const rows = [...groups.values()]
    .filter(row => !restricted || (row.asset && checksById.get(row.asset.id)?.status === 'available'))
    .filter(row => [row.name, ...row.locations.flatMap(item => [item.path, item.description ?? '']),
    row.asset?.kind === 'skill' ? row.asset.description + ' ' + row.asset.source : ''].some(value => value.toLocaleLowerCase().includes(normalized)))
    .sort((a, b) => a.name.localeCompare(b.name))
  const label = kind === 'mcp' ? 'MCP' : kind === 'skill' ? 'Skills' : t('Prompts', '提示词')
  const blocked = busy || loading
  const command = (input: Command) => unwrap(remote.command(input))
  const preview = (input: PreviewRequest) => unwrap(remote.preview(input))
  const error = (caught: unknown) => setFeedback({ message: showError(caught), error: true })

  async function work(fn: () => Promise<void>) {
    if (blocked) return
    setBusy(true)
    setFeedback(undefined)
    setAnnouncement('')
    try { await fn() } catch (caught) { error(caught) } finally { setBusy(false) }
  }

  const gitSkills = [...groups.values()].flatMap(({ asset }) =>
    asset?.kind === 'skill' && asset.gitRef !== undefined ? [asset.id] : [])
  const available = rows.flatMap(row => {
    const check = row.asset && checksById.get(row.asset.id)
    return check?.status === 'available' && check.token ? [check] : []
  })
  const scan = () => work(async () => {
    setChecks(undefined)
    setOnlyUpdates(false)
    setChecking(true)
    try {
      const next: SkillCheck[] = []
      for (let offset = 0; offset < gitSkills.length; offset += 1000) {
        const response = await command({ action: 'checkSkills', ids: gitSkills.slice(offset, offset + 1000) })
        next.push(...(response.skills ?? []))
      }
      setChecks(next)
    } finally { setChecking(false) }
  })
  const skillName = (id: string) => records.find(item => item.id === id)?.name ?? id
  const applyUpgrades = (items: SkillCheck[]) => work(async () => {
    setUpgrades(undefined)
    const failed = await runSkillUpgrades(items, async (id, token, index) => {
      setFeedback({ message: t('Updating', '正在更新') + ' ' + (index + 1) + '/' + items.length + ' · ' + skillName(id) })
      await command({ action: 'updateSkill', id, token })
    }, result => setChecks(rows => rows?.map(row => row.id === result.id ? result : row)))
    if (failed) setOnlyUpdates(false)
    setFeedback({ error: failed > 0, message: t('Updated', '已更新') + ' ' + (items.length - failed) + '/' + items.length +
      (failed ? t(' · See failed rows and check again.', ' · 请查看失败条目，处理后重新检查。') : '') })
    refresh()
  })

  async function plan(row: Row, targets: Agent[], selected: boolean, deleting = false, recordId?: string, exact?: Location, resync = false) {
    const core = { project, scope, agents: targets }
    if (kind === 'mcp') {
      if (deleting || !selected) return preview({ ...core, kind, name: row.name, action: 'remove', assetId: deleting ? undefined : recordId ?? row.asset?.id,
        locationId: targets.length === 1 ? shown(row.locations, targets[0]!)?.id : undefined })
      const current = targets.length === 1 ? shown(row.locations, targets[0]!) : undefined
      return preview({ ...core, kind, name: row.name, assetId: row.asset?.id, locationId: current?.id ?? sourceLocation(row)?.id,
        action: current?.status === 'disabled' ? 'enable' : 'publish' })
    }
    const id = recordId ?? row.asset?.id
    if (!id) throw new Error(t('The configuration source could not be read.', '无法读取配置来源。'))
    const locations = exact ? [exact] : row.locations.filter(item => targets.includes(item.agent) && item.direct && (!deleting || item.managed))
    return kind === 'skill' ? preview({ ...core, kind, assetId: id, shared: !!exact && !exact.direct, resync, action: selected ? 'publish' : 'remove', locationIds: locations.map(item => item.id) })
      : preview({ ...core, kind, assetId: id, action: selected ? 'apply' : 'remove' })
  }

  async function commit(change: Preview, deleteId?: string, save?: Command) {
    const invalid = change.changes.find(line => line.error)
    if (invalid) throw new Error(invalid.error)
    try {
      const outcome = await command({ action: 'apply', id: change.id })
      const results = outcome.results ?? []
      const { updated, unchanged, failures } = summarizeChanges(results)
      const counts = t('Updated', '已更新') + ' ' + updated + ' · ' + t('Unchanged', '无变化') + ' ' + unchanged
      const guidance = t('Check the refreshed list before retrying.', '重试前请核对重新读取的配置。')
      if (failures.length || results.length !== change.changes.length) {
        const details = failures.map(item => item.path + ' · ' + (item.message || t('Write failed', '写入失败')))
        if (results.length !== change.changes.length) details.push(t('Missing results for some locations.', '部分路径未返回结果。'))
        setFeedback({ error: true, message: counts + ' · ' + t('Failed', '失败') + ' ' + failures.length + ' · ' + guidance, details })
        return
      }
      try {
        if (save) await command(save)
        if (deleteId) await command({ action: 'deleteAsset', id: deleteId })
      } catch (caught) {
        setFeedback({ error: true, message: counts + ' · ' + t('Could not save the resource record.', '未能保存资源记录。') + guidance, details: [showError(caught)] })
        return
      }
      if (results.length > 1) setFeedback({ message: counts })
      else setAnnouncement(counts)
    } finally { setChecks(undefined); refresh() }
  }

  function toggle(row: Row, targets: Agent[], selected: boolean, exact?: Location, resync = false) {
    if (kind === 'skill' && !row.asset) {
      setChoice({ row, agent: targets[0], enable: selected })
      return
    }
    void work(async () => {
      let recordId: string | undefined
      // Preserve a definition before removing its native declaration.
      if (kind === 'mcp' && !selected && !row.asset) {
        const source = targets.length === 1 ? shown(row.locations, targets[0]!) : sourceLocation(row)
        if (source) {
          recordId = (await command({ action: 'importNative', project, id: source.id })).id
          if (!recordId) throw new Error(t('Refresh the MCP list and try again.', '请刷新 MCP 列表后重试。'))
        }
      }
      const changes = await plan(row, targets, selected, false, recordId, exact, resync)
      const invalid = changes.changes.find(item => item.error)
      if (invalid) throw new Error(invalid.error)
      const shared = changes.changes.some(line => line.agents.some(agent => !targets.includes(agent)))
      if (kind === 'skill' && changes.changes.some(line => ['backup', 'restore', 'resync'].includes(line.label))) {
        setReview({ title: (resync ? t('Sync managed version', '同步托管版') : selected ? t('Restore original skill', '恢复原技能') : t('Back up and disable', '备份并停用')) + ' · ' + row.name, preview: changes })
      } else if (kind === 'mcp' && (targets.length > 1 || changes.changes.length > 1 || row.locations.some(item => item.conflict))) {
        setReview({ title: t('Review MCP changes', '确认 MCP 配置变更') + ' · ' + row.name, preview: changes })
      } else if (shared || kind === 'prompt') {
        const title = shared ? t('Review shared configuration', '确认共用配置变更') : t('Review instruction file', '确认指令文件变更')
        setReview({ title: title + ' · ' + row.name, preview: changes })
      } else await commit(changes)
    })
  }

  function deleteRow(row: Row) {
    void work(async () => {
      const locations = kind === 'skill' ? row.locations.filter(item => item.managed && item.direct) : row.locations
      const targets = [...new Set(locations.map(item => item.agent))]
      if (locations.some(item => !item.writable)) {
        throw new Error(t('This row contains a read-only native declaration. Manage it in the original Agent.', '此条目包含只读的原生声明，请在原 Agent 中管理。'))
      }
      const deleteId = row.asset && (row.asset.project ?? null) === project ? row.asset.id : undefined
      if (targets.length) {
        const changes = await plan(row, targets, false, true, deleteId)
        if (kind === 'skill' && changes.changes.some(line => line.label === 'backup')) {
          throw new Error(t('Local changes detected. Back up and disable this copy first.', '发现本地修改。请先单独备份并停用该副本。'))
        }
        setReview({ title: (kind === 'skill' ? t('Uninstall skill', '卸载技能') : t('Delete', '删除')) + ' · ' + row.name,
          preview: changes, deleteId })
      } else if (deleteId) {
        await command({ action: 'deleteAsset', id: deleteId })
        setChecks(undefined)
        refresh()
      }
    })
  }

  function edit(row: Row) {
    void work(async () => {
      let item = row.asset
      const source = sourceLocation(row)
      if (!item && kind === 'mcp' && source) {
        const imported = await command({ action: 'importNative', project, id: source.id })
        const current = await unwrap(remote.snapshot({ scope, project }))
        item = current.assets.find(value => value.id === imported.id || (value.kind === 'mcp' && value.name === row.name && (value.project ?? null) === project))
        refresh()
      }
      if (item) setForm({ kind, asset: item, locations: row.locations })
    })
  }

  function open(row: Row, folder: boolean) {
    void work(async () => {
      const location = row.locations.find(item => !item.backup && item.status !== 'overridden') ?? sourceLocation(row)
      await command({ action: 'openResource', project, folder, locationId: (kind === 'prompt' || kind === 'skill') && row.asset ? undefined : location?.id, assetId: row.asset?.id })
    })
  }

  function copy(row: Row) {
    void work(async () => {
      const source = sourceLocation(row)
      const body = row.asset?.kind === 'mcp' ? JSON.stringify({ [row.name]: row.asset.spec }, null, 2)
        : source ? (await command({ action: 'inspect', project, id: source.id })).body : undefined
      if (!body) throw new Error(t('No MCP definition to copy.', '未找到可复制的 MCP 配置。'))
      await navigator.clipboard.writeText(body)
      setFeedback({ message: t('MCP configuration copied.', 'MCP 配置已复制。') })
    })
  }

  const canEdit = (row: Row) => !!row.asset || !!sourceLocation(row)
  const nativeTests = connection?.locations.filter(item => !item.backup && item.status !== 'unsupported' && item.path !== 'DSH profile') ?? []
  const check = async () => {
    if (!connection || blocked) return
    setBusy(true)
    setTestResult(undefined)
    try {
      const result = await command({ action: 'testMcp', project, assetId: connection.asset?.id, locationId: testSource || undefined })
      setTestResult({ message: t('Connection successful', '连接成功') + (result.message?.replace(/^Connected/, '') ?? '') })
    } catch (caught) { setTestResult({ message: showError(caught), error: true }) }
    finally { setBusy(false) }
  }

  return <section className="am-section" aria-label={label} aria-busy={blocked}>
    <div className="am-toolbar">
      <Search label={t('Search ', '搜索 ') + label} value={query} change={setQuery} />
      <div className="am-actions">
        {kind === 'skill' && <Button variant="outline" disabled={blocked || !gitSkills.length} onClick={() => void scan()}>
          {checking ? t('Checking…', '检查中…') : t('Check updates', '检查更新')}
        </Button>}
        {kind === 'mcp' && <Button variant="outline" type="button" disabled={blocked} onClick={() => setForm({ kind: 'paste' })}>{t('Import', '导入')}</Button>}
        <Button variant="primary" type="button" disabled={blocked} onClick={() => setForm({ kind })}>{kind === 'skill' ? t('Add skill', '添加技能') : kind === 'mcp' ? t('New MCP', '新建 MCP') : t('New prompt', '新建提示词')}</Button>
      </div>
    </div>
    <span className="am-visually-hidden" role="status">{announcement}</span>
    {kind === 'skill' && groups.size > 0 && !gitSkills.length && !loading && <p className="am-muted">{t('Update checks require a skill added from Git.', '通过 Git 仓库添加技能后可检查更新。')}</p>}
    {checks && <div className="am-row am-update-summary">
      <span className="am-muted" role="status">
        {t('Checked Git skills', '已检查 Git 技能')} {checks.length} · {t('Available', '可更新')} {updatesCount} · {t('Failed', '失败')} {checks.filter(c => c.status === 'failed').length}
      </span>
      {updatesCount > 0 && <div className="am-actions">
        <Button size="sm" variant="outline" disabled={blocked} aria-pressed={onlyUpdates} onClick={() => setOnlyUpdates(v => !v)}>
          {onlyUpdates ? t('Show all', '显示全部') : t('Updates only', '只看可更新')}
        </Button>
        {available.length > 1 && <Button size="sm" variant="primary" disabled={blocked} onClick={() => setUpgrades(available)}>
          {t('Update listed', '批量更新')} ({available.length})
        </Button>}
      </div>}
    </div>}
    {feedback && <Feedback error={feedback.error}>{feedback.message}
      {feedback.details?.map((message, index) => <span key={index}><br />{message}</span>)}
    </Feedback>}
    {loading && !rows.length ? <div className="am-skeleton" aria-label={t('Loading', '正在加载')} role="status"><span /><span /><span /></div>
      : <div className="am-table-scroll"><table className="am-matrix" aria-label={label}>
        <thead><tr><th scope="col">{t('Name', '名称')}</th>{agents.map(agent => <th scope="col" key={agent}>
          <span className="am-matrix-agent" data-am-tip={agentLabels[agent]}><AgentIcon agent={agent} /><span>{agentLabels[agent]}</span></span>
        </th>)}<th scope="col">{t('Actions', '操作')}</th></tr></thead>
        <tbody>{rows.length ? rows.map(row => {
          const skillFiles = kind === 'skill' ? sources(row) : []
          const parked = skillFiles.some(item => item.backup)
          const check = row.asset && checksById.get(row.asset.id)
          const description = kind === 'skill' ? (row.asset?.kind === 'skill' ? row.asset.description : row.locations[0]?.description)
            : kind === 'prompt' && !row.asset ? row.locations[0]?.path : kind === 'mcp' && row.asset?.kind === 'mcp' ? row.asset.spec.transport : undefined
          const checked = agents.filter(agent => applied(shown(row.locations, agent)) && canToggle(row, agent, kind))
          const unchecked = agents.filter(agent => !applied(shown(row.locations, agent)) && canToggle(row, agent, kind))
          return <tr key={row.id}>
            <th scope="row"><div className="am-resource-title"><span className="am-resource-name" data-am-tip={row.name}>{row.name}</span>
              {kind === 'skill' && <Button size="sm" className="am-source-button" data-am-tip={(row.asset ? t('View sources · ', '查看来源 · ') : t('View and import · ', '查看来源并导入 · ')) + row.name} aria-label={t('Skill sources','技能来源') + ' · ' + row.name} onClick={() => setChoice({ row })} disabled={blocked}>
                {row.asset ? t('Sources', '来源') : t('Import', '导入')}{skillFiles.length > 1 ? ' (' + skillFiles.length + ')' : ''}
                {parked && t(' · Backed up',' · 已备份')}
              </Button>}
              {check?.status === 'available' && <Button size="sm" variant="outline" className="am-upgrade" disabled={blocked || !check.token}
                data-am-tip={t('Update skill and managed copies', '更新技能及托管副本') + ' · ' + row.name + ' · ' + check.paths.length}
                onClick={() => needsSkillReview(check, row.locations) ? setUpgrades([check]) : void applyUpgrades([check])}>
                {t('Update', '更新')} · {check.revision?.slice(0, 7)}
              </Button>}
              </div>
              {check?.status === 'failed' && <small className="am-check-error">{t('Failed', '失败')} · {check.message}</small>}
              {description && <small data-am-tip={description}>{description}</small>}
              {kind === 'mcp' && row.locations.some(item => item.conflict) && <small>{t('Different native definitions', '原生配置不一致')}</small>}
            </th>
            {agents.map(agent => {
              const item = shown(row.locations, agent)
              const inherited = kind === 'skill' && row.locations.some(loc => loc.agent === agent && !loc.direct && applied(loc))
              const status = item?.status === 'pending' ? t('Local approval required', '待本机启用')
                : item?.status === 'overridden' ? t('Overridden', '已覆盖')
                  : kind === 'prompt' && !row.asset ? t('Native instruction file', '原生指令文件') : undefined
              const hint = [agentLabels[agent], status, item?.path].filter(Boolean).join(' · ')
              return <td key={agent}><div className="am-matrix-cell" data-am-tip={hint}>
                <Checkbox className="am-matrix-checkbox" label={row.name + ' · ' + agentLabels[agent]} checked={applied(item)} disabled={blocked || !canToggle(row, agent, kind)}
                  onChange={value => toggle(row, [agent], value)} />
                {item && effective(item) && <EffectiveMark t={t} />}
                {item?.status === 'pending' && <span className="am-shared">{t('Pending', '待启用')}</span>}
                {inherited && <button type="button" className="am-shared" disabled={blocked} aria-label={row.name + ' · ' + agentLabels[agent] + t(' shared sources',' 共享来源')} onClick={() => setChoice({ row })}>{t('Shared','共享')}</button>}
              </div></td>
            })}
            <td><div className="am-resource-actions">
              {kind === 'skill' ? <>
                <RowButton label={t('Open directory', '打开目录')} name={row.name} disabled={blocked} onClick={() => open(row, true)}><IconFolderOpenOutlineRegular size={16} /></RowButton>
                <RowButton label={t('Open document', '打开文档')} name={row.name} disabled={blocked} onClick={() => open(row, false)}><IconDeliverDocRegular size={16} /></RowButton>
                <RowButton label={t('Uninstall', '卸载')} name={row.name} disabled={blocked || !row.asset || parked || skillFiles.some(item => item.managed && !item.direct)} onClick={() => row.locations.some(item => item.managed) ? deleteRow(row) : setRemove(row)}><IconTrashOutlineRegular size={16} /></RowButton>
              </> : kind === 'mcp' ? <>
                <RowButton label={t('Edit', '编辑')} name={row.name} disabled={blocked || !canEdit(row)} onClick={() => edit(row)}><IconEditOutlineRegular size={16} /></RowButton>
                <McpMenu t={t} name={row.name} disabled={blocked} items={[
                  { id: 'check', label: t('Check connectivity', '检查连通性'), disabled: !canEdit(row), run: () => {
                    setTestResult(undefined); setTestSource(sourceLocation(row)?.id ?? ''); setConnection(row)
                  } },
                  { id: 'copy', label: t('Copy JSON', '复制 JSON'), disabled: !canEdit(row), run: () => copy(row) },
                  { id: 'on', label: t('Apply to all', '应用到全部 Agent'), disabled: !unchecked.length, run: () => toggle(row, unchecked, true) },
                  { id: 'off', label: t('Unapply from all', '取消应用到全部 Agent'), disabled: !checked.length, run: () => toggle(row, checked, false) },
                  { id: 'delete', label: t('Delete…', '删除…'), disabled: row.locations.some(item => !item.writable), run: () => row.locations.length ? deleteRow(row) : setRemove(row) },
                ]} />
              </> : row.asset ? <>
                <RowButton label={t('Edit', '编辑')} name={row.name} disabled={blocked} onClick={() => edit(row)}><IconEditOutlineRegular size={16} /></RowButton>
                <RowButton label={t('Delete', '删除')} name={row.name} disabled={blocked} onClick={() => row.locations.length ? deleteRow(row) : setRemove(row)}><IconTrashOutlineRegular size={16} /></RowButton>
              </> : <RowButton label={t('Open document', '打开文档')} name={row.name} disabled={blocked} onClick={() => open(row, false)}><IconDeliverDocRegular size={16} /></RowButton>}
            </div></td>
          </tr>
        }) : <tr><td colSpan={7}><Empty>{normalized || restricted ? <>{t('No matching entries.', '没有符合条件的条目。')} <Button size="sm" onClick={() => { setQuery(''); setOnlyUpdates(false) }}>{t('Clear filters', '清除筛选')}</Button></> : kind === 'skill' ? t('Add a local or GitHub skill to get started.', '可从本地目录或 GitHub 添加技能。') : kind === 'mcp' ? t('Create or import an MCP server.', '可新建 MCP 或导入已有配置。') : t('Create a prompt to apply it to an Agent.', '新建提示词后即可应用到 Agent。')}</Empty></td></tr>}</tbody>
      </table></div>}
    {!!snapshot.errors.length && <details className="am-diagnostics"><summary>{t('Configuration diagnostics', '配置诊断')} ({snapshot.errors.length})</summary>
      <ul>{snapshot.errors.map((failure, index) => <li key={index}><AgentLabel agent={failure.agent} /> {failure.message}</li>)}</ul>
    </details>}
    {choice && <SkillSources {...{ choice, remote, project, t }} disabled={blocked} close={() => setChoice(undefined)}
      toggle={(item, resync) => { setChoice(undefined); toggle(choice.row, [item.agent], !!item.backup, item, resync) }}
      select={item => {
        setChoice(undefined)
        void work(async () => {
          const { id } = await command({ action: 'importNative', project, id: item.id })
          if (!id) throw new Error(t('Import failed','导入失败'))
          setChecks(undefined)
          refresh()
          if (choice.agent) {
            const changes = await plan(choice.row, [choice.agent], !!choice.enable, false, id, choice.enable ? undefined : item)
            setReview({ title: (choice.enable ? t('Enable','启用') : t('Back up and disable','备份并停用')) + ' · ' + choice.row.name, preview: changes })
          }
        })
      }} />}
    {form && <ResourceForm t={t} existingNames={groups} kind={form.kind} asset={form.asset} busy={busy} pickDirectory={pickDirectory} close={() => setForm(undefined)}
      act={async input => {
        if (busy) return
        setBusy(true)
        setFeedback(undefined)
        try {
          if (input.action !== 'saveMcp' && input.action !== 'savePrompt' && input.action !== 'importText' && input.action !== 'importSkill' && input.action !== 'gitSkill') {
            throw new Error('Unsupported resource form')
          }
          const save = { ...input, project }
          const targets = [...new Set((form.locations ?? []).filter(item => applied(item) && item.writable).map(item => item.agent))]
          if ((save.action === 'saveMcp' || save.action === 'savePrompt') && save.id && targets.length) {
            const common = { project, scope, agents: targets, assetId: save.id }
            const next = await preview(save.action === 'saveMcp' ? { ...common, kind: 'mcp', name: save.name, action: 'publish', draft: save.spec }
              : { ...common, kind: 'prompt', action: 'apply', draft: save.body })
            setReview({ title: t('Apply edited configuration', '应用编辑后的配置') + ' · ' + form.asset?.name, preview: next, save })
            return {}
          }
          const result = await command(save)
          if (!result.skillDirectories) {
            setChecks(undefined)
            setQuery('')
            refresh()
            if (kind === 'skill') setFeedback({ message: t('Skill added. Select Agents to enable it.', '技能已添加，勾选目标 Agent 即可启用。') })
          }
          return result
        } finally { setBusy(false) }
      }} />}
    {remove && <Confirm t={t} title={(kind === 'skill' ? t('Uninstall skill', '卸载技能') : t('Delete', '删除')) + ' · ' + remove.name}
      label={kind === 'skill' ? t('Uninstall', '卸载') : t('Delete', '删除')} close={() => setRemove(undefined)} confirm={() => deleteRow(remove)} />}
    {review && <ReviewChanges t={t} title={review.title} preview={review.preview} busy={busy} close={() => { if (!busy) { setReview(undefined); refresh() } }}
      apply={() => void work(async () => {
        try { await commit(review.preview, review.deleteId, review.save) } finally { setReview(undefined) }
      })} />}
    {upgrades && <Dialog t={t} title={t('Review skill updates', '确认技能更新') + ' · ' + upgrades.length} busy={busy} close={() => setUpgrades(undefined)}>
      <div className="am-form">
        <p>{t('Review shared and managed paths. Skills with local changes will be skipped.', '请核对共享路径和托管副本。有本地修改的技能会跳过。')}</p>
        <ul className="am-list am-change-list">{upgrades.map(entry => <li key={entry.id} className="am-list-row">
          <span><strong>{skillName(entry.id)}</strong> · {entry.revision?.slice(0, 12)}
            {entry.paths.length ? entry.paths.map(path => <small key={path}>{path}</small>) : <small>{t('No managed copies', '暂无托管副本')}</small>}
          </span>
        </li>)}</ul>
        <div className="am-actions am-end"><Button onClick={() => setUpgrades(undefined)}>{t('Cancel', '取消')}</Button>
          <Button variant="primary" disabled={blocked} onClick={() => void applyUpgrades(upgrades)}>{t('Update now', '确认更新')}</Button></div>
      </div>
    </Dialog>}
    {connection && <Dialog t={t} busy={busy} title={t('Check connectivity', '检查连通性') + ' · ' + connection.name} close={() => { if (!busy) setConnection(undefined) }}>
      <div className="am-form">
        <p>{t('Testing starts the configured stdio command or contacts the HTTP endpoint. Only test sources you trust.', '检查时将运行配置中的 stdio 命令或访问 HTTP 地址。请仅测试可信来源。')}</p>
        {(nativeTests.length > 1 || (nativeTests.length && connection.asset)) ? <Select disabled={busy} label={t('Configuration to test', '检查的配置')} value={testSource} change={id => { setTestSource(id); setTestResult(undefined) }}
          options={[...nativeTests.map(item => ({ id: item.id, label: <><AgentLabel agent={item.agent} /> · {item.path}</> })), ...(connection.asset ? [{ id: '', label: t('Saved configuration', '已保存的配置') }] : [])]} /> : <p className="am-muted">{nativeTests[0]?.path ?? t('Saved configuration', '已保存的配置')}</p>}
        {testResult && <Feedback error={testResult.error}>{testResult.message}</Feedback>}
        <div className="am-actions am-end">
          <Button type="button" onClick={() => setConnection(undefined)} disabled={busy}>{t('Close', '关闭')}</Button>
          <Button type="button" variant="primary" onClick={() => void check()} disabled={blocked}>{busy ? t('Checking…', '正在检查…') : t('Test connection', '测试连接')}</Button>
        </div>
      </div>
    </Dialog>}
  </section>
}

function RowButton({ label, name, children, disabled, onClick }: {
  label: string; name: string; children: ReactNode; disabled?: boolean; onClick: () => void
}) {
  return <Button size="sm" type="button" className="am-icon-button" aria-label={label + ' · ' + name} disabled={disabled} onClick={onClick}>{children}</Button>
}

function McpMenu({ t, name, disabled, items }: {
  t: T; name: string; disabled: boolean; items: { id: string; label: string; disabled: boolean; run: () => void }[]
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const label = t('More actions', '更多操作')
  return <Menu open={open && !disabled} items={items.map(item => ({ ...item, label: <span data-am-menu="">{item.label}</span> }))} anchorRef={anchor} autoFocus portal
    onClose={() => setOpen(false)} onSelect={id => { setOpen(false); items.find(item => item.id === id)?.run() }}
    anchor={<Button ref={anchor} size="sm" className="am-icon-button" type="button" aria-label={label + ' · ' + name}
      aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(current => !current)}><IconEllipsisOutlineRegular size={16} /></Button>} />
}
