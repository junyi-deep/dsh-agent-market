import { useEffect, useState } from 'react'
import type { Agent, Location, Asset } from '../shared/contracts.ts'
import type { MarketRemote } from '../shared/remote.ts'
import { AgentLabel, agentLabels, Button, Dialog, Feedback, showError, unwrap, type T } from './ui.tsx'

export type SkillRow = { id: string; name: string; asset?: Asset; locations: Location[] }
export type Choice = { row: SkillRow; agent?: Agent; enable?: boolean }

// A single physical path can be read by several Agents. Prefer its native owner.
export function sources(row: SkillRow) {
  const entries = new Map<string, Location>()
  for (const item of row.locations) {
    const key = item.backup ?? item.path
    if (!entries.has(key) || item.direct || (!entries.get(key)?.direct && item.agent === 'codex')) entries.set(key, item)
  }
  return [...entries.values()].sort((a,b) => a.path.localeCompare(b.path))
}

export function SkillSources({ choice, remote, project, t, close, select, toggle }: {
  choice: Choice; remote: MarketRemote; project: string | null; t: T; close: () => void
  select: (item: Location) => void; toggle: (item: Location, resync?: boolean) => void
}) {
  const { row, agent, enable } = choice
  const [digests, setDigests] = useState<Record<string,string>>()
  const [error, setError] = useState('')
  const files = sources(row)
  useEffect(() => {
    let live = true
    const ids = sources(row).filter(item => !item.backup).map(item => item.id)
    void unwrap(remote.command({ action: 'skillDigests', ids, project })).then(
      res => { if (live) setDigests(res.digests) }, e => { if (live) setError(showError(e)) })
    return () => { live = false }
  }, [row, remote, project])
  const different = new Set(Object.values(digests ?? {}).filter(Boolean)).size > 1
  return <Dialog t={t} title={t('Skill sources','技能来源') + ' · ' + row.name} close={close}>
    <div className="am-form">
      {agent && <p>{agentLabels[agent]} · {enable ? t('Select a source to import and enable.', '选择一份来源，导入后启用。') :
        t('Import a copy before reviewing the backup.', '先导入一份副本，再预览停用和备份操作。')}</p>}
      {row.asset?.kind === 'skill' && <div className="am-code">{t('Managed','托管源')} · {row.asset.digest.slice(0,10)}{'\n'}{row.asset.source}</div>}
      {different && <Feedback>{t('Different contents under the same name. Original versions will be kept.', '同名技能内容不同，各目录的原版本会保留。')}</Feedback>}
      {error && <Feedback error>{error}</Feedback>}
      <ul className="am-list">
        {files.map(item => {
          const readers = row.locations.filter(loc => loc.path === item.path && !loc.backup)
          const shared = readers.length > 1 || !item.direct
          const canImport = !row.asset && !item.backup && !!item.writable && (!agent || enable || (item.agent === agent && item.direct))
          const status = item.backup ? t('Backed up','已备份') : item.managed ? t('Managed','已托管') : t('External','未托管')
          return <li className="am-list-row" key={item.id}>
            <span>
              <span className="am-status-line">{readers.length ? readers.map(r => <AgentLabel key={r.id} agent={r.agent} />) : <AgentLabel agent={item.agent} />}</span>
              <small>{status}{shared && t(' · Shared',' · 共享')}{item.link && t(' · Link',' · 链接')} {digests?.[item.id]?.slice(0,10)}</small>
              <code>{item.path}</code>
              {item.link && <code>→ {item.link}</code>}
              {item.backup && <code>{item.backup}</code>}
            </span>
            {canImport && <Button size="sm" disabled={!digests?.[item.id]} onClick={() => select(item)}>{agent ? (enable ? t('Import and enable','导入并启用') : t('Import and review','导入并预览')) : t('Import','导入')}</Button>}
            {!agent && row.asset && item.backup && <Button size="sm" onClick={() => toggle(item, true)}>{t('Sync managed version','同步托管版')}</Button>}
            {!agent && row.asset && item.writable && <Button size="sm" onClick={() => toggle(item)}>{item.backup ? t('Restore','恢复原件') : t('Disable','停用')}</Button>}
          </li>
        })}
      </ul>
      <div className="am-actions am-end"><Button onClick={close}>{t('Close','关闭')}</Button></div>
    </div>
  </Dialog>
}
