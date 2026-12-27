import { useState } from 'react'
import { Button, EmptyState, GhostTable, Icon, PageHeader, Panel } from '@crawlfoundry/ui'
import { ClosedOrganizations } from './account-closure.tsx'
import { useAway } from './closure-api.ts'
import { ArchiveLink } from './closure-archive.tsx'
import { useSessionPage } from './context.ts'
import { NewOrganizationDialog } from './new-organization.tsx'
import { administered } from './new-site.tsx'
import { FirstSiteDialog } from './onboarding.tsx'
import { customerLabels } from './customers-data.ts'
import { SetupResume, useOpenSetup } from './setup-resume.tsx'
import { useOrganizationViews } from './organization-views.ts'

// The dashboard before the first website: one question, and clients that were
// added without one.
export function DashboardStart() {
  const page = useSessionPage()
  const { t, data, go, href } = page
  const managed = administered(page)
  const { views } = useOrganizationViews()
  const away = useAway()
  const setup = useOpenSetup()
  const [open, show] = useState(false)
  const canCreate = !!data.directory?.canCreate
  const start = managed.length > 0 || canCreate
  const tools = !!data.directory?.tools?.length
  const close = () => show(false)
  const clients = views.flatMap(({ organization, customers }) =>
    customers.map((client) => ({ client, organization, label: customerLabels(customers)(client) })),
  )
  return (
    <div className="stack">
      <PageHeader title={t('dashboard')} />
      <SetupResume open={setup} />
      <EmptyState
        state={start ? 'start' : 'locked'}
        backdrop={
          <GhostTable
            label={t('sites')}
            columns={[t('site'), t('msVisitors'), t('msClicks'), t('status')]}
            rows={7}
          />
        }
        title={t(away.length ? 'arcNoActive' : managed.length ? 'dbStart' : 'noSites')}
        note={
          away.length
            ? undefined
            : t(setup.progress ? 'fsResumeSite' : managed.length ? 'dbStartNote' : 'noAccess')
        }
        fine={away.length > 0 ? <ArchiveLink items={away} /> : undefined}
        action={
          start || tools ? (
            <>
              {start && (
                <Button
                  variant={setup.progress || setup.expected ? 'plain' : 'primary'}
                  icon="plus"
                  onClick={() => show(true)}
                >
                  {t(managed.length ? 'addSite' : 'orgNewOwn')}
                </Button>
              )}
              {tools && (
                <Button icon="tools" href={href('/tools')} onClick={() => go('/tools')}>
                  {t('dbAnyDomain')}
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <ClosedOrganizations />
      {clients.length > 0 && (
        <Panel title={t('dbClients')}>
          <ul className="feature-plain feature-list">
            {clients.map(({ client, organization, label }) => {
              const target = { org: organization.organizationId, kunde: client.id }
              return (
                <li key={client.id}>
                  <Button
                    variant="row"
                    icon="folder"
                    href={href('/org/kunden', target)}
                    onClick={() => go('/org/kunden', target)}
                  >
                    <span className="truncate">{label}</span>
                    <Icon name="next" />
                  </Button>
                </li>
              )
            })}
          </ul>
        </Panel>
      )}
      {open &&
        (managed[0] ? (
          <FirstSiteDialog org={managed[0]} close={close} />
        ) : (
          <NewOrganizationDialog close={close} />
        ))}
    </div>
  )
}
