import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId, PanelInfo, UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { useSyncExternalStore } from 'react'
import { contribution, namespace } from '../shared/remote.ts'
import { MarketPanel, type PanelProps } from './panel.tsx'
import { Icon } from './ui.tsx'

export const name = 'agent-market-client'
export const inject = ['remote', 'slots', 'locale', 'layout', 'uiWorkspace']
const panelId = 'agent-market' as MainPanelId

function Seat({ usePanelInfo, locale, subscribeLocale, ...props }: PanelProps & {
  usePanelInfo: UsePanelInfo
  locale: () => string
  subscribeLocale: (notify: () => void) => () => void
}) {
  const active = usePanelInfo((state: PanelInfo) => state.activePanelId === panelId)
  const language = useSyncExternalStore(subscribeLocale, locale)
  return <div className="am-seat" hidden={!active}><MarketPanel {...props} language={language} active={active} /></div>
}
function PanelIcon() { return <Icon kind="market" /> }

export async function apply(ctx: Context) {
  await ctx.remote.$mount(contribution)
  ctx.inject([`remote:${namespace}`], scope => {
    scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: panelId,
      inject: () => ({
        remote: scope.remote.agentMarket,
        locale: () => scope.locale.getSnapshot().active,
        subscribeLocale: (notify: () => void) => scope.locale.subscribe(notify),
        pickDirectory: () => scope.uiWorkspace.pickDirectory(),
        openSession: (id: string) => scope.uiWorkspace.openSession(id as Parameters<typeof scope.uiWorkspace.openSession>[0]),
        openDshPlugins: () => (scope.get('pluginNavigation') as { openList?: () => void } | undefined)?.openList?.(),
      }),
    }, Seat))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id: panelId, order: 12, label: () => 'Agent Market',
    }, PanelIcon))
  })
}
