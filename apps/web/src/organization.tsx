import { Suspense, useContext, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  canAdminister,
  canInvite,
  canWork,
  type Organization,
  type OrgView,
  type TeamView,
} from '@crawlfoundry/contracts/organization'
import { Button, Dialog, Loading, Notice, PageHeader, PageTabs } from '@crawlfoundry/ui'
import { PageContext, useSessionPage, type Route } from './context.ts'
import { errorLabel } from './api.ts'
import { useInvoices } from './customer-invoice-api.ts'
import { ResultPanel } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'
import { OrganizationSettings, OrganizationSettingsFrame } from './organization-settings.tsx'
import { organizationLabel } from './organization-places.ts'
import { organizationPage } from './organization-views.ts'
import { localZone } from './funds-data.ts'
import type { OrganizationFunds as Funds } from './funds.tsx'
import type { Team as TeamPage } from './team.tsx'
import { screenModule } from './screen-module.tsx'
import type { Label } from './messages.ts'

const ClientPage = screenModule<OrganizationPage>(() =>
  import('./customers.tsx').then((m) => m.ClientPage),
)
const OrganizationHistory = screenModule<OrganizationPage>(() =>
  import('./organization-history.tsx').then((m) => m.OrganizationHistory),
)
const CustomerInvoices = screenModule<OrganizationPage>(() =>
  import('./customer-invoice.tsx').then((m) => m.CustomerInvoices),
)
const OrganizationFunds = screenModule<React.ComponentProps<typeof Funds>>(() =>
  import('./funds.tsx').then((m) => m.OrganizationFunds),
)
const SharedReports = screenModule<OrganizationPage>(() =>
  import('./shared-reports.tsx').then((m) => m.SharedReports),
)
const ProgramPage = screenModule<{ organization: Organization; number: number }>(() =>
  import('./program-page.tsx').then((m) => m.ProgramPage),
)
const OrganizationTrash = screenModule<{ organization: Organization }>(() =>
  import('./trash.tsx').then((m) => m.OrganizationTrash),
)
const Team = screenModule<React.ComponentProps<typeof TeamPage>>(() =>
  import('./team.tsx').then((m) => m.Team),
)
// Fetched beside the data of the page.
const sections: Partial<Record<Route, { fetch: () => Promise<unknown> | undefined }>> = {
  '/org/kunden': ClientPage,
  '/org/aktivitaet': OrganizationHistory,
  '/org/guthaben': OrganizationFunds,
  '/org/rechnungen': CustomerInvoices,
  '/org/berichte': SharedReports,
  '/org/team': Team,
  '/org/papierkorb': OrganizationTrash,
}

function Balance(page: OrganizationPage) {
  const {
    data,
    view: { organization: o },
    generation,
  } = page
  const api = orgApi(data.identity.session, o)
  // Changing a limit renews both. The previous figures stay until the new ones arrive.
  const scope = [generation, o.organizationId, o.accessRevision]
  const same = (before: { queryKey: readonly unknown[] } | undefined) =>
    scope.every((part, i) => before?.queryKey[i + 1] === part)
  const funds = useQuery({
    queryKey: ['balance', ...scope, o.revision],
    queryFn: ({ signal }) => api.funds(signal),
    placeholderData: (previous, before) => (same(before) ? previous : undefined),
    gcTime: 0,
    refetchInterval: 15000,
  })
  const zone = localZone()
  const report = useQuery({
    queryKey: ['spending', ...scope, o.revision, zone],
    queryFn: ({ signal }) => api.spending({ zone }, signal),
    placeholderData: (previous, before) => (same(before) ? previous : undefined),
    gcTime: 0,
    refetchInterval: 15000,
  })
  const head = <PageHeader title={page.t('orgFunds')} />
  return (
    <ResultPanel query={funds} head={head}>
      {(value) =>
        report.isPending ? (
          <ResultPanel query={report} head={head}>
            {() => null}
          </ResultPanel>
        ) : (
          <OrganizationFunds {...page} funds={value} report={report} />
        )
      }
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
  // The tab exists once this installation sells itself or a purchase left a document.
  const { data: invoices } = useInvoices(
    { data, generation, view: { organization: o } },
    1,
    !customer,
  ).query
  type OrgRoute = Exclude<Extract<Route, '/org' | `/org/${string}`>, '/org/papierkorb'>
  const tabs: { id: OrgRoute; label: string }[] = []
  function add(id: OrgRoute, key: Label) {
    tabs.push({ id, label: t(key) })
  }
  if (customer) add('/org/berichte', 'orgCustomerReports')
  else {
    add('/org/team', 'orgTeam')
    if (o.billing) add('/org/guthaben', 'orgFunds')
    if (o.billing && (path === '/org/rechnungen' || invoices?.selling || invoices?.total))
      add('/org/rechnungen', 'ciTitle')
    if (canAdminister(o)) add('/org/aktivitaet', 'orgActivity')
  }
  const requested =
    path === '/org' ? (customer ? '/org/berichte' : o.billing ? '/org/guthaben' : '/org/team') : path
  // The settings of the organization open in the shared settings, not as a tab.
  // Whoever works here also reads its archive there.
  const settings =
    path === '/org/einstellungen' && (canInvite(o) || (page.search.s === 'archive' && canWork(o)))
  // One client opens from the dashboard and belongs to no tab.
  const client = path === '/org/kunden' && canWork(o)
  const selected = settings || client ? path : tabs.find((item) => item.id === requested)?.id
  const team = selected === '/org/team'
  // The head of a page on its own. Beside each other they share one title and their
  // tabs (PageTabs), which stand while a tab loads.
  const headTitles: Record<OrgRoute, string> = {
    '/org': o.name,
    '/org/kunden': t('ssCustomer'),
    '/org/aktivitaet': t('orgActivity'),
    '/org/team': t('orgTeam'),
    '/org/guthaben': t('orgFunds'),
    '/org/rechnungen': t('ciTitle'),
    '/org/berichte': t('rpSharedTitle'),
    '/org/einstellungen': t('settings'),
  }
  useEffect(() => {
    if (selected) sections[selected]?.fetch()?.catch(() => undefined)
  }, [selected])
  const session = data.identity.session
  const query = useQuery<OrgView | TeamView>({
    queryKey: ['directory', generation, org, o.accessRevision, team ? 'team' : 'view'],
    queryFn: ({ signal }) => (team ? orgApi(session, o).team(signal) : orgApi(session, o).view(signal)),
    enabled: !!selected,
    // A changed module or team renews the access of everybody. The page stays as it is until it
    // has read the same again, unless the own role changed.
    placeholderData: (before, previous) =>
      previous?.queryKey[2] === org &&
      previous.queryKey[4] === (team ? 'team' : 'view') &&
      before?.organization.role === o.role &&
      before.organization.level === o.level &&
      before.organization.scope === o.scope
        ? before
        : undefined,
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
  if (path === '/org/papierkorb')
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <OrganizationTrash t={t} organization={o} />
      </Suspense>
    )
  if (!selected && reportSite) return null
  if (!selected)
    return (
      <Notice
        icon="shield"
        title={t('notAvailable')}
        action={<Button onClick={() => go('/dashboard')}>{t('dashboard')}</Button>}
      />
    )
  const head = settings ? undefined : <PageHeader title={headTitles[selected]} />
  const content = (
    <Suspense
      fallback={
        <>
          {head}
          <Loading label={t('loading')} />
        </>
      }
    >
      <ResultPanel query={query} head={head}>
        {(view) => {
          if (
            view.organization.organizationId !== org ||
            view.organization.accessRevision !== o.accessRevision
          )
            return <Notice title={t('notAvailable')} />
          const props = organizationPage(page, view, refetch)
          switch (selected) {
            case '/org/kunden':
              return <ClientPage key={page.search.kunde} {...props} />
            case '/org/team':
              return 'members' in view ? (
                <Team {...organizationPage(page, view, refetch)} />
              ) : (
                <Notice title={t('notAvailable')} />
              )
            case '/org/aktivitaet':
              return <OrganizationHistory {...props} />
            case '/org/guthaben':
              return <Balance {...props} />
            case '/org/rechnungen':
              return <CustomerInvoices {...props} />
            case '/org/berichte':
              return <ClientReports {...props} />
            case '/org/einstellungen':
              return <OrganizationSettings {...props} hasSite={website?.site.organizationId === org} />
            // The former list of websites reads as the dashboard (organization-places.ts).
            case '/org':
              return null
          }
        }}
      </ResultPanel>
    </Suspense>
  )
  if (client) return content
  // One connected program is a page of its own beside the settings.
  if (settings && page.search.s === 'agents' && page.search.agent && o.role === 'owner' && !o.archived)
    return (
      <Suspense fallback={<Loading label={t('loading')} />}>
        <ProgramPage t={t} organization={o} number={page.search.agent} />
      </Suspense>
    )
  if (settings) return <OrganizationSettingsFrame organization={o}>{content}</OrganizationSettingsFrame>
  return (
    <div className="stack org-area">
      <PageTabs
        title={organizationLabel(o, t)}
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
        {content}
      </PageTabs>
    </div>
  )
}
