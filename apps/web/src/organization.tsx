import { useContext, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  canAdminister,
  canInvite,
  canWork,
  type Organization,
  type OrganizationChange,
  type OrgView,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Notice, PageHeader, PageTabs } from '@crawlfoundry/ui'
import { PageContext, useSessionPage, type Route } from './context.ts'
import { errorLabel, RequestError } from './api.ts'
import { ResultPanel } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { OrganizationSettings } from './organization-settings.tsx'
import { OrganizationSites, Customers } from './customers.tsx'
import { OrganizationHistory } from './organization-history.tsx'
import { OrganizationFunds } from './funds.tsx'
import { SharedReports } from './shared-reports.tsx'
import { Team } from './team.tsx'
import type { Label } from './messages.ts'

function Balance(page: OrganizationPage) {
  const {
    data,
    view: { organization: o },
    generation,
  } = page
  const query = useQuery({
    queryKey: ['balance', generation, o.organizationId, o.accessRevision, o.revision],
    queryFn: ({ signal }) => orgApi(data.identity.session, o).funds(signal),
    gcTime: 0,
    refetchInterval: 15000,
  })
  return (
    <ResultPanel query={query} head={<PageHeader title={page.t('orgFunds')} />}>
      {(funds) => <OrganizationFunds {...page} funds={funds} />}
    </ResultPanel>
  )
}

function ClientReports(page: OrganizationPage) {
  const { t, view, change } = page
  const [open, show] = useState(false)
  const [error, setError] = useState<Label>()
  const [busy, setBusy] = useState(false)
  async function leave() {
    setBusy(true)
    try {
      await change({ action: 'leave' })
    } catch (e) {
      setError(errorLabel(e))
      setBusy(false)
    }
  }
  return (
    <div className="stack">
      <SharedReports {...page} />
      <div className="toolbar">
        <Button variant="link" onClick={() => show(true)}>
          {t('orgLeave')}
        </Button>
      </div>
      {open && (
        <Dialog title={t('orgLeave')} close={() => show(false)} closeLabel={t('close')}>
          <div className="stack">
            <p>{t('orgLeaveWarning', { name: view.organization.name })}</p>
            {error && <Notice alert title={t(error)} />}
            <div className="actions">
              <Button disabled={busy} onClick={() => show(false)}>
                {t('cancel')}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  leave().catch(page.feed.fail)
                }}
              >
                {t('orgLeave')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

export function OrganizationHub({ organization: o }: { organization: Organization }) {
  const page = useSessionPage()
  const website = useContext(PageContext)
  const { data, t, generation, feed, go, path, href } = page
  const org = o.organizationId
  const customer = o.role === 'member' && o.level === 'customer'
  type OrgRoute = Extract<Route, '/org' | `/org/${string}`>
  const tabs: { id: OrgRoute; label: string }[] = []
  function add(id: OrgRoute, key: Label) {
    tabs.push({ id, label: t(key) })
  }
  if (customer) add('/org/berichte', 'orgCustomerReports')
  else {
    if (canWork(o)) {
      add('/org', 'orgAllSites')
      add('/org/kunden', 'orgClients')
    }
    if (canAdminister(o)) add('/org/aktivitaet', 'orgActivity')
    add('/org/team', 'orgTeam')
    if (o.billing) add('/org/guthaben', 'orgFunds')
    if (canInvite(o)) add('/org/einstellungen', 'orgHeading')
  }
  const requested =
    path === '/org' && !canWork(o)
      ? customer
        ? '/org/berichte'
        : o.billing
          ? '/org/guthaben'
          : '/org/team'
      : path
  const selected = tabs.find((item) => item.id === requested)?.id
  const team = selected === '/org/team'
  // The head every tab shows, so it stands while the tab loads. The balance
  // names itself by its wallet once that arrived.
  const headTitles: Record<OrgRoute, string> = {
    '/org': o.name,
    '/org/kunden': t('cuTitle'),
    '/org/aktivitaet': t('orgActivity'),
    '/org/team': t('tmTitle'),
    '/org/guthaben': t('orgFunds'),
    '/org/berichte': t('rpSharedTitle'),
    '/org/einstellungen': t('orgHeading'),
  }
  const session = data.identity.session
  const query = useQuery<OrgView | TeamView>({
    queryKey: ['directory', generation, org, o.accessRevision, team ? 'team' : 'view'],
    queryFn: ({ signal }) => (team ? orgApi(session, o).team(signal) : orgApi(session, o).view(signal)),
    enabled: !!selected,
    gcTime: 0,
    refetchInterval: 15000,
    networkMode: 'always',
  })
  const loaded = query.data?.organization
  const { refetch } = query
  useEffect(() => {
    if (loaded && loaded.revision < o.revision) refetch().catch(feed.fail)
  }, [loaded, o.revision, refetch, feed])
  // Reports belong to a website. Everyone but customers opens them there.
  const reportSite =
    path === '/org/berichte' && !customer
      ? website?.site.organizationId === org
        ? website.site
        : data.sites.find((s) => s.organizationId === org)
      : undefined
  useEffect(() => {
    if (reportSite) go('/berichte', { site: reportSite.workspaceId }, true)
  }, [reportSite, go])
  if (!selected && reportSite) return null
  if (!selected)
    return (
      <Notice
        icon="shield"
        title={t('notAvailable')}
        action={<Button onClick={() => go('/org', { org })}>{t('orgHome')}</Button>}
      />
    )
  return (
    <div className="stack org-area">
      <PageTabs
        tabs={
          tabs.length > 1
            ? {
                label: o.name,
                items: tabs,
                selected,
                change: (route) => go(route, { org }),
                href: (route) => href(route, { org }),
              }
            : undefined
        }
      >
        <ResultPanel query={query} head={<PageHeader title={headTitles[selected]} />}>
          {(view) => {
            if (
              view.organization.organizationId !== org ||
              view.organization.accessRevision !== o.accessRevision
            )
              return <Notice title={t('notAvailable')} />
            async function change(command: OrganizationChange) {
              try {
                const result = await orgApi(session, view.organization).change(command)
                if (command.action === 'leave') {
                  go('/dashboard', {}, true)
                  feed.restart()
                } else {
                  feed.refresh()
                  if (command.action !== 'transferOwner') await refetch()
                }
                return result
              } catch (error) {
                if (error instanceof RequestError && error.code === 'unauthorized') feed.fail(error)
                else {
                  feed.refresh()
                  refetch().catch(feed.fail)
                }
                throw error
              }
            }
            const props = { ...page, view, change }
            switch (selected) {
              case '/org':
                return <OrganizationSites {...props} />
              case '/org/kunden':
                return <Customers {...props} />
              case '/org/team':
                return 'members' in view ? (
                  <Team {...props} view={view} />
                ) : (
                  <Notice title={t('notAvailable')} />
                )
              case '/org/aktivitaet':
                return <OrganizationHistory {...props} />
              case '/org/guthaben':
                return <Balance {...props} />
              case '/org/berichte':
                return <ClientReports {...props} />
              case '/org/einstellungen':
                return <OrganizationSettings {...props} hasSite={website?.site.organizationId === org} />
            }
          }}
        </ResultPanel>
      </PageTabs>
    </div>
  )
}
