import { Suspense, useContext, useId, useState, type ReactNode } from 'react'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { Button, PageHeader } from '@crawlfoundry/ui'
import { PageContext, useSessionPage, type Page } from './context.ts'
import { operatorEntry } from './operator-places.ts'
import { screenModule } from './screen-module.tsx'
import {
  settingsGroups,
  settingsSearch,
  type SettingsEntry,
  type SettingsGroup,
} from './settings-places.ts'
import { useSiteOptions } from './site-options.ts'

// The one place for settings. Every address of operator, organization, website and account
// settings opens its entry inside this frame: entries left, cards right.
const OperatorCount = screenModule(() => import('./operator-count.tsx').then((m) => m.OperatorCount))
export type SettingsPoint = Pick<SettingsEntry, 'path' | 'section'> & { org?: string }

function SettingsNavigation({ point, groups }: { point: SettingsPoint; groups: SettingsGroup[] }) {
  const { t, go, href } = useSessionPage()
  const id = useId()
  const [open, setOpen] = useState(false)
  const chosen = (group: SettingsGroup, entry: SettingsEntry) =>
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
              const search = settingsSearch(g, entry)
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

type FrameProps = { point: SettingsPoint; children: ReactNode }

function Frame({
  point,
  children,
  site,
  prefs,
}: FrameProps & { site?: Page['site']; prefs?: Settings | undefined }) {
  const page = useSessionPage()
  const { t } = page
  const groups = settingsGroups(page, site, prefs)
  return (
    <div className="stack site-settings">
      <PageHeader
        title={t(point.path === '/betreiber' ? operatorEntry(point.section).label : 'settings')}
      />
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
