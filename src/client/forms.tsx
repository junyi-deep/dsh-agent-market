import { useState } from 'react'
import { diffLines } from 'diff'
import { mcp, type Asset, type Command, type Preview } from '../shared/contracts.ts'
import type { Action } from './panel.tsx'
import { AgentLabel, Button, Checkbox, Dialog, Feedback, Input, Select, showError, type T } from './ui.tsx'

export type FormKind = 'mcp' | 'paste' | 'skill' | 'prompt'
const transportExamples = {
  stdio: { transport: 'stdio', command: '', args: [] },
  http: { transport: 'http', url: '' },
}

export function ResourceForm({ t, kind, asset, busy, close, act, pickDirectory }: {
  t: T; kind: FormKind; asset?: Asset; busy: boolean; close: () => void; act: Action; pickDirectory: () => Promise<string | null>
}) {
  const [name, setName] = useState(asset?.name ?? '')
  const [content, setContent] = useState(asset?.kind === 'mcp' ? JSON.stringify(asset.spec, null, 2) : asset?.kind === 'prompt' ? asset.body : kind === 'mcp' ? JSON.stringify(transportExamples.stdio, null, 2) : '')
  const [transport, setTransport] = useState<'stdio' | 'http'>(asset?.kind === 'mcp' ? asset.spec.transport : 'stdio')
  const [mode, setMode] = useState<'local' | 'git'>('local')
  const [source, setSource] = useState('')
  const [ref, setRef] = useState('')
  const [directory, setDirectory] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [error, setError] = useState<string>()
  const title = kind === 'paste' ? t('Import MCP configuration', '导入 MCP 配置')
    : kind === 'skill' ? t('Import a skill', '导入技能')
      : kind === 'prompt' ? (asset ? t('Edit prompt', '编辑提示词') : t('New prompt', '新建提示词')) : (asset ? t('Edit MCP', '编辑 MCP') : t('New MCP', '新建 MCP'))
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
        <Input data-modal-autofocus required readOnly={kind === 'mcp' && !!asset} maxLength={kind === 'mcp' ? 64 : 160} pattern={kind === 'mcp' ? '[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}' : undefined} value={name} spellCheck={false} onChange={event => setName(event.target.value)} /></label>}
      {kind === 'mcp' && <div className="am-form-field"><span>{t('Transport', '传输方式')}</span><Select label={t('Transport', '传输方式')} value={transport}
        options={[{ id: 'stdio', label: 'stdio' }, { id: 'http', label: 'Streamable HTTP' }]} change={mode => {
        setTransport(mode)
        setContent(JSON.stringify(transportExamples[mode], null, 2))
      }} /></div>}
      {kind !== 'skill' && <label><span>{kind === 'prompt' ? 'Markdown' : kind === 'paste' ? 'JSON / TOML' : t('Connection definition (JSON)', '连接定义（JSON）')}</span>
        <textarea rows={kind === 'mcp' && !asset ? 8 : 11} required data-modal-autofocus={kind === 'paste' ? true : undefined} spellCheck={kind === 'prompt'} value={content} onChange={event => setContent(event.target.value)} />
      </label>}
      {kind === 'paste' && <Checkbox label={t('Replace existing definitions with matching names', '替换同名定义')} checked={overwrite} onChange={setOverwrite} />}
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
        <Button variant="primary" type="submit" disabled={busy}>{busy ? t('Working…', '处理中…') : kind === 'paste' || kind === 'skill' ? t('Import', '导入') : t('Save', '保存')}</Button></div>
    </form>
  </Dialog>
}


export function ReviewChanges({ t, title, preview, busy, apply, close }: {
  t: T; title: string; preview: Preview; busy: boolean; apply: () => void; close: () => void
}) {
  const [selected, setSelected] = useState(0)
  const current = preview.changes[selected]
  return <Dialog t={t} title={title} close={close}>
    <div className="am-form">
      <ul className="am-list am-change-list">
        {preview.changes.map((line, index) => <li key={line.path + ':' + index}><Button type="button" className="am-list-row" aria-current={selected === index ? 'true' : undefined} onClick={() => setSelected(index)}>
          <span><strong className="am-status-line">{line.agents.map(agent => <AgentLabel key={agent} agent={agent} />)}</strong><code>{line.path}</code></span>
          {line.error && <small>{t('Blocked', '无法应用')}</small>}
        </Button></li>)}
      </ul>
      {current?.label === 'resync' && <p className="am-muted">{t('The backup stays on disk. After syncing, you can only restore it manually.', '下方备份仍保留在磁盘，改用托管版后只能手动恢复此备份。')}</p>}
      {current?.label === 'backup' && <p className="am-muted">{t('The original entry moves to the backup path. Link targets stay untouched. Enable again to restore it.', '原目录或链接将移至下方备份路径，链接指向的文件保持不变。重新勾选可恢复原件。')}</p>}
      {current?.label === 'restore' && <p className="am-muted">{t('Restore the original entry without replacing any existing files.', '将原件移回原路径，不覆盖已有文件。')}</p>}
      {current?.error && <Feedback error>{current.error}</Feedback>}
      {current && !current.error && <pre className="am-diff" aria-label={t('Configuration changes', '配置差异')}>
        {diffLines(current.before, current.after).flatMap((part, index) => part.value.replace(/\n$/, '').split('\n').map((line, row) => <span key={index + ':' + row} data-change={part.added ? 'add' : part.removed ? 'remove' : 'same'}>
          <span aria-hidden="true">{part.added ? '+' : part.removed ? '−' : ' '}</span> {line}{'\n'}
        </span>))}
      </pre>}
      <div className="am-actions am-end">
        <Button type="button" variant="outline" disabled={busy} onClick={close}>{t('Cancel', '取消')}</Button>
        <Button type="button" variant="primary" disabled={busy || preview.changes.some(line => line.error)} onClick={apply}>{t('Apply changes', '应用变更')}</Button>
      </div>
    </div>
  </Dialog>
}
