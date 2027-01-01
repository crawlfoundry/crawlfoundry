import {
  canAdminister,
  canInvite,
  canWork,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import type { Settings } from '@crawlfoundry/contracts/settings'
import type { SymbolName } from '@crawlfoundry/ui'
import { placesLabel } from './closure-api.ts'
import type { Page, Route, Search, SessionPage } from './context.ts'
import type { Label } from './messages.ts'
import { operatorEntries } from './operator-places.ts'

// Every page of the settings this person may open. The list left of the settings and the search
// lead to the same ones.
type Section = NonNullable<Search['s']>
export type SettingsEntry = {
  path: Extract<Route, '/betreiber' | '/org/einstellungen' | '/einstellungen' | '/konto'>
  section: Section
  label: Label
  icon: SymbolName
}
export type SettingsGroup = {
  id: string
  title: Label
  name?: string
  search: Search
  items: SettingsEntry[]
}

function organizationEntries(o: Organization, sells: boolean, site?: Page['site'], prefs?: Settings) {
  const path = '/org/einstellungen'
  const items: SettingsEntry[] = []
  if (canAdminister(o)) items.push({ path, section: 'general', label: 'orgGeneral', icon: 'org' })
  // Modules and shared accounts are read through a website of the organization.
  if (site?.modules && canAdminister(o))
    items.push({ path, section: 'modules', label: 'modules', icon: 'tools' })
  if (site && canInvite(o) && prefs?.canManage)
    items.push({ path, section: 'connections', label: 'orgContact', icon: 'plug' })
  if (o.role === 'owner') items.push({ path, section: 'agents', label: 'vaTitle', icon: 'bot' })
  if (canAdminister(o) || (site && canInvite(o) && prefs?.canManage))
    items.push({ path, section: 'github', label: 'gkSection', icon: 'link' })
  if (canAdminister(o) && o.pdfStyle)
    items.push({ path, section: 'exports', label: 'orgExports', icon: 'download' })
  if (sells && o.role === 'owner')
    items.push({ path, section: 'connect', label: 'cnTitle', icon: 'link' })
  if (canWork(o)) items.push({ path, section: 'archive', label: placesLabel(o), icon: 'folder' })
  return items
}

function websiteEntries(site: Page['site'], prefs?: Settings) {
  const path = '/einstellungen'
  const items: SettingsEntry[] = [
    { path, section: 'general', label: 'general', icon: 'sliders' },
    ...(site.modules?.includes('keywords')
      ? [{ path, section: 'tracking', label: 'stSection', icon: 'target' } as const]
      : []),
    { path, section: 'crawler', label: 'crawler', icon: 'audit' },
  ]
  if (prefs?.canManage) items.push({ path, section: 'connections', label: 'connections', icon: 'plug' })
  if (prefs?.owner) items.push({ path, section: 'access', label: 'access', icon: 'bot' })
  return items
}

const personalEntries: SettingsEntry[] = [
  { path: '/konto', section: 'account', label: 'acProfile', icon: 'user' },
  { path: '/konto', section: 'security', label: 'acSecurity', icon: 'shield' },
]

export function settingsGroups(
  { t, data, sellsConnect }: Pick<SessionPage, 't' | 'data' | 'sellsConnect'>,
  site?: Page['site'],
  prefs?: Settings,
) {
  const organizations = data.directory?.organizations ?? []
  const groups: SettingsGroup[] = []
  // The whole installation comes first and only for the person who runs it.
  if (data.directory?.operator)
    groups.push({
      id: 'operator',
      title: 'adArea',
      name: t('adWhole'),
      search: {},
      items: operatorEntries.map((entry) => ({ path: '/betreiber', ...entry })),
    })
  // The organization of the open website, and any that has no website to open yet.
  for (const o of organizations) {
    const own = site?.organizationId === o.organizationId
    if (!own && data.sites.some((s) => s.organizationId === o.organizationId)) continue
    const items = organizationEntries(o, sellsConnect, own ? site : undefined, prefs)
    if (items.length)
      groups.push({
        id: o.organizationId,
        title: 'organization',
        name: o.name,
        search: { org: o.organizationId },
        items,
      })
  }
  if (site)
    groups.push({
      id: site.workspaceId,
      title: 'site',
      name: site.domain,
      search: { site: site.workspaceId },
      items: websiteEntries(site, prefs),
    })
  groups.push({ id: 'personal', title: 'ssPersonal', search: {}, items: personalEntries })
  return groups
}

// The first entry of a group is the plain address of its area.
export const settingsSearch = (group: SettingsGroup, { path, section }: SettingsEntry): Search => ({
  ...group.search,
  ...(!(
    (path === '/org/einstellungen' && section === 'general') ||
    section === 'account' ||
    section === 'operator'
  ) && { s: section }),
})
