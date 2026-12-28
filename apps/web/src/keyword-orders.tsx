import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Dialog, Notice, StepDialog } from '@crawlfoundry/ui'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import type {
  KeywordOrder,
  KeywordQuote,
  Measurement,
  QuoteRequest,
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
import { OrderCost } from './keyword-order-cost.tsx'
import { refusals } from './keyword-orders-batch.tsx'
import { matches, Options, quoteCounts, Selection, type Choices } from './keyword-orders-review.tsx'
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
    ...{ data, allowed, check, busy: query.isFetching, figures, error: query.error },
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
  // An unrelated job can bump the site revision while the customer reviews a quote.
  // Refetch the data, but only reset the dialog when its scope or terms change.
  const scope = [
    generation,
    site.workspaceId,
    site.accessRevision,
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
      {/* The button may stand in a line that never breaks, the window must not inherit that. */}
      {open && createPortal(<OrderDialog {...props} close={() => show(false)} />, document.body)}
    </>
  )
}

const options = (value: Choices) => ({ ...value, depth: value.kind === 'metrics' ? null : value.depth })
// An offer covers exactly the chosen rows and settings. `sent` once it was confirmed.
type Offer = { quote: KeywordQuote; key: string; sent: boolean }

// The way from a choice over its binding price to one order.
function useOrder({ rows, simulated, orders, check }: OrderProps) {
  const { client, site } = usePage()
  const { run, busy, error, dismiss, retryable } = useCommand()
  const [offer, prepare] = useState<Offer>()
  const [receipt, record] = useState<KeywordOrder>()
  const [expired, expire] = useState(false)
  const locked = useRef(false)
  const quote = offer?.quote
  const order = orders.find((item) => item.id === quote?.id) ?? receipt
  const counts = quote && quoteCounts(quote)
  const noNewUnits = counts?.units === 0
  const uncertain = !!offer?.sent && retryable
  // A dropped response may already have committed. Resolve it by reading
  // the existing order ID, never by repeating the purchase automatically.
  useEffect(() => {
    if (uncertain && !order) check()
  }, [uncertain, order, check])
  useEffect(() => {
    if (!quote || order || noNewUnits) return
    const timer = window.setTimeout(() => expire(true), Math.max(0, quote.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [quote, order, noNewUnits])

  function review(choice: Choices, found?: () => void) {
    if (locked.current || busy) return
    dismiss()
    prepare((old) => old && { ...old, sent: false })
    const request: QuoteRequest = {
      ...options(choice),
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
      (quote) => {
        prepare({ quote, key: crypto.randomUUID(), sent: false })
        expire(false)
        found?.()
      },
    )
  }
  function confirm() {
    if (!offer || !counts || noNewUnits || order || busy || locked.current) return
    if (offer.quote.availability?.reason) return
    const { quote, key } = offer
    if (quote.expiresAt <= Date.now()) {
      expire(true)
      return
    }
    const { id, priceVersion, maximumCents, externalUsd } = quote
    locked.current = true
    prepare({ ...offer, sent: true })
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
  return {
    ...{ quote, order, counts, noNewUnits, uncertain, expired: expired && !uncertain },
    ...{ busy, error, dismiss, review, confirm },
  }
}

function OrderDialog(props: OrderProps & { close: () => void; results?: boolean }) {
  const { rows, tracking, simulated, check, close, validUntil, results = false } = props
  const { t, site, locale, path } = usePage()
  const mixed = new Set(rows.map((row) => row.market + '/' + row.language)).size > 1
  const tracked = rows.every((row) => row.tracked)
  const initial: Measurement = tracking && tracked ? 'tracking' : mixed || results ? 'serp' : 'metrics'
  const [choice, choose] = useState<Choices>({
    kind: initial,
    depth: 10,
    fresh: initial === 'tracking',
  })
  const [stage, enter] = useState(0)
  const [scheduling, schedule] = useState(false)
  const state = useOrder(props)
  const { quote, order, noNewUnits, uncertain, expired, busy, error } = state
  const invalid = rows.some((row) => row.location !== null)
    ? 'koLocation'
    : choice.kind === 'metrics' && mixed
      ? 'koMixed'
      : null
  const { kind, depth, fresh } = options(choice)
  // Back in the choice the price stays with the settings it was made for.
  const fits = quote?.kind === kind && quote.depth === depth && quote.fresh === fresh
  const refused = quote?.availability?.reason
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
  if (order)
    return (
      <Dialog title={t('koRequest')} closeLabel={t('close')} close={close} settled>
        <div className="ko-sheet stack">
          <OrderSummary order={order} />
          <div className="actions end">
            <Button onClick={close}>{t('close')}</Button>
          </div>
        </div>
      </Dialog>
    )

  function failure() {
    if (!error) return null
    const code = error instanceof RequestError ? error.code : undefined
    const issue = uncertain
      ? 'koUncertain'
      : code === 'conflict'
        ? 'koStale'
        : code === 'limit_reached'
          ? 'koLimit'
          : errorLabel(error)
    return (
      <OwnLimit error={error}>
        <Notice alert tone="amber" title={t(issue)} />
      </OwnLimit>
    )
  }
  // One thing at a time: what failed, what ran out or what the budget does not cover.
  function obstacle() {
    if (error) return failure()
    if (expired) return <Notice alert tone="amber" title={t('koExpired')} />
    if (!quote || !refused) return null
    const money = refused === 'balance' || refused === 'limit'
    return (
      <OwnLimit
        needed={money ? (quote.availability?.budget?.maximumCents ?? quote.maximumCents) : undefined}
        available={quote.availability?.availableCents}
      >
        <Notice tone="amber" title={t(refusals[refused])} />
      </OwnLimit>
    )
  }
  function finish() {
    if (noNewUnits) return { label: t('close'), icon: 'done' as const, run: close }
    if (!uncertain && (expired || error || refused))
      return { label: t('ppRenew'), icon: 'refresh' as const, run: () => state.review(choice) }
    return { label: purchase(), icon: 'refresh' as const, run: state.confirm }
  }
  function purchase() {
    if (uncertain) return t('koRetry')
    if (simulated) return t('koConfirmTest')
    if (quote && quote.maximumCents > 0)
      return t(quote.channel === 'connect' ? 'cnBuyFor' : 'koCharge', {
        price: euro(quote.maximumCents, locale),
      })
    return t(quote?.channel === 'selfhost' ? 'koConfirmExternal' : 'koConfirmFree')
  }
  function other() {
    if (uncertain) return { label: t('koCheck'), run: check }
    if (stage && trackingQuote && !planIssue && validUntil && !expired)
      return { label: t('rcSchedule'), run: () => schedule(true) }
    return undefined
  }
  const selection = <Selection rows={rows} kind={choice.kind} quote={fits ? quote : undefined} />
  return (
    <StepDialog
      title={t('koRequest')}
      close={close}
      closeLabel={t('close')}
      wide
      busy={busy}
      start={stage}
      turned={(step) => {
        if (!step) state.dismiss()
        enter(step)
      }}
      steps={[
        {
          id: 'choice',
          label: t('koStepChoice'),
          ready: !invalid,
          next: { label: t('koReview'), run: (go) => state.review(choice, go) },
          content: (
            <>
              <Options
                tracked={tracked}
                value={choice}
                invalid={invalid}
                choose={(value) => {
                  state.dismiss()
                  choose(value)
                }}
              />
              {selection}
              {!stage && failure()}
            </>
          ),
        },
        {
          id: 'cost',
          label: t('koStepCost'),
          // A purchase that may have gone through is settled before anything else is chosen.
          closed: uncertain,
          content: quote && (
            <div className="stack compact ln-cost">
              {noNewUnits ? (
                <>
                  <Notice
                    icon={state.counts?.pending ? 'clock' : 'done'}
                    tone={state.counts?.pending ? 'blue' : 'teal'}
                    title={t(state.counts?.pending ? 'koPendingOnly' : 'koAllCurrent')}
                  />
                  {selection}
                </>
              ) : (
                <OrderCost quote={quote} rows={rows} hint={planIssue && t(planIssue)}>
                  {stage ? obstacle() : null}
                </OrderCost>
              )}
            </div>
          ),
        },
      ]}
      finish={finish()}
      other={other()}
    />
  )
}
