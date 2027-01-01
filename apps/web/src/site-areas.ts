import type { SymbolName } from '@crawlfoundry/ui'
import { optionalPages, type Page, type Route } from './context.ts'
import type { Label } from './messages.ts'

type Area = readonly [Route, SymbolName]
// The areas of one website in the order of the navigation. The search leads to the same ones.
export const siteAreas = {
  researchGroup: [
    ['/domain', 'dashboard'],
    ['/keywords', 'search'],
    ['/datenbank', 'bookmark'],
    ['/domains', 'globe'],
    ['/backlinks', 'link'],
  ],
  monitoringGroup: [
    ['/rankings', 'trend'],
    ['/gebiet', 'target'],
    ['/ki/tracking', 'target'],
  ],
  siteGroup: [
    ['/audit', 'audit'],
    ['/content', 'pages'],
    ['/berichte', 'chart'],
    ['/wissen', 'book'],
  ],
} as const satisfies Partial<Record<Label, readonly Area[]>>
export type AreaGroup = keyof typeof siteAreas

export function areaOpen({ modules }: Page['site'], route: Route) {
  const feature = optionalPages[route]
  return !feature || !!modules?.includes(feature)
}
export function toolsOpen({ site, data }: Pick<Page, 'site' | 'data'>) {
  return (
    !!data.directory?.tools?.length ||
    (['keywords', 'visibility', 'backlinks'] as const).some((name) => site.modules?.includes(name))
  )
}
