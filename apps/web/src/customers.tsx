import { useState } from 'react'
import {
  Button,
  EmptyState,
  Field,
  GhostTable,
  Notice,
  PageHeader,
  Panel,
  Segments,
  ToolButton,
} from '@crawlfoundry/ui'
import { canWork } from '@crawlfoundry/contracts/organization'
import { useAway } from './closure-api.ts'
import { ArchiveLink } from './closure-archive.tsx'
import { CloseCard } from './closure-card.tsx'
import type { Search } from './context.ts'
import { useBudgets } from './budget-parts.tsx'
import { BudgetBoard, BudgetTile, readsClientBudget } from './customers-budget.tsx'
import { customerLabels, indicator, matches, siteRows, websites } from './customers-data.ts'
import { useEditor } from './customers-dialog.tsx'
import { SiteOverview, Views } from './customers-sites.tsx'
import { useDashboardPeriods } from './dashboard-periods.tsx'
import { OrganizationAudits } from './organization-audits.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { boardAgainst, useBoardCompare } from './overview-comparison.tsx'
import { SpanPicker } from './period-header.tsx'
import { periodStep } from './period.ts'

const sources = { besucher: 'b', google: 'g', agenten: 'a' } as const
// From this many websites on, looking for one is faster than reading the list.
const searchable = 6

// The page of one client: its websites with their figures, jobs and crawls. The
// dashboard lists all clients and leads here.
export function ClientPage(page: OrganizationPage) {
  const { view, search, t, go, path } = page
  const { organization, customers } = view
  const away = useAway(organization.organizationId)
  const [query, write] = useState('')
  const client = customers.find((c) => c.id === search.kunde)
  const all = websites(view, page.data.sites)
  const own = all.filter((row) => row.customer?.id === client?.id)
  const editor = useEditor(page, all, () => write(''))
  const tab =
    search.tab === 'ki' || search.tab === 'ziele' || search.tab === 'budget' ? undefined : search.tab
  const source = tab
    ? sources[tab]
    : own.some((row) => indicator(row, 'b')?.current)
      ? 'b'
      : own.some((row) => indicator(row, 'g')?.current)
        ? 'g'
        : 'a'
  const jobs = source === 'a'
  const period = periodStep(search.zeit) ?? '30'
  // Whoever may see the budget has a fourth tile. Its table replaces the one of the websites.
  const reads = !!client && readsClientBudget(organization)
  const budgets = useBudgets(organization, reads)
  const money = reads && search.tab === 'budget'
  const measured = own.map((row) => row.site)
  const against = boardAgainst(page, measured)
  const history = useDashboardPeriods(page, jobs || !client ? [] : measured, period, against)
  const { compare, told } = useBoardCompare(measured, source, history, (compare) => change({ compare }))
  if (!canWork(organization)) return <Notice icon="shield" title={t('cuNoAccess')} />
  if (!client)
    return (
      <Notice
        icon="shield"
        title={t('cuGone')}
        action={<Button onClick={() => go('/dashboard')}>{t('dashboard')}</Button>}
      />
    )
  const change = (patch: Search) =>
    go(path, { ...search, org: organization.organizationId, page: undefined, ...patch })
  const { sites, visits } = siteRows(own, period, Date.now(), history.readings, against)
  const review = search.status === 'attention'
  const shown = sites.filter(
    (row) => matches(query, row.domain, row.site?.displayName) && (!review || row.jobs.attention > 0),
  )
  const cards = search.ansicht === 'karten'
  const addSite = () => editor.open({ action: 'addSite', customer: client })
  const assign = all.length > own.length && editor.allowed
  return (
    <div className="stack cu-root">
      <PageHeader
        title={customerLabels(customers)(client)}
        period={
          own.length > 0 && (
            <SpanPicker
              t={t}
              label={jobs ? 'cuPeriod' : 'prLabel'}
              value={period}
              change={(zeit) => change({ zeit })}
              // Jobs are counted, not compared. The place of the icon stays.
              compare={{ ...compare, idle: jobs }}
            />
          )
        }
        actions={
          editor.allowed && (
            <ToolButton
              icon="edit"
              label={t('cuRename')}
              onClick={() => editor.open({ action: 'renameCustomer', customer: client })}
            />
          )
        }
        main={
          // Without a website the empty state below carries the first step.
          editor.allowed &&
          own.length > 0 && (
            <Button
              icon="plus"
              // Setting a budget is the main step while that tile is open.
              variant={editor.active || money ? 'plain' : 'primary'}
              onClick={addSite}
            >
              {t('addSite')}
            </Button>
          )
        }
      />
      {!jobs && told}
      {own.length > 0 && (
        <div className="cu-toolbar">
          {own.length >= searchable && (
            <Field type="search" label={t('searchSites')} value={query} change={write} maxLength={254} />
          )}
          <Segments
            label={t('status')}
            value={review ? 'attention' : 'all'}
            options={[
              { value: 'all', label: t('cuEvery') },
              { value: 'attention', label: t('cuAttention') },
            ]}
            change={(value) => change({ status: value === 'all' ? undefined : value })}
          />
          {assign && (
            <Button icon="switch" onClick={() => editor.open({ action: 'assign', customer: client })}>
              {t('cuAssignSite')}
            </Button>
          )}
          {!money && (
            <Views
              page={page}
              cards={cards}
              choose={(active) => change({ ansicht: active ? 'karten' : 'websites' })}
            />
          )}
        </div>
      )}
      {shown.length > 0 && (
        <SiteOverview
          board={{
            page,
            source,
            visits,
            loads: (key) =>
              history.status(
                key,
                shown.map((row) => row.id),
              ),
            ...(editor.allowed
              ? { assign: (website) => editor.open({ action: 'assign', website }) }
              : {}),
            budget: reads
              ? {
                  active: money,
                  tile: (
                    <BudgetTile
                      {...{ t, locale: page.locale }}
                      query={budgets}
                      client={client.id}
                      active={money}
                      select={() => change({ tab: 'budget' })}
                    />
                  ),
                }
              : undefined,
          }}
          rows={shown}
          cards={cards}
          select={(value) =>
            change({ tab: value === 'b' ? 'besucher' : value === 'g' ? 'google' : 'agenten' })
          }
          budgets={
            money
              ? (rows) => <BudgetBoard page={page} query={budgets} client={client} rows={rows} />
              : undefined
          }
        />
      )}
      {!own.length && (
        <EmptyState
          state="empty"
          backdrop={
            <GhostTable
              label={t('sites')}
              columns={[t('site'), t('status'), t('esColUpdated')]}
              rows={5}
            />
          }
          title={t('cuFirstSite')}
          action={
            editor.allowed ? (
              <>
                <Button variant="primary" icon="plus" onClick={addSite}>
                  {t('addSite')}
                </Button>
                {assign && (
                  <Button
                    icon="switch"
                    onClick={() => editor.open({ action: 'assign', customer: client })}
                  >
                    {t('cuAssignSite')}
                  </Button>
                )}
              </>
            ) : undefined
          }
          fine={away.length > 0 ? <ArchiveLink items={away} /> : undefined}
        />
      )}
      {own.length > 0 && !shown.length && (
        <Panel>
          <Notice
            title={t('noHits')}
            icon="search"
            action={
              <Button
                onClick={() => {
                  write('')
                  if (review) change({ status: undefined })
                }}
              >
                {t('clearFilters')}
              </Button>
            }
          />
        </Panel>
      )}
      {shown.length > 0 && <OrganizationAudits page={page} only={shown.map((row) => row.id)} />}
      <CloseCard org={organization} target={{ kind: 'customer', id: client.id, name: client.name }} />
      {editor.dialog}
    </div>
  )
}
