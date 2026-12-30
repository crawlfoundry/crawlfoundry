import type { Funds } from '@crawlfoundry/contracts/funds'
import type { SpendingReport } from '@crawlfoundry/contracts/spending-report'
import { useState } from 'react'
import { Button, EmptyState, GhostChart, Notice, PageHeader, Panel, Segments } from '@crawlfoundry/ui'
import { CustomerBilling } from './billing-report.tsx'
import type { Search } from './context.ts'
import { ResultPanel } from './feature-state.tsx'
import { Breakdown, SpendingChart } from './funds-chart.tsx'
import { course, parts, readFilter, show, size, type Split, type Unit } from './funds-data.ts'
import { SpendingJobList } from './funds-jobs.tsx'
import { Limits, LimitWarning } from './funds-limits.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { useConnectReturn } from './connect-return.tsx'
import { ConnectWelcome } from './connect-welcome.tsx'
import { euro, usd } from './order-money.tsx'
import { Purchases, TopUpButton } from './top-up.tsx'
import './funds-report.css'

type Props = OrganizationPage & { funds: Funds }
type Report = Parameters<typeof ResultPanel<SpendingReport>>[0]['query']

export function OrganizationFunds(props: Props & { report: Report }) {
  const { funds, t, view } = props
  const { organization } = view
  if (
    funds.organizationId !== organization.organizationId ||
    organization.level === 'customer' ||
    (organization.role === 'member' &&
      (!organization.billing ||
        (organization.scope === 'none' &&
          (funds.bookings.some((row) => row.domain) || funds.limits.some((limit) => limit.domain)))))
  )
    return <Notice title={t('notAvailable')} icon="shield" />
  return <FundsPage {...props} />
}

function FundsPage(props: Props & { report: Report }) {
  const {
    funds,
    report,
    t,
    view: { organization },
  } = props
  const back = useConnectReturn(props)
  const { data } = report
  const { wallet, supplier } = data ?? funds
  // The limits show the plain bar unless the chart above draws the course of the month.
  const drawn = !!data?.totals.jobs && (wallet || supplier) && !!course(data)
  return (
    <div className="funds-page fd-page stack">
      <PageHeader
        title={t('orgFunds')}
        actions={
          <>
            {back}
            <TopUpButton
              {...props}
              balance={funds.wallet ? available(funds.wallet) : null}
              total={funds.wallet?.balanceCents}
              variant={funds.wallet && available(funds.wallet) <= 0 ? 'primary' : 'plain'}
            />
          </>
        }
      />
      {back && organization.role === 'owner' && organization.billing && (
        <ConnectWelcome
          key={props.generation + '-' + organization.organizationId + '-' + organization.accessRevision}
          {...props}
        />
      )}
      <LimitWarning {...props} />
      <ResultPanel query={report}>
        {(value) =>
          value.totals.jobs ? (
            <Spending {...props} report={value} />
          ) : (
            <NoSpending {...props} report={value} />
          )
        }
      </ResultPanel>
      <Purchases {...props} />
      <div className="fd-below">
        <Limits {...props} bar={!drawn} />
        <CustomerBilling
          key={organization.organizationId + '-' + organization.accessRevision}
          {...props}
          asOf={funds.asOf}
        />
      </div>
    </div>
  )
}

// Figure, bars, breakdown and job list all read the same report.
function Spending(props: Props & { report: SpendingReport }) {
  const { funds, report, t, locale, search, path, go } = props
  const { wallet, supplier, totals } = report
  const both = wallet && supplier
  const [source, setSource] = useState<'cents' | 'usd'>('cents')
  const unit: Unit = both ? source : wallet ? 'cents' : supplier ? 'usd' : 'jobs'
  const split: Split = search.ansicht === 'websites' ? 'site' : 'tool'
  const filter = readFilter(search)
  const tools = parts(report, 'tool', t)
  const sites = parts(report, 'site', t)
  const change = (next: Search) => go(path, { ...search, page: undefined, ...next }, true)
  const view = (next: Split) => (next === 'site' ? ('websites' as const) : undefined)
  const pick = (next: Split, id: string) => {
    const chosen = next === 'tool' ? filter.tool : filter.site
    const value = chosen === id ? undefined : id
    // The bars follow the list somebody reads, so the other one is released.
    change({
      ansicht: view(next),
      term: next === 'tool' ? value : undefined,
      entry: next === 'site' ? value : undefined,
    })
  }
  const status = (value: NonNullable<typeof filter.result>) => ({
    pressed: filter.result === value,
    choose: () => change({ status: filter.result === value ? undefined : value }),
  })
  const { results } = totals
  const done = totals.jobs - results.running - results.cancelled - results.unclear
  const count = (n: number) => n.toLocaleString(locale)
  type Figure = {
    value: string
    text: string
    warn?: boolean
    filter?: ReturnType<typeof status>
  }
  const figures: Figure[] =
    unit === 'jobs'
      ? [
          { value: count(totals.jobs), text: t('fundsStarted', { count: totals.jobs }) },
          { value: count(done), text: t('fundsDone') },
          { value: count(results.cancelled), text: t('fundsStopped') },
        ]
      : unit === 'cents'
        ? [
            { value: show(totals, unit, locale), text: t('fundsCharged') },
            ...(funds.wallet
              ? [
                  { value: euro(available(funds.wallet), locale), text: t('fundsLeft') },
                  { value: euro(funds.wallet.reservedCents, locale), text: t('fundsOpen') },
                ]
              : []),
          ]
        : [
            { value: show(totals, unit, locale), text: t('fundsSupplierCost') },
            ...(totals.undelivered > 0
              ? [
                  {
                    value: usd(totals.undeliveredUsd, locale),
                    text: t('fundsUndelivered'),
                    warn: true,
                    filter: status('undelivered'),
                  },
                ]
              : []),
            {
              value: count(totals.jobs),
              text: t('fundsJobsDone', { jobs: totals.jobs, done }),
            },
            ...(results.unclear > 0
              ? [
                  {
                    value: count(results.unclear),
                    text: t('fundsUnclearJobs', { count: results.unclear }),
                    warn: true,
                    filter: status('unclear'),
                  },
                ]
              : []),
          ]
  const title = t(unit === 'jobs' ? 'fundsPeriodJobs' : 'fundsPeriod')
  const shared = { unit, t, locale }
  return (
    <>
      <div className="fd-above">
        <Panel
          title={title}
          tools={
            <div className="actions">
              {both && (
                <Segments
                  label={t('fundsAccount')}
                  value={source}
                  change={setSource}
                  options={[
                    { value: 'cents', label: t('fundsBalance') },
                    { value: 'usd', label: t('fundsSuppliers') },
                  ]}
                />
              )}
              <Segments
                label={t('fundsBars')}
                value={split}
                change={(next) => change({ ansicht: view(next), term: undefined, entry: undefined })}
                options={[
                  { value: 'tool', label: t('fundsTool') },
                  { value: 'site', label: t('fundsWebsite') },
                ]}
              />
            </div>
          }
        >
          <div className="fd-figures">
            {figures.map(({ value, text, warn, filter: link }) => {
              const content = (
                <>
                  <strong data-warn={warn}>{value}</strong>
                  <span>{text}</span>
                </>
              )
              return link ? (
                <Button key={text} variant="ghost" aria-pressed={link.pressed} onClick={link.choose}>
                  {content}
                </Button>
              ) : (
                <div key={text}>{content}</div>
              )
            })}
          </div>
          <SpendingChart
            {...shared}
            report={report}
            title={title}
            parts={split === 'tool' ? tools : sites}
            chosen={split === 'tool' ? filter.tool : filter.site}
            day={filter.day}
            choose={(day) => change({ filter: day })}
          />
        </Panel>
        <Panel title={t(unit === 'jobs' ? 'fundsParts' : 'fundsWhere')}>
          <div className="fd-splits">
            <Breakdown
              {...shared}
              title={t('fundsTools')}
              parts={tools}
              total={size(totals, unit)}
              active={split === 'tool'}
              chosen={filter.tool}
              choose={(id) => pick('tool', id)}
            />
            <Breakdown
              {...shared}
              title={t('fundsWebsites')}
              parts={sites}
              total={size(totals, unit)}
              active={split === 'site'}
              chosen={filter.site}
              choose={(id) => pick('site', id)}
            />
          </div>
        </Panel>
      </div>
      <SpendingJobList {...props} report={report} split={split} filter={filter} />
    </>
  )
}
const available = (wallet: NonNullable<Funds['wallet']>) =>
  wallet.availableCents ?? wallet.balanceCents - wallet.reservedCents

// The later chart as shape, first on the page.
function NoSpending({ funds, report, data, view, openSite, t }: Props & { report: SpendingReport }) {
  const money = report.wallet || report.supplier
  const site = data.sites.find(
    (s) =>
      s.organizationId === view.organization.organizationId &&
      s.canStart &&
      s.modules?.includes('keywords'),
  )
  return (
    <EmptyState
      state="empty"
      backdrop={<GhostChart label={t(money ? 'fundsPeriod' : 'fundsPeriodJobs')} kind="bars" />}
      title={t(funds.bookings.length ? 'fundsQuiet' : money ? 'fundsNoCosts' : 'fundsNoJobs')}
      note={funds.bookings.length ? undefined : t(money ? 'fundsFirst' : 'fundsFirstJobs')}
      action={
        site && (
          <Button variant="primary" onClick={() => openSite(site, '/keywords')}>
            {t('fundsResearch')}
          </Button>
        )
      }
    />
  )
}
