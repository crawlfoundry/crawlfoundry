import { Suspense, useContext, useId, useState, type ReactNode } from 'react'
import {
  canAdminister,
  canInvite,
  canWork,
  type Organization,
} from '@crawlfoundry/contracts/organization'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { Button, PageHeader, type SymbolName } from '@crawlfoundry/ui'
import { placesLabel } from './closure-api.ts'
import { PageContext, useSessionPage, type Page, type Route, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { operatorEntries } from './operator-places.ts'
import { screenModule } from './screen-module.tsx'
import { useSiteOptions } from './site-options.ts'

// The one place for settings. Every address of operator, organization, website and account
// settings opens its entry inside this frame: entries left, cards right.
const OperatorCount = screenModule(() => import('./operator-count.tsx').then((m) => m.OperatorCount))
type Section = NonNullable<Search['s']>
type Entry = {
  path: Extract<Route, '/betreiber' | '/org/einstellungen' | '/einstellungen' | '/konto'>
  section: Section
  label: Label
  icon: SymbolName
}
export type SettingsPoint = Pick<Entry, 'path' | 'section'> & { org?: string }
type Group = { id: string; title: Label; name?: string; search: Search; items: Entry[] }

function organizationEntries(o: Organization, sells: boolean, site?: Page['site'], prefs?: Settings) {
  const path = '/org/einstellungen'
  const items: Entry[] = []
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

function websiteEntries(prefs?: Settings) {
  const path = '/einstellungen'
  const items: Entry[] = [
    { path, section: 'general', label: 'general', icon: 'sliders' },
    { path, section: 'crawler', label: 'crawler', icon: 'audit' },
  ]
  if (prefs?.canManage) items.push({ path, section: 'connections', label: 'connections', icon: 'plug' })
  if (prefs?.owner) items.push({ path, section: 'access', label: 'access', icon: 'bot' })
  return items
}

const personalEntries: Entry[] = [
  { path: '/konto', section: 'account', label: 'acProfile', icon: 'user' },
  { path: '/konto', section: 'security', label: 'acSecurity', icon: 'shield' },
]

function useGroups(site?: Page['site'], prefs?: Settings) {
  const { t, data, sellsConnect } = useSessionPage()
  const organizations = data.directory?.organizations ?? []
  const groups: Group[] = []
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
      items: websiteEntries(prefs),
    })
  groups.push({ id: 'personal', title: 'ssPersonal', search: {}, items: personalEntries })
  return groups
}

// The first entry of a group is the plain address of its area.
const address = (group: Group, { path, section }: Entry): Search => ({
  ...group.search,
  ...(!(
    (path === '/org/einstellungen' && section === 'general') ||
    section === 'account' ||
    section === 'operator'
  ) && { s: section }),
})

function SettingsNavigation({ point, groups }: { point: SettingsPoint; groups: Group[] }) {
  const { t, go, href } = useSessionPage()
  const id = useId()
  const [open, setOpen] = useState(false)
  const chosen = (group: Group, entry: Entry) =>
    entry.path === point.path &&
    entry.section === point.section &&
    (!point.org || point.org === group.id)
  const group = groups.find((g) => g.items.some((entry) => chosen(g, entry)))
  const current = group?.items.find((entry) => chosen(group, entry))
  return (
    <nav className="settings-nav" aria-label={t('ssSections')} data-open={open}>
      <Button
        className="settings-nav-toggle"
        icon={open ? 'expand' : 'next'}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {[group && t(group.title), t(current?.label ?? 'settings')].filter(Boolean).join(' · ')}
      </Button>
      <div className="settings-groups" id={id}>
        {groups.map((g) => (
          <div
            key={g.id}
            className={'settings-group' + (g.id === 'operator' ? ' operator-blue' : '')}
            role="group"
            aria-label={[t(g.title), g.name].filter(Boolean).join(' ')}
          >
            <div className="settings-group-title" title={g.name}>
              <strong>{t(g.title)}</strong>
              {g.name && <span className="truncate">{g.name}</span>}
            </div>
            {g.items.map((entry) => {
              const active = chosen(g, entry)
              const search = address(g, entry)
              return (
                <Button
                  key={entry.section}
                  variant="row"
                  icon={entry.icon}
                  active={active}
                  aria-current={active ? 'page' : undefined}
                  href={href(entry.path, search)}
                  onClick={() => {
                    setOpen(false)
                    go(entry.path, search)
                  }}
                >
                  {t(entry.label)}
                  {entry.section === 'operator' && (
                    <Suspense fallback={null}>
                      <OperatorCount t={t} />
                    </Suspense>
                  )}
                </Button>
              )
            })}
          </div>
        ))}
      </div>
    </nav>
  )
}

type FrameProps = { point: SettingsPoint; actions?: ReactNode; children: ReactNode }

function Frame({
  point,
  actions,
  children,
  site,
  prefs,
}: FrameProps & { site?: Page['site']; prefs?: Settings | undefined }) {
  const { t } = useSessionPage()
  const groups = useGroups(site, prefs)
  return (
    <div className="stack site-settings">
      <PageHeader title={t('settings')} actions={actions} />
      <div className="settings-layout">
        <SettingsNavigation point={point} groups={groups} />
        <div
          className={'stack site-settings-main' + (point.path === '/betreiber' ? ' operator-blue' : '')}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

function WebsiteFrame({ site, ...props }: FrameProps & { site: Page['site'] }) {
  const prefs = useSiteOptions()
  const known = !prefs.isError && prefs.data?.workspaceId === site.workspaceId
  return <Frame {...props} site={site} prefs={known ? prefs.data : undefined} />
}

export function SettingsFrame(props: FrameProps) {
  // People without a website still reach their account and their organization.
  const website = useContext(PageContext)
  return website ? <WebsiteFrame {...props} site={website.site} /> : <Frame {...props} />
}
