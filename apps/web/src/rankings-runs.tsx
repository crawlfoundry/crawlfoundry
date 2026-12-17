import { Badge, Button, DataTable, State, type Column, type Tone } from '@crawlfoundry/ui'
import type { KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { usePage } from './context.ts'
import { cost, usd } from './order-money.tsx'
import { operatorCents, type Measure } from './rankings-measure.tsx'
import type { Label } from './messages.ts'

const states: Record<KeywordOrder['state'], readonly [Tone, Label]> = {
  queued: ['blue', 'kdStateQueued'],
  running: ['blue', 'kdStateRunning'],
  waiting: ['blue', 'kdStateRunning'],
  acceptance_unknown: ['red', 'kdStateUnresolved'],
  completed: ['teal', 'kdStateCompleted'],
  partial: ['amber', 'kdStatePartial'],
  blocked: ['red', 'rkStateBlocked'],
  failed: ['red', 'kdStateFailed'],
  unresolved: ['red', 'kdStateUnresolved'],
}

// Ranking measurements of the website: each order with its state, how many
// keywords answered, the cost and a remeasure of the missing ones.
export function RankingRuns({ measure }: { measure: Measure }) {
  const { t, locale, site } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  const missing = (o: KeywordOrder) => Math.max(0, o.requested - o.delivered - o.cached)
  const columns: Column<KeywordOrder>[] = [
    {
      id: 'date',
      title: t('rkRunDate'),
      mobile: true,
      display: (o) =>
        new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(o.createdAt),
    },
    {
      id: 'state',
      title: t('rkRunState'),
      mobile: true,
      display: (o) => {
        const [tone, label] = states[o.state]
        return <Badge tone={tone}>{t(label)}</Badge>
      },
    },
    { id: 'requested', title: t('rkKeywords'), numeric: true, display: (o) => n(o.requested) },
    {
      id: 'delivered',
      title: t('rkRunDelivered'),
      numeric: true,
      display: (o) => n(o.delivered + o.cached),
    },
    {
      id: 'missing',
      title: t('rkRunMissing'),
      numeric: true,
      display: (o) => (missing(o) && o.finishedAt !== null ? n(missing(o)) : '–'),
    },
    {
      id: 'cost',
      title: t('rkRunCost'),
      numeric: true,
      // With the own provider access the balance pays nothing: the provider
      // cost in euro, used when known, else the reserved maximum.
      display: (o) => {
        const own = operatorCents(o)
        if (own)
          return (
            <span title={t('rkOperatorCost')}>
              {own.final
                ? cost(own.cents, locale)
                : own.cents
                  ? t('rkRunAtMost', { price: cost(own.cents, locale) })
                  : cost(0, locale)}
            </span>
          )
        if (o.externalUsd != null)
          return (
            <span title={t('rkOperatorCost')}>
              {o.actualUsd != null
                ? usd(o.actualUsd, locale)
                : t('rkRunAtMost', { price: usd(o.externalUsd, locale) })}
            </span>
          )
        return o.chargedCents === null && o.maximumCents
          ? t('rkRunAtMost', { price: cost(o.maximumCents, locale) })
          : cost(o.chargedCents, locale)
      },
    },
    {
      id: 'action',
      title: t('rkRunAction'),
      display: (o) =>
        o.state === 'partial' && missing(o) > 0 && measure.allowed ? (
          <Button icon="refresh" disabled={measure.busy} onClick={() => measure.start.retry(o.id)}>
            {t('rkRetry', { count: missing(o) })}
          </Button>
        ) : null,
    },
  ]
  if (!measure.orders.length)
    return <State icon="refresh" title={t('rkRunsNone')} description={t('rkRunsNoneText')} />
  return (
    <section className="panel rk-table-panel">
      <div className="rk-table">
        <DataTable
          caption={t('rkRunsOf', { domain: site.domain })}
          rows={measure.orders}
          columns={columns}
          identify={(o) => o.id}
          empty={null}
        />
      </div>
    </section>
  )
}
