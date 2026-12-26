import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconChevronLeftOutlineRegular, IconFolderCloseRegular, IconFolderOpenOutlineRegular, IconInfoOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Agent, Message, Session } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { matchingMessages, readExport, type ReaderFilter } from './session-reader.ts'
import { AgentLabel, agentOptions, Button, Empty, Feedback, saveMarkdown, Search, Select, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

function date(time: number, t: T) {
  return time > 0 ? new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : t('Unknown date', '日期未知')
}

export function SessionsView({ remote, project, active, version, t, indexEnabled, changeIndex, openSession }: {
  remote: MarketRemote; project: string | null; active: boolean; version: number; t: T; indexEnabled: boolean
  changeIndex: (value: boolean) => Promise<unknown>; openSession: (id: string) => void
}) {
  const [agent, setAgent] = useState<Agent | null>(null)
  const [archive, setArchive] = useState<'all' | 'active' | 'archived'>('all')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const trigger = useRef<HTMLElement>(null)
  const [pages, setPages] = useState<number[]>([])
  const offset = pages.at(-1) ?? 0
  const [reload, setReload] = useState(0)
  const [indexBusy, setIndexBusy] = useState(false)
  const [showIndexHelp, setShowIndexHelp] = useState(false)
  const [group, setGroup] = useState<'date' | 'project'>('date')
  const [directory, setDirectory] = useState<string | null>()
  const [projectSearch, setProjectSearch] = useState('')
  const byProject = group === 'project'
  const lastScan = useRef(0)
  const pendingSearch = search.trim() !== query
  useEffect(() => {
    if (!pendingSearch) return
    const handle = window.setTimeout(() => setQuery(search.trim()), 280)
    return () => window.clearTimeout(handle)
  }, [search, pendingSearch])

  // A read retains its previous value while loading. Only reuse it for the same filters.
  const filters = useMemo(() => ({ agent, project, query, archive, indexEnabled }), [agent, project, query, archive, indexEnabled])
  const fetch = useCallback(async (signal: AbortSignal) => {
    const scan = version + reload
    const value = await unwrap(remote.sessions({
      agent, project, query, archive, offset, refresh: scan !== lastScan.current,
      ...(byProject && { byProject, ...(directory !== undefined && { directory }) }),
    }, signal))
    if (!signal.aborted) lastScan.current = scan
    return { ...value, filters, group, directory, offset }
  }, [remote, agent, project, query, archive, offset, version, reload, group, byProject, directory, filters])
  const list = useRead(active && !pendingSearch ? fetch : null)
  const matching = list.value?.filters === filters && !pendingSearch ? list.value : undefined
  const current = matching?.group === group && matching.directory === directory && matching.offset === offset ? matching : undefined
  const loading = pendingSearch || list.loading
  const projectLabel = (path: string | null) => path ? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path : t('No project', '无项目')
  const projectQuery = projectSearch.trim().toLocaleLowerCase()
  const projects = (matching?.projects ?? []).filter(item => (item.path ?? projectLabel(null)).toLocaleLowerCase().includes(projectQuery))
  const selectedProject = current?.selectedProject !== undefined ? current.selectedProject : directory
  const total = current?.projects.reduce((sum, item) => sum + (!byProject || item.path === selectedProject ? item.count : 0), 0) ?? 0
  const groups = new Map<string, Session[]>()
  for (const item of current?.items ?? []) {
    const key = date(item.updatedAt, t)
    const items = groups.get(key) ?? []
    items.push(item); groups.set(key, items)
  }
  function resetResults() {
    setPages([])
    setSelected(undefined)
  }
  function closeReader() {
    setSelected(undefined)
    requestAnimationFrame(() => {
      const item = trigger.current
      if (item?.isConnected) { item.focus({ preventScroll: true }); item.scrollIntoView({ block: 'nearest' }) }
    })
  }
  function page(next: number | null) {
    if (byProject) setDirectory(selectedProject)
    setPages(previous => next === null ? previous.slice(0, -1) : [...previous, next])
    setSelected(undefined)
  }

  return <section className="am-section am-sessions">
    <div className="am-session-filters">
      <div className="am-toolbar">
        <Search label={t('Search sessions', '搜索会话')} value={search} change={value => { setSearch(value); resetResults() }} />
        <Select label="Agent" value={agent ?? ''} options={[{ id: '', label: t('All agents', '全部 Agent') }, ...agentOptions()]}
          change={id => { setAgent(id || null); resetResults() }} />
        <Select label={t('Archive filter', '归档筛选')} value={archive} change={id => { setArchive(id); resetResults() }}
          options={[{ id: 'all', label: t('All archive states', '全部归档状态') }, { id: 'active', label: t('Active', '未归档') }, { id: 'archived', label: t('Archived', '已归档') }]} />
        <Button type="button" variant="outline" disabled={loading} onClick={() => { resetResults(); setReload(value => value + 1) }}>{t('Rescan', '重新扫描')}</Button>
      </div>
      <div className="am-row am-session-controls">
        <Tabs id="am-group" label={t('Group sessions', '会话分组')} value={group} options={[{ id: 'date', label: t('By date', '按时间') }, { id: 'project', label: t('By project', '按项目') }]} change={value => { setGroup(value); resetResults() }} />
        <span className="am-status-line"><Switch label={t('Search message bodies locally', '在本机搜索消息正文')} checked={indexEnabled} disabled={indexBusy} onChange={enabled => {
          setIndexBusy(true)
          resetResults()
          void changeIndex(enabled).finally(() => setIndexBusy(false))
        }} />{t('Search message bodies locally', '在本机搜索消息正文')}
          <Button size="sm" className="am-icon-button" aria-expanded={showIndexHelp} aria-controls="am-index-help"
            aria-label={t('About local search indexing', '了解本机正文索引')} onClick={() => setShowIndexHelp(value => !value)}>
            <IconInfoOutlineRegular size={16} />
          </Button>
        </span>
      </div>
      <p id="am-index-help" className="am-muted" hidden={!showIndexHelp}>
        {t('Search normally checks titles, summaries, IDs and project paths. When enabled, searches also store user and assistant text in a local index, up to 20,000 characters per message and 512,000 per session. Turning this off deletes the index and keeps the original sessions.',
          '默认搜索标题、摘要、ID 和项目路径。开启后，搜索时会将用户与助手的消息正文保存在本机索引中，每条最多 2 万字符，每个会话最多 51.2 万字符。关闭后删除索引，保留原始会话。')}
      </p>
    </div>
    <div id="am-group-panel" role="tabpanel" aria-labelledby={'am-group-' + group} className="am-session-layout" data-grouped={byProject || undefined}>
      {byProject && <aside className="am-projects am-session-projects" aria-label={t('Session projects', '会话项目')}>
        <Search label={t('Search session projects', '搜索会话项目')} value={projectSearch} change={setProjectSearch} />
        <ul className="am-project-list">{projects.map(item => {
          const currentProject = selectedProject === item.path
          const name = projectLabel(item.path)
          return <li key={item.path ?? ''}>
            <Button className="am-project-row" icon={currentProject ? <IconFolderOpenOutlineRegular size={16} /> : <IconFolderCloseRegular size={16} />}
              data-am-tip={t('View project sessions · ', '查看项目会话 · ') + (item.path ?? name)}
              aria-current={currentProject || undefined} aria-label={name + ' · ' + item.count + (item.path ? ' · ' + item.path : '')}
              onClick={() => { setDirectory(item.path); resetResults() }}>
              <span><span className="am-session-project-label"><span>{name}</span><span className="am-project-count">{item.count}</span></span>
                {item.path && <small>{item.path}</small>}</span>
            </Button>
          </li>
        })}</ul>
        {!projects.length && !loading && !list.error && <Empty>{t('No matching projects.', '没有匹配的项目。')}</Empty>}
      </aside>}
      <div className="am-session-main" data-reading={!!selected || undefined}>
        <div className="am-session-list">
          <div className="am-session-scroll" key={JSON.stringify([group, directory, offset, query, agent, archive])}>
          {byProject && current?.selectedProject !== undefined && <h2>{projectLabel(current.selectedProject)}</h2>}
          {loading && <Feedback>{indexEnabled && query ? t('Updating the local index and searching…', '正在更新本机索引并搜索…') : t('Reading sessions…', '正在读取会话…')}</Feedback>}
          {!loading && list.error && <Feedback error>{list.error}</Feedback>}
          {current?.errors.map(item => <Feedback key={item.agent} error><AgentLabel agent={item.agent} /> · {item.message}</Feedback>)}
          {[...groups].map(([label, items]) => <details open className="am-session-group" key={label}>
            <summary>{label}<span className="am-project-count">{items.length}</span></summary><ul className="am-list">
            {items.map(item => <li key={item.key}><Button type="button" className="am-list-row am-session-row" aria-current={selected === item.key || undefined}
              data-am-tip={t('Read session · ', '阅读会话 · ') + item.title} onClick={event => { trigger.current = event.currentTarget; setSelected(item.key) }}>
              <span><strong>{item.title}</strong>{item.summary && <small>{item.summary}</small>}<small><AgentLabel agent={item.agent} />{item.updatedAt > 0 && ' · ' + new Date(item.updatedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}{item.archived && ' · ' + t('Archived', '已归档')}</small></span>
            </Button></li>)}
          </ul></details>)}
          {!groups.size && !loading && current && !list.error && <Empty>
            {t('No matching local sessions.', '没有匹配的本机会话。')}
            {(query || agent || archive !== 'all') && <Button size="sm" variant="outline" onClick={() => {
              setSearch(''); setQuery(''); setAgent(null); setArchive('all'); resetResults()
            }}>{t('Clear filters', '清除筛选')}</Button>}
          </Empty>}
          </div>
          {(current?.next != null || offset > 0) && <div className="am-actions">
            {!!current?.items.length && <span className="am-muted">{offset + 1}–{offset + current.items.length} / {total}</span>}
            <Button size="sm" variant="outline" disabled={!offset || loading} onClick={() => page(null)}>{t('Previous page', '上一页')}</Button>
            <Button size="sm" variant="outline" disabled={current?.next == null || loading} onClick={() => { if (current?.next != null) page(current.next) }}>{t('Next page', '下一页')}</Button>
          </div>}
        </div>
        {selected && active && <SessionReader key={selected} selected={selected} remote={remote} openSession={openSession} t={t} close={closeReader} />}
      </div>
    </div>
  </section>
}

function SessionReader({ selected, remote, openSession, t, close }: {
  selected: string; remote: MarketRemote; openSession: (id: string) => void; t: T; close: () => void
}) {
  const reader = useRef<HTMLDivElement>(null)
  const [attempt, setAttempt] = useState(0)
  const read = useCallback((signal: AbortSignal) => {
    void attempt
    return unwrap(remote.session({ key: selected }, signal))
  }, [remote, selected, attempt])
  const session = useRead(read)
  const data = session.value
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<ReaderFilter>('all')
  const [status, setStatus] = useState<{ message: string; error?: boolean }>()
  const [busy, setBusy] = useState(false)
  const operation = useRef<AbortController | null>(null)
  useEffect(() => {
    reader.current?.focus()
    return () => operation.current?.abort()
  }, [])
  const matches = useMemo(() => matchingMessages(data?.messages ?? [], filter, search), [data, filter, search])
  async function run(action: (signal: AbortSignal) => Promise<string>, message?: string) {
    if (operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setBusy(true)
    setStatus(message ? { message } : undefined)
    try {
      const result = await action(controller.signal)
      if (!controller.signal.aborted) setStatus({ message: result })
    } catch (error) {
      if (!controller.signal.aborted) setStatus({ message: showError(error), error: true })
    } finally {
      operation.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return <div className="am-reader" role="region" ref={reader} tabIndex={-1} aria-label={t('Session reader', '会话阅读器')}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
      if (!event.currentTarget.contains(event.target as Node) || event.currentTarget.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) return
      event.stopPropagation()
      close()
    }}>
    <div className="am-toolbar">
      <Button size="sm" variant="outline" icon={<IconChevronLeftOutlineRegular size={15} />} aria-label={t('Back to sessions', '返回会话列表')} onClick={close}>
        {t('Back', '返回')}
      </Button>
      <Search label={t('Find in session', '在会话中查找')} value={search} change={value => { setSearch(value); reader.current?.scrollTo(0, 0) }} />
      <Select value={filter} label={t('Message types', '消息类型')} change={value => { setFilter(value); reader.current?.scrollTo(0, 0) }}
        options={[{ id: 'all', label: t('All messages', '全部消息') }, { id: 'dialogue', label: t('Dialogue', '对话') }, { id: 'changes', label: t('File changes', '文件改动') }]} />
    </div>
    {session.error && <Feedback error>{session.error} <Button variant="outline" size="sm" onClick={() => setAttempt(value => value + 1)}>{t('Retry', '重试')}</Button></Feedback>}
    {session.loading && <Feedback>{t('Reading transcript…', '正在读取会话正文…')}</Feedback>}
    {data && <article>
      <h2>{data.session.title}</h2>
      <p className="am-muted am-status-line"><AgentLabel agent={data.session.agent} /> · {date(data.session.updatedAt, t)}
        {data.session.archived && ' · ' + t('Archived', '已归档')}</p>
      {data.session.cwd && <span className="am-path">{data.session.cwd}</span>}
      <div className="am-actions am-reader-actions">
        {data.nativeId && <Button variant="primary" disabled={busy} onClick={() => openSession(data.nativeId!)}>{t('Continue in DSH', '在 DSH 继续')}</Button>}
        {data.canLaunch && <Button variant="primary" disabled={busy} onClick={() => void run(async signal => {
          await unwrap(remote.command({ action: 'resumeSession', key: selected }, signal))
          return t('Opened in Terminal', '已在终端打开')
        })}>{t('Continue in Terminal', '在终端继续')}</Button>}
        {data.command && <Button variant="outline" disabled={busy} onClick={() => void run(async () => {
          if (!navigator.clipboard?.writeText) throw new Error(t('Clipboard access is unavailable.', '此窗口无法访问剪贴板。'))
          await navigator.clipboard.writeText(data.command!)
          return t('Resume command copied', '恢复命令已复制')
        })}>{t('Copy resume command', '复制恢复命令')}</Button>}
        <Button variant="outline" disabled={busy} data-am-tip={t('Export the full session, ignoring filters', '导出完整会话，不受阅读器筛选影响')} onClick={() => void run(async signal => {
          const body = await readExport(offset => unwrap(remote.command({ action: 'exportSession', key: selected, offset }, signal)), signal)
          signal.throwIfAborted()
          saveMarkdown(data.session.title, body)
          return t('Markdown download started', '已开始下载 Markdown 文件')
        }, t('Preparing Markdown export…', '正在生成 Markdown…'))}>{t('Export Markdown', '导出 Markdown')}</Button>
      </div>
      {status && <Feedback error={status.error}>{status.message}</Feedback>}
      {data.truncated && <Feedback>{t('The local reader reached its display limit. Open the original session for the complete transcript.', '已达到阅读器显示上限。完整记录可在原 Agent 中查看。')}</Feedback>}
      {(search.trim() || filter !== 'all') && <p className="am-muted" role="status">
        {t('Matching messages', '匹配消息')} · {matches.length} / {data.messages.length}
        <Button size="sm" onClick={() => { setFilter('all'); setSearch('') }}>{t('Clear filters', '清除筛选')}</Button>
      </p>}
      <TranscriptView key={filter + ':' + search} messages={matches} t={t} />
    </article>}
  </div>
}

function TranscriptView({ messages, t }: { messages: Message[]; t: T }) {
  const turns: Message[][] = []
  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push([message])
    else turns.at(-1)!.push(message)
  }
  const label = { user: t('User', '用户'), assistant: t('Assistant', '助手'), tool: t('Execution', '执行过程'), change: t('File changes', '文件改动'), system: t('Event', '事件') }
  return turns.length ? <div className="am-turns">{turns.map((turn, i) => <section key={i} className="am-turn">
    {turn.map((item, j) => item.role === 'user' || item.role === 'assistant'
      ? <div key={j} data-speaker={item.role}><h3>{label[item.role]}</h3><p>{item.text}</p></div>
      : <details key={j}><summary>{label[item.role]}{item.label ? ' · ' + item.label : ''}</summary><pre className="am-code">{item.text}</pre></details>)}
  </section>)}</div> : <Empty>{t('No messages match this view.', '没有匹配的消息。')}</Empty>
}
