import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  canBillCustomer,
  BillingRequest,
  type BillingReport,
} from '@crawlfoundry/contracts/billing-report'
import {
  Button,
  DataTable,
  Field,
  Notice,
  Panel,
  Select,
  SiteMark,
  StepDialog,
  type Column,
} from '@crawlfoundry/ui'
import { errorLabel } from './api.ts'
import { bases, hundredths, services, statementRows } from './billing-report-data.ts'
import { budgetOf, typed } from './budget-data.ts'
import { readsBudgets, useBudgets } from './budget-parts.tsx'
import { announce } from './closure-api.ts'
import { customerLabels, websites } from './customers-data.ts'
import { useEditor } from './customers-dialog.tsx'
import { exportRows } from './delimited.ts'
import { ResultPanel } from './feature-state.tsx'
import { orgApi } from './organization-api.ts'
import { amount } from './order-money.tsx'
import type { OrganizationPage } from './organization-context.ts'
import { Paged } from './paged.tsx'

type Line = BillingReport['lines'][number]

// The statement of the chosen month. Without a request nothing is asked.
function useStatement(page: OrganizationPage, request: BillingRequest | undefined) {
  const {
    view: { organization: o },
    data,
    generation,
    t,
  } = page
  const [changed, setChanged] = useState(false)
  const query = useQuery({
    queryKey: ['billing-report', generation, o.organizationId, o.accessRevision, o.revision, request],
    enabled: !!request,
    queryFn: async ({ signal }) => {
      if (!request) throw new Error('No statement was asked for')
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
  return { query, changed, download }
}

function Statement({
  statement: { query, changed },
  t,
  locale,
}: OrganizationPage & { statement: ReturnType<typeof useStatement> }) {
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
          {row.costEur === null ? '–' : amount(row.costEur, locale)}
          <div className="sub">{t(bases[row.basis])}</div>
        </>
      ),
    },
  ]
  return (
    <ResultPanel query={query}>
      {(report) => {
        if (!report.lines.length) return <Notice icon="history" title={t('brNone')} />
        const count = report.lines.reduce((a, b) => a + (b.basis === 'undelivered' ? 0 : b.count), 0)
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
            {report.undeliveredCents > 0 && (
              <Notice
                tone="amber"
                title={t('brUndeliveredTitle', {
                  amount: euro.format(report.undeliveredCents / 100),
                })}
                description={t('brUndeliveredNote')}
              />
            )}
            {excluded > 0 && <Notice tone="amber" title={t('brMissing', { count: excluded })} />}
            <Paged items={report.lines} most={5}>
              {(shown) => (
                <DataTable
                  caption={t('brLines')}
                  columns={columns}
                  rows={[...shown]}
                  identify={(line) => [line.date, line.service, line.basis, line.priceVersion].join('/')}
                  empty={null}
                />
              )}
            </Paged>
            <p className="funds-info sub">{t('brRounding')}</p>
            {changed && <Notice alert title={t('brChanged')} />}
          </>
        )
      }}
    </ResultPanel>
  )
}

export function CustomerBilling(page: OrganizationPage & { asOf: number }) {
  const { view, data, t, asOf } = page
  const { organization: o, customers } = view
  const rows = websites(view, data.sites)
  const editor = useEditor(page, rows, () => undefined)
  const [open, setOpen] = useState(false)
  if (!canBillCustomer(o) || !(rows.length || customers.length)) return null
  const name = customerLabels(customers)
  const long = rows.length > 4
  return (
    <Panel
      className="fd-clients"
      title={t('brTitle')}
      tools={
        <div className="actions">
          {editor.allowed && customers.length > 0 && (
            <Button
              aria-haspopup="dialog"
              icon="plus"
              onClick={() => editor.open({ action: 'addCustomer' })}
            >
              {t('cuAdd')}
            </Button>
          )}
          {customers.length > 0 && (
            <Button aria-haspopup="dialog" icon="document" onClick={() => setOpen(true)}>
              {t('brOpen')}
            </Button>
          )}
        </div>
      }
    >
      <div
        className="fd-rows"
        {...(long ? { 'data-long': true, tabIndex: 0, role: 'group', 'aria-label': t('brTitle') } : {})}
      >
        {rows.map((website) => {
          const { site, customer } = website
          const action = t(customer ? 'cuChange' : customers.length ? 'cuAssign' : 'cuAdd')
          return (
            <div className="fd-row" key={site.workspaceId}>
              <div className="fd-site">
                <SiteMark domain={site.domain} />
                <span>
                  <strong className="truncate">{site.domain}</strong>
                  <span className="sub truncate">{customer ? name(customer) : t('brNoClient')}</span>
                </span>
              </div>
              {editor.allowed && (
                <Button
                  aria-haspopup="dialog"
                  aria-label={action + ': ' + site.domain}
                  icon={customer ? 'edit' : 'plus'}
                  onClick={() =>
                    editor.open(
                      customers.length ? { action: 'assign', website } : { action: 'addCustomer' },
                    )
                  }
                >
                  {t('ssCustomer')}
                </Button>
              )}
            </div>
          )
        })}
      </div>
      {editor.dialog}
      {open && <StatementForm {...page} asOf={asOf} close={() => setOpen(false)} />}
    </Panel>
  )
}

// The markup of a client is kept for its next statements by a click of its own.
function useMarkup(page: OrganizationPage, customerId: string) {
  const {
    view: { organization: o },
    data,
    feed,
    t,
  } = page
  const queries = useQueryClient()
  const query = useBudgets(o, readsBudgets(o))
  const budgets = query.data
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const kept = customerId ? budgetOf(budgets, 'customer', customerId)?.markupBps : undefined
  async function keep(markupBps: number | null) {
    setBusy(true)
    setError(undefined)
    try {
      const api = orgApi(data.identity.session, { ...o, revision: budgets!.revision })
      await feed.own(() => api.change({ action: 'customerMarkup', customerId, markupBps }))
      await queries.invalidateQueries({ queryKey: ['budgets'] })
      announce({ text: t('brMarkupKept') })
    } catch (failure) {
      setError(failure)
    } finally {
      setBusy(false)
    }
  }
  return {
    ...{ kept, busy, error: error ?? (budgets ? undefined : (query.error ?? undefined)) },
    // Until it is known, a statement would leave out the markup without a word.
    waiting: query.isLoading,
    clear: () => setError(undefined),
    keep: (markupBps: number | null) => {
      keep(markupBps).catch(feed.fail)
    },
  }
}

function StatementForm(page: OrganizationPage & { asOf: number; close: () => void }) {
  const {
    view: { customers },
    t,
    locale,
    asOf,
  } = page
  const latest = new Date(asOf).toISOString().slice(0, 7)
  const [month, setMonth] = useState(latest)
  const [customerId, setCustomer] = useState(customers.length === 1 ? (customers[0]?.id ?? '') : '')
  const [typing, setMarkup] = useState<string>()
  const [request, setRequest] = useState<BillingRequest>()
  const stored = useMarkup(page, customerId)
  const markup = typing ?? typed(stored.kept ?? null, locale)
  const markupBps = hundredths(markup || '0')
  const preference = markup === '' ? null : markupBps
  const other = stored.kept !== undefined && markupBps !== null && preference !== stored.kept
  const customer = customers.find((c) => c.id === customerId)
  const input = BillingRequest.safeParse({ month, customerId: customer?.id, markupBps })
  const statement = useStatement(page, request)
  const report = statement.query.data
  return (
    <StepDialog
      title={t('brTitle')}
      closeLabel={t('close')}
      close={page.close}
      wide
      steps={[
        {
          id: 'choice',
          label: t('evStepChoice'),
          ready: input.success && month <= latest && !stored.waiting,
          content: (
            <div className="billing-report stack">
              <p className="sub">{t('brHint')}</p>
              <div className="br-controls">
                <div className="field">
                  <span aria-hidden="true">{t('brCustomer')}</span>
                  <Select
                    label={t('brCustomer')}
                    value={customer?.id ?? ''}
                    options={[
                      { value: '', label: t('brChoose') },
                      ...customers.map((c) => ({ value: c.id, label: customerLabels(customers)(c) })),
                    ]}
                    change={(value) => {
                      setCustomer(value)
                      setMarkup(undefined)
                      stored.clear()
                      setRequest(undefined)
                    }}
                  />
                </div>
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
                    stored.clear()
                    setRequest(undefined)
                  }}
                />
              </div>
              {markupBps === null && <Notice alert title={t('brInvalid')} />}
              {month > latest && <Notice alert title={t('brMonthUnavailable')} />}
              {stored.error !== undefined && (
                <Notice alert tone="red" title={t(errorLabel(stored.error))} />
              )}
              <div className="actions">
                {other && (
                  <Button
                    variant="ghost"
                    icon={stored.busy ? 'loading' : 'check'}
                    title={t('brMarkupKeepNote')}
                    disabled={stored.busy}
                    onClick={() => stored.keep(preference)}
                  >
                    {t('brMarkupKeep')}
                  </Button>
                )}
              </div>
            </div>
          ),
          next: {
            label: t('brCreate'),
            run: (go) => {
              if (!input.success) return
              setRequest(input.data)
              go()
            },
          },
        },
        {
          id: 'statement',
          label: t('brStatement'),
          content: (
            <div className="billing-report stack">
              {request && <Statement {...page} statement={statement} />}
            </div>
          ),
        },
      ]}
      finish={{
        label: t('brExport'),
        icon: 'download',
        ready: !!report?.lines.length && !statement.query.isFetching,
        run: () => {
          if (report) statement.download(report).catch(page.feed.fail)
        },
      }}
    />
  )
}
