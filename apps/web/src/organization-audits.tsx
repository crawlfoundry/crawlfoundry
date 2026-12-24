import { useQuery } from '@tanstack/react-query'
import { Badge, Button, DataTable, Panel, SiteMark } from '@crawlfoundry/ui'
import type { OrganizationAudits as Audits } from '@crawlfoundry/contracts/audit-stats'
import type { OrganizationPage } from './organization-context.ts'
import { api } from './api.ts'
import { auditTime } from './audit-time.ts'
import { LoadProblem } from './evidence.tsx'
import { Change, Meter } from './audit-statistics-charts.tsx'
import { grade, gradeTone } from './audit-statistics-data.tsx'

type Row = Audits['rows'][number]

// Audit state of every readable website in this organization. A row opens
// the website's audit. The table replaces a separate audit domain list.
export function OrganizationAudits({
  page,
  only,
}: {
  page: Pick<OrganizationPage, 't' | 'locale' | 'data' | 'generation' | 'view' | 'openSite' | 'href'>
  // The websites of one client instead of the whole organization.
  only?: string[]
}) {
  const { t, locale, data, generation, view, openSite, href } = page
  const { organizationId, accessRevision } = view.organization
  const session = data.identity.session
  const query = useQuery({
    queryKey: ['organization-audits', generation, organizationId, accessRevision],
    queryFn: ({ signal }) => api.organizationAudits(session, organizationId, signal),
    gcTime: 0,
    retry: false,
  })
  if (query.isError) return <LoadProblem query={query} />
  const rows = (query.data?.rows ?? []).filter(
    (row) => row.latest && (!only || only.includes(row.workspaceId)),
  )
  if (!rows.length) return null
  const open = (row: Row) => {
    const site = data.sites.find((s) => s.workspaceId === row.workspaceId)
    if (site) openSite(site, '/audit')
  }
  const health = (row: Row) => row.latest?.health ?? null
  return (
    <Panel className="table-panel as-org" title={t('asOrgTitle')}>
      <DataTable
        caption={t('asOrgTitle')}
        rows={rows}
        identify={(row) => row.workspaceId}
        empty={null}
        columns={[
          {
            id: 'site',
            title: t('asWebsite'),
            mobile: true,
            sort: (row) => row.domain,
            display: (row) => (
              <Button
                variant="link"
                className="site-link"
                href={href('/audit', { site: row.workspaceId })}
                onClick={() => open(row)}
              >
                <SiteMark domain={row.domain} />
                <bdi>{row.domain}</bdi>
              </Button>
            ),
          },
          {
            id: 'run',
            title: t('asLastRunColumn'),
            sort: (row) => row.latest?.checkedAt ?? 0,
            display: (row) =>
              row.latest && (
                <span className="as-org-run">
                  {auditTime(row.latest.checkedAt, locale)}
                  {row.latest.coverage === 'partial' && <Badge tone="amber">{t('partial')}</Badge>}
                </span>
              ),
          },
          {
            id: 'health',
            title: t('asHealth'),
            mobile: true,
            sort: (row) => health(row) ?? -1,
            display: (row) => {
              const value = health(row)
              if (value === null) return '–'
              return (
                <span className="as-org-health">
                  <strong>{value}</strong>
                  <Meter value={value} total={100} tone={gradeTone[grade(value)]} />
                </span>
              )
            },
          },
          {
            id: 'errors',
            title: t('errors'),
            numeric: true,
            mobile: true,
            sort: (row) => row.latest?.errors ?? 0,
            display: (row) => (row.latest?.errors ?? 0).toLocaleString(locale),
          },
          {
            id: 'warnings',
            title: t('warnings'),
            numeric: true,
            sort: (row) => row.latest?.warnings ?? 0,
            display: (row) => (row.latest?.warnings ?? 0).toLocaleString(locale),
          },
          {
            id: 'change',
            title: t('asChangeColumn'),
            numeric: true,
            sort: (row) => {
              const now = health(row),
                before = row.previous?.health ?? null
              return now === null || before === null ? 0 : now - before
            },
            display: (row) => {
              const now = health(row),
                before = row.previous?.health ?? null
              if (!row.previous) return <span className="sub">{t('asFirstRun')}</span>
              return now !== null && before !== null ? (
                <Change value={now - before} positive />
              ) : (
                <Change value={(row.latest?.errors ?? 0) - row.previous.errors} />
              )
            },
          },
        ]}
      />
    </Panel>
  )
}
