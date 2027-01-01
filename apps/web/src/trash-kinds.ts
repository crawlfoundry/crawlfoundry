import type { SymbolName } from '@crawlfoundry/ui'
import type { ItemKind } from '@crawlfoundry/contracts/agent/items'
import type { TrashEntry } from '@crawlfoundry/contracts/trash'
import { trashArea } from '@crawlfoundry/contracts/trash'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { agentName } from './agents-labels.ts'
import type { Route, Search } from './context.ts'
import type { Label, Translate } from './messages.ts'

// The areas in the order of the navigation, with the page where the things of each live.
export const binAreas = {
  actions: { label: 'acTitle', route: '/action' },
  domains: { label: 'domainOverview', route: '/domain' },
  research: { label: 'keywordResearch', route: '/keywords' },
  keywords: { label: 'keywordLibrary', route: '/datenbank' },
  backlinks: { label: 'blTitle', route: '/backlinks' },
  rankings: { label: 'rankings', route: '/rankings' },
  local: { label: 'arTitle', route: '/gebiet' },
  ai_visibility: { label: 'visibility', route: '/ki/tracking' },
  audit: { label: 'audit', route: '/audit' },
  automation: { label: 'tbSchedules', route: '/audit', search: { ansicht: 'automation' } },
  content: { label: 'ctTitle', route: '/content' },
  reports: { label: 'rpTitle', route: '/berichte' },
  knowledge: { label: 'knTitle', route: '/wissen' },
} as const satisfies Record<string, { label: Label; route: Route; search?: Search }>
export type BinArea = keyof typeof binAreas
export const isBinArea = (area: string | undefined): area is BinArea =>
  area !== undefined && Object.hasOwn(binAreas, area)

type Kind = {
  name: Label
  icon: SymbolName
  // What happens when it comes back.
  back: Label
  // Its name can be taken again and changed, so a new entry of that name can make room.
  named?: true
  // Never runs again on its own.
  paused?: true
  // Another page than the one of its area.
  route?: Route
}
// Every kind of app.trash_kind. tests/db/trash-page.test.ts keeps both equal.
export const binKinds: Record<string, Kind> = {
  'actions.agent': { name: 'tbkAgent', icon: 'bot', back: 'tbrPaused', paused: true },
  'actions.task': { name: 'tbkTask', icon: 'layers', back: 'tbrTask' },
  'ai_visibility.answer': { name: 'tbkAnswer', icon: 'bot', back: 'tbrAnswer' },
  'ai_visibility.check': { name: 'tbkAnswerCheck', icon: 'checked', back: 'tbrData', route: '/tools' },
  'ai_visibility.competitor': { name: 'tbkRival', icon: 'target', back: 'tbrRival', route: '/domains' },
  'ai_visibility.question': { name: 'tbkQuestion', icon: 'report', back: 'tbrQuestion' },
  'audit.comparison': { name: 'tbkPages', icon: 'compare', back: 'tbrData' },
  'audit.exception': { name: 'tbkException', icon: 'unwatch', back: 'tbrException' },
  'automation.schedule': { name: 'tbkSchedule', icon: 'clock', back: 'tbrPaused', paused: true },
  'backlinks.check': { name: 'tbkLinkCheck', icon: 'checked', back: 'tbrData', route: '/tools' },
  'backlinks.import': { name: 'tbkLinkFile', icon: 'document', back: 'tbrSame' },
  'backlinks.snapshot': { name: 'tbkLinkList', icon: 'link', back: 'tbrData' },
  'content.brief': { name: 'tbkBrief', icon: 'pages', back: 'tbrSame' },
  'content.comparison': { name: 'odContentComparison', icon: 'compare', back: 'tbrData' },
  'domains.check': { name: 'tbkDomainCheck', icon: 'checked', back: 'tbrData' },
  'domains.snapshot': { name: 'tbkDomainList', icon: 'globe', back: 'tbrData' },
  'keywords.keyword': { name: 'tbkKeyword', icon: 'search', back: 'tbrKeyword' },
  'keywords.list': { name: 'tbkList', icon: 'list', back: 'tbrList', named: true },
  'keywords.tag': { name: 'tbkTag', icon: 'tag', back: 'tbrGroup', named: true },
  'keywords.topic': { name: 'tbkTopic', icon: 'folder', back: 'tbrGroup', named: true },
  'keywords.view': { name: 'tbkView', icon: 'filter', back: 'tbrView', named: true },
  'knowledge.document': { name: 'tbkNote', icon: 'book', back: 'tbrNote' },
  'local.business': { name: 'tbkBusiness', icon: 'org', back: 'tbrChoice' },
  'local.grid': { name: 'tbkGrid', icon: 'grid', back: 'tbrGrid' },
  'local.measurement': { name: 'tbkLocal', icon: 'place', back: 'tbrHistory' },
  'local.reading': { name: 'tbkProfile', icon: 'org', back: 'tbrHistory' },
  'rankings.reading': { name: 'tbkReading', icon: 'trend', back: 'tbrHistory' },
  'rankings.view': { name: 'tbkView', icon: 'filter', back: 'tbrView', named: true },
  'reports.report': { name: 'tbkReport', icon: 'chart', back: 'tbrReport' },
  'reports.template': { name: 'tbkTemplate', icon: 'document', back: 'tbrChoice', named: true },
  'research.benchmark': { name: 'tbkComparison', icon: 'compare', back: 'tbrData' },
  'research.run': { name: 'tbkRun', icon: 'tools', back: 'tbrRun' },
  'research.serp': { name: 'tbkSerp', icon: 'rows', back: 'tbrData' },
  'research.topic': { name: 'tbkTopic', icon: 'folder', back: 'tbrTopic', named: true },
  'research.trend': { name: 'tbkTrend', icon: 'activity', back: 'tbrData' },
} satisfies Record<ItemKind, Kind>
const unknown: Kind = { name: 'tbTitle', icon: 'trash', back: 'tbrSame' }
export const binKind = (kind: string) => binKinds[kind] ?? unknown

// The server names some things by a code. Everything else carries its own name.
export function binLabel(t: Translate, { kind, label }: Pick<TrashEntry, 'kind' | 'label'>) {
  if (kind === 'actions.agent' && Object.hasOwn(agentName, label))
    return t(agentName[label as keyof typeof agentName])
  if (kind === 'audit.exception') {
    const [code, ...path] = label.split(' ')
    const rule = Rule.safeParse(code)
    if (rule.success) return [t(rule.data), ...path].join(' ')
  }
  return label
}

// Where the thing lives once it is back.
export function binPlace({ kind }: Pick<TrashEntry, 'kind'>) {
  const area = trashArea(kind)
  if (!isBinArea(area)) return undefined
  const { label, route, ...home } = binAreas[area]
  const own = binKind(kind).route
  return {
    label,
    route: own ?? route,
    search: own || !('search' in home) ? {} : home.search,
  }
}
