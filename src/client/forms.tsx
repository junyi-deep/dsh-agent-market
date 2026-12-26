import { useState } from 'react'
import { parseSkillSource, skillSourceWithOverrides } from '../shared/skill-source.ts'
import { diffLines } from 'diff'
import { mcp, type Asset, type Command, type Preview } from '../shared/contracts.ts'
import type { Action } from './panel.tsx'
import { AgentLabel, Button, Checkbox, Dialog, Feedback, Input, Select, showError, type T } from './ui.tsx'

export type FormKind = 'mcp' | 'paste' | 'skill' | 'prompt'
const transportExamples = {
  stdio: { transport: 'stdio', command: '', args: [] },
  http: { transport: 'http', url: '' },
}

export function ResourceForm({ t, kind, asset, busy, close, act, pickDirectory, existingNames }: {
  t: T; kind: FormKind; asset?: Asset; busy: boolean; close: () => void; act: Action; pickDirectory: () => Promise<string | null>
  existingNames: ReadonlyMap<string, unknown>
}) {
  const [name, setName] = useState(asset?.name ?? '')
  const [content, setContent] = useState(asset?.kind === 'prompt' ? asset.body : '')
  const initialTransport = asset?.kind === 'mcp' ? asset.spec.transport : 'stdio'
  const [transport, setTransport] = useState<'stdio' | 'http'>(initialTransport)
  const [initialDrafts] = useState(() => ({
    stdio: JSON.stringify(asset?.kind === 'mcp' && initialTransport === 'stdio' ? asset.spec : transportExamples.stdio, null, 2),
    http: JSON.stringify(asset?.kind === 'mcp' && initialTransport === 'http' ? asset.spec : transportExamples.http, null, 2),
  }))
  const [drafts, setDrafts] = useState(initialDrafts)
  const [source, setSource] = useState('')
  const [sourceTouched, setSourceTouched] = useState(false)
  const [ref, setRef] = useState<string>()
  const [directory, setDirectory] = useState<string>()
  const [directories, setDirectories] = useState<string[]>()
  const [folderQuery, setFolderQuery] = useState('')
  const [picking, setPicking] = useState(false)
  const [overwrite, setOverwrite] = useState(false)
  const [error, setError] = useState<string>()
  const locked = busy || picking
  const parsed = parseSkillSource(source)
  const skill = skillSourceWithOverrides(source, ref, directory)
  const duplicate = kind === 'mcp' && !asset && existingNames.has(name.trim())
  const dirty = name !== (asset?.name ?? '') || content !== (asset?.kind === 'prompt' ? asset.body : '') ||
    drafts.stdio !== initialDrafts.stdio || drafts.http !== initialDrafts.http || !!source || overwrite
  const title = kind === 'paste' ? t('Import MCP configuration', '导入 MCP 配置')
    : kind === 'skill' ? t('Add skill', '添加技能')
      : kind === 'prompt' ? (asset ? t('Edit prompt', '编辑提示词') : t('New prompt', '新建提示词')) : (asset ? t('Edit MCP', '编辑 MCP') : t('New MCP', '新建 MCP'))
  const invalid = skill.kind !== 'invalid' ? undefined : {
    github: t('Use a GitHub repository, folder or SKILL.md link.', '请粘贴 GitHub 仓库、目录或 SKILL.md 的链接。'),
    source: t('Use a local folder or an HTTPS repository without credentials.', '请选择本地目录或使用不含凭据的 HTTPS 仓库地址。'),
    ref: t('Enter a branch, tag or commit.', '请填写有效的分支、标签或提交。'),
    directory: t('Choose a relative path inside the repository.', '请输入仓库内的相对路径。'),
  }[skill.reason]
  const clearChoices = () => { setDirectories(undefined); setFolderQuery(''); setError(undefined) }
  const chooseSource = (value: string) => {
    // A directory chosen from a previous scan only belongs to that URL.
    setSource(value)
    setRef(undefined)
    setDirectory(undefined)
    clearChoices()
    if (!value) setSourceTouched(false)
  }
  const canSubmit = kind === 'skill' ? !invalid && !directories : kind === 'paste' ? !!content.trim()
    : !!name.trim() && (kind === 'mcp' || !!content.trim())
  const folders = directories?.filter(path => path.toLocaleLowerCase().includes(folderQuery.trim().toLocaleLowerCase()))
  async function browse() {
    setPicking(true)
    try {
      const path = await pickDirectory()
      if (path) chooseSource(path)
    } catch (caught) { setError(showError(caught)) }
    finally { setPicking(false) }
  }
  async function save() {
    if (locked || duplicate || directories?.length) return
    setError(undefined)
    try {
      let action: Command
      if (kind === 'mcp') {
        let definition: unknown
        try { definition = JSON.parse(drafts[transport]) }
        catch { throw new Error(t('Invalid JSON. Check quotes and commas.', 'JSON 格式错误，请检查引号和逗号。')) }
        const result = mcp.safeParse(definition)
        if (!result.success) throw new Error(transport === 'stdio'
          ? t('Check the stdio command, arguments and environment variables.', '请检查 stdio 命令、参数和环境变量。')
          : t('Check the HTTP URL and request headers.', '请检查 HTTP 地址和请求头。'))
        if (result.data.transport !== transport) throw new Error(t('The JSON transport must match the selection.', 'JSON 中的 transport 必须与所选传输方式一致。'))
        action = { action: 'saveMcp', name: name.trim(), spec: result.data, id: asset?.id }
      } else if (kind === 'prompt') action = { action: 'savePrompt', title: name.trim(), body: content, id: asset?.id }
      else if (kind === 'paste') action = { action: 'importText', body: content, overwrite }
      else if (skill.kind === 'invalid') { setError(invalid); return }
      else if (skill.kind === 'local') action = { action: 'importSkill', path: skill.path }
      else action = { action: 'gitSkill', url: skill.url, ref: skill.ref, directory: skill.directory }
      const outcome = await act(action)
      if (outcome?.skillDirectories) {
        if (!outcome.skillDirectories.length) setError(t('No SKILL.md found. Check the branch or directory.', '未找到 SKILL.md，请检查分支或技能目录。'))
        else setDirectories(outcome.skillDirectories)
      } else if (outcome) close()
      else setError(t('The operation failed. Review the form and try again.', '操作失败，请检查表单后重试。'))
    } catch (caught) { setError(showError(caught)) }
  }
  return <Dialog t={t} title={title} close={close} busy={locked} dirty={dirty}>
    <form className="am-form" onSubmit={event => { event.preventDefault(); void save() }} onChange={() => setError(undefined)}>
      {(kind === 'mcp' || kind === 'prompt') && <label><span>{t('Name', '名称')}</span>
        <Input data-modal-autofocus required disabled={locked} readOnly={kind === 'mcp' && !!asset} maxLength={kind === 'mcp' ? 64 : 160} pattern={kind === 'mcp' ? '[A-Za-z0-9][A-Za-z0-9_\\-]{0,63}' : undefined} aria-invalid={duplicate || undefined} value={name} spellCheck={false} onChange={event => setName(event.target.value)} /></label>}
      {duplicate && <Feedback error>{t('An MCP with this name already exists. Edit it in the list or choose another name.', '已有同名 MCP，请返回列表编辑或更换名称。')}</Feedback>}
      {kind === 'mcp' && <div className="am-form-field"><span>{t('Transport', '传输方式')}</span><Select label={t('Transport', '传输方式')} value={transport} disabled={locked}
        options={[{ id: 'stdio', label: 'stdio' }, { id: 'http', label: 'Streamable HTTP' }]} change={mode => { setTransport(mode); setError(undefined) }} /></div>}
      {kind !== 'skill' && <label><span>{kind === 'prompt' ? 'Markdown' : kind === 'paste' ? 'JSON / TOML' : t('Connection definition (JSON)', '连接定义（JSON）')}</span>
        <textarea rows={kind === 'mcp' && !asset ? 8 : 11} required disabled={locked} data-modal-autofocus={kind === 'paste' ? true : undefined} spellCheck={kind === 'prompt'}
          value={kind === 'mcp' ? drafts[transport] : content} onChange={event => kind === 'mcp' ? setDrafts({ ...drafts, [transport]: event.target.value }) : setContent(event.target.value)} />
      </label>}
      {kind === 'paste' && <Checkbox disabled={locked} label={t('Replace existing definitions with matching names', '替换同名定义')} checked={overwrite} onChange={setOverwrite} />}
      {kind === 'skill' && <>
        <div>
          <label htmlFor="am-skill-source" className="am-muted">{t('GitHub link, Git HTTPS URL or local folder', 'GitHub 链接、Git HTTPS 地址或本地目录')}</label>
          <div className="am-field-row"><Input id="am-skill-source" required data-modal-autofocus disabled={locked} spellCheck={false} autoComplete="off"
            onBlur={() => setSourceTouched(true)} onPaste={() => setSourceTouched(true)}
            placeholder="https://github.com/owner/repo/tree/main/skills/example" value={source} onChange={event => chooseSource(event.target.value)} />
            <Button variant="outline" disabled={locked} type="button" onClick={() => void browse()}>{t('Browse', '浏览')}</Button></div>
        </div>
        {!source.trim() && <p className="am-muted">{t('Paste owner/repo, a GitHub folder or SKILL.md link. For local imports select the folder containing SKILL.md.', '支持 owner/repo、GitHub 目录或 SKILL.md 链接。本地导入请选择包含 SKILL.md 的目录。')}</p>}
        {parsed.kind === 'git' && <>
          <div className="am-row">
            <span className="am-muted">{parsed.url}</span>
            {(ref !== undefined || directory !== undefined) && <Button size="sm" type="button" disabled={locked} onClick={() => chooseSource(source)}>{t('Reset to link', '按链接重新识别')}</Button>}
          </div>
          <div className="am-field-row">
            <label><span className="am-muted">{t('Branch, tag or commit', '分支、标签或提交')}</span>
              <Input disabled={locked} value={ref ?? parsed.ref} placeholder="HEAD" maxLength={201} spellCheck={false} onChange={event => { setRef(event.target.value); clearChoices() }} /></label>
            <label><span className="am-muted">{t('Skill directory', '仓库内的技能目录')}</span>
              <Input disabled={locked} value={directory ?? parsed.directory} placeholder={t('Scan repository', '自动查找技能')} maxLength={512} spellCheck={false} onChange={event => { setDirectory(event.target.value); clearChoices() }} /></label>
          </div>
          {parsed.ref && parsed.directory && !parsed.ref.includes('/') && !/^[0-9a-f]{40}$/i.test(parsed.ref) && ref === undefined &&
            <p className="am-muted">{t('If your branch contains a slash, check the branch and folder above before importing.', '若分支名称包含斜杠，请在导入前核对上方分支和目录。')}</p>}
          {directories && <div className="am-form" role="group" aria-label={t('Skills found', '找到的技能')}>
            <p role="status">{t('Choose a directory to import', '请选择要导入的技能目录')} · {directories.length}</p>
            {directories.length > 8 && <Input type="search" disabled={locked} placeholder={t('Filter directories', '筛选目录')} aria-label={t('Filter directories', '筛选目录')} value={folderQuery} onChange={event => setFolderQuery(event.target.value)} />}
            <ul className="am-list am-change-list">{folders?.map(path => <li key={path}><Button className="am-list-row" type="button" disabled={locked}
              onClick={() => { setDirectory(path); clearChoices() }}><span>{path}</span></Button></li>)}</ul>
            {!folders?.length && <p className="am-muted">{t('No matching directories.', '没有符合条件的目录。')}</p>}
          </div>}
        </>}
        {source.trim() && invalid && (sourceTouched || parsed.kind === 'git') && <Feedback error>{invalid}</Feedback>}
      </>}
      {error && <Feedback error>{error}</Feedback>}
      <div className="am-actions am-end"><Button data-am-dismiss variant="outline" type="button" disabled={locked} onClick={close}>{t('Cancel', '取消')}</Button>
        <Button variant="primary" type="submit" disabled={locked || duplicate || !canSubmit}>
          {busy ? t('Working…', '处理中…') : kind === 'paste' || kind === 'skill' ? t('Import', '导入') : t('Save', '保存')}</Button></div>
    </form>
  </Dialog>
}

export function ReviewChanges({ t, title, preview, busy, apply, close }: {
  t: T; title: string; preview: Preview; busy: boolean; apply: () => void; close: () => void
}) {
  const [selected, setSelected] = useState(0)
  const current = preview.changes[selected]
  return <Dialog t={t} title={title} close={close} busy={busy}>
    <div className="am-form">
      <ul className="am-list am-change-list">
        {preview.changes.map((line, index) => <li key={line.path + ':' + index}><Button type="button" className="am-list-row" data-am-tip={t('Review file', '查看文件差异') + ' · ' + line.path} aria-current={selected === index ? 'true' : undefined} onClick={() => setSelected(index)}>
          <span><strong className="am-status-line">{line.agents.map(agent => <AgentLabel key={agent} agent={agent} />)}</strong><small>{line.path}</small></span>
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
        <Button type="button" variant="primary" disabled={busy || !preview.changes.length || preview.changes.some(line => line.error)} onClick={apply}>{t('Apply changes', '应用变更')}</Button>
      </div>
    </div>
  </Dialog>
}
