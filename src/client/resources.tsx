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

export function Resources({ kind, snapshot, project, scope, remote, t, pickDirectory, refresh, loading }: {
  kind: Kind; snapshot: Snapshot; project: string | null; scope: Scope; remote: MarketRemote; t: T
  pickDirectory: () => Promise<string | null>; refresh: () => void; loading: boolean
}) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>()
  const [announcement, setAnnouncement] = useState('')
  const [form, setForm] = useState<{ kind: FormKind; asset?: Asset; locations?: Location[] }>()
  const [review, setReview] = useState<{ preview: Preview; title: string; deleteId?: string; save?: Command }>()
  const [remove, setRemove] = useState<Row>()
  const [connection, setConnection] = useState<Row>()
  const [testSource, setTestSource] = useState('')
  const [testResult, setTestResult] = useState<{ message: string; error?: boolean }>()
  const [checking, setChecking] = useState(false)
  const [checks, setChecks] = useState<SkillCheck[]>()
  const [choice, setChoice] = useState<Choice>()
  const [upgrade, setUpgrade] = useState<SkillCheck>()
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
  const rows = [...groups.values()].filter(row => [row.name, ...row.locations.flatMap(item => [item.path, item.description ?? '']),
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
  const scan = () => work(async () => {
    setChecks(undefined)
    setChecking(true)
    try {
      const response = await command({ action: 'checkSkills', ids: gitSkills })
      setChecks(response.skills ?? [])
    } finally { setChecking(false) }
  })
  const applyUpgrade = (check: SkillCheck) => work(async () => {
    setUpgrade(undefined)
    if (!check.token) return
    await command({ action: 'updateSkill', id: check.id, token: check.token })
    setChecks(rows => rows?.map(row => row.id === check.id ? { ...row, status: 'current' } : row))
    setFeedback({ message: t('Skill and managed copies updated.', '技能和已应用的副本已更新。') })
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
      const failures = outcome.results?.filter(item => item.status === 'failed') ?? []
      if (failures.length) throw new Error(failures.map(item => item.message ?? item.path).join('\n'))
      if (save) await command(save)
      if (deleteId) await command({ action: 'deleteAsset', id: deleteId })
      setAnnouncement(t('Configuration updated.', '配置已更新。'))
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
      if (!body) return
      await navigator.clipboard.writeText(body)
      setFeedback({ message: t('MCP configuration copied.', 'MCP 配置已复制。') })
    })
  }

  const canEdit = (row: Row) => !!row.asset || !!sourceLocation(row)
  const nativeTests = connection?.locations.filter(item => !item.backup && item.status !== 'unsupported' && item.path !== 'DSH profile') ?? []
  const check = async () => {
    if (!connection || busy) return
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
    {kind === 'skill' && !gitSkills.length && !loading && <p className="am-muted">{t('Update checks require a skill added from Git.', '通过 Git 仓库添加技能后可检查更新。')}</p>}
    {checks && <p className="am-muted">{t('Checked Git skills', '已检查 Git 技能')} {checks.length} · {t('Available', '可升级')} {checks.filter(c => c.status === 'available').length} · {t('Failed', '失败')} {checks.filter(c => c.status === 'failed').length}</p>}
    {feedback && <Feedback error={feedback.error}>{feedback.message}</Feedback>}
    {loading && !rows.length ? <div className="am-skeleton" aria-label={t('Loading', '正在加载')} role="status"><span /><span /><span /></div>
      : <div className="am-table-scroll"><table className="am-matrix" aria-label={label}>
        <thead><tr><th scope="col">{t('Name', '名称')}</th>{agents.map(agent => <th scope="col" key={agent}>
          <span className="am-matrix-agent" title={agentLabels[agent]}><AgentIcon agent={agent} /><span>{agentLabels[agent]}</span></span>
        </th>)}<th scope="col">{t('Actions', '操作')}</th></tr></thead>
        <tbody>{rows.length ? rows.map(row => {
          const skillFiles = kind === 'skill' ? sources(row) : []
          const parked = skillFiles.some(item => item.backup)
          const check = checks?.find(result => result.id === row.asset?.id)
          const description = kind === 'skill' ? (row.asset?.kind === 'skill' ? row.asset.description : row.locations[0]?.description)
            : kind === 'prompt' && !row.asset ? row.locations[0]?.path : kind === 'mcp' && row.asset?.kind === 'mcp' ? row.asset.spec.transport : undefined
          const checked = agents.filter(agent => applied(shown(row.locations, agent)) && canToggle(row, agent, kind))
          const unchecked = agents.filter(agent => !applied(shown(row.locations, agent)) && canToggle(row, agent, kind))
          return <tr key={row.id}>
            <th scope="row"><span className="am-resource-name" title={row.name}>{row.name}</span>
              {kind === 'skill' && <Button size="sm" className="am-source-button" aria-label={t('Skill sources','技能来源') + ' · ' + row.name} onClick={() => setChoice({ row })} disabled={blocked}>
                {row.asset ? t('Sources','来源') : t('External · Import','未托管 · 导入')} {skillFiles.length || ''}
                {parked && t(' · Backed up',' · 已备份')}
              </Button>}
              {check?.status === 'available' && <Button size="sm" variant="outline" className="am-upgrade" disabled={blocked} onClick={() => setUpgrade(check)}>
                {t('Upgrade', '升级')} · {check.revision?.slice(0, 7)}
              </Button>}
              {check?.status === 'failed' && <small className="am-check-error">{t('Check failed', '检查失败')} · {check.message}</small>}
              {description && <small title={description}>{description}</small>}
              {kind === 'mcp' && row.locations.some(item => item.conflict) && <small>{t('Different native definitions', '原生配置不一致')}</small>}
            </th>
            {agents.map(agent => {
              const item = shown(row.locations, agent)
              const inherited = kind === 'skill' && row.locations.some(loc => loc.agent === agent && !loc.direct && applied(loc))
              const status = item?.status === 'pending' ? t('Local approval required', '待本机启用')
                : item?.status === 'overridden' ? t('Overridden', '已覆盖')
                  : kind === 'prompt' && !row.asset ? t('Native instruction file', '原生指令文件') : undefined
              return <td key={agent}><div className="am-matrix-cell" title={item ? [item.path, status].filter(Boolean).join(' · ') : undefined}>
                <Checkbox className="am-matrix-checkbox" label={row.name + ' · ' + agentLabels[agent]} checked={applied(item)} disabled={blocked || !canToggle(row, agent, kind)}
                  onChange={value => toggle(row, [agent], value)} />
                {item && effective(item) && <EffectiveMark t={t} />}
                {inherited && <button type="button" className="am-shared" aria-label={row.name + ' · ' + agentLabels[agent] + t(' shared sources',' 共享来源')} onClick={() => setChoice({ row })}>{t('Shared','共享')}</button>}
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
        }) : <tr><td colSpan={7}><Empty>{t('No matching entries.', '没有符合条件的条目。')}</Empty></td></tr>}</tbody>
      </table></div>}
    {!!snapshot.errors.length && <details className="am-diagnostics"><summary>{t('Configuration diagnostics', '配置诊断')} ({snapshot.errors.length})</summary>
      <ul>{snapshot.errors.map((failure, index) => <li key={index}><AgentLabel agent={failure.agent} /> {failure.message}</li>)}</ul>
    </details>}
    {choice && <SkillSources {...{ choice, remote, project, t }} close={() => setChoice(undefined)}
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
    {form && <ResourceForm t={t} kind={form.kind} asset={form.asset} busy={busy} pickDirectory={pickDirectory} close={() => setForm(undefined)}
      act={async input => {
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
          return await command(save)
        } finally { setBusy(false); setChecks(undefined); refresh() }
      }} />}
    {remove && <Confirm t={t} title={(kind === 'skill' ? t('Uninstall skill', '卸载技能') : t('Delete', '删除')) + ' · ' + remove.name}
      label={kind === 'skill' ? t('Uninstall', '卸载') : t('Delete', '删除')} close={() => setRemove(undefined)} confirm={() => deleteRow(remove)} />}
    {review && <ReviewChanges t={t} title={review.title} preview={review.preview} busy={busy} close={() => { if (!busy) { setReview(undefined); refresh() } }}
      apply={() => void work(async () => {
        try { await commit(review.preview, review.deleteId, review.save) } finally { setReview(undefined) }
      })} />}
    {upgrade && <Dialog t={t} title={t('Upgrade skill', '升级技能') + ' · ' + records.find(a => a.id === upgrade.id)?.name} close={() => setUpgrade(undefined)}>
      <div className="am-form">
        <p>{t('Target Git commit', '目标 Git 提交')} <code>{upgrade.revision?.slice(0, 12)}</code></p>
        <p>{upgrade.paths.length ? t('These managed copies will also be updated. Local changes stop the upgrade.', '将同步更新下列已应用的副本。如有本地修改，将停止升级。')
          : t('Only the saved skill will be updated.', '仅更新此技能，未应用到其他位置。')}</p>
        {!!upgrade.paths.length && <pre className="am-code">{upgrade.paths.join('\n')}</pre>}
        <div className="am-actions am-end"><Button onClick={() => setUpgrade(undefined)}>{t('Cancel', '取消')}</Button>
          <Button variant="primary" disabled={blocked} onClick={() => void applyUpgrade(upgrade)}>{t('Upgrade now', '确认升级')}</Button></div>
      </div>
    </Dialog>}
    {connection && <Dialog t={t} title={t('Check connectivity', '检查连通性') + ' · ' + connection.name} close={() => { if (!busy) setConnection(undefined) }}>
      <div className="am-form">
        {(nativeTests.length > 1 || (nativeTests.length && connection.asset)) ? <Select label={t('Configuration to test', '检查的配置')} value={testSource} change={id => { setTestSource(id); setTestResult(undefined) }}
          options={[...nativeTests.map(item => ({ id: item.id, label: <AgentLabel agent={item.agent} /> })), ...(connection.asset ? [{ id: '', label: t('Saved configuration', '已保存的配置') }] : [])]} /> : null}
        {testResult && <Feedback error={testResult.error}>{testResult.message}</Feedback>}
        <div className="am-actions am-end">
          <Button type="button" onClick={() => setConnection(undefined)} disabled={busy}>{t('Close', '关闭')}</Button>
          <Button type="button" variant="primary" onClick={() => void check()} disabled={busy}>{busy ? t('Checking…', '正在检查…') : t('Test connection', '测试连接')}</Button>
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
