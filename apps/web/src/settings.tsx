import { useEffect, useState } from 'react'
import { canAdminister } from '@crawlfoundry/contracts/organization'
import type { Settings as SettingsData } from '@crawlfoundry/contracts/settings'
import { Button, PageHeader, Notice, Panel, type SymbolName } from '@crawlfoundry/ui'
import { AuditAlerts } from './audit-alerts.tsx'
import { Account } from './account.tsx'
import { Instance } from './instance.tsx'
import { AgentConnections } from './agents-connections.tsx'
import { ConnectionPanel } from './connections.tsx'
import { usePage, type Search } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { ModuleSettings } from './module-settings.tsx'
import { ReadersPanel } from './readers.tsx'
import { useSiteOptions } from './site-options.ts'
import { CustomerSettings } from './site-settings-customer.tsx'
import { TransferPanel } from './site-transfer.tsx'
import { PreferencesPanel } from './site-settings-preferences.tsx'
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

type Section = NonNullable<Search['s']>
type Link = { id: Section; icon: SymbolName }

function Navigation({ current, prefs }: { current: Section; prefs?: SettingsData | undefined }) {
  const { t, site, go, openSite, href } = usePage()
  const main: Link[] = [
    { id: 'general', icon: 'sliders' },
    { id: 'notifications', icon: 'mail' },
    { id: 'agents', icon: 'bot' },
  ]
  if (prefs?.canManage) main.push({ id: 'connections', icon: 'plug' })
  main.push({ id: 'crawler', icon: 'audit' })
  if (prefs?.owner) main.push({ id: 'access', icon: 'team' })
  const more: Link[] = []
  if (site.modules && (prefs?.owner || prefs?.operator)) more.push({ id: 'modules', icon: 'tools' })
  more.push({ id: 'account', icon: 'user' })
  if (prefs?.operator) more.push({ id: 'operator', icon: 'monitor' })
  const item = ({ id, icon }: Link) => (
    <Button
      key={id}
      variant="row"
      icon={icon}
      active={current === id}
      aria-current={current === id ? 'page' : undefined}
      href={
        id === 'account' ? href('/konto') : href('/einstellungen', { s: id, site: site.workspaceId })
      }
      onClick={() => (id === 'account' ? go('/konto') : openSite(site, '/einstellungen', { s: id }))}
    >
      {t(id)}
    </Button>
  )
  return (
    <nav className="settings-nav" aria-label={t('ssSections')}>
      {main.map(item)}
      <hr />
      {more.map(item)}
    </nav>
  )
}

function SectionContent({
  current,
  prefs,
  refresh,
}: {
  current: Exclude<Section, 'account'>
  prefs: SettingsData
  refresh: () => void
}) {
  const { site, data, t, openSite, href } = usePage()
  const [transferActive, setTransferActive] = useState(false)
  const org = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (prefs.workspaceId === site.workspaceId) {
    const paused = prefs.canManage && !site.canStart
    const pending = paused && (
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
            <PreferencesPanel current={prefs} crawler={false} reload={refresh} />
            {org && canAdminister(org) && prefs.canManage && !paused && <CustomerSettings org={org} />}
            <SlugPanel
              kind="workspace"
              slug={site.slug}
              canManage={!!org && canAdminister(org) && prefs.canManage && !paused}
              save={(value) => slugApi(data.identity.session).renameWorkspace(site, value)}
            />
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
            <PreferencesPanel current={prefs} crawler reload={refresh} />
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
      case 'modules':
        if (paused) return pending
        if (site.modules && (prefs.owner || prefs.operator)) return <ModuleSettings />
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
      case 'operator':
        if (prefs.operator) return <Instance />
        break
    }
  }
  return <Notice title={t('notAvailable')} description={t('wrongTarget')} />
}

export function Settings() {
  const { site, t, search } = usePage()
  const current = search.s ?? 'general'
  const prefs = useSiteOptions()
  useEffect(() => {
    document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
  }, [current])
  if (current === 'account') return <Account />
  return (
    <div className="stack site-settings">
      <PageHeader title={t('settings')} />
      <div className="settings-layout">
        <Navigation
          current={current}
          prefs={!prefs.isError && prefs.data?.workspaceId === site.workspaceId ? prefs.data : undefined}
        />
        <div className="stack site-settings-main">
          <ResultPanel query={prefs}>
            {(data) => (
              <SectionContent
                key={current}
                current={current}
                prefs={data}
                refresh={() => {
                  prefs.refetch().catch(() => undefined)
                }}
              />
            )}
          </ResultPanel>
        </div>
      </div>
    </div>
  )
}
