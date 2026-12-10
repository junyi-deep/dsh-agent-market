import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { Agent } from '../shared/contracts.ts'

export type T = (en: string, zh: string) => string
export const agentLabels: Record<Agent, string> = { dsh: 'DSH', claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', pi: 'Pi' }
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

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    dialog.showModal()
    return () => { if (dialog.open) dialog.close() }
  }, [])
  return <dialog ref={ref} className="am-dialog" aria-label={title} onCancel={event => { event.preventDefault(); close() }}>
    <header className="am-row"><h2>{title}</h2><button type="button" className="am-button" onClick={close} aria-label={title + ' · Close'}><Icon kind="close" /></button></header>
    {children}
  </dialog>
}

export function Icon({ kind }: { kind: 'market' | 'close' | 'refresh' | 'filter' | 'search' | 'chevron' }) {
  const paths = {
    market: 'M4 5h16v14H4zM4 10h16M9 10v9M14 14h3m-3 2.5h3M7 7.5h.01m3 0h.01',
    close: 'M6 6l12 12M6 18 18 6',
    refresh: 'M19 11a7 7 0 0 0-12-5L4 9m0-5v5h5m-4 4a7 7 0 0 0 12 5l3-3m0 5v-5h-5',
    filter: 'M4 6h16M7 12h10m-7 6h4',
    search: 'M16 16l4 4m-2-9a7 7 0 1 1-14 0 7 7 0 0 1 14 0z',
    chevron: 'm9 18 6-6-6-6',
  }
  return <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[kind]} /></svg>
}

export function Search({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return <label className="am-search"><Icon kind="search" /><input aria-label={label} placeholder={label} value={value} onChange={event => change(event.target.value)} /></label>
}

export function saveMarkdown(title: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = (title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').slice(0, 100).trim() || 'session') + '.md'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 2000)
}
