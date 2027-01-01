import { OperationId } from '@crawlfoundry/contracts/access'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { MarketOffers, MarketSelection } from '@crawlfoundry/contracts/market-library'
import type { MarketOrder, MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { Badge, Button, Loading, Notice } from '@crawlfoundry/ui'
import { api, RequestError } from './api.ts'
import { limitOf } from './budget-data.ts'
import { Hint } from './budget-parts.tsx'
import { displayDate, usePage } from './context.ts'
import { type useCommand, useSiteQuery } from './feature-state.tsx'
import { useOrderUpdates } from './keyword-orders.tsx'
import { marketReceipt } from './market-library-data.ts'
import { BudgetAmounts, euro, invoiceOf, Price, SupplierAmount } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { MarketRows, validRows } from './market-series-rows.tsx'
import {
  reportHints,
  reportNames,
  rowLimit,
  sameReport,
  type ReportRequest,
} from './market-report-data.ts'

type Actions = { finish: (id: string) => void; busy: boolean }
type Props = Actions & {
  freeOption: boolean
  selection: MarketSelection
  // An optional module. Each one has its own quote and consent.
  report?: ReportRequest | undefined
  purchase: NonNullable<MarketOffers['purchase']>
  run: ReturnType<typeof useCommand>['run']
  accepted: (quote: MarketQuote) => void
  retryQuote?: MarketQuote
  check: () => void
  // Closes the window that holds nothing but this purchase.
  close?: () => void
}

const states = {
  queued: ['koQueued', 'neutral'],
  checking: ['mlChecking', 'blue'],
  complete: ['koCompleted', 'teal'],
  failed: ['koFailed', 'red'],
  unresolved: ['koUnresolved', 'amber'],
  cancelled: ['koCancelled', 'neutral'],
} as const

function DirectReceipt({ order, exact }: { order: MarketOrder; exact: boolean }) {
  const { t, locale } = usePage()
  const { state, externalUsd, actualUsd, chargedCents } = order
  if (externalUsd === undefined) return null
  const missing = t(state === 'checking' || state === 'queued' ? 'koOpenAmount' : 'odNoAmount')
  return (
    <>
      <dl className="confirmation">
        {order.budget ? (
          <BudgetAmounts
            budget={order.budget}
            usd={externalUsd}
            actualUsd={actualUsd}
            missing={missing}
          />
        ) : (
          <>
            <dt>{t('odEstimate')}</dt>
            <dd>
              <SupplierAmount value={externalUsd} cents={order.maximumCents} maximum />
            </dd>
            <dt>{t('odExternal')}</dt>
            <dd>
              <strong>
                {actualUsd == null ? missing : <SupplierAmount value={actualUsd} cents={chargedCents} />}
              </strong>
            </dd>
            <dt>{t('odBudgetUsed')}</dt>
            <dd>{chargedCents === null ? missing : euro(chargedCents, locale)}</dd>
          </>
        )}
      </dl>
      {state === 'failed' && actualUsd && /[1-9]/.test(actualUsd) && (
        <Notice tone="amber" title={t('odChargedWithoutData')} />
      )}
      <p className="sub">{t(exact ? 'odBudgetNote' : 'odDirect')}</p>
    </>
  )
}

export function OrderSummary({
  order,
  finish,
  busy,
  exact,
  locked = false,
}: Actions & { order: MarketOrder; exact?: boolean; locked?: boolean }) {
  const { t, locale } = usePage()
  const { state, documentId, chargedCents } = order
  const [label, tone] = states[state]
  return (
    <article className="ko-summary" aria-live="polite">
      <div className="feature-row split">
        <strong>
          {t(exact ? 'odReceipt' : 'mlLastOrder')}
          {order.report && ' · ' + t(reportNames[order.report.type])}
        </strong>
        <Badge tone={tone}>{t(label)}</Badge>
        {order.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      </div>
      <div className="sub">
        {displayDate(order.acceptedAt, locale)}
        {!order.budget && (
          <>
            {' '}
            · {t(order.externalUsd === undefined ? 'koPrice' : 'odBudgetHeld')}{' '}
            {euro(order.maximumCents, locale)}
          </>
        )}
      </div>
      {order.externalUsd !== undefined ? (
        <DirectReceipt order={order} exact={!!exact} />
      ) : (
        <>
          <strong>
            {state === 'cancelled' && chargedCents !== null
              ? chargedCents === 0
                ? t('koNothingCharged')
                : t('koChargedAmount', { amount: euro(chargedCents, locale) })
              : chargedCents === null
                ? t('koOpenAmount')
                : t('koBilled') + ' · ' + euro(chargedCents, locale)}
          </strong>
          {!order.simulated && order.payer && (
            <p className="sub">
              {exact
                ? t('mlDirectBilling', undefined, order.payer)
                : t(
                    order.payer === 'wallet'
                      ? 'koCloud'
                      : order.payer === 'connect'
                        ? 'koConnect'
                        : 'odDirect',
                  )}
            </p>
          )}
        </>
      )}
      {state === 'unresolved' && <p>{t('mlUnresolved')}</p>}
      {state === 'complete' && !documentId && <p>{t('mkUnavailable')}</p>}
      <details>
        <summary>{t('koOrderId')}</summary>
        <code>{order.id}</code>
      </details>
      {state === 'complete' &&
        documentId &&
        (locked ? (
          <p className="sub">{t('odModuleBlocked')}</p>
        ) : (
          <Button icon="folder" disabled={busy} onClick={() => finish(documentId)}>
            {t('mlResult')}
          </Button>
        ))}
    </article>
  )
}

type Recovery = Pick<Props, 'selection' | 'report' | 'finish' | 'busy' | 'run' | 'check'> & {
  quote: MarketQuote
  purchase: Props['purchase'] | undefined
  clear: () => void
}

export function RecoverPurchase({ quote, purchase, clear, ...props }: Recovery) {
  const { data, site, t, feed } = usePage()
  const { selection, check, busy, finish } = props
  const { session } = data.identity
  const { view } = data
  const { workspaceId } = site
  const receipt = useSiteQuery(['market-receipt', session, view, quote.id], async (signal) => {
    if (!view) throw new RequestError('forbidden')
    const page = await api.orders(
      session,
      { view, workspaceId, kind: quote.kind, receipt: OperationId.parse(quote.id) },
      signal,
    )
    const result = marketReceipt(page, workspaceId, selection, quote)
    if (result === undefined) throw new RequestError('proxy')
    return result
  })
  const { refetch } = receipt
  useEffect(() => {
    if (!view || !(receipt.error instanceof RequestError)) return
    if (receipt.error.code === 'conflict') feed.refresh()
    if (receipt.error.code === 'unauthorized' || receipt.error.code === 'forbidden') feed.restart()
  }, [feed, view, receipt.error])
  const verify = useCallback(() => {
    refetch({ cancelRefetch: false }).catch(() => undefined)
    check()
  }, [refetch, check])
  const order = receipt.isSuccess ? receipt.data : undefined
  const active = order?.state === 'queued' || order?.state === 'checking'
  useOrderUpdates(active, verify)
  const [expired, expire] = useState(() => Date.now() >= quote.expiresAt)
  useEffect(() => {
    if (expired || order) return
    const timer = window.setTimeout(
      () => {
        expire(true)
        verify()
      },
      Math.max(0, quote.expiresAt - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [expired, order, quote.expiresAt, verify])
  const available =
    purchase?.host === quote.host &&
    purchase.simulated === quote.simulated &&
    !purchase.unavailable &&
    !!purchase.direct === !!quote.pricing
  const checking = busy || receipt.isFetching
  const retryable = order === null && !expired && available
  const finished = order ? !active : order === null && receipt.dataUpdatedAt >= quote.expiresAt
  return (
    <div className="stack compact">
      {order ? (
        <OrderSummary order={order} finish={finish} busy={busy} exact />
      ) : (
        <>
          {receipt.isLoading ? (
            <Loading label={t('mlChecking')} />
          ) : (
            <Notice tone="blue" title={t(order === null ? 'mlNoReceipt' : 'mlCheckReceipt')} />
          )}
          <code>{quote.id}</code>
          <Button icon="refresh" disabled={checking} onClick={verify}>
            {t('mlCheckStatus')}
          </Button>
          {retryable && (
            <>
              <p className="sub">{t('mlSameRequest')}</p>
              <MarketPurchase
                {...props}
                busy={checking}
                freeOption={false}
                purchase={purchase}
                retryQuote={quote}
                accepted={verify}
              />
            </>
          )}
          {expired && <p className="sub">{t('koExpired')}</p>}
        </>
      )}
      {finished && (
        <Button variant="ghost" disabled={checking} onClick={clear}>
          {t('mlReturn')}
        </Button>
      )}
    </div>
  )
}

export function MarketPurchase({
  freeOption,
  selection,
  purchase,
  busy,
  run,
  check,
  accepted,
  retryQuote,
  finish,
  report,
  close,
}: Props) {
  const { client, site, t, locale, feed, generation } = usePage()
  const [quote, show] = useState<MarketQuote | undefined>(retryQuote)
  const [expired, expire] = useState(false)
  const [refresh, setRefresh] = useState(false)
  const [rows, setRows] = useState('')
  // A replay keeps the confirmed row count. Totals always return one row.
  const max = retryQuote ? undefined : rowLimit(report?.type, purchase.maxRows)
  const choice = max !== undefined && max > 1 ? max : undefined
  const invalid = choice !== undefined && !validRows(rows, choice)
  const requested = choice !== undefined && rows ? Number(rows) : undefined
  useEffect(() => {
    if (retryQuote || !quote || quote.pending || quote.documentId) return
    const timer = window.setTimeout(() => expire(true), Math.max(0, quote.expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [quote, retryQuote])

  function review(fresh: boolean) {
    if (busy || purchase.unavailable || invalid) return
    show(undefined)
    expire(false)
    setRefresh(fresh)
    run(
      async () => {
        const value = await client.quoteMarket({
          selection,
          refresh: fresh,
          ...(report && { report }),
          ...(requested !== undefined && { rows: requested }),
        })
        if (
          value.domain !== selection.domain ||
          value.kind !== selection.kind ||
          value.host !== purchase.host ||
          value.simulated !== purchase.simulated ||
          !sameReport(value.report, report) ||
          // Free reuse may hold more rows. A price may never cover more than requested.
          (requested !== undefined && value.maximumCents > 0 && value.rows > requested) ||
          (value.maximumCents > 0 && !!value.pricing !== !!purchase.direct)
        )
          throw new RequestError('forbidden')
        return value
      },
      (value) => {
        show(value)
        if (value.pending) check()
      },
    )
  }

  const documentId = quote?.documentId
  const short = quote && quote.availableCents < quote.maximumCents
  // A rest this person may not see. The figure then only says whether it is enough.
  const hidden = quote?.limit?.remainingCents === null
  function confirm() {
    if (feed.getSnapshot().generation !== generation || purchase.unavailable) return
    if (!quote || busy || short || quote.pending || documentId || expired || !quote.maximumCents) return
    if (quote.expiresAt <= Date.now()) return expire(true)
    const { id, priceVersion, maximumCents } = quote
    if (!retryQuote) show(undefined)
    run(
      async () => {
        try {
          const result = await client.buyMarket({
            id,
            priceVersion,
            maximumCents,
            confirmed: true,
            ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
          })
          if (
            result.id !== id ||
            result.kind !== selection.kind ||
            result.domain !== selection.domain ||
            result.simulated !== purchase.simulated ||
            (quote.payer !== undefined && result.payer !== quote.payer) ||
            !sameReport(result.report, report) ||
            result.maximumCents !== maximumCents ||
            result.externalUsd !== quote.pricing?.externalUsd
          )
            throw new RequestError('proxy')
        } catch (error) {
          // A lost response may follow a commit. Only the user may replay this exact confirmation.
          if (
            error instanceof RequestError &&
            !['network', 'unavailable', 'proxy', 'internal_error'].includes(error.code)
          )
            throw error
        }
      },
      () => {
        accepted(quote)
        check()
      },
    )
  }

  // In a window of its own the way on stands at the foot beside the way out.
  const foot = (button: ReactNode) =>
    close ? (
      <div className="actions end">
        <Button disabled={busy} onClick={close}>
          {t('cancel')}
        </Button>
        {button}
      </div>
    ) : (
      button
    )
  const reviewButton = (fresh: boolean) =>
    foot(
      <Button
        variant={close && !documentId ? 'primary' : 'plain'}
        disabled={busy || invalid}
        onClick={() => review(fresh)}
      >
        {t(fresh ? 'mlRefreshPrice' : 'koReview')}
      </Button>,
    )
  const coverage = report ? (
    <p className="sub">
      {t(reportHints[report.type], { rival: report.rival ?? '', domain: selection.domain })}
    </p>
  ) : (
    purchase.direct && (
      <p className="sub">{t(selection.kind === 'domainSnapshot' ? 'mlCountryRanks' : 'mlAllLinks')}</p>
    )
  )
  const limit = choice !== undefined && (
    <MarketRows
      max={choice}
      value={rows}
      disabled={busy}
      change={(value) => {
        setRows(value)
        show(undefined)
        expire(false)
      }}
    />
  )
  if (purchase.unavailable) {
    const reasons = {
      period: 'mlToday',
      device: 'mlDesktop',
      area: 'mlNoArea',
      domain: 'mlNoWww',
    } as const
    return <Notice tone="amber" title={t(reasons[purchase.unavailable])} description={coverage} />
  }
  if (!quote)
    return (
      <div className="stack compact">
        {coverage}
        {limit}
        <p className="sub">{t(freeOption ? 'mlAlternative' : 'mlPreview')}</p>
        {reviewButton(freeOption)}
      </div>
    )
  if (quote.pending)
    return (
      <Notice
        title={t('mlPending')}
        action={
          <Button icon="refresh" disabled={busy} onClick={check}>
            {t('mlCheckStatus')}
          </Button>
        }
      />
    )
  if (documentId)
    return (
      <div className="stack compact">
        <strong>{t('mlReuseFree')}</strong>
        {quote.kind === 'marketLinks' && quote.globalLinks && (
          <p className="sub">{t('mlGlobalScope')}</p>
        )}
        <Button icon="folder" disabled={busy} onClick={() => finish(documentId)}>
          {t('mlOpen')}
        </Button>
        <p className="sub">{t('mlRefreshCost')}</p>
        {reviewButton(true)}
      </div>
    )
  const price = euro(quote.maximumCents, locale)
  const { pricing } = quote
  const payer = quote.payer ?? (pricing ? 'supplier' : undefined)
  function renderConfirmation(quote: MarketQuote) {
    return expired || short ? (
      <>
        <OwnLimit
          needed={expired ? undefined : quote.maximumCents}
          available={hidden ? null : quote.availableCents}
          limit={limitOf([quote])}
          raised={() => review(refresh)}
        >
          <Notice
            tone="amber"
            title={t(expired ? 'koExpired' : quote.simulated ? 'koLimit' : 'mlOverBudget')}
          />
        </OwnLimit>
        {!retryQuote && reviewButton(refresh)}
      </>
    ) : (
      <>
        <OwnLimit fits needed={quote.maximumCents} />
        {pricing ? (
          <p>{t('mlNativeConsent', undefined, payer)}</p>
        ) : (
          !quote.simulated && <p>{t('mlConsent', { host: quote.host }, payer)}</p>
        )}
        {foot(
          <Button
            review={price}
            variant={close ? 'primary' : 'plain'}
            icon="check"
            disabled={busy || !quote.maximumCents}
            onClick={confirm}
          >
            {t(retryQuote ? 'mlReplay' : quote.simulated ? 'mlTestBuy' : 'mlBuy', { price })}
          </Button>,
        )}
      </>
    )
  }

  return (
    <div className="stack compact">
      <div className="feature-row split">
        <strong>
          {report
            ? t('mrModule', { name: t(reportNames[report.type]) })
            : t(quote.kind === 'domainSnapshot' ? 'mlOneDomain' : 'mlOneLinks')}
        </strong>
        {refresh && <Badge tone="neutral">{t('mlRefresh')}</Badge>}
        {quote.simulated && <Badge tone="blue">{t('koSimulated')}</Badge>}
      </div>
      <p className="sub">{t('mlRows', { count: quote.rows, site: quote.domain })}</p>
      {coverage}
      {limit}
      <dl className="confirmation">
        <dt>{t('koPrice')}</dt>
        <dd>
          <strong>
            <Price invoice={pricing && invoiceOf(pricing, quote.rows)}>{price}</Price>
          </strong>
        </dd>
        <dt>{t('mlBalance')}</dt>
        <dd>
          <bdi>{site.organization}</bdi> ·{' '}
          {hidden ? <Hint tip={t('buHidden')}>–</Hint> : euro(quote.availableCents, locale)}
        </dd>
        <dt>{t('koValid')}</dt>
        <dd>{displayDate(quote.expiresAt, locale)}</dd>
      </dl>
      <p className="sub">
        {pricing
          ? t('mlUsdBilling', undefined, payer)
          : quote.simulated
            ? t('mlTestBudget', { host: quote.host })
            : t('mlDirectBilling', undefined, payer)}
      </p>
      {renderConfirmation(quote)}
    </div>
  )
}
