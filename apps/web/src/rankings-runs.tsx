import { useRef, useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Loading,
  Pager,
  State,
  ToolButton,
  type Column,
  type Tone,
} from '@crawlfoundry/ui'
import type { OrderKeywords } from '@crawlfoundry/contracts/rankings'
import type { KeywordOrder } from '@crawlfoundry/contracts/keyword-orders'
import { usePage } from './context.ts'
import { pagerText } from './overview-pager.ts'
import { useNarrow } from './window-frame.tsx'
import { MarketLink } from './provider-link.tsx'
import { useFailureLabel } from './failure-reasons.ts'
import { LoadProblem } from './evidence.tsx'
import { cost, SupplierAmount } from './order-money.tsx'
import { CancelOrder } from './order-cancel.tsx'
import type { Rankings } from './rankings-data.ts'
import { useOrderKeywords } from './rankings-depth.ts'
import type { Measure } from './rankings-measure.tsx'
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
  cancelled: ['neutral', 'kdStateCancelled'],
}
// Why a keyword of an order has no result. The order knows one reason for all
// of its missing keywords.
const reasons: Partial<Record<KeywordOrder['state'], Label>> = {
  blocked: 'rkRunReasonBlocked',
  failed: 'rkRunReasonFailed',
  acceptance_unknown: 'rkRunReasonUnresolved',
  unresolved: 'rkRunReasonUnresolved',
}
// A finished run may measure its missing keywords again. An unresolved one is
// reconciled first and never bought twice.
const retryable: KeywordOrder['state'][] = ['completed', 'partial', 'failed', 'blocked']
const missing = (o: KeywordOrder) => Math.max(0, o.requested - o.delivered - o.cached)
const open = (o: KeywordOrder) => ['queued', 'running', 'waiting'].includes(o.state)
// Amber: the measurement ended with keywords missing. Red: it did not run.
const toneOf = (o: KeywordOrder | undefined): 'amber' | 'red' | undefined =>
  !o || open(o)
    ? undefined
    : o.state === 'partial' || (o.state === 'completed' && missing(o) > 0)
      ? 'amber'
      : o.state === 'completed'
        ? undefined
        : 'red'

// The history button of the page head: opens the measurements. A dot tells that the
// newest measurement ended incomplete.
export function RunsButton({ measure, show }: { measure: Measure; show: () => void }) {
  const { t } = usePage()
  const tone = toneOf(measure.orders[0])
  const label =
    t('rkRuns') + (tone ? ' · ' + t(tone === 'red' ? 'rkRunsLastFailed' : 'rkRunsLastPartial') : '')
  return (
    <ToolButton icon="history" aria-haspopup="dialog" label={label} onClick={show}>
      {tone && <i className={'rk-runs-dot ' + tone} aria-hidden="true" />}
    </ToolButton>
  )
}

// Measurements of the website in a dialog: the newest runs with scope, result
// and cost on the left, the keywords of the chosen run on the right, the ones
// without a result first with their reason and a remeasure.
export function RunsDialog({ r, measure, close }: { r: Rankings; measure: Measure; close: () => void }) {
  const { t, locale, site, go } = usePage()
  const frame = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(frame, 820)
  const orders = measure.orders
  const [picked, pick] = useState<string>()
  // The running one opens first, else the newest incomplete one, it is why the dot shows.
  const shown =
    orders.find((o) => o.id === picked) ??
    orders.find(open) ??
    orders.find((o) => toneOf(o) !== undefined) ??
    orders[0]
  const runs = useRunPages(orders.length, narrow ? 2 : 9, shown ? orders.indexOf(shown) : 0)
  const n = (v: number) => v.toLocaleString(locale)
  const started = (o: KeywordOrder) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(o.createdAt)
  const columns: Column<KeywordOrder>[] = [
    {
      id: 'date',
      title: t('rkRunDate'),
      mobile: true,
      display: (o) => (
        <Button variant="link" aria-pressed={o.id === shown?.id} onClick={() => pick(o.id)}>
          {started(o)}
        </Button>
      ),
    },
    {
      id: 'scope',
      title: t('rkRunScope'),
      display: (o) => (
        <span className="rk-num">
          {n(o.requested)}
          {o.depth !== null && <span className="sub"> · {t('rkDepthPlain', { depth: o.depth })}</span>}
        </span>
      ),
    },
    {
      id: 'result',
      title: t('rkRunResult'),
      mobile: true,
      display: (o) => {
        const [tone, label] = states[o.state]
        return (
          <span className="rk-run-result">
            <Badge tone={tone}>{t(label)}</Badge>
            {(!open(o) || !!o.measured) && (
              <span className="sub rk-num">
                {n(open(o) ? (o.measured ?? 0) : o.delivered + o.cached)} / {n(o.requested)}
              </span>
            )}
          </span>
        )
      },
    },
    {
      id: 'cost',
      title: t('rkRunCost'),
      numeric: true,
      // With the own provider access the balance pays nothing: the provider
      // cost in euro, used when known, else the reserved maximum.
      display: (o) => {
        if (o.actualUsd == null && o.budget?.usedCents != null) return cost(o.budget.usedCents, locale)
        const value = o.actualUsd ?? o.externalUsd
        if (value != null) {
          const maximum = o.actualUsd == null
          return (
            <span title={t('rkOperatorCost')}>
              <SupplierAmount
                value={value}
                cents={maximum ? o.budget?.maximumCents : o.budget?.usedCents}
                rate={o.budget?.eurPerUsd}
                maximum={maximum}
                label={(price) => (maximum ? t('rkRunAtMost', { price }) : price)}
              />
            </span>
          )
        }
        if (o.budget) return t('rkRunAtMost', { price: cost(o.budget.maximumCents, locale) })
        return o.chargedCents === null && o.maximumCents
          ? t('rkRunAtMost', { price: cost(o.maximumCents, locale) })
          : cost(o.chargedCents, locale)
      },
    },
  ]
  return (
    <Dialog title={t('rkRuns')} close={close} closeLabel={t('close')} dismissible>
      <div className="stack rk-runs" ref={frame} data-small={narrow || undefined}>
        {shown ? (
          <div className="rk-runs-columns">
            <div className="rk-table rk-runs-list">
              <DataTable
                caption={t('rkRunsOf', { domain: site.domain })}
                rows={orders}
                page={runs.page}
                columns={columns}
                identify={(o) => o.id}
                marked={(o) => o.id === shown.id}
                empty={null}
              />
              {runs.pager}
            </div>
            <RunKeywords
              narrow={narrow}
              key={shown.id}
              r={r}
              order={shown}
              title={t('rkRunKeywords', { date: started(shown) })}
              heading={t('rkMeasuredOn', { date: started(shown) })}
              measure={measure}
            />
          </div>
        ) : (
          <State icon="history" title={t('rkRunsNone')} description={t('rkRunsNoneText')} />
        )}
        <div className="rk-runs-foot">
          <Button
            variant="link"
            icon="jobs"
            onClick={() =>
              go('/dashboard', {
                ansicht: 'jobs',
                org: site.organizationId,
                filter: site.workspaceId,
                dienst: 'tracking',
              })
            }
          >
            {t('rkRunsAll')}
          </Button>
        </div>
      </div>
      {measure.elements}
    </Dialog>
  )
}

type Item = OrderKeywords['items'][number]
const rank: Record<Item['state'], number> = { missing: 0, pending: 1, delivered: 2 }

// The keywords of one run. Missing ones come first with the reason, the
// delivered ones show their position.
function RunKeywords({
  narrow,
  r,
  order,
  title,
  heading,
  measure,
}: {
  r: Rankings
  narrow: boolean
  order: KeywordOrder
  // The table's caption and the short visible heading.
  title: string
  heading: string
  measure: Measure
}) {
  const { t, locale, client } = usePage()
  const list = useOrderKeywords(r, order.id)
  const items = (list.data?.items ?? []).toSorted((a, b) => rank[a.state] - rank[b.state])
  const rows = useRunPages(items.length, narrow ? 4 : order.failure || open(order) ? 9 : 12)
  const failed = missing(order)
  const unmeasured = items.flatMap((i) => (i.state === 'delivered' ? [] : [i.id]))
  const failure = useFailureLabel()
  const reason = t(reasons[order.state] ?? 'rkRunReasonNoResult')
  // An outage of the supplier delays a queued order by minutes or hours.
  const next =
    order.state === 'queued' && order.nextCheckAt && order.nextCheckAt > Date.now() + 60000
      ? new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(order.nextCheckAt)
      : undefined
  const columns: Column<Item>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (i) => (
        <bdi className="rk-truncate" title={i.phrase}>
          {i.phrase}
        </bdi>
      ),
    },
    {
      id: 'result',
      title: t('rkRunResult'),
      mobile: true,
      display: (i) =>
        i.state === 'missing' ? (
          <span className="rk-run-result">
            <Badge tone="red">{t('rkRunItemMissing')}</Badge>
            <span className="sub" title={reason}>
              {reason}
            </span>
          </span>
        ) : i.state === 'pending' ? (
          <Badge tone="blue">{t('rkRunItemPending')}</Badge>
        ) : i.unknown ? (
          <span className="sub">{t('srpUnknown')}</span>
        ) : i.unconfirmed ? (
          <span className="sub">{t('rkLossOpen')}</span>
        ) : i.position === null ? (
          <span className="sub" title={t('rkNotFoundShort')}>
            {'>' + (i.depth ?? list.data?.depth ?? 100)}
          </span>
        ) : (
          <b className="rk-num">{i.position}</b>
        ),
    },
  ]
  return (
    <section className="rk-run-keywords" aria-label={title}>
      <header>
        <strong>{heading}</strong>
        {retryable.includes(order.state) && failed > 0 && measure.allowed && (
          <Button
            icon={measure.busy ? 'loading' : 'refresh'}
            disabled={measure.busy}
            onClick={() => measure.start.retry(order.id)}
          >
            {t('rkRetry', { count: failed })}
          </Button>
        )}
        {/* A stopped run is no failure: its undelivered keywords are measured
            again with a fresh quote at the run's depth. */}
        {order.state === 'cancelled' && unmeasured.length > 0 && measure.allowed && (
          <Button
            icon={measure.busy ? 'loading' : 'refresh'}
            disabled={measure.busy}
            onClick={() => measure.start.ids(unmeasured, new Map(), order.depth ?? 100)}
          >
            {t('rkRetry', { count: unmeasured.length })}
          </Button>
        )}
        {/* A run stops only before its request went to the supplier. */}
        <CancelOrder
          allowed={order.canCancel === true}
          cancel={() => client.cancelKeywordOrder(order.id)}
          done={measure.refresh}
        />
      </header>
      {order.failure && order.state !== 'unresolved' && (
        <p className="sub rk-run-note">
          {t(failure(order.failure))} <MarketLink issue={order} />
        </p>
      )}
      {open(order) && (
        <p className="sub rk-run-note" role="status">
          {next ? t('rkRunNext', { time: next }) : t('rkRunOpen')}
        </p>
      )}
      {list.isError ? (
        <LoadProblem query={list} />
      ) : !list.data ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="rk-table rk-order-list">
          <DataTable
            caption={title}
            rows={items}
            page={rows.page}
            columns={columns}
            identify={(i) => i.id}
            empty={<p className="sub rk-empty-list">{t('rkRunNoKeywords')}</p>}
          />
          {rows.pager}
        </div>
      )}
    </section>
  )
}

function useRunPages(total: number, size: number, initial = 0) {
  const { t, locale } = usePage()
  const [offset, setOffset] = useState<number>()
  const number = Math.floor(Math.min(offset ?? initial, Math.max(0, total - 1)) / size) + 1
  return {
    page: { number, size },
    pager: total > size && (
      <Pager
        compact
        page={number}
        pageSize={size}
        total={total}
        change={({ page }) => setOffset((page - 1) * size)}
        text={pagerText(t, locale)}
      />
    ),
  }
}
