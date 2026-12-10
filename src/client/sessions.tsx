import { useCallback, useEffect, useRef, useState } from 'react'
import { agents, type Agent, type Message, type Outcome, type Session } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { agentLabels, Empty, Feedback, saveMarkdown, Search, showError, unwrap, useRead, type T } from './ui.tsx'

export function SessionsView({ remote, project, active, version, t, indexEnabled, changeIndex, openSession }: {
  remote: MarketRemote; project: string | null; active: boolean; version: number; t: T; indexEnabled: boolean
  changeIndex: (value: boolean) => Promise<unknown>; openSession: (id: string) => void
}) {
  const [agent, setAgent] = useState<Agent | null>(null)
  const [context, setContext] = useState<'all' | 'current'>('all')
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
  const current = context === 'current' ? project : null
  useEffect(() => {
    const handle = window.setTimeout(() => { setQuery(search); setOffset(0) }, 280)
    return () => window.clearTimeout(handle)
  }, [search])
  const fetch = useCallback((signal: AbortSignal) => {
    void indexEnabled
    return unwrap(remote.sessions({ agent, project: current, query, archive, offset, refresh: version + reload > 0 && !query && offset === 0 }, signal))
  }, [remote, agent, current, query, archive, offset, indexEnabled, version, reload])
  const list = useRead(active ? fetch : null)
  const read = useCallback((signal: AbortSignal) => unwrap(remote.session({ key: selected! }, signal)), [remote, selected])
  const session = useRead(active && selected ? read : null)
  const [readerSearch, setReaderSearch] = useState('')
  const [readerFilter, setReaderFilter] = useState('all')
  const [status, setStatus] = useState<string>()
  const date = (time: number) => time > 0 ? new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : t('Unknown date', '日期未知')
  const groups = new Map<string, Session[]>()
  for (const item of list.value?.items ?? []) {
    const key = group === 'project' ? item.cwd ?? t('No project', '无项目') : date(item.updatedAt)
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

  return <section className="am-section am-sessions" data-reading={selected ? 'true' : undefined}>
    <div className="am-session-list">
      <div className="am-toolbar">
        <Search label={t('Search sessions', '搜索会话')} value={search} change={setSearch} />
        <select aria-label={t('Agent', 'Agent')} value={agent ?? ''} onChange={event => { setAgent(event.target.value as Agent || null); setOffset(0) }}>
          <option value="">{t('All agents', '全部 Agent')}</option>{agents.map(id => <option key={id} value={id}>{agentLabels[id]}</option>)}
        </select>
        <select aria-label={t('Project filter', '项目筛选')} value={context} onChange={event => { setContext(event.target.value as typeof context); setOffset(0) }} disabled={!project}>
          <option value="all">{t('All projects', '全部项目')}</option><option value="current">{t('Current project', '当前项目')}</option>
        </select>
        <select aria-label={t('Archive filter', '归档筛选')} value={archive} onChange={event => { setArchive(event.target.value as typeof archive); setOffset(0) }}>
          <option value="all">{t('All archive states', '全部归档状态')}</option><option value="active">{t('Active', '未归档')}</option><option value="archived">{t('Archived', '已归档')}</option>
        </select>
      </div>
      <div className="am-row am-session-controls">
        <label className="am-check"><input type="checkbox" checked={indexEnabled} onChange={event => { void changeIndex(event.target.checked) }} />{t('Search message bodies locally', '在本机搜索消息正文')}</label>
        <select aria-label={t('Group sessions', '会话分组')} value={group} onChange={event => setGroup(event.target.value as typeof group)}><option value="date">{t('By date', '按时间')}</option><option value="project">{t('By project', '按项目')}</option></select>
        <button type="button" className="am-button" onClick={() => { setOffset(0); setReload(value => value + 1) }}>{t('Rescan', '重新扫描')}</button>
      </div>
      {list.loading && <Feedback>{indexEnabled && query ? t('Updating the local index and searching…', '正在更新本机索引并搜索…') : t('Reading sessions…', '正在读取会话…')}</Feedback>}
      {list.error && <Feedback error>{list.error}</Feedback>}
      {list.value?.errors.map(item => <Feedback key={item.agent} error>{agentLabels[item.agent]} · {item.message}</Feedback>)}
      {[...groups].map(([label, items]) => <section className="am-session-group" key={label}><h3>{label}</h3><ul className="am-list">
        {items.map(item => <li key={item.key}><button type="button" className="am-list-row am-session-row" aria-current={selected === item.key ? 'true' : undefined} onClick={() => select(item.key)}>
          <span><strong>{item.title}</strong>{item.summary && <small>{item.summary}</small>}<small>{agentLabels[item.agent]}{item.archived && ' · ' + t('Archived', '已归档')}</small></span>
        </button></li>)}
      </ul></section>)}
      {!groups.size && !list.loading && <Empty>{t('No matching local sessions.', '没有匹配的本机会话。')}</Empty>}
      {(list.value?.next !== null && list.value?.next !== undefined || offset > 0) && <div className="am-actions">
        <button className="am-button" type="button" disabled={!offset} onClick={() => setOffset(value => Math.max(0, value - 60))}>{t('Previous page', '上一页')}</button>
        <button className="am-button" type="button" disabled={list.value?.next == null} onClick={() => setOffset(list.value?.next ?? offset)}>{t('Next page', '下一页')}</button>
      </div>}
    </div>
    {selected && <div className="am-reader" ref={reader} tabIndex={-1} aria-label={t('Session reader', '会话阅读器')}>
      <button className="am-button" type="button" onClick={() => select(undefined)}>{t('Back to sessions', '返回会话列表')}</button>
      {session.error && <Feedback error>{session.error}</Feedback>}
      {session.loading && <Feedback>{t('Reading transcript…', '正在读取会话正文…')}</Feedback>}
      {session.value?.session.key === selected && <article>
        <h2>{session.value.session.title}</h2>
        <p className="am-muted">{agentLabels[session.value.session.agent]} · {date(session.value.session.updatedAt)}</p>
        {session.value.session.cwd && <code className="am-path">{session.value.session.cwd}</code>}
        <div className="am-actions am-reader-actions">
          {session.value.nativeId && <button className="am-button am-primary" type="button" onClick={() => openSession(session.value!.nativeId!)}>{t('Continue in DSH', '在 DSH 继续')}</button>}
          {session.value.canLaunch && <button type="button" className="am-button am-primary" onClick={() => void unwrap(remote.command({ action: 'resumeSession', key: selected })).then(outcome => setStatus(outcome.message), error => setStatus(showError(error)))}>{t('Continue in Terminal', '在终端继续')}</button>}
          {session.value.command && <button type="button" className="am-button" onClick={() => void navigator.clipboard.writeText(session.value!.command!).then(() => setStatus(t('Resume command copied', '恢复命令已复制')), error => setStatus(showError(error)))}>{t('Copy resume command', '复制恢复命令')}</button>}
          <button type="button" className="am-button" onClick={() => void exportSession(selected, session.value!.session.title)}>{t('Export Markdown', '导出 Markdown')}</button>
        </div>
        {status && <Feedback>{status}</Feedback>}
        {session.value.truncated && <Feedback>{t('The local reader reached its display limit. Open the original session for the complete transcript.', '已达到阅读器显示上限。完整记录可在原 Agent 中查看。')}</Feedback>}
        <div className="am-toolbar">
          <Search label={t('Find in session', '在会话中查找')} value={readerSearch} change={setReaderSearch} />
          <select value={readerFilter} aria-label={t('Message types', '消息类型')} onChange={event => setReaderFilter(event.target.value)}>
            <option value="all">{t('All messages', '全部消息')}</option><option value="dialogue">{t('Dialogue', '对话')}</option><option value="changes">{t('Changes', '文件改动')}</option>
          </select>
        </div>
        <TranscriptView messages={session.value.messages.filter(message =>
          (readerFilter === 'all' || (readerFilter === 'changes' ? message.role === 'change' : message.role === 'user' || message.role === 'assistant')) &&
          message.text.toLocaleLowerCase().includes(readerSearch.toLocaleLowerCase()))} t={t} />
      </article>}
    </div>}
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
