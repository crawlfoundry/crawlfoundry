import { useEffect } from 'react'
import type { Settings as SettingsData } from '@crawlfoundry/contracts/settings'
import { Loading, Notice } from '@crawlfoundry/ui'
import { AuditAlerts } from './audit-alerts.tsx'
import { AgentConnections } from './agents-connections.tsx'
import { SiteChat } from './chat-settings.tsx'
import { ConnectionPanel, SiteServices } from './connections.tsx'
import { WebsiteSources } from './data-sources.tsx'
import { usePage, type Route, type Search } from './context.ts'
import { focusTitle } from './page-path.ts'
import { ResultPanel } from './feature-state.tsx'
import { AccessLocked, SiteAccess } from './site-access.tsx'
import { useSiteOptions } from './site-options.ts'
import { SiteEndCard } from './site-end-card.tsx'
import { SiteDetails } from './site-settings-details.tsx'
import { SettingsFrame } from './site-settings-frame.tsx'
import { KeywordDefaults } from './site-settings-keywords.tsx'
import { CrawlerPanel } from './site-settings-preferences.tsx'

const sections = ['general', 'tracking', 'crawler', 'connections', 'access'] as const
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
  const { site, data, t } = usePage()
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (prefs.workspaceId === site.workspaceId) {
    switch (current) {
      case 'general':
        return (
          <>
            <SiteDetails current={prefs} org={org} reload={refresh} />
            <SiteChat org={org} />
            {org && prefs.canManage && <SiteEndCard org={org} />}
          </>
        )
      case 'tracking':
        if (site.modules?.includes('keywords')) return <KeywordDefaults current={prefs} />
        break
      case 'crawler':
        return (
          <>
            <CrawlerPanel current={prefs} reload={refresh} />
            <AuditAlerts key={site.workspaceId} />
          </>
        )
      case 'connections':
        // The notice above an archived website says what is closed.
        if (prefs.canManage && !site.canStart) return null
        if (prefs.canManage)
          return (
            <>
              <ConnectionPanel more={org && <SiteServices org={org} />} />
              <WebsiteSources site={site} />
              <AgentConnections />
            </>
          )
        break
      case 'access':
        if (!prefs.owner || !org) return <AccessLocked org={prefs.canManage ? org : undefined} />
        return site.canStart ? <SiteAccess org={org} /> : null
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
    focusTitle()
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
