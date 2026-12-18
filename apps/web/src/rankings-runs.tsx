import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Loading,
  State,
  type Column,
  type Tone,
} from '@crawlfoundry/ui'
import type { OrderKeywords } from '@crawlfoundry/contracts/rankings'
import type { KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { cost, usd } from './order-money.tsx'
import { listPageSize, sizeAddress, type Fit, type Rankings } from './rankings-data.ts'
import { RankPager } from './rankings-table.tsx'
import { useOrderKeywords } from './rankings-depth.ts'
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
export function RankingRuns({ r, measure, fit }: { r: Rankings; measure: Measure; fit: Fit }) {
  const { t, locale, site, search, go, path } = usePage()
  const [shown, setShown] = useState<KeywordOrder>()
  const n = (v: number) => v.toLocaleString(locale)
  const started = (o: KeywordOrder) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(o.createdAt)
  const missing = (o: KeywordOrder) => Math.max(0, o.requested - o.delivered - o.cached)
  const columns: Column<KeywordOrder>[] = [
    {
      id: 'date',
      title: t('rkRunDate'),
      mobile: true,
      display: (o) => (
        <Button variant="link" aria-haspopup="dialog" onClick={() => setShown(o)}>
          {started(o)}
        </Button>
      ),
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
  // Orders of the newest first, ten to a page (the order list comes whole).
  const size = search.rkSize ?? fit.rows ?? listPageSize
  const page = Math.min(search.page ?? 1, Math.max(1, Math.ceil(measure.orders.length / size)))
  if (!measure.orders.length)
    return <State icon="refresh" title={t('rkRunsNone')} description={t('rkRunsNoneText')} />
  return (
    <section className="panel rk-table-panel" ref={fit.ref}>
      <div className="rk-table">
        <DataTable
          caption={t('rkRunsOf', { domain: site.domain })}
          rows={measure.orders.slice((page - 1) * size, page * size)}
          columns={columns}
          identify={(o) => o.id}
          empty={null}
        />
      </div>
      {measure.orders.length > Math.min(size, listPageSize) && (
        <div className="rk-table-foot">
          <RankPager
            page={page}
            pageSize={size}
            total={measure.orders.length}
            change={(next) =>
              go(
                path,
                {
                  ...search,
                  page: next.page > 1 ? next.page : undefined,
                  rkSize: sizeAddress(next),
                },
                true,
              )
            }
          />
        </div>
      )}
      {shown && (
        <OrderDialog
          r={r}
          order={shown}
          title={t('rkRunKeywords', { date: started(shown) })}
          close={() => setShown(undefined)}
        />
      )}
    </section>
  )
}

const itemStates: Record<OrderKeywords['items'][number]['state'], readonly [Tone, Label]> = {
  delivered: ['teal', 'rkRunItemDelivered'],
  missing: ['red', 'rkRunItemMissing'],
  pending: ['blue', 'rkRunItemPending'],
}

// The keywords of one order with what each delivered.
function OrderDialog({
  r,
  order,
  title,
  close,
}: {
  r: Rankings
  order: KeywordOrder
  title: string
  close: () => void
}) {
  const { t } = usePage()
  const list = useOrderKeywords(r, order.id)
  type Item = OrderKeywords['items'][number]
  const columns: Column<Item>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (i) => <bdi className="rk-truncate">{i.phrase}</bdi>,
    },
    {
      id: 'state',
      title: t('rkRunState'),
      mobile: true,
      display: (i) => {
        const [tone, label] = itemStates[i.state]
        return <Badge tone={tone}>{t(label)}</Badge>
      },
    },
    {
      id: 'position',
      title: t('rkPositionShort'),
      numeric: true,
      display: (i) =>
        i.state !== 'delivered' ? (
          <span className="rk-nil">–</span>
        ) : i.position === null ? (
          <span className="sub">{'>' + (i.depth ?? list.data?.depth ?? 100)}</span>
        ) : (
          <b className="rk-num">{i.position}</b>
        ),
    },
  ]
  return (
    <Dialog title={title} close={close} closeLabel={t('close')}>
      {list.isError ? (
        <LoadProblem
          error={list.error}
          retry={() => {
            list.refetch().catch(() => undefined)
          }}
        />
      ) : !list.data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="rk-table rk-order-list">
          <DataTable
            caption={title}
            rows={list.data.items}
            columns={columns}
            identify={(i) => i.id}
            empty={<p className="sub rk-empty-list">{t('rkRunNoKeywords')}</p>}
          />
        </div>
      )}
    </Dialog>
  )
}
