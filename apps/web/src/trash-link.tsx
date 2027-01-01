import { useContext, type ReactNode } from 'react'
import { canInvite } from '@crawlfoundry/contracts/organization'
import { PageTool, ToolButton } from '@crawlfoundry/ui'
import { PageContext, useSessionPage, type Route } from './context.ts'
import { binPage } from './trash-undo.tsx'
import type { BinArea } from './trash-kinds.ts'

// The areas that put something into the trash, by the page a person deletes it on.
const areas: Partial<Record<Route, BinArea>> = {
  '/action': 'actions',
  '/audit': 'audit',
  '/backlinks': 'backlinks',
  '/berichte': 'reports',
  '/content': 'content',
  '/datenbank': 'keywords',
  '/domain': 'domains',
  // Competitors belong to AI visibility.
  '/domains': 'ai_visibility',
  '/ergebnisse': 'research',
  '/gebiet': 'local',
  '/keyword': 'keywords',
  '/keywords': 'research',
  '/ki/prompts': 'ai_visibility',
  '/ki/tracking': 'ai_visibility',
  '/ki/zitate': 'ai_visibility',
  '/rankings': 'rankings',
  '/wissen': 'knowledge',
}

// The one way into the trash: the last icon in the head of every such area, opened on that area.
export function BinHead({ children }: { children: ReactNode }) {
  // Schedules have a page below their area and a trash of their own.
  const schedules = useSessionPage().search.ansicht === 'automation'
  return (
    <PageTool tool={useBinLink()} own={schedules}>
      {children}
    </PageTool>
  )
}
function useBinLink() {
  const { t, path, search, data, go, href } = useSessionPage()
  const site = useContext(PageContext)?.site
  const target = () => {
    if (path === '/tools') {
      // Checks belong to the organization that paid for them.
      const org = data.directory?.organizations.find(
        (o) => o.organizationId === (search.org ?? site?.organizationId),
      )
      if (!org || !canInvite(org) || search.tool === 'keywords') return undefined
      // The address of one check names no tool.
      const area = search.tool === 'links' ? 'backlinks' : 'ai_visibility'
      return binPage({ kind: 'team', id: org.organizationId }, search.check ? undefined : area)
    }
    const area = areas[path]
    if (!area || !site?.canStart) return undefined
    const schedules = search.ansicht === 'automation'
    return binPage({ kind: 'site', id: site.workspaceId }, schedules ? 'automation' : area)
  }
  const place = target()
  return (
    place && (
      <ToolButton icon="trash" label={t('tbTitle')} href={href(...place)} onClick={() => go(...place)} />
    )
  )
}
