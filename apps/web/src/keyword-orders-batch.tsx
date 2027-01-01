import { useState } from 'react'
import { Button, Dialog, Notice } from '@crawlfoundry/ui'
import type { KeywordSelection } from '@crawlfoundry/contracts/keywords'
import type {
  BatchOrders,
  BatchQuote,
  BatchQuoteRequest,
  ConfirmBatch,
} from '@crawlfoundry/contracts/keyword-orders'
import { sumUsd } from '@crawlfoundry/contracts/order-money'
import { errorLabel, RequestError } from './api.ts'
import { fewerOf, limitOf } from './budget-data.ts'
import { LessButton, LessNote } from './budget-raise.tsx'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import type { OrderAccess } from './keyword-orders.tsx'
import { quoteCounts } from './keyword-orders-review.tsx'
import { perThousand, shortPrice } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { offerBudget, offerPrice, remainingQuotes } from './rankings-price.ts'
import { OwnLimit } from './team-spending-request.tsx'

// less: only the first ones of the selection, by an express choice.
type Offer = { batch: BatchQuote; key: string; less?: number | undefined }

// The totals of an offer have to be those of its orders.
export function checkedBatch(
  batch: BatchQuote,
  site: { workspaceId: string; organizationId: string },
  simulated: boolean,
) {
  if (
    batch.workspaceId !== site.workspaceId ||
    batch.quotes.some((q) => q.organizationId !== site.organizationId)
  )
    throw new RequestError('forbidden')
  const totals = remainingQuotes(batch.quotes)
  const usd = batch.externalUsd === null ? null : sumUsd([batch.externalUsd])
  if (
    batch.maximumCents !== totals.maximumCents ||
    batch.keywords !== totals.keywords ||
    usd !== (totals.operatorCost?.usd ?? null) ||
    batch.quotes.some((q) => q.kind !== 'metrics' || q.simulated !== simulated)
  )
    throw new RequestError('conflict')
  return batch
}
export const confirmedBatch = (batch: BatchQuote): ConfirmBatch => ({
  orders: batch.quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
    id,
    priceVersion,
    maximumCents,
    externalUsd,
    confirmed: true,
  })),
  maximumCents: batch.maximumCents,
  externalUsd: batch.externalUsd,
  confirmed: true,
})

// Figures for more than 100 keywords: several orders with one price and one
// confirmation. The server splits the selection, leaves out what is stored or on
// its way and names what stays for the next purchase.
export function BatchOrder({
  status,
  selection,
  disabled,
  done,
}: {
  status: OrderAccess
  selection: KeywordSelection
  disabled: boolean
  done: (message: string) => void
}) {
  const { client, site, t } = usePage()
  const command = useCommand('kw-batch')
  const [offer, prepare] = useState<Offer>()
  const [buying, setBuying] = useState(false)
  const priceFailed = !buying && command.error !== undefined
  const [result, record] = useState<BatchOrders>()
  if (!status.allowed) return null
  const simulated = status.data?.simulated === true
  const ids = selection.kind === 'ids' ? selection.ids : undefined
  function review(less?: number) {
    setBuying(false)
    record(undefined)
    const chosen = ids && less ? { kind: 'ids' as const, ids: ids.slice(0, less) } : selection
    const request: BatchQuoteRequest = {
      ...{ kind: 'metrics', depth: null, fresh: false },
      selection: chosen,
    }
    command.run(
      async () => checkedBatch(await client.keywordQuoteBatch(request), site, simulated),
      (batch) => prepare({ batch, key: crypto.randomUUID(), less }),
    )
  }
  // Repeating the confirmation keeps the key, so no order is ever bought twice.
  function buy({ batch, key }: Offer) {
    if (priceFailed) return
    setBuying(true)
    command.run(
      () => client.confirmKeywordBatch(confirmedBatch(batch), key),
      (value) => {
        status.check()
        if (value.state === 'partial') return record(value)
        prepare(undefined)
        done(t('kbStarted', { count: batch.keywords }))
      },
    )
  }
  return (
    <>
      <Button
        icon={command.pending ? 'loading' : 'refresh'}
        variant={offer ? 'plain' : 'primary'}
        disabled={disabled || command.pending}
        onClick={() => review()}
      >
        {t('koRequest')}
      </Button>
      {(offer || command.error) && (
        <Dialog
          title={t('koRequest')}
          closeLabel={t('close')}
          close={() => {
            prepare(undefined)
            command.clear()
          }}
        >
          <div className="stack kd-buy">
            {offer && !result && (
              <BatchReview
                batch={offer.batch}
                simulated={simulated}
                pending={command.pending}
                priceFailed={priceFailed}
                uncertain={buying && command.retryable}
                buy={() => buy(offer)}
                renew={() => review(offer.less)}
                all={ids?.length}
                less={offer.less}
                choose={review}
                close={() => prepare(undefined)}
              />
            )}
            {result?.state === 'partial' && (
              <>
                <div className="kd-buy-body">
                  <Notice
                    tone="amber"
                    title={t('kbPartial', {
                      done: result.orders.length,
                      total: result.orders.length + result.open.length,
                    })}
                    description={t(errorLabel(new RequestError(result.reason)))}
                  />
                </div>
                <div className="actions end">
                  <Button onClick={() => prepare(undefined)}>{t('close')}</Button>
                  <Button variant="primary" disabled={command.pending} onClick={() => review()}>
                    {t('kbRest')}
                  </Button>
                </div>
              </>
            )}
            {command.error !== undefined && (
              <div className="kd-buy-body">
                {priceFailed ? command.priceProblem : command.problemIn(() => prepare(undefined))}
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

// What the preview shows: price, payer and what stands in the way.
export function useBatch(batch: BatchQuote) {
  const { t, locale, site } = usePage()
  const linked = batch.channel === 'connect'
  const { quotes, pending, unsuited, left } = batch
  const [first] = quotes
  const totals = remainingQuotes(quotes)
  const operator = totals.operatorCost
  const own = linked ? undefined : (operator ?? undefined)
  const needed = operator ? operator.cents : totals.maximumCents
  const available = first?.availability?.availableCents
  // Each order is covered on its own. Together they may still exceed the money left.
  const limited = batch.blocked === 'limit'
  const short = available != null && needed !== null && needed > available
  const refused = quotes.flatMap((quote) => quote.availability?.reason ?? [])
  const reason = refused[0] ?? (limited ? ('limit' as const) : short ? ('balance' as const) : undefined)
  const breakdown = linked ? undefined : first?.breakdown
  return {
    own,
    needed,
    available,
    reason,
    payer: payerText(t, batch.channel, site.organization, first?.simulated),
    price: offerPrice(totals, linked, locale, t, site.eurPerUsd),
    budget: offerBudget(totals),
    // Without a known amount in the currency of the payer nothing may be confirmed.
    unpriced: linked && needed === null,
    // The prices of an own account are dollars and stand in the tip of the amount.
    rates: own && breakdown && { base: breakdown.request, unit: breakdown.lookup },
    fees:
      !own &&
      breakdown &&
      t('kbUnits', {
        base: shortPrice(breakdown.request, locale),
        unit: perThousand(breakdown.lookup, locale),
      }),
    notes: [
      pending > 0 && t('koPendingCount', { count: pending }),
      unsuited > 0 && t('kbUnsuited', { count: unsuited }),
      left > 0 && t('kbLeft', { count: left }),
    ]
      .filter((note) => note !== false)
      .join(' · '),
  }
}

function BatchReview({
  batch,
  simulated,
  pending,
  priceFailed,
  uncertain,
  buy,
  renew,
  all,
  less,
  choose,
  close,
}: {
  batch: BatchQuote
  simulated: boolean
  pending: boolean
  priceFailed: boolean
  uncertain: boolean
  buy: () => void
  renew: () => void
  // The size of a selection made by hand, and how many of it this price is for.
  all: number | undefined
  less: number | undefined
  choose: (count?: number) => void
  close: () => void
}) {
  const { t } = usePage()
  const linked = batch.channel === 'connect'
  const { quotes, keywords, reused } = batch
  const offer = useBatch(batch)
  const { own, price, reason, unpriced, notes } = offer
  const fewer = all && reason === 'limit' ? fewerOf(batch.limit, quotes, offer.needed ?? 0) : 0
  const expired = useExpired(batch.expiresAt ?? 0) && !uncertain
  if (batch.expiresAt === null) {
    const complete = !batch.pending && !batch.unsuited
    return (
      <>
        <div className="kd-buy-body">
          <Notice
            tone={complete ? 'teal' : 'amber'}
            title={t(complete ? 'koAllCurrent' : 'kbNothing')}
            description={notes}
          />
        </div>
        <div className="actions end">
          <Button onClick={close}>{t('close')}</Button>
        </div>
      </>
    )
  }
  return (
    <>
      <div className="kd-buy-body">
        {simulated && <p className="sub">{t('koSimulation')}</p>}
        <PurchasePreview
          icon="refresh"
          title={t('kbLine', { count: keywords })}
          detail={t('kbOrders', { count: quotes.length })}
          total={price}
          totalLabel={t(own ? 'ppProviderCost' : 'ppAtMost')}
          currency={own ? 'USD' : 'EUR'}
          lines={[
            {
              label: t('koMetrics'),
              quantity: quotes.reduce((sum, quote) => sum + quoteCounts(quote).units, 0),
              ...(own ? { usd: own.usd, ...offer.rates } : { amount: price }),
            },
          ]}
          reused={reused > 0 ? { label: t('ppReused', { count: reused }) } : undefined}
          payer={offer.payer}
          available={linked ? undefined : offer.available}
          limit={linked ? undefined : batch.limit}
          supplier={own && { maximumUsd: own.usd, budget: offer.budget }}
          expiresAt={batch.expiresAt}
          blocked={!!reason || unpriced}
          note={[offer.fees, notes].filter(Boolean).join(' ')}
        />
        {unpriced && !reason && <Notice tone="amber" title={t('ppUnpriced')} />}
        {less && all && !reason ? (
          <LessNote count={less} all={all} back={() => choose()} />
        ) : (
          <BatchShort batch={batch} offer={offer} raised={renew} />
        )}
        {uncertain && <Notice tone="amber" title={t('koUncertain')} />}
      </div>
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        <LessButton count={fewer} choose={() => choose(fewer)} disabled={pending} />
        {(!reason || reason === 'limit') && (
          <Button
            review={confirmLabel() + ':' + price}
            variant={reason ? 'plain' : 'primary'}
            icon={pending ? 'loading' : 'refresh'}
            disabled={pending || priceFailed || !!reason}
            onClick={expired || unpriced ? renew : buy}
          >
            {confirmLabel()}
          </Button>
        )}
      </div>
    </>
  )
  function confirmLabel() {
    if (expired || unpriced) return t('ppRenew')
    if (uncertain) return t('koRetry')
    if (simulated) return t('koConfirmTest')
    return own ? t('koConfirmExternal', undefined, 'supplier') : t('koCharge', { price })
  }
}
// What keeps this price from being paid. Later the same place says that a raised limit is enough.
export function BatchShort({
  batch,
  offer: { needed, available, reason },
  raised,
}: {
  batch: Pick<BatchQuote, 'limit' | 'blocked'>
  offer: Pick<ReturnType<typeof useBatch>, 'needed' | 'available' | 'reason'>
  raised: () => void
}) {
  const { t } = usePage()
  const money = reason === undefined || reason === 'balance' || reason === 'limit'
  const { limit } = batch
  return (
    <OwnLimit
      needed={money ? (needed ?? undefined) : undefined}
      available={available}
      fits={!reason}
      limit={
        reason === 'limit' ? limitOf([{ maximumCents: needed ?? 0, limit, blocked: reason }]) : undefined
      }
      raised={raised}
    >
      {reason && <Notice tone="amber" title={t(refusals[reason])} />}
    </OwnLimit>
  )
}
export const refusals = {
  balance: 'koNoBalance',
  limit: 'koNoBudget',
  capacity: 'koNoCapacity',
  overlap: 'koOverlap',
} as const
