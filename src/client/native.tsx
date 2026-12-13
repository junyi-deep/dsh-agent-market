import { useCallback, useState } from 'react'
import { diffLines } from 'diff'
import type { Agent, NativeDocument, NativeEntry, NativeQuery } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { agentLabels, agentOptions, Button, Dialog, Empty, Feedback, Input, Search, Select, showError, unwrap, useRead, type T } from './ui.tsx'

function hint({ agent, kind, scope }: NativeQuery, t: T) {
  if (agent === 'dsh') {
    if (kind === 'commands') return scope === 'project'
      ? t('Commands observed in live sessions under this directory.', '仅展示工作目录在此项目下的活跃会话中可见的命令。')
      : t('Commands observed in live DSH sessions. Open a session and refresh to inspect them.', '显示活跃 DSH 会话中可见的命令。打开会话后可刷新查看。')
    return kind === 'agents' ? t('Existing DSH presets are shared across projects.', '当前 DSH 环境的代理预设由各项目共用。')
      : t('Hook bridges declared in DSH plugins are shared across projects.', '显示 DSH 插件中声明的 Hooks 桥接配置，各项目共用。')
  }
  if (agent === 'codex' && kind === 'commands') return scope === 'project'
    ? t('Codex custom prompts are user-only.', 'Codex 的自定义斜杠命令只支持用户级，请切换到用户级查看。')
    : t('Legacy custom prompts. Codex recommends Skills for new commands.', '这里只列出旧版自定义提示命令。Codex 推荐使用 Skills 创建新命令。')
  if (agent === 'pi' && kind === 'agents') return t('Pi needs a subagent extension. These files are candidates only.', 'Pi 需要扩展才能使用子代理。此处只列出可能由扩展读取的定义。')
  if ((agent === 'pi' || agent === 'opencode') && kind === 'hooks') return t('Static plugin and extension hints only. Code is never executed or imported.', '仅静态查看插件和扩展线索，不导入或执行代码。实际事件由扩展注册。')
  if (kind === 'hooks') return t('Only the hooks field is edited. No scripts are run or approved.', '只编辑 hooks 字段。检查和保存均不会运行脚本或授予信任。')
  if (agent === 'claude' && kind === 'commands') return t('Edit legacy Markdown commands here. Manage Skill commands in Skills.', '可编辑 Markdown 命令。由 Skill 提供的命令请在 Skills 中管理。')
  return t('Files and references in this scope. The Agent decides what to load.', '列出当前范围的文件和引用，实际加载由 Agent 决定。')
}

function starter({ kind, agent }: NativeQuery) {
  if (kind === 'agents') {
    if (agent === 'codex') return 'name = ""\ndescription = ""\ndeveloper_instructions = """\n\n"""\n'
    if (agent === 'opencode') return '---\ndescription:\nmode: subagent\n---\n\n'
    return '---\nname:\ndescription:\n---\n\n'
  }
  return ''
}

type Draft = { file: string; newName?: string; original?: NativeDocument; body: string; removing: boolean }
type Props = {
  query: NativeQuery; selectAgent: (agent: Agent) => void; remote: MarketRemote; active: boolean
  version: number; refresh: () => void; t: T; openDshPlugins?: () => void
}

export function NativeDefinitions({ query, selectAgent, remote, active, version, refresh, t, openDshPlugins }: Props) {
  const { agent, kind, project, scope } = query
  const load = useCallback((signal: AbortSignal) => {
    void version
    return unwrap(remote.nativeList({ agent, kind, project, scope }, signal))
  }, [remote, agent, kind, project, scope, version])
  const data = useRead(active ? load : null)
  const list = data.value
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [preview, setPreview] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const labels: Record<NativeEntry['format'], string> = {
    markdown: 'Markdown', toml: 'TOML', json: 'JSON · hooks', runtime: t('Live session', '活跃会话'),
    extension: t('Extension candidate', '扩展线索'), preset: t('Shared preset', '共享预设'),
    bridge: t('Hook bridge', '桥接插件'), skill: 'Skill', reference: t('Reference', '配置引用'),
  }
  const rows = list?.entries.filter(item => [item.name, item.source, item.detail].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError('')
    try { await action() } catch (cause) { setError(showError(cause)) } finally { setBusy(false) }
  }
  const close = () => { setDraft(undefined); setError(''); setPreview(false) }
  const edit = (file: string, removing = false) => run(async () => {
    const original = await unwrap(remote.nativeDocument({ ...query, file }))
    if (removing && !original.revision) throw new Error(t('Already removed. Refresh the list.', '文件已移除，请刷新列表。'))
    setDraft({ file, original, body: removing ? '' : original.body, removing })
    setPreview(removing)
  })
  const add = kind === 'commands' ? t('Add command', '新建命令') : t('Add agent', '新建代理')
  const remove = kind === 'hooks' ? t('Remove hooks field', '移除 hooks 字段') : t('Delete file', '删除文件')
  const file = draft?.newName === undefined ? draft?.file ?? '' : list?.folder + '/' + draft.newName.trim() + list?.suffix
  const submit = () => run(async () => {
    if (!draft) return
    if (busy) return
    if (!preview) {
      if (!draft.original) {
        const original = await unwrap(remote.nativeDocument({ ...query, file }))
        if (original.revision) throw new Error(t('File already exists.', '文件已存在，请从列表编辑。'))
        setDraft({ ...draft, original })
      }
      setPreview(true)
      return
    }
    if (!draft.original) return
    await unwrap(remote.writeNative({ ...query, file, body: draft.removing ? null : draft.body, revision: draft.original.revision }))
    close(); setSearch(''); refresh()
  })
  return <section className="am-section am-native">
    <div className="am-toolbar">
      <Select value={agent} options={agentOptions()} label={t('Target Agent', '目标 Agent')} change={selectAgent} disabled={busy} />
      <Search value={search} label={t('Search name or source', '搜索名称或来源')} change={setSearch} />
      <div className="am-actions">
        {agent === 'dsh' && openDshPlugins && <Button variant="outline" onClick={openDshPlugins}>{t('Open DSH Plugins', '打开 DSH 插件页')}</Button>}
        {list?.folder && <Button variant="primary" disabled={busy} onClick={() => {
          setError(''); setDraft({ file: '', newName: '', body: starter(query), removing: false })
        }}>{add}</Button>}
        {list?.hookFiles.filter(target => !list.entries.some(entry => entry.file === target.file)).map(target =>
          <Button key={target.file} variant="outline" disabled={busy} title={target.path} onClick={() => void edit(target.file)}>
            {t('Configure ', '配置 ')}{target.file}
          </Button>)}
      </div>
    </div>
    <p className="am-muted">{hint(query, t)}</p>
    {data.loading && <Feedback>{t('Reading definitions…', '正在读取定义…')}</Feedback>}
    {data.error && <Feedback error>{data.error}</Feedback>}
    {error && !draft && <Feedback error>{error}</Feedback>}
    {!!list?.errors.length && <details><summary>{t('Scan warnings', '扫描提示')} ({list.errors.length})</summary>
      {list.errors.map((message, index) => <p key={index}>{message}</p>)}</details>}
    <ul className="am-list">
      {rows?.map((item, index) => <li key={index}>
        <div className="am-list-row">
          <span><strong>{item.name}</strong><small>{[labels[item.format], item.detail].filter(Boolean).join(' · ')}</small><code>{item.source}</code></span>
          <div className="am-actions">{item.file ? <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void edit(item.file!)}>{t('Edit', '编辑')}</Button>
            <Button size="sm" disabled={busy} onClick={() => void edit(item.file!, true)}>{remove}</Button>
          </> : <span className="am-muted">{t('Read only', '仅发现 · 只读')}</span>}</div>
        </div>
      </li>)}
    </ul>
    {rows && !rows.length && !data.loading && <Empty>{search ? t('No matches.', '没有匹配的结果。') : t('No definitions found in this scope.', '当前范围未发现定义。')}</Empty>}
    {draft && <Dialog t={t} warning={draft.removing} title={agentLabels[agent] + ' · ' + (draft.removing ? remove : draft.original ? file : add)} close={() => { if (!busy) close() }}>
      <form className="am-form" onSubmit={event => { event.preventDefault(); void submit() }}>
        {draft.original && <code className="am-code">{draft.original.path}</code>}
        {kind === 'hooks' && <p className="am-muted">{t('Only edit the event map inside hooks. The Agent may execute these handlers later.', '只填写 hooks 内的事件对象。Agent 加载后可能执行这些处理程序。')}</p>}
        {preview ? <pre className="am-diff" aria-label={t('Changes', '配置差异')}>
          {diffLines(draft.original!.body, draft.body, { timeout: 300 })?.map((part, i) =>
            <span key={i} data-change={part.added ? 'add' : part.removed ? 'remove' : 'same'}>{part.added ? '+ ' : part.removed ? '− ' : '  '}{part.value}</span>)
            ?? (draft.original!.body + '\n→\n' + draft.body)}
        </pre> : <>
          {!draft.original && <label><span>{t('File name without suffix', '文件名（不含后缀）')} · {list?.folder}/*{list?.suffix}</span>
            <Input required data-modal-autofocus value={draft.newName} onChange={event => setDraft({ ...draft, newName: event.target.value })} /></label>}
          <label><span>{kind === 'hooks' ? 'hooks · JSON' : t('Definition', '定义内容')}</span>
            <textarea required spellCheck={false} rows={12} maxLength={512000} value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} /></label>
        </>}
        {error && <Feedback error>{error}</Feedback>}
        <div className="am-actions am-end">
          <Button type="button" disabled={busy} onClick={close}>{t('Cancel', '取消')}</Button>
          {preview && !draft.removing && <Button type="button" disabled={busy} onClick={() => {
            if (draft.newName !== undefined) setDraft({ ...draft, original: undefined })
            setPreview(false)
          }}>{t('Back', '返回')}</Button>}
          <Button type="submit" variant="primary" disabled={busy || (!draft.removing && (draft.newName?.trim() === '' || !draft.body.trim() || draft.body === draft.original?.body))}>
            {draft.removing ? remove : preview ? t('Save', '保存') : t('Review changes', '预览变更')}
          </Button>
        </div>
      </form>
    </Dialog>}
  </section>
}
