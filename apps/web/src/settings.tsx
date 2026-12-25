import { useEffect, useState } from 'react'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import type { Settings as SettingsData } from '@crawlfoundry/contracts/settings'
import { Button, Loading, Notice, Panel } from '@crawlfoundry/ui'
import { AuditAlerts } from './audit-alerts.tsx'
import { AgentConnections } from './agents-connections.tsx'
import { CloseCard } from './closure-card.tsx'
import { ConnectionPanel } from './connections.tsx'
import { usePage, type Route, type Search } from './context.ts'
import { OverviewAreasPanel } from './overview-hidden.tsx'
import { ResultPanel } from './feature-state.tsx'
import { ReadersPanel } from './readers.tsx'
import { useSiteOptions } from './site-options.ts'
import { CustomerSettings } from './site-settings-customer.tsx'
import { SettingsFrame } from './site-settings-frame.tsx'
import { TransferPanel } from './site-transfer.tsx'
import { CrawlerPanel, PreferencesPanel } from './site-settings-preferences.tsx'
import { slugApi } from './address-book.ts'
import { SlugPanel } from './slug-dialog.tsx'
import { AgentPermissions, WebsiteNotifications } from './site-settings-status.tsx'

function Selection() {
  const { t, site } = usePage()
  return (
    <Panel className="site-setting-selection">
      <details>
        <summary>{t('currentSelection')}</summary>
        <dl className="facts">
          <dt>{t('organization')}</dt>
          <dd>{site.organization}</dd>
          <dt>{t('organizationId')}</dt>
          <dd>
            <code>{site.organizationId}</code>
          </dd>
          <dt>{t('site')}</dt>
          <dd>{site.origin ?? site.domain}</dd>
          <dt>{t('workspaceId')}</dt>
          <dd>
            <code>{site.workspaceId}</code>
          </dd>
          <dt>{t('audit')}</dt>
          <dd>{t(site.canStart ? 'start' : 'readOnly')}</dd>
        </dl>
      </details>
    </Panel>
  )
}

const sections = ['general', 'crawler', 'connections', 'access', 'agents', 'notifications'] as const
type Section = (typeof sections)[number]

function SectionContent({
  current,
  prefs,
  refresh,
}: {
  current: Section
  prefs: SettingsData
  refresh: () => void
}) {
  const { site, data, t, openSite, href } = usePage()
  const [transferActive, setTransferActive] = useState(false)
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (prefs.workspaceId === site.workspaceId) {
    const paused = prefs.canManage && !site.canStart
    // The notice above an archived website says what is closed.
    const pending = paused && !site.archived && (
      <Notice
        title={t('stPaused')}
        action={
          prefs.owner ? (
            <Button
              href={href('/einstellungen', { s: 'access', site: site.workspaceId })}
              onClick={() => openSite(site, '/einstellungen', { s: 'access' })}
            >
              {t('stStatus')}
            </Button>
          ) : null
        }
      />
    )
    switch (current) {
      case 'general':
        return (
          <>
            {pending}
            <PreferencesPanel current={prefs} reload={refresh} />
            <OverviewAreasPanel />
            {org && canAdminister(org) && prefs.canManage && !paused && <CustomerSettings org={org} />}
            <SlugPanel
              kind="workspace"
              slug={site.slug}
              canManage={!!org && canAdminister(org) && prefs.canManage && !paused}
              save={(value) => slugApi(data.identity.session).renameWorkspace(site, value)}
            />
            {org && (
              <CloseCard
                org={org}
                target={{ kind: 'site', id: site.workspaceId, name: site.domain }}
                manages={prefs.canManage}
                archived={!!site.archived}
              />
            )}
            <Selection />
          </>
        )
      case 'notifications':
        return <WebsiteNotifications />
      case 'agents':
        return <AgentPermissions owner={prefs.owner} />
      case 'crawler':
        return (
          <>
            {pending}
            <CrawlerPanel current={prefs} reload={refresh} />
            <AuditAlerts key={site.workspaceId} />
          </>
        )
      case 'connections':
        if (paused) return pending
        if (prefs.canManage)
          return (
            <>
              <AgentConnections />
              <ConnectionPanel owner={prefs.owner} />
            </>
          )
        break
      case 'access':
        if (prefs.owner)
          return (
            <>
              {!paused && <ReadersPanel transferActive={transferActive} />}
              {org?.role === 'owner' && (
                <TransferPanel org={org} site={site} dialogActive={setTransferActive} />
              )}
            </>
          )
        break
    }
  }
  return <Notice title={t('notAvailable')} description={t('wrongTarget')} />
}

// Entries that belong to the organization, the account or the operator moved out of
// the website. Their old addresses open the new place without a history entry.
function Moved({ to, search }: { to: Route; search: Search }) {
  const { t, go } = usePage()
  const { org, s } = search
  useEffect(() => {
    go(to, { ...(org && { org }), ...(s && { s }) }, true)
  }, [go, to, org, s])
  return <Loading label={t('loading')} />
}

export function Settings() {
  const { site, search } = usePage()
  const current = search.s ?? 'general'
  const prefs = useSiteOptions()
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [current])
  const section = sections.find((id) => id === current)
  if (!section) {
    if (current === 'modules')
      return <Moved to="/org/einstellungen" search={{ org: site.organizationId, s: current }} />
    if (current === 'operator') return <Moved to="/betreiber" search={{}} />
    return <Moved to="/konto" search={current === 'security' ? { s: current } : {}} />
  }
  return (
    <SettingsFrame point={{ path: '/einstellungen', section }}>
      <ResultPanel query={prefs}>
        {(data) => (
          <SectionContent
            key={section}
            current={section}
            prefs={data}
            refresh={() => {
              prefs.refetch().catch(() => undefined)
            }}
          />
        )}
      </ResultPanel>
    </SettingsFrame>
  )
}
