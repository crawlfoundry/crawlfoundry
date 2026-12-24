import { useState } from 'react'
import { Button, EmptyState, GhostTable, Icon, PageHeader, Panel } from '@crawlfoundry/ui'
import { useSessionPage } from './context.ts'
import { NewOrganizationDialog } from './new-organization.tsx'
import { administered, SiteDialog } from './new-site.tsx'
import { customerLabels } from './customers-data.ts'
import { useOrganizationViews } from './organization-views.ts'

// The dashboard before the first website: one question, and clients that were
// added without one.
export function DashboardStart() {
  const page = useSessionPage()
  const { t, data, go, href } = page
  const managed = administered(page)
  const { views } = useOrganizationViews()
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
      <EmptyState
        state={start ? 'start' : 'locked'}
        backdrop={
          <GhostTable
            label={t('sites')}
            columns={[t('site'), t('msVisitors'), t('msClicks'), t('status')]}
            rows={7}
          />
        }
        title={t(managed.length ? 'dbStart' : 'noSites')}
        note={t(managed.length ? 'dbStartNote' : 'noAccess')}
        action={
          start || tools ? (
            <>
              {start && (
                <Button variant="primary" icon="plus" onClick={() => show(true)}>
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
        (managed.length ? (
          <SiteDialog page={page} organizationId={page.search.org} close={close} />
        ) : (
          <NewOrganizationDialog close={close} />
        ))}
    </div>
  )
}
