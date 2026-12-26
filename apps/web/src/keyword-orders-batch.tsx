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
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import type { OrderAccess } from './keyword-orders.tsx'
import { quoteCounts } from './keyword-orders-review.tsx'
import { unitPrice, usdCeiling } from './order-money.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import { offerBudget, offerPrice } from './rankings-measure.tsx'
import { remainingQuotes } from './rankings-price.ts'
import { OwnLimit } from './team-spending-request.tsx'

type Offer = { batch: BatchQuote; key: string }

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
  const [result, record] = useState<BatchOrders>()
  if (!status.allowed) return null
  const simulated = status.data?.simulated === true
  function review() {
    prepare(undefined)
    record(undefined)
    const request: BatchQuoteRequest = { kind: 'metrics', depth: null, fresh: false, selection }
    command.run(
      async () => checkedBatch(await client.keywordQuoteBatch(request), site, simulated),
      (batch) => prepare({ batch, key: crypto.randomUUID() }),
    )
  }
  // Repeating the confirmation keeps the key, so no order is ever bought twice.
  function buy({ batch, key }: Offer) {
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
        onClick={review}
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
                uncertain={command.retryable}
                buy={() => buy(offer)}
                renew={review}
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
                  <Button variant="primary" disabled={command.pending} onClick={review}>
                    {t('kbRest')}
                  </Button>
                </div>
              </>
            )}
            {command.error !== undefined && (
              <div className="kd-buy-body">{command.problemIn(() => prepare(undefined))}</div>
            )}
          </div>
        </Dialog>
      )}
    </>
  )
}

// What the preview shows: price, payer and what stands in the way.
export function useBatch(batch: BatchQuote) {
  const { t, locale, linked, site } = usePage()
  const { quotes, pending, unsuited, left } = batch
  const [first] = quotes
  const totals = remainingQuotes(quotes)
  const operator = totals.operatorCost
  const own = linked ? undefined : (operator ?? undefined)
  const needed = operator ? operator.cents : totals.maximumCents
  const available = first?.availability?.availableCents
  // Each order is covered on its own. Together they may still exceed the money left.
  const short = available != null && needed !== null && needed > available
  const refused = quotes.flatMap((quote) => quote.availability?.reason ?? [])
  const reason = refused[0] ?? (short ? ('balance' as const) : undefined)
  const money = (value: string) => unitPrice(value, locale, own ? 'USD' : '€')
  const breakdown = linked ? undefined : first?.breakdown
  function payer() {
    if (linked) return t('cnBalanceAt')
    if (own) return t('ppOwnAccess')
    return first?.channel === 'connect'
      ? t('koConnectedPayer')
      : t('ppBalanceOf', { name: site.organization })
  }
  return {
    own,
    needed,
    available,
    reason,
    payer: payer(),
    price: offerPrice(totals, linked, locale, t),
    budget: offerBudget(totals),
    // Without a known amount in the currency of the payer nothing may be confirmed.
    unpriced: linked && needed === null,
    fees: breakdown && t('kbUnits', { base: money(breakdown.request), unit: money(breakdown.lookup) }),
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
  uncertain,
  buy,
  renew,
  close,
}: {
  batch: BatchQuote
  simulated: boolean
  pending: boolean
  uncertain: boolean
  buy: () => void
  renew: () => void
  close: () => void
}) {
  const { t, locale, linked } = usePage()
  const { quotes, keywords, reused } = batch
  const offer = useBatch(batch)
  const { own, price, reason, unpriced, notes } = offer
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
              amount: own ? usdCeiling(own.usd, locale) : price,
            },
          ]}
          reused={reused > 0 ? { label: t('ppReused', { count: reused }) } : undefined}
          payer={offer.payer}
          available={linked ? undefined : offer.available}
          supplier={own && { maximumUsd: own.usd, budget: offer.budget }}
          expiresAt={batch.expiresAt}
          blocked={!!reason || unpriced}
          note={offer.fees}
        />
        {notes && <p className="sub">{notes}</p>}
        {unpriced && !reason && <Notice tone="amber" title={t('ppUnpriced')} />}
        {reason && (
          <OwnLimit
            needed={reason === 'balance' || reason === 'limit' ? (offer.needed ?? undefined) : undefined}
            available={offer.available}
          >
            <Notice tone="amber" title={t(refusals[reason])} />
          </OwnLimit>
        )}
        {uncertain && <Notice tone="amber" title={t('koUncertain')} />}
      </div>
      <div className="actions end">
        <Button onClick={close}>{t('cancel')}</Button>
        {!reason && (
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'refresh'}
            disabled={pending}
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
    return own ? t('koConfirmExternal') : t('koCharge', { price })
  }
}
export const refusals = {
  balance: 'koNoBalance',
  limit: 'koNoBudget',
  capacity: 'koNoCapacity',
  overlap: 'koOverlap',
} as const
