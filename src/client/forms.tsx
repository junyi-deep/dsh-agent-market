import { useEffect, useState } from 'react'
import { diffLines } from 'diff'
import { agents, mcp, type Asset, type Command, type Preview, type Result } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import type { Action, Publisher } from './panel.tsx'
import { AgentLabel, agentLabels, Button, Checkbox, Dialog, Feedback, Input, Select, showError, unwrap, type T } from './ui.tsx'

export type FormKind = 'mcp' | 'paste' | 'skill' | 'prompt'
const templates = {
  stdio: { transport: 'stdio', command: '', args: [] },
  http: { transport: 'http', url: '' },
}

export function AssetForm({ t, kind, asset, busy, close, act, pickDirectory }: {
  t: T; kind: FormKind; asset?: Asset; busy: boolean; close: () => void; act: Action; pickDirectory: () => Promise<string | null>
}) {
  const [name, setName] = useState(asset?.name ?? '')
  const [content, setContent] = useState(asset?.kind === 'mcp' ? JSON.stringify(asset.spec, null, 2) : asset?.kind === 'prompt' ? asset.body : kind === 'mcp' ? JSON.stringify(templates.stdio, null, 2) : '')
  const [transport, setTransport] = useState<'stdio' | 'http'>(asset?.kind === 'mcp' ? asset.spec.transport : 'stdio')
  const [mode, setMode] = useState<'local' | 'git'>('local')
  const [source, setSource] = useState('')
  const [ref, setRef] = useState('')
  const [directory, setDirectory] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [error, setError] = useState<string>()
  const title = kind === 'paste' ? t('Import MCP configuration', '导入 MCP 配置')
    : kind === 'skill' ? t('Import a skill', '导入技能')
      : kind === 'prompt' ? t('Prompt template', '提示词模板') : t('MCP definition', 'MCP 定义')
  async function save() {
    setError(undefined)
    try {
      let action: Command
      if (kind === 'mcp') action = { action: 'saveMcp', name: name.trim(), spec: mcp.parse(JSON.parse(content)), id: asset?.id }
      else if (kind === 'prompt') action = { action: 'savePrompt', title: name.trim(), body: content, id: asset?.id }
      else if (kind === 'paste') action = { action: 'importText', body: content, overwrite }
      else action = mode === 'local' ? { action: 'importSkill', path: source.trim() } : { action: 'gitSkill', url: source.trim(), ref: ref.trim(), directory: directory.trim() }
      const outcome = await act(action)
      if (outcome) close()
      else setError(t('The operation failed. Review the form and try again.', '操作失败，请检查表单后重试。'))
    } catch (caught) { setError(showError(caught)) }
  }
  return <Dialog t={t} title={title} close={close}>
    <form className="am-form" onSubmit={event => { event.preventDefault(); void save() }}>
      {(kind === 'mcp' || kind === 'prompt') && <label><span>{t('Name', '名称')}</span>
        <Input data-modal-autofocus required maxLength={kind === 'mcp' ? 64 : 160} pattern={kind === 'mcp' ? '[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}' : undefined} value={name} spellCheck={false} onChange={event => setName(event.target.value)} /></label>}
      {kind === 'mcp' && <div className="am-form-field"><span>{t('Transport', '传输方式')}</span><Select label={t('Transport', '传输方式')} value={transport}
        options={[{ id: 'stdio', label: 'stdio' }, { id: 'http', label: 'Streamable HTTP' }]} change={mode => {
        setTransport(mode)
        setContent(JSON.stringify(templates[mode], null, 2))
      }} /></div>}
      {kind !== 'skill' && <label><span>{kind === 'prompt' ? 'Markdown' : kind === 'paste' ? 'JSON / TOML' : t('Connection definition (JSON)', '连接定义（JSON）')}</span>
        <textarea rows={kind === 'mcp' && !asset ? 8 : 11} required data-modal-autofocus={kind === 'paste' ? true : undefined} spellCheck={kind === 'prompt'} value={content} onChange={event => setContent(event.target.value)} />
      </label>}
      {kind === 'paste' && <div className="am-check"><Checkbox label={t('Replace matching names already in the library', '替换资产库里的同名定义')} checked={overwrite} onChange={setOverwrite} />{t('Replace matching names already in the library', '替换资产库里的同名定义')}</div>}
      {kind === 'skill' && <>
        <div className="am-form-field"><span>{t('Source', '来源')}</span><Select label={t('Source', '来源')} value={mode}
          options={[{ id: 'local', label: t('Local folder', '本地目录') }, { id: 'git', label: 'Git' }]}
          change={next => { setMode(next); setSource('') }} /></div>
        <label><span>{mode === 'local' ? t('Folder containing SKILL.md', '包含 SKILL.md 的目录') : t('Repository HTTPS URL', '仓库 HTTPS 地址')}</span>
          <div className="am-field-row"><Input type={mode === 'git' ? 'url' : 'text'} required data-modal-autofocus value={source} onChange={event => setSource(event.target.value)} />
            {mode === 'local' && <Button variant="outline" type="button" onClick={() => void pickDirectory().then(path => { if (path) setSource(path) }, error => setError(showError(error)))}>{t('Browse', '浏览')}</Button>}</div>
        </label>
        {mode === 'git' && <>
          <label><span>{t('Branch, tag or commit', '分支、标签或提交')}</span><Input value={ref} placeholder="HEAD" onChange={event => setRef(event.target.value)} /></label>
          <label><span>{t('Skill directory within repository', '仓库内的技能目录')}</span><Input value={directory} placeholder="." onChange={event => setDirectory(event.target.value)} /></label>
        </>}
      </>}
      {error && <Feedback error>{error}</Feedback>}
      <div className="am-actions am-end"><Button variant="outline" type="button" onClick={close}>{t('Cancel', '取消')}</Button>
        <Button variant="primary" type="submit" disabled={busy}>{busy ? t('Working…', '处理中…') : kind === 'paste' || kind === 'skill' ? t('Import', '导入') : t('Save in library', '保存到资产库')}</Button></div>
    </form>
  </Dialog>
}

export function Publish({ t, remote, model, busy, act, close }: {
  t: T; remote: MarketRemote; model: Publisher; busy: boolean; act: Action; close: () => void
}) {
  const [chosen, setChosen] = useState(model.input.agents)
  const [scope, setScope] = useState(model.input.scope)
  const [preview, setPreview] = useState<Preview>()
  const [results, setResults] = useState<Result[]>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [selected, setSelected] = useState(0)
  const action = {
    publish: t('Publish', '发布'), enable: t('Enable', '启用'), disable: t('Disable', '停用'), remove: t('Remove', '移除'),
    apply: t('Apply template', '应用模板'), replace: t('Replace file', '替换文件'), undo: t('Undo', '撤销'),
  }[model.input.action]
  useEffect(() => {
    setPreview(undefined)
    setResults(undefined)
    setError(undefined)
    setSelected(0)
    if (!chosen.length) { setLoading(false); return }
    const abort = new AbortController()
    setLoading(true)
    unwrap(remote.preview({ ...model.input, agents: chosen, scope }, abort.signal)).then(value => {
      if (!abort.signal.aborted) { setPreview(value); setLoading(false) }
    }, caught => {
      if (!abort.signal.aborted) { setError(showError(caught)); setLoading(false) }
    })
    return () => abort.abort()
  }, [remote, model.input, chosen, scope])
  const current = preview?.changes[selected]
  const usable = preview?.changes.filter(line => !line.error) ?? []
  const apply = async () => {
    if (!preview) return
    const output = await act({ action: 'apply', id: preview.id })
    if (output?.results) setResults(output.results)
    else setError(t('The preview was not applied. Close and generate a fresh preview.', '预览未应用。请关闭后重新生成。'))
  }
  const boundFile = 'locationId' in model.input && !!model.input.locationId
  return <Dialog t={t} title={action + ' · ' + model.title} close={close}>
    <div className="am-form">
      <div className="am-row">
        <div className="am-form-field"><span>{t('Scope', '范围')}</span><Select label={t('Scope', '范围')} value={scope} disabled={boundFile || busy || !!results}
          options={[{ id: 'user', label: t('User · all projects', '用户级 · 所有项目') }, { id: 'project', label: t('Project only', '仅此项目'), disabled: !model.input.project }]}
          change={next => { setPreview(undefined); setScope(next) }} /></div>
        {scope === 'project' && <code className="am-path">{model.input.project}</code>}
      </div>
      <fieldset className="am-targets" disabled={busy || !!results || boundFile}>
        <legend>{t('Agents', '目标 Agent')}</legend>
        {agents.map(agent => <div className="am-check" key={agent}><Checkbox label={agentLabels[agent]} checked={chosen.includes(agent)} disabled={busy || !!results || boundFile}
          onChange={selected => { setPreview(undefined); setChosen(current => selected ? [...current, agent] : current.filter(item => item !== agent)) }} /><AgentLabel agent={agent} /></div>)}
      </fieldset>
      {loading && <Feedback>{t('Comparing native configuration…', '正在比较原生配置…')}</Feedback>}
      {error && <Feedback error>{error}</Feedback>}
      {preview && <ul className="am-list am-change-list">
        {preview.changes.map((line, index) => <li key={line.path + ':' + index}><Button type="button" className="am-list-row" aria-current={selected === index ? 'true' : undefined} onClick={() => setSelected(index)}>
          <span><strong className="am-status-line">{line.agents.map(agent => <AgentLabel key={agent} agent={agent} />)}</strong><code>{line.path}</code></span>
          <small>{line.error ? t('Blocked', '无法应用') : line.before === line.after ? t('Unchanged', '内容相同') : action}</small>
        </Button></li>)}
      </ul>}
      {current?.error && <Feedback error>{current.error}</Feedback>}
      {current && !current.error && <pre className="am-diff" aria-label={t('Configuration changes', '配置差异')}>
        {diffLines(current.before, current.after).flatMap((part, index) => part.value.replace(/\n$/, '').split('\n').map((line, row) => <span key={index + ':' + row} data-change={part.added ? 'add' : part.removed ? 'remove' : 'same'}>
          <span aria-hidden="true">{part.added ? '+' : part.removed ? '−' : ' '}</span> {line}{'\n'}
        </span>))}
      </pre>}
      {results && <ul className="am-results" aria-live="polite">{results.map((result, index) => <li key={index}>
        <strong>{result.status === 'failed' ? t('Failed', '失败') : result.status === 'updated' ? t('Updated', '已更新') : t('Unchanged', '无变更')}</strong>
        <code>{result.path}</code>{result.message && <span>{result.message}</span>}
      </li>)}</ul>}
      <div className="am-actions am-end">
        <Button type="button" variant="outline" onClick={close}>{results ? t('Done', '完成') : t('Back', '返回')}</Button>
        {!results && <Button type="button" variant="primary" disabled={loading || busy || !usable.length} onClick={() => void apply()}>
          {busy ? t('Applying…', '正在应用…') : t('Apply · ', '应用 · ') + usable.length}
        </Button>}
        {results?.some(item => item.status === 'failed') && <Button type="button" variant="outline" onClick={() => {
          const failed = new Set(results.filter(item => item.status === 'failed').map(item => item.path))
          const retry = preview?.changes.filter(item => failed.has(item.path) || failed.has(item.agents.join(', '))).flatMap(item => item.agents) ?? []
          setChosen([...new Set(retry.filter(agent => chosen.includes(agent)))])
        }}>{t('Preview failed targets', '预览失败目标')}</Button>}
      </div>
    </div>
  </Dialog>
}
