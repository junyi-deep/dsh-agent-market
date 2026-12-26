import { createContext, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { Button, IconCheckCircleFillRegular, IconChevronDownOutlineRegular, IconCloseOutlineRegular, IconSearchOutlineRegular, Input, Menu, Modal, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { agents, type Agent, type PluginMutation } from '../shared/contracts.ts'
import { AgentIcon } from './agent-icons.tsx'

export { Button, Checkbox, Input, SegmentedTabs, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'

export type T = (en: string, zh: string) => string
export const MarketLanguage = createContext<T>(en => en)
export const agentLabels: Record<Agent, string> = { dsh: 'DSH', claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', pi: 'Pi' }
export function pluginResult(input: PluginMutation, message: string | undefined, t: T) {
  if (message?.startsWith('DSH returned ')) return t('DSH status', 'DSH 状态') + ' · ' + message.slice('DSH returned '.length)
  if (message === 'OpenCode config updated. Reload the project in OpenCode.') {
    return t(message, '配置已更新，请在 OpenCode 中重新加载项目。')
  }
  const labels = {
    install: t('Installation completed', '安装完成'), update: t('Update completed', '更新完成'),
    remove: input.agent === 'codex' && input.scope === 'project' ? t('Project override removed', '已移除项目覆盖') : t('Uninstalled', '已卸载'),
    addSource: t('Marketplace added', '已添加插件市场'), removeSource: t('Marketplace removed', '已移除插件市场'),
    refreshSource: t('Marketplace refreshed', '插件市场已刷新'), enable: t('Enabled', '已启用'), disable: t('Disabled', '已停用'),
  }
  return labels[input.action]
}
export const showError = (error: unknown) => typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)
export async function unwrap<T>(promise: Promise<RemoteResult<T>>): Promise<T> {
  const result = await promise
  if (result.ok) return result.value
  throw new Error(showError(result.error))
}

export function useRead<T>(query: ((signal: AbortSignal) => Promise<T>) | null) {
  const [state, setState] = useState<{ value?: T; error?: string; loading: boolean }>({ loading: !!query })
  useEffect(() => {
    if (!query) { setState({ loading: false }); return }
    const abort = new AbortController()
    setState(previous => ({ value: previous.value, loading: true }))
    query(abort.signal).then(
      value => { if (!abort.signal.aborted) setState({ loading: false, value }) },
      error => { if (!abort.signal.aborted) setState(previous => ({ loading: false, value: previous.value, error: showError(error) })) },
    )
    return () => abort.abort()
  }, [query])
  return state
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="am-empty">{children}</p>
}

export function Feedback({ error, children }: { error?: boolean; children: ReactNode }) {
  return <p className="am-feedback" data-error={error || undefined} role={error ? 'alert' : 'status'}>{children}</p>
}

export function Dialog({ title, t, close, children, warning, busy, dirty }: {
  title: string; t: T; close: () => void; children: ReactNode; warning?: boolean; busy?: boolean; dirty?: boolean
}) {
  const [discard, setDiscard] = useState(false)
  const dismiss = () => {
    if (busy) return
    if (dirty) setDiscard(true)
    else close()
  }
  return <>
    <Modal open title={title} onClose={dismiss} closeLabel={t('Close', '关闭')} tone={warning ? 'warning' : undefined} className="am-dialog" contentClassName="am-dialog-scroll">
      <div className="am-dialog-body" aria-busy={busy} onClickCapture={event => {
        if (event.target instanceof Element && event.target.closest('[data-am-dismiss]')) {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }
      }}>{children}</div>
    </Modal>
    {discard && <Modal open title={t('Discard unsaved changes?', '放弃未保存的更改？')} tone="warning" className="am-dialog am-confirm"
      onClose={() => setDiscard(false)} closeLabel={t('Close', '关闭')}>
      <div className="am-actions am-end">
        <Button data-modal-autofocus variant="outline" onClick={() => setDiscard(false)}>{t('Keep editing', '继续编辑')}</Button>
        <Button variant="primary" disabled={busy} onClick={close}>{t('Discard', '放弃更改')}</Button>
      </div>
    </Modal>}
  </>
}

export function Confirm({ title, confirm, label, t, close }: { title: string; confirm: () => void; label: string; t: T; close: () => void }) {
  return <Dialog title={title} t={t} close={close} warning>
    <div className="am-actions am-end"><Button onClick={close}>{t('Cancel', '取消')}</Button>
      <Button variant="primary" onClick={() => { close(); confirm() }}>{label}</Button></div>
  </Dialog>
}

export function EffectiveMark({ t }: { t: T }) {
  const label = t('Effective configuration', '配置已生效')
  return <span className="am-effective" data-am-tip={label} role="img" aria-label={label}><IconCheckCircleFillRegular size={15} /></span>
}

export function Tabs<Value extends string>({ id, options, label, value, change }: {
  id: string; options: readonly [{ id: Value; label: ReactNode }, ...{ id: Value; label: ReactNode }[]]; label: string; value: Value; change: (value: Value) => void
}) {
  const toTab = (option: (typeof options)[number]) => ({ value: option.id, label: option.label, id: id + '-' + option.id, panelId: id + '-panel' })
  const [first, ...rest] = options
  return <SegmentedTabs size="sm" items={[toTab(first), ...rest.map(toTab)]} label={label} value={value} onChange={change} />
}

export function Icon({ kind }: { kind: 'market' | 'refresh' | 'chevron' }) {
  const paths = {
    market: 'M4 5h16v14H4zM4 10h16M9 10v9M14 14h3m-3 2.5h3M7 7.5h.01m3 0h.01',
    refresh: 'M19 11a7 7 0 0 0-12-5L4 9m0-5v5h5m-4 4a7 7 0 0 0 12 5l3-3m0 5v-5h-5',
    chevron: 'm9 18 6-6-6-6',
  }
  return <svg className={kind === 'market' ? 'am-sidebar-icon' : undefined} viewBox="0 0 24 24"  width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>
}

export function Search({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  const t = useContext(MarketLanguage)
  const field = useRef<HTMLInputElement>(null)
  return <div className="am-search">
    <Input ref={field} type="search" icon={<IconSearchOutlineRegular size={16} />} aria-label={label} placeholder={label}
      value={value} onChange={event => change(event.target.value)} onKeyDown={event => {
        if (event.key !== 'Escape' || !value || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        change('')
      }} />
    {value && <Button className="am-clear" size="sm" aria-label={t('Clear search', '清空搜索')} onClick={() => {
      change('')
      field.current?.focus()
    }}><IconCloseOutlineRegular size={14} /></Button>}
  </div>
}

export function AgentLabel({ agent }: { agent: Agent }) {
  return <span className="am-agent"><AgentIcon agent={agent} />{agentLabels[agent]}</span>
}

export function agentOptions() {
  return agents.map(id => ({ id, label: agentLabels[id], icon: <AgentIcon agent={id} /> }))
}

type Option<Value extends string> = { id: Value; label: ReactNode; icon?: ReactNode; disabled?: boolean }
export function Select<Value extends string>({ label, value, options, change, disabled }: {
  label: string; value: Value; options: readonly Option<Value>[]; change: (value: Value) => void; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const selected = options.find(item => item.id === value)
  return <Menu open={open && !disabled} anchorRef={anchor} items={options.map(option => ({ ...option, label: <span data-am-menu="">{option.label}</span> }))} selectedId={value} minWidthFromAnchor autoFocus portal
    onClose={() => setOpen(false)} onSelect={id => {
      const option = options.find(item => item.id === id)
      if (option && !option.disabled) change(option.id)
      setOpen(false)
    }} anchor={<Button ref={anchor} variant="outline" aria-label={label} aria-haspopup="menu" aria-expanded={open && !disabled} disabled={disabled}
      onClick={() => setOpen(current => !current)} onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) } }} icon={selected?.icon} className="am-select">
      <span>{selected?.label ?? label}</span><IconChevronDownOutlineRegular size={14} />
    </Button>} />
}

export function saveMarkdown(title: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = (title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 100).trim() || 'session') + '.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}
