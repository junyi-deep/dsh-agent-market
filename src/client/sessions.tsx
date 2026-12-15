import { useCallback, useEffect, useRef, useState } from 'react'
import { IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Agent, Message, Outcome, Session } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentLabel, agentOptions, Button, Empty, Feedback, saveMarkdown, Search, Select, Switch, Tabs, showError, unwrap, useRead, type T } from './ui.tsx'

export function SessionsView({ remote, project, active, version, t, indexEnabled, changeIndex, openSession }: {
  remote: MarketRemote; project: string | null; active: boolean; version: number; t: T; indexEnabled: boolean
  changeIndex: (value: boolean) => Promise<unknown>; openSession: (id: string) => void
}) {
  const [agent, setAgent] = useState<Agent | null>(null)
  const [archive, setArchive] = useState<'all' | 'active' | 'archived'>('all')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string>()
  const reader = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLElement>(null)
  useEffect(() => { if (selected) reader.current?.focus() }, [selected])
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [group, setGroup] = useState<'date' | 'project'>('date')
  const [directory, setDirectory] = useState<string | null>()
  const [projectSearch, setProjectSearch] = useState('')
  const byProject = group === 'project'
  const lastScan = useRef(0)
  useEffect(() => {
    const handle = window.setTimeout(() => { setQuery(search); setOffset(0) }, 280)
    return () => window.clearTimeout(handle)
  }, [search])
  const fetch = useCallback(async (signal: AbortSignal) => {
    void indexEnabled
    const scan = version + reload
    const value = await unwrap(remote.sessions({
      agent, project, query, archive, offset, refresh: scan !== lastScan.current,
      ...(byProject && { byProject, ...(directory !== undefined && { directory }) }),
    }, signal))
    if (!signal.aborted) lastScan.current = scan
    return { ...value, requestedGroup: group, requestedDirectory: directory }
  }, [remote, agent, project, query, archive, offset, indexEnabled, version, reload, group, byProject, directory])
  const list = useRead(active ? fetch : null)
  const current = list.value?.requestedGroup === group && list.value.requestedDirectory === directory ? list.value : undefined
  const projectLabel = (path: string | null) => path ? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path : t('No project', '无项目')
  const projectQuery = projectSearch.trim().toLocaleLowerCase()
  const projects = (list.value?.projects ?? []).filter(item => (item.path ?? projectLabel(null)).toLocaleLowerCase().includes(projectQuery))
  const read = useCallback((signal: AbortSignal) => unwrap(remote.session({ key: selected! }, signal)), [remote, selected])
  const session = useRead(active && selected ? read : null)
  const [readerSearch, setReaderSearch] = useState('')
  const [readerFilter, setReaderFilter] = useState('all')
  const [status, setStatus] = useState<string>()
  const date = (time: number) => time > 0 ? new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : t('Unknown date', '日期未知')
  const groups = new Map<string, Session[]>()
  for (const item of current?.items ?? []) {
    const key = date(item.updatedAt)
    const items = groups.get(key) ?? []
    items.push(item); groups.set(key, items)
  }
  function select(id: string | undefined) {
    if (id !== undefined && document.activeElement instanceof HTMLElement) trigger.current = document.activeElement
    setSelected(id)
    setReaderSearch('')
    setReaderFilter('all')
    setStatus(undefined)
    if (!id) requestAnimationFrame(() => {
      const item = trigger.current
      if (item?.isConnected) { item.focus({ preventScroll: true }); item.scrollIntoView({ block: 'nearest' }) }
    })
  }
  async function exportSession(key: string, title: string) {
    setStatus(t('Preparing Markdown export…', '正在生成 Markdown…'))
    const chunks: string[] = []
    let offset: number | null | undefined = 0
    try {
      while (offset != null) {
        const chunk: Outcome = await unwrap(remote.command({ action: 'exportSession', key, offset }))
        chunks.push(chunk.body ?? '')
        offset = chunk.next
      }
      saveMarkdown(title, chunks.join(''))
      setStatus(undefined)
    } catch (error) { setStatus(showError(error)) }
  }

  return <section className="am-section am-sessions">
    <div className="am-session-filters">
      <div className="am-toolbar">
        <Search label={t('Search sessions', '搜索会话')} value={search} change={setSearch} />
        <Select label="Agent" value={agent ?? ''} options={[{ id: '', label: t('All agents', '全部 Agent') }, ...agentOptions()]}
          change={id => { setAgent(id || null); setOffset(0) }} />
        <Select label={t('Archive filter', '归档筛选')} value={archive} change={id => { setArchive(id); setOffset(0) }}
          options={[{ id: 'all', label: t('All archive states', '全部归档状态') }, { id: 'active', label: t('Active', '未归档') }, { id: 'archived', label: t('Archived', '已归档') }]} />
        <Button type="button" variant="outline" onClick={() => { setOffset(0); setReload(value => value + 1) }}>{t('Rescan', '重新扫描')}</Button>
      </div>
      <div className="am-row am-session-controls">
        <Tabs id="am-group" label={t('Group sessions', '会话分组')} value={group} options={[{ id: 'date', label: t('By date', '按时间') }, { id: 'project', label: t('By project', '按项目') }]} change={value => { setGroup(value); setOffset(0); select(undefined) }} />
        <span className="am-status-line"><Switch label={t('Search message bodies locally', '在本机搜索消息正文')} checked={indexEnabled} onChange={enabled => void changeIndex(enabled)} />{t('Search message bodies locally', '在本机搜索消息正文')}</span>
      </div>
    </div>
    <div id="am-group-panel" role="tabpanel" aria-labelledby={'am-group-' + group} className="am-session-layout" data-grouped={byProject || undefined}>
      {byProject && <aside className="am-projects am-session-projects" aria-label={t('Session projects', '会话项目')}>
        <Search label={t('Search session projects', '搜索会话项目')} value={projectSearch} change={setProjectSearch} />
        <ul className="am-project-list">{projects.map(item => <li key={item.path ?? ''}>
          <Button className="am-project-row" icon={<IconFolderOpenOutlineRegular size={16} />} data-am-tip={t('View project sessions · ', '查看项目会话 · ') + (item.path ?? projectLabel(null))}
            aria-current={(current?.selectedProject !== undefined ? current.selectedProject : directory) === item.path ? 'true' : undefined}
            aria-label={projectLabel(item.path) + (item.path ? ' · ' + item.path : '')}
            onClick={() => { setDirectory(item.path); setOffset(0); select(undefined) }}>
            <span>{projectLabel(item.path)} <span className="am-project-count">{item.count}</span>{item.path && <small>{item.path}</small>}</span>
          </Button>
        </li>)}</ul>
        {!projects.length && !list.loading && <Empty>{t('No matching projects.', '没有匹配的项目。')}</Empty>}
      </aside>}
      <div className="am-session-main" data-reading={!!selected || undefined}>
        <div className="am-session-list">
          <div className="am-session-scroll" key={JSON.stringify([group, directory, offset, query, agent, archive])}>
          {byProject && current?.selectedProject !== undefined && <h2>{projectLabel(current.selectedProject)}</h2>}
          {list.loading && <Feedback>{indexEnabled && query ? t('Updating the local index and searching…', '正在更新本机索引并搜索…') : t('Reading sessions…', '正在读取会话…')}</Feedback>}
          {list.error && <Feedback error>{list.error}</Feedback>}
          {list.value?.errors.map(item => <Feedback key={item.agent} error><AgentLabel agent={item.agent} /> · {item.message}</Feedback>)}
          {[...groups].map(([label, items]) => <details open className="am-session-group" key={label}>
            <summary>{label}<span className="am-project-count">{items.length}</span></summary><ul className="am-list">
            {items.map(item => <li key={item.key}><Button type="button" className="am-list-row am-session-row" aria-current={selected === item.key ? 'true' : undefined} onClick={() => select(item.key)}>
              <span><strong title={item.title}>{item.title}</strong>{item.summary && <small title={item.summary}>{item.summary}</small>}<small><AgentLabel agent={item.agent} />{item.archived && ' · ' + t('Archived', '已归档')}</small></span>
            </Button></li>)}
          </ul></details>)}
          {!groups.size && !list.loading && !!current && <Empty>{t('No matching local sessions.', '没有匹配的本机会话。')}</Empty>}
          </div>
          {(current?.next !== null && current?.next !== undefined || offset > 0) && <div className="am-actions">
            <Button variant="outline" type="button" disabled={!offset} onClick={() => setOffset(value => Math.max(0, value - 60))}>{t('Previous page', '上一页')}</Button>
            <Button variant="outline" type="button" disabled={current?.next == null} onClick={() => setOffset(current?.next ?? offset)}>{t('Next page', '下一页')}</Button>
          </div>}
        </div>
        {selected && <div className="am-reader" key={selected} ref={reader} tabIndex={-1} aria-label={t('Session reader', '会话阅读器')}>
          <div className="am-toolbar">
            <Button variant="outline" type="button" onClick={() => select(undefined)}>{t('Back to sessions', '返回会话列表')}</Button>
              <Search label={t('Find in session', '在会话中查找')} value={readerSearch} change={setReaderSearch} />
              <Select value={readerFilter} label={t('Message types', '消息类型')} change={setReaderFilter}
                options={[{ id: 'all', label: t('All messages', '全部消息') }, { id: 'dialogue', label: t('Dialogue', '对话') }, { id: 'changes', label: t('Changes', '文件改动') }]} />
          </div>
          {session.error && <Feedback error>{session.error}</Feedback>}
          {session.loading && <Feedback>{t('Reading transcript…', '正在读取会话正文…')}</Feedback>}
          {session.value?.session.key === selected && <article>
            <h2>{session.value.session.title}</h2>
            <p className="am-muted am-status-line"><AgentLabel agent={session.value.session.agent} /> · {date(session.value.session.updatedAt)}</p>
            {session.value.session.cwd && <code className="am-path">{session.value.session.cwd}</code>}
            <div className="am-actions am-reader-actions">
              {session.value.nativeId && <Button variant="primary" type="button" onClick={() => openSession(session.value!.nativeId!)}>{t('Continue in DSH', '在 DSH 继续')}</Button>}
              {session.value.canLaunch && <Button type="button" variant="primary" onClick={() => void unwrap(remote.command({ action: 'resumeSession', key: selected })).then(outcome => setStatus(outcome.message), error => setStatus(showError(error)))}>{t('Continue in Terminal', '在终端继续')}</Button>}
              {session.value.command && <Button type="button" variant="outline" onClick={() => void navigator.clipboard.writeText(session.value!.command!).then(() => setStatus(t('Resume command copied', '恢复命令已复制')), error => setStatus(showError(error)))}>{t('Copy resume command', '复制恢复命令')}</Button>}
              <Button type="button" variant="outline" onClick={() => void exportSession(selected, session.value!.session.title)}>{t('Export Markdown', '导出 Markdown')}</Button>
            </div>
            {status && <Feedback>{status}</Feedback>}
            {session.value.truncated && <Feedback>{t('The local reader reached its display limit. Open the original session for the complete transcript.', '已达到阅读器显示上限。完整记录可在原 Agent 中查看。')}</Feedback>}
            <TranscriptView messages={session.value.messages.filter(message =>
              (readerFilter === 'all' || (readerFilter === 'changes' ? message.role === 'change' : message.role === 'user' || message.role === 'assistant')) &&
              message.text.toLocaleLowerCase().includes(readerSearch.toLocaleLowerCase()))} t={t} />
          </article>}
        </div>}
      </div>
    </div>
  </section>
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
