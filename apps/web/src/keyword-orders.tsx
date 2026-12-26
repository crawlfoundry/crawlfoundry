import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge, Button, Dialog, Notice } from '@crawlfoundry/ui'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type {
  KeywordOrder,
  KeywordQuote,
  Measurement,
  QuoteRequest,
  RankDepth,
} from '@crawlfoundry/contracts/keyword-orders'
import type { SupplierOrder } from '@crawlfoundry/contracts/data-suppliers'
import { usePage } from './context.ts'
import { useDataSources } from './data-sources.tsx'
import { errorLabel, RequestError } from './api.ts'
import { useSiteQuery } from './feature-state.tsx'
import { useCommand } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { activeOrder, HistoryDialog, OrderSummary, State } from './keyword-orders-history.tsx'
import { Bounds, matches, Options, quoteCounts, Selection } from './keyword-orders-review.tsx'
import { AutomationModal } from './automation-modal.tsx'
import { scheduleIssue } from './ranking-schedule.ts'

const noOrders: SupplierOrder[] = []
export function useKeywordOrders(real: boolean) {
  const { client, site } = usePage()
  const query = useSiteQuery(
    ['keyword-orders'],
    async (signal) => {
      const value = await client.keywordOrders(signal)
      if (
        value.workspaceId !== site.workspaceId ||
        (!value.canOrder && value.orders.length > 0) ||
        value.orders.some(
          (order) =>
            order.workspaceId !== site.workspaceId || order.organizationId !== site.organizationId,
        )
      )
        throw new RequestError('forbidden')
      return value
    },
    real,
  )
  // Orders of the second supplier, only while its account is connected.
  const sources = useDataSources(site.workspaceId, real && site.canStart)
  const second = sources.sources?.second === true
  const supplies = useSiteQuery(
    ['keyword-data-orders'],
    client.keywordDataOrders,
    real && second,
    ({ items }) => items.some(({ state }) => state === 'queued' || state === 'running'),
  )
  const { refetch } = query
  const { refetch: reload } = supplies
  const check = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
    if (second) reload({ cancelRefetch: false }).catch(() => undefined)
  }, [refetch, reload, second])
  const data = real && !query.isError ? query.data : undefined
  const allowed = !!data && data.enabled && data.canOrder && site.canStart
  // Figures can be fetched from the second supplier even while the first one is not set up.
  const figures = second && !!data?.canOrder && site.canStart
  return {
    ...{ data, allowed, check, busy: query.isFetching, figures },
    supplied: second ? (supplies.data?.items ?? noOrders) : noOrders,
  }
}
export type OrderAccess = ReturnType<typeof useKeywordOrders>
export function useOrderUpdates(active: boolean, check: () => void) {
  useEffect(() => {
    if (!active) return
    const refresh = () => {
      if (!document.hidden) check()
    }
    const poll = window.setInterval(refresh, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener('focus', refresh)
    }
  }, [active, check])
}

export function KeywordOrderHistory({ status }: { status: OrderAccess }) {
  const { t } = usePage()
  const { data, check, busy } = status
  const [open, show] = useState(false)
  const pending = data?.orders.find(activeOrder)
  const visible = data && (data.orders.length > 0 || (data.enabled && data.canOrder))
  useOrderUpdates(!!visible && (!!pending || open), check)
  if (!visible) return null
  const latest =
    data.orders.find((order) => order.state === 'unresolved' || order.state === 'acceptance_unknown') ??
    pending ??
    data.orders[0]
  return (
    <>
      <Button
        icon="history"
        onClick={() => {
          show(true)
          check()
        }}
      >
        {t('koHistory')}
        {latest && <State order={latest} />}
      </Button>
      {open && (
        <HistoryDialog
          orders={data.orders}
          supplied={status.supplied}
          busy={busy}
          close={() => show(false)}
          check={check}
        />
      )}
    </>
  )
}

type Trigger = { rows: KeywordRow[]; tracking: boolean; disabled: boolean; label?: string | undefined }
export function KeywordOrderButton({ status, ...props }: Trigger & { status: OrderAccess }) {
  const { data, check } = status
  const { site, generation } = usePage()
  const { rows } = props
  if (!status.allowed || !data || !rows.length || rows.length > 100) return null
  const scope = [
    generation,
    site.workspaceId,
    site.accessRevision,
    site.revision,
    data.simulated,
    data.rateValidUntil,
    ...rows.map((row) => row.id + ':' + row.version),
  ].join('/')
  return (
    <Trigger
      key={scope}
      {...props}
      orders={data.orders}
      simulated={data.simulated}
      check={check}
      validUntil={data.rateValidUntil}
    />
  )
}
// The window without its button, opened on search results.
export function OrderWindow({
  status: { data, check },
  rows,
  close,
}: {
  status: OrderAccess
  rows: KeywordRow[]
  close: () => void
}) {
  if (!data) return null
  return (
    <OrderDialog
      {...{ rows, check, close }}
      tracking={false}
      disabled={false}
      results
      orders={data.orders}
      simulated={data.simulated}
      validUntil={data.rateValidUntil}
    />
  )
}
type OrderProps = Trigger & {
  orders: KeywordOrder[]
  simulated: boolean
  check: () => void
  validUntil: number | undefined
}
function Trigger(props: OrderProps) {
  const { t } = usePage()
  const [open, show] = useState(false)
  useOrderUpdates(open && !props.orders.some(activeOrder), props.check)
  return (
    <>
      <Button
        icon="refresh"
        variant={open || props.disabled ? 'plain' : 'primary'}
        disabled={props.disabled}
        onClick={() => {
          show(true)
          props.check()
        }}
      >
        {props.label ?? t('koRequest')}
      </Button>
      {open && <OrderDialog {...props} close={() => show(false)} />}
    </>
  )
}

function OrderDialog({
  rows,
  tracking,
  simulated,
  orders,
  check,
  close,
  validUntil,
  results = false,
}: OrderProps & { close: () => void; results?: boolean }) {
  const { client, t, site, locale, path } = usePage()
  const { run, busy, error, dismiss, retryable } = useCommand()
  const mixed = new Set(rows.map((row) => row.market + '/' + row.language)).size > 1
  const tracked = rows.every((row) => row.tracked)
  const initial: Measurement = tracking && tracked ? 'tracking' : mixed || results ? 'serp' : 'metrics'
  const [options, choose] = useState<{ kind: Measurement; depth: RankDepth; fresh: boolean }>({
    kind: initial,
    depth: 10,
    fresh: initial === 'tracking',
  })
  const [offer, prepare] = useState<{ quote: KeywordQuote; key: string }>()
  const [receipt, record] = useState<KeywordOrder>()
  const [expired, expire] = useState(false)
  const [scheduling, schedule] = useState(false)
  const locked = useRef(false)
  const quote = offer?.quote
  const order = orders.find((item) => item.id === quote?.id) ?? receipt
  const counts = quote && quoteCounts(quote)
  const noNewUnits = counts?.units === 0
  // A dropped response may already have committed. Resolve it by reading
  // the existing order ID, never by repeating the purchase automatically.
  useEffect(() => {
    if (retryable && quote && !order) check()
  }, [retryable, quote, order, check])
  const invalid = rows.some((row) => row.location !== null)
    ? 'koLocation'
    : options.kind === 'metrics' && mixed
      ? 'koMixed'
      : null
  useEffect(() => {
    if (!quote || order || noNewUnits) return
    const timer = window.setTimeout(() => expire(true), Math.max(0, quote.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [quote, order, noNewUnits])

  function reset() {
    dismiss()
    prepare(undefined)
    expire(false)
  }
  function review() {
    if (invalid || locked.current || busy) return
    reset()
    const { kind, fresh, depth } = options
    const request: QuoteRequest = {
      kind,
      depth: kind === 'metrics' ? null : depth,
      fresh,
      targets: rows.map(({ id, version }) => ({ id, version })),
    }
    locked.current = true
    run(
      async () => {
        try {
          const result = await client.keywordQuote(request)
          if (result.workspaceId !== site.workspaceId || result.organizationId !== site.organizationId)
            throw new RequestError('forbidden')
          if (result.simulated !== simulated || !matches(result, request))
            throw new RequestError('conflict')
          return result
        } finally {
          locked.current = false
        }
      },
      (quote) => prepare({ quote, key: crypto.randomUUID() }),
    )
  }
  function confirm() {
    if (
      !offer ||
      !counts ||
      noNewUnits ||
      order ||
      busy ||
      locked.current ||
      invalid ||
      offer.quote.availability?.reason
    )
      return
    const { quote, key } = offer
    if (quote.expiresAt <= Date.now()) {
      expire(true)
      return
    }
    const { id, priceVersion, maximumCents, externalUsd } = quote
    locked.current = true
    run(
      async () => {
        try {
          const result = await client.confirmKeywordOrder(
            { id, priceVersion, maximumCents, externalUsd, confirmed: true },
            key,
          )
          if (
            result.id !== id ||
            result.workspaceId !== site.workspaceId ||
            result.organizationId !== site.organizationId ||
            result.kind !== quote.kind ||
            result.depth !== quote.depth ||
            result.channel !== quote.channel ||
            result.priceVersion !== priceVersion ||
            result.maximumCents !== maximumCents ||
            result.requested !== quote.items.length - counts.pending ||
            result.cached !== counts.cached ||
            result.simulated !== simulated
          )
            throw new RequestError('forbidden')
          return result
        } finally {
          locked.current = false
        }
      },
      (value) => {
        record(value)
        check()
      },
    )
  }
  const uncertain = !!quote && retryable
  const trackingQuote =
    path === '/rankings' && tracking && quote?.kind === 'tracking' && !uncertain && !error ? quote : null
  const planIssue = trackingQuote && scheduleIssue(rows, trackingQuote)
  // Rankings repeat only as a shared schedule with ceilings per run and per month.
  if (scheduling && trackingQuote && !planIssue && validUntil)
    return (
      <AutomationModal
        workspaceId={site.workspaceId}
        domain={site.domain}
        toolKind="tracking"
        preset={{
          keywordIds: rows.map((row) => row.id),
          depth: trackingQuote.depth ?? 10,
          capPerRunCents: trackingQuote.maximumCents,
        }}
        close={() => schedule(false)}
        saved={close}
      />
    )
  function renderSummary() {
    const issue = uncertain
      ? 'koUncertain'
      : error instanceof RequestError && error.code === 'conflict'
        ? 'koStale'
        : error instanceof RequestError && error.code === 'limit_reached'
          ? 'koLimit'
          : errorLabel(error)
    return order ? (
      <OrderSummary order={order} />
    ) : (
      <>
        {!quote && (
          <Options
            busy={busy}
            tracked={tracked}
            value={options}
            choose={(value) => {
              dismiss()
              choose(value)
            }}
          />
        )}
        <Selection kind={options.kind} rows={rows} {...(quote ? { quote } : {})} />
        {invalid && <Notice tone="amber" title={t(invalid)} />}
        {quote && counts && <Bounds quote={quote} counts={counts} />}
        {planIssue && <p className="sub">{t(planIssue)}</p>}
        {noNewUnits &&
          (counts.pending ? (
            <Notice icon="clock" tone="blue" title={t('koPendingOnly')} />
          ) : (
            <Notice icon="done" tone="teal" title={t('koAllCurrent')} />
          ))}
        {expired && !uncertain && <Notice alert tone="teal" title={t('koExpired')} />}
        {!!error && (
          <OwnLimit error={error}>
            <Notice alert tone="teal" title={t(issue)} />
          </OwnLimit>
        )}
      </>
    )
  }

  function renderActions() {
    const title =
      quote &&
      (uncertain
        ? t('koRetry')
        : simulated
          ? t('koConfirmTest')
          : quote.maximumCents > 0
            ? t(quote.channel === 'connect' ? 'cnBuyFor' : 'koCharge', {
                price: euro(quote.maximumCents, locale),
              })
            : quote.channel === 'selfhost'
              ? t('koConfirmExternal')
              : t('koConfirmFree'))
    return (
      <div className="actions end">
        {order ? (
          <Button onClick={close}>{t('close')}</Button>
        ) : (
          <>
            {!uncertain && (
              <Button disabled={busy} onClick={quote ? reset : close}>
                {t(quote ? 'back' : 'cancel')}
              </Button>
            )}
            {uncertain && (
              <Button disabled={busy} onClick={check}>
                {t('koCheck')}
              </Button>
            )}
            {trackingQuote && !planIssue && validUntil && !expired && (
              <Button disabled={busy} icon="clock" onClick={() => schedule(true)}>
                {t('rcSchedule')}
              </Button>
            )}
            {noNewUnits ? (
              <Button onClick={close}>{t('close')}</Button>
            ) : !quote || (!uncertain && (expired || !!error || !!quote.availability?.reason)) ? (
              <Button key="review" variant="primary" disabled={busy || !!invalid} onClick={review}>
                {t(busy ? 'loading' : 'koReview')}
              </Button>
            ) : (
              <Button key="confirm" variant="primary" disabled={busy || expired} onClick={confirm}>
                {busy ? t('loading') : title}
              </Button>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <Dialog title={t('koRequest')} closeLabel={t('close')} close={close}>
      <div className="ko-sheet stack">
        <div className="feature-row split">
          <strong>
            {site.domain} · {t('koCount', { count: order?.requested ?? rows.length })}
          </strong>
          {simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
        </div>
        {simulated && <p className="sub">{t('koSimulation')}</p>}
        {renderSummary()}
        {renderActions()}
      </div>
    </Dialog>
  )
}
