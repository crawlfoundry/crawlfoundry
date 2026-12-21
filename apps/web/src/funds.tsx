import type { Funds } from '@crawlfoundry/contracts/funds'
import {
  Badge,
  Button,
  DataTable,
  PageHeader,
  Metric,
  EmptyState,
  GhostTable,
  Notice,
  Panel,
  Select,
  type Column,
} from '@crawlfoundry/ui'
import { displayDate, type Search } from './context.ts'
import { exportRows } from './delimited.ts'
import { CustomerBilling } from './billing-report.tsx'
import { CheckoutSimulation } from './checkout.tsx'
import { DailyLimit, LimitWarning } from './billing-report-limit.tsx'
import {
  bookingLabel,
  bookingPurposes,
  entries,
  financialRows,
  ledger,
  type Booking,
} from './funds-data.ts'
import type { OrganizationPage } from './organization-context.ts'

type Props = OrganizationPage & { funds: Funds }
const periods = {
  daily: 'fundsDaily',
  monthly: 'fundsMonthly',
  lifetime: 'fundsLifetime',
  parallel: 'fundsParallel',
} as const
const units = { jobs: 'jobs', pages: 'fundsPages', cents: 'fundsMoney' } as const
const tones = { reserve: 'amber', capture: 'teal', release: 'blue' } as const

function Limits(props: Props) {
  const {
    funds,
    t,
    locale,
    view: { organization: o },
  } = props
  if (!funds.limits.length && o.role !== 'owner') return null
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  const rows = funds.limits.map((limit) => {
    const { domain, period, unit, maximum, reserved, consumed } = limit
    const format = (n: number) =>
      unit === 'cents' ? currency.format(n / 100) : n.toLocaleString(locale)
    const used = reserved + consumed
    const title = domain ?? t('organization')
    return (
      <div key={[domain, period, unit].join('/')} className="funds-limit">
        <div>
          <strong>{title}</strong>
          <div className="sub">
            {t(units[unit])} · {t(periods[period])}
          </div>
        </div>
        <div className="funds-meter">
          <div>
            <span>
              {format(used)} / {format(maximum)}
            </span>
          </div>
          {maximum > 0 && (
            <meter
              aria-label={title + ' · ' + t(units[unit]) + ' · ' + t(periods[period])}
              min={0}
              value={Math.min(used, maximum)}
              max={maximum}
            />
          )}
          <div className="sub">
            {period !== 'parallel' && (
              <>
                {t('fundsUsed')} {format(consumed)} ·{' '}
              </>
            )}
            {t('fundsHeld')} {format(reserved)}
          </div>
        </div>
      </div>
    )
  })
  return (
    <Panel
      title={t('fundsLimits')}
      className="funds-limits"
      tools={<DailyLimit key={o.organizationId + '-' + o.revision} {...props} />}
    >
      {rows.slice(0, 3)}
      {rows.length > 3 && (
        <details>
          <summary>{t('fundsMore', { count: rows.length - 3 })}</summary>
          {rows.slice(3)}
        </details>
      )}
    </Panel>
  )
}

function Journal({ funds, t, locale, go, search, path, view: { sites: websites } }: Props) {
  const view = ledger(funds, search, websites)
  const { paid, sites, status, range, filtered, page, pages, start, rows } = view
  const title = t(paid ? 'fundsBook' : 'fundsLog')
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  const change = (fields: Search) => go(path, { ...search, page: undefined, ...fields }, true)
  const columns: Column<Booking>[] = [
    {
      id: 'entry',
      title: t(paid ? 'fundsBooking' : 'fundsEvent'),
      mobile: true,
      display: (row) => (
        <>
          {row.purpose && <div className="sub">{t(bookingPurposes[row.purpose])}</div>}
          <details className="funds-entry">
            <summary>
              <Badge tone={tones[row.entry]}>{bookingLabel(t, row.entry, paid)}</Badge>
            </summary>
            <div className="sub">{t('fundsReference')}</div>
            <code>{row.reference}</code>
            {paid && (
              <div className="sub">
                {t('fundsPriceVersion')} {row.priceVersion}
              </div>
            )}
          </details>
          <div className="sub funds-mobile">
            {row.domain && <div>{row.domain}</div>}
            {paid && displayDate(row.at, locale)}
          </div>
        </>
      ),
    },
  ]
  if (sites)
    columns.push({ id: 'website', title: t('fundsWebsite'), display: (row) => row.domain ?? '–' })
  columns.push({
    id: 'date',
    title: t('fundsDate'),
    sort: (row) => row.at,
    mobile: !paid,
    display: (row) => (
      <time dateTime={new Date(row.at).toISOString()}>{displayDate(row.at, locale)}</time>
    ),
  })
  if (paid)
    columns.push({
      id: 'amount',
      title: t('fundsAmount'),
      numeric: true,
      mobile: true,
      display: (row) => (
        <span className={'funds-amount funds-' + row.entry}>
          {row.entry === 'capture' && row.amountCents > 0 ? '−' : ''}
          {currency.format(row.amountCents / 100)}
        </span>
      ),
    })
  return (
    <Panel
      title={title}
      className="funds-history"
      tools={
        funds.bookings.length > 0 && (
          <div className="actions filters">
            {view.choices.length > 0 && (
              <Select
                label={t('fundsWebsite')}
                value={search.entry ?? ''}
                options={[
                  { value: '', label: t('allSites') },
                  ...view.choices.map(({ workspaceId, domain }) => ({
                    value: workspaceId,
                    label: domain,
                  })),
                ]}
                change={(entry) => change({ entry: entry || undefined })}
              />
            )}
            <Select
              label={t('fundsRange')}
              value={range}
              options={[
                { value: 'all', label: t(funds.more ? 'fundsLatest' : 'fundsEntire') },
                { value: 'month', label: t('fundsPeriod') },
              ]}
              change={(filter) => change({ filter })}
            />
            <Select
              label={t(paid ? 'fundsFilter' : 'fundsEvent')}
              value={status}
              options={[
                { value: 'all', label: t('fundsAll') },
                ...entries.map((value) => ({ value, label: bookingLabel(t, value, paid) })),
              ]}
              change={(status) => change({ status })}
            />
            <Button
              icon="download"
              disabled={!filtered.length}
              onClick={() =>
                exportRows(
                  'crawl-foundry-' +
                    (paid ? 'ledger' : 'usage') +
                    '-' +
                    new Date(funds.asOf).toISOString().slice(0, 10),
                  financialRows(view, t),
                )
              }
            >
              {t('fundsExport')}
            </Button>
          </div>
        )
      }
    >
      {funds.more && <p className="funds-info sub">{t('fundsLimited')}</p>}
      <DataTable
        caption={title}
        columns={columns}
        rows={rows}
        identify={(r) => r.reference + '/' + r.entry}
        serverSort={{
          column: 'date',
          descending: search.direction !== 'asc',
          change: (_, descending) => change({ direction: descending ? 'desc' : 'asc' }),
        }}
        empty={
          funds.bookings.length ? (
            <Notice
              icon="filter"
              title={t('fundsNone')}
              action={
                <Button
                  onClick={() => change({ entry: undefined, filter: undefined, status: undefined })}
                >
                  {t('fundsReset')}
                </Button>
              }
            />
          ) : (
            <EmptyState
              state="empty"
              height={360}
              backdrop={
                <GhostTable
                  label={title}
                  columns={[t('esColDate'), t('esColAction'), t('esColPerson'), t('esColAmount')]}
                  rows={7}
                />
              }
              title={t(paid ? 'fundsNoBookings' : 'fundsNoJobs')}
              note={t('fundsFirst')}
            />
          )
        }
      />
      {pages > 1 && (
        <div className="toolbar funds-pages">
          <span className="sub">
            {t('fundsSlice', { start: start + 1, end: start + rows.length, count: filtered.length })}
          </span>
          <Button disabled={page === 1} onClick={() => change({ page: page - 1 })}>
            {t('back')}
          </Button>
          <Button disabled={page === pages} onClick={() => change({ page: page + 1 })}>
            {t('next')}
          </Button>
        </div>
      )}
    </Panel>
  )
}

export function OrganizationFunds(props: Props) {
  const {
    funds,
    t,
    locale,
    view: { organization },
  } = props
  if (
    funds.organizationId !== organization.organizationId ||
    organization.level === 'customer' ||
    (organization.role === 'member' &&
      (!organization.billing ||
        (organization.scope === 'none' &&
          (funds.bookings.some((row) => row.domain) || funds.limits.some((limit) => limit.domain)))))
  )
    return <Notice title={t('notAvailable')} icon="shield" />
  const { wallet, usage } = funds
  const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  const euro = (n: number) => currency.format(n / 100)
  return (
    <div className="funds-page stack">
      <PageHeader title={t(wallet ? 'fundsTitle' : 'fundsUsage')} />
      {wallet ? (
        <div className="metrics">
          <Metric
            icon="wallet"
            title={t('fundsAvailable')}
            value={euro(wallet.availableCents ?? wallet.balanceCents - wallet.reservedCents)}
            note={t('fundsBalance', { amount: euro(wallet.balanceCents) })}
          />
          <Metric
            icon="clock"
            tone="blue"
            title={t('fundsHeld')}
            value={euro(wallet.reservedCents)}
            note={t('fundsHeldNote')}
          />
          <Metric
            icon="trend"
            tone="neutral"
            title={t('fundsCharged')}
            value={euro(usage.chargedCents)}
            note={t('fundsPeriod')}
          />
        </div>
      ) : (
        <div className="metrics">
          <Metric icon="jobs" title={t('fundsJobs')} value={usage.reservations.toLocaleString(locale)} />
          <Metric
            icon="done"
            tone="neutral"
            title={t('fundsCaptures')}
            value={usage.captures.toLocaleString(locale)}
          />
          <Metric
            icon="history"
            tone="neutral"
            title={t('fundsReleases')}
            value={usage.releases.toLocaleString(locale)}
          />
        </div>
      )}
      <p className="sub funds-note">{t(wallet ? 'fundsExplainer' : 'fundsFree')}</p>
      <LimitWarning {...props} />
      <CheckoutSimulation organization={organization} euro={euro} />
      <Journal {...props} />
      <Limits {...props} />
      <CustomerBilling
        key={organization.organizationId + '-' + organization.accessRevision}
        {...props}
        asOf={funds.asOf}
      />
    </div>
  )
}
