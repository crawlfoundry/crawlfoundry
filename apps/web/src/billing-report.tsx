import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  canBillCustomer,
  BillingRequest,
  type BillingReport,
} from '@crawlfoundry/contracts/billing-report'
import { Badge, Button, DataTable, Field, Notice, Panel, Select, type Column } from '@crawlfoundry/ui'
import { bases, hundredths, services, statementRows } from './billing-report-data.ts'
import { exportRows } from './delimited.ts'
import { ResultPanel } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'
import type { OrganizationPage } from './organization-context.ts'

type StatementProps = OrganizationPage & { request: BillingRequest }
type Line = BillingReport['lines'][number]

function Statement(page: StatementProps) {
  const {
    request,
    view: { organization: o },
    data,
    generation,
    t,
    locale,
  } = page
  const [changed, setChanged] = useState(false)
  const query = useQuery({
    queryKey: ['billing-report', generation, o.organizationId, o.accessRevision, o.revision, request],
    queryFn: async ({ signal }) => {
      const result = await orgApi(data.identity.session, o).billingReport(request, signal)
      if (
        result.organizationId !== o.organizationId ||
        result.customer.id !== request.customerId ||
        result.month !== request.month ||
        result.markupBps !== request.markupBps
      )
        throw new Error('Statement scope changed')
      return result
    },
    gcTime: 0,
    retry: false,
  })
  async function download(previous: BillingReport) {
    // Re-check live membership and the month before exposing a file.
    const before = query.dataUpdatedAt
    const fresh = await query.refetch()
    if (!fresh.isSuccess || fresh.isFetching || fresh.dataUpdatedAt === before) return
    if (JSON.stringify(fresh.data) !== JSON.stringify(previous)) {
      setChanged(true)
      return
    }
    setChanged(false)
    exportRows('crawl-foundry-statement-' + previous.month, statementRows(fresh.data, t))
  }
  const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' })
  const columns: Column<Line>[] = [
    {
      id: 'service',
      title: t('brService'),
      mobile: true,
      display: (row) => (
        <>
          {t(services[row.service])}
          <div className="sub">
            {row.date} · {t('fundsPriceVersion')} {row.priceVersion}
          </div>
        </>
      ),
    },
    { id: 'count', title: t('jobs'), numeric: true, mobile: true, display: (row) => row.count },
    {
      id: 'cost',
      title: t('brCost'),
      numeric: true,
      mobile: true,
      display: (row) => (
        <>
          {row.costEur === null ? '–' : locale === 'de' ? row.costEur.replace('.', ',') : row.costEur}
          <div className="sub">{t(bases[row.basis])}</div>
        </>
      ),
    },
  ]
  return (
    <ResultPanel query={query}>
      {(report) => {
        if (!report.lines.length) return <Notice icon="history" title={t('brNone')} />
        const count = report.lines.reduce((a, b) => a + b.count, 0)
        const excluded = report.lines.reduce((a, b) => a + (b.costEur === null ? b.count : 0), 0)
        return (
          <>
            <div className="funds-limit">
              <div>
                <strong>{t('brReport', { name: report.customer.name })}</strong>
                <div className="sub">
                  {t('brSummary', {
                    month: report.month,
                    count,
                    base: euro.format(report.baseCents / 100),
                  })}
                </div>
              </div>
              <div>
                <strong>{euro.format(report.totalCents / 100)}</strong>
                <div className="sub">
                  {t('brAfter', { markup: (report.markupBps / 100).toLocaleString(locale) })}
                </div>
              </div>
            </div>
            {excluded > 0 && <Notice tone="amber" title={t('brMissing', { count: excluded })} />}
            <details className="funds-info">
              <summary>{t('brLines')}</summary>
              <DataTable
                caption={t('brLines')}
                columns={columns}
                rows={report.lines}
                identify={(line) => [line.date, line.service, line.basis, line.priceVersion].join('/')}
                empty={null}
              />
            </details>
            <p className="funds-info sub">{t('brRounding')}</p>
            {changed && <Notice alert title={t('brChanged')} />}
            <div className="toolbar funds-pages">
              <Button
                icon="download"
                disabled={query.isFetching}
                onClick={() => {
                  download(report).catch(page.feed.fail)
                }}
              >
                {t('brExport')}
              </Button>
            </div>
          </>
        )
      }}
    </ResultPanel>
  )
}

export function CustomerBilling(page: OrganizationPage & { asOf: number }) {
  const {
    view: { organization: o, customers },
    t,
    go,
    asOf,
  } = page
  const latest = new Date(asOf).toISOString().slice(0, 7)
  const [month, setMonth] = useState(latest)
  const [customerId, setCustomer] = useState('')
  const [markup, setMarkup] = useState('')
  const [request, setRequest] = useState<BillingRequest>()
  if (!canBillCustomer(o)) return null
  if (!customers.length)
    return o.role === 'member' ? null : (
      <Panel
        title={t('brTitle')}
        tools={
          <Button onClick={() => go('/org/kunden', { org: o.organizationId })}>{t('orgClients')}</Button>
        }
      >
        <p className="funds-info sub">{t('brNoClients')}</p>
      </Panel>
    )
  const markupBps = hundredths(markup || '0')
  const customer = customers.find((c) => c.id === customerId)
  const input = BillingRequest.safeParse({ month, customerId: customer?.id, markupBps })
  return (
    <Panel
      className="billing-report"
      title={t('brTitle')}
      tools={<Badge tone="blue">{t('brPreview')}</Badge>}
    >
      <form
        className="org-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (input.success && month <= latest) setRequest(input.data)
        }}
      >
        <p className="sub">{t('brHint')}</p>
        <div className="br-controls">
          <Select
            label={t('brCustomer')}
            value={customer?.id ?? ''}
            options={[
              { value: '', label: t('brChoose') },
              ...customers.map((c) => ({ value: c.id, label: c.name })),
            ]}
            change={(value) => {
              setCustomer(value)
              setMarkup('')
              setRequest(undefined)
            }}
          />
          <Field
            type="month"
            label={t('brChooseMonth')}
            value={month}
            change={(value) => {
              setMonth(value)
              setRequest(undefined)
            }}
          />
          <Field
            type="text"
            label={t('brMarkup')}
            placeholder="0"
            maxLength={11}
            optional
            value={markup}
            change={(value) => {
              setMarkup(value)
              setRequest(undefined)
            }}
          />
          <Button type="submit" disabled={!input.success || month > latest}>
            {t('brCreate')}
          </Button>
        </div>
        {markupBps === null && <Notice alert title={t('brInvalid')} />}
        {month > latest && <Notice alert title={t('brMonthUnavailable')} />}
      </form>
      {request && customer?.id === request.customerId && <Statement {...page} request={request} />}
    </Panel>
  )
}
