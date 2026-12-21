import { SpanPicker } from './period-header.tsx'
import { periodStep } from './period.ts'
import { OrganizationAudits } from './organization-audits.tsx'
import { useState } from 'react'
import {
  Button,
  EmptyState,
  Field,
  GhostTable,
  PageHeader,
  Icon,
  Notice,
  Panel,
  Segments,
  Select,
} from '@crawlfoundry/ui'
import { canWork } from '@crawlfoundry/contracts/organization'
import type { OrganizationPage } from './organization-context.ts'
import type { Search } from './context.ts'
import { useEditor } from './customers-dialog.tsx'
import { customerLabels, groups, indicator, matches, siteRows, websites } from './customers-data.ts'
import { useDashboardPeriods } from './dashboard-periods.tsx'
import { openJobs, SiteButton, SiteOverview, Views } from './customers-sites.tsx'

function useSelection(page: OrganizationPage) {
  const { view, search, t, go, path } = page
  const { organization, customers } = view
  const label = customerLabels(customers)
  const all = websites(view, page.data.sites)
  const [input, setInput] = useState({ org: organization.organizationId, text: '' })
  const query = input.org === organization.organizationId ? input.text : ''
  const write = (text: string) => setInput({ org: organization.organizationId, text })
  const change = (patch: Search) =>
    go(path, { ...search, org: organization.organizationId, page: undefined, ...patch })
  const clear = () => {
    write('')
    if (search.filter || search.page || search.status) change({ filter: undefined, status: undefined })
  }
  const editor = useEditor(page, all, clear)
  const filter = search.filter ?? ''
  const selected = all.filter((row) => !filter || filter === (row.customer?.id ?? 'none'))
  const controls = (
    <div className="cu-filters">
      <Field
        type="search"
        label={t('cuSearch')}
        value={query}
        change={(value) => {
          write(value)
          if (search.page) change({})
        }}
        maxLength={254}
      />
      {(customers.length > 0 || filter) && (
        <Select
          label={t('cuFilter')}
          value={filter}
          options={[
            { value: '', label: t('cuAll') },
            { value: 'none', label: t('cuUnassigned') },
            ...customers.map((c) => ({ value: c.id, label: label(c) })),
          ]}
          change={(value) => change({ filter: value || undefined })}
        />
      )}
    </div>
  )
  const noHits = (
    <Panel>
      <Notice
        title={t('noHits')}
        icon="search"
        action={<Button onClick={clear}>{t('clearFilters')}</Button>}
      />
    </Panel>
  )
  return { all, query, editor, filter, selected, change, controls, noHits, label, clearSearch: clear }
}

export function Customers(page: OrganizationPage) {
  const { view, t } = page
  const { organization, customers } = view
  const { all, query, editor, filter, selected, controls, noHits, label } = useSelection(page)
  if (!canWork(organization)) return <Notice icon="shield" title={t('cuNoAccess')} />
  const cards = groups(
    customers.filter((c) => !filter || c.id === filter),
    selected,
    query,
  )
  const empty = !customers.length && !query && !filter
  return (
    <div className="stack cu-root">
      <PageHeader
        title={t('cuTitle')}
        // Without customers the empty state below carries the first step.
        actions={
          editor.allowed &&
          !empty && (
            <Button
              icon="plus"
              variant={editor.active ? 'plain' : 'primary'}
              onClick={() => editor.open({ action: 'addCustomer' })}
            >
              {t('cuAdd')}
            </Button>
          )
        }
      />
      {(all.length > 0 || customers.length > 0) && controls}
      {empty && (
        <EmptyState
          state="empty"
          height={300}
          backdrop={
            <GhostTable
              label={t('cuTitle')}
              columns={[t('cuTitle'), t('esColWebsites'), t('esColUpdated')]}
              rows={5}
            />
          }
          title={t('cuNoCustomers')}
          note={editor.allowed ? t('cuNoCustomersHint') : undefined}
          action={
            editor.allowed ? (
              <Button
                variant="primary"
                icon="plus"
                onClick={() => editor.open({ action: 'addCustomer' })}
              >
                {t('cuAdd')}
              </Button>
            ) : undefined
          }
        />
      )}
      {!cards.length && (!!filter || !!query) && noHits}
      {cards.map(({ customer, sites }) => (
        <Panel
          key={customer?.id ?? 'none'}
          className="cu-customer"
          title={
            <span className="feature-row">
              <bdi>{customer ? label(customer) : t('cuUnassigned')}</bdi>
              <span className="cu-count" title={t('cuGroup', { count: sites.length })}>
                {sites.length}
              </span>
            </span>
          }
          tools={
            customer &&
            editor.allowed && (
              <div className="actions">
                <Button
                  variant="ghost"
                  icon="edit"
                  onClick={() => editor.open({ action: 'renameCustomer', customer })}
                >
                  {t('cuRename')}
                </Button>
                {all.some((row) => row.customer?.id !== customer.id) && (
                  <Button icon="plus" onClick={() => editor.open({ action: 'assign', customer })}>
                    {t('cuAssign')}
                  </Button>
                )}
              </div>
            )
          }
        >
          {sites.length ? (
            <ul className="feature-plain feature-list">
              {sites.map((row) => (
                <li className="cu-item" key={row.site.workspaceId}>
                  <SiteButton page={page} site={row.site} />
                  <div className="actions">
                    {editor.allowed && customers.length > 0 && (
                      <Button
                        variant="ghost"
                        icon="switch"
                        onClick={() => editor.open({ action: 'assign', website: row })}
                      >
                        {t(row.customer ? 'cuChange' : 'cuAssign')}
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => openJobs(page, row.site)}>
                      {t('jobs')} <Icon name="right" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="feature-pad sub">{t('cuEmpty')}</p>
          )}
        </Panel>
      ))}
      {editor.dialog}
    </div>
  )
}

export function OrganizationSites(page: OrganizationPage) {
  const { view, t, search } = page
  const { organization } = view
  const { all, query, editor, filter, selected, change, controls, noHits, clearSearch } =
    useSelection(page)
  const [showFilters, setShowFilters] = useState(false)
  const hasTraffic = all.some((row) => indicator(row, 'b')?.current)
  const hasSearch = all.some((row) => indicator(row, 'g')?.current)
  const source =
    search.tab === 'besucher'
      ? 'b'
      : search.tab === 'google'
        ? 'g'
        : search.tab === 'agenten'
          ? 'a'
          : hasTraffic
            ? 'b'
            : hasSearch
              ? 'g'
              : 'a'
  const jobs = source === 'a'
  const period = periodStep(search.zeit) ?? '30'
  const rows = selected.filter(({ site, customer }) =>
    matches(query, site.domain, site.displayName, customer?.name),
  )
  const history = useDashboardPeriods(page, jobs ? [] : rows.map((r) => r.site), period)
  if (!canWork(organization)) return <Notice icon="shield" title={t('cuNoAccess')} />
  const { sites, visits } = siteRows(rows, period, Date.now(), history.readings)
  const review = search.status === 'attention'
  const shown = review ? sites.filter((row) => row.jobs.attention > 0) : sites
  const cards = search.ansicht === 'karten'
  const filters = showFilters || !!filter || !!query
  return (
    <div className="stack cu-root">
      <PageHeader
        title={organization.name}
        context={
          all.length > 0 && (
            <SpanPicker
              t={t}
              label={jobs ? 'cuPeriod' : 'prLabel'}
              value={period}
              change={(zeit) => change({ zeit })}
            />
          )
        }
        actions={
          <>
            {editor.allowed && (
              <Button
                icon="plus"
                variant={editor.active ? 'plain' : 'primary'}
                onClick={() => editor.open({ action: 'addSite' })}
              >
                {t('addSite')}
              </Button>
            )}
          </>
        }
      />
      {all.length > 0 && (
        <div className="cu-toolbar">
          <Segments
            label={t('status')}
            value={review ? 'attention' : 'all'}
            options={[
              { value: 'all', label: t('cuEvery') },
              { value: 'attention', label: t('cuAttention') },
            ]}
            change={(value) => change({ status: value === 'all' ? undefined : value })}
          />
          <Button
            icon="filter"
            aria-expanded={filters}
            onClick={() => {
              if (filter || query) clearSearch()
              setShowFilters(!filters)
            }}
          >
            {t(filter || query ? 'clearFilters' : 'cuFilters')}
          </Button>
          <Views
            page={page}
            cards={cards}
            choose={(active) => change({ ansicht: active ? 'karten' : 'websites' })}
          />
        </div>
      )}
      {filters && controls}
      {shown.length ? (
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
          }}
          rows={shown}
          cards={cards}
          select={(value) =>
            change({ tab: value === 'b' ? 'besucher' : value === 'g' ? 'google' : 'agenten' })
          }
        />
      ) : query || filter || review ? (
        noHits
      ) : (
        <Panel>
          <Notice
            icon="globe"
            title={t('cuNoVisible')}
            description={editor.allowed ? t('addInfo') : undefined}
          />
        </Panel>
      )}
      {shown.length > 0 && <OrganizationAudits page={page} />}
      {editor.dialog}
    </div>
  )
}
