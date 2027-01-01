import { useState } from 'react'
import { Loading, Notice, Segments, StepDialog } from '@crawlfoundry/ui'
import { Cents } from '@crawlfoundry/contracts/access'
import { supplierNames, type DataSupplier } from '@crawlfoundry/contracts/data-suppliers'
import type {
  DiscoveryPreview,
  QuoteDiscovery,
  RunSummary,
} from '@crawlfoundry/contracts/keyword-discovery'
import { RequestError } from './api-response.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { blockedPrice, useDiscoveryCheckout } from './keyword-discovery-checkout.ts'
import { usePrice, useRefresh, type Discovery } from './keyword-discovery-data.ts'
import { discoveryProducts } from './keyword-discovery-scope.tsx'
import { decimal, euro } from './order-money.tsx'
import { PurchaseFacts } from './purchase-preview.tsx'

export type Choice = DataSupplier | 'both'
type Selector = { value: Choice; change: (choice: Choice) => void; busy: boolean }
export function SupplierChoice({ value, change, busy }: Selector) {
  const { t } = usePage()
  return (
    <Segments<Choice>
      label={t('kdSource')}
      value={value}
      change={change}
      options={(['dataforseo', 'seranking', 'both'] as const).map((value) => ({
        value,
        label: value === 'both' ? t('kdBoth') : supplierNames[value],
        blocked: busy,
      }))}
    />
  )
}

type Related = Extract<QuoteDiscovery, { kind: 'related' }>
type Comparison = NonNullable<DiscoveryPreview['comparison']>
type Offer = { request: Related; price: DiscoveryPreview }
type Checkout = ReturnType<typeof useDiscoveryCheckout>

function usePart(
  discovery: Discovery,
  run: RunSummary,
  request: Related,
  comparison: Comparison,
  supplier: DataSupplier,
) {
  const { rowCap, keys, seeds } = comparison
  const draft: Related | undefined = rowCap
    ? {
        kind: 'related',
        supplier,
        modes: request.modes,
        rowCap,
        ...(request.limit && { limit: request.limit }),
        ...(keys ? { keys } : { seeds }),
      }
    : undefined
  const query = usePrice(discovery, run, draft)
  return { query, offer: draft && query.data ? { request: draft, price: query.data } : undefined }
}

function Prices({ offers, maximum, skipped }: { offers: Offer[]; maximum: number; skipped: number }) {
  const { t, locale } = usePage()
  const remaining = offers.flatMap(({ price }) => price.budget.remainingCents ?? [])
  return (
    <PurchaseFacts
      currency="EUR"
      payer={t('kdOperatorCost', undefined, 'supplier')}
      available={remaining.length === offers.length ? Math.min(...remaining) : null}
      limit={offers.find(({ price }) => price.limit?.remainingCents === null)?.price.limit}
      expiresAt={Math.min(...offers.map(({ price }) => price.expiresAt))}
      lines={offers.map(({ request, price }, i) => {
        const { lines, eurPerUsd, inProgress = 0, emptyCents } = price
        const reused = price.reused - inProgress
        const hint = [
          supplierNames[request.supplier!],
          ...lines.map(
            ({ id, quantity, unitPrice, currency }) =>
              t(
                request.modes.includes('questions')
                  ? 'kdGoogleQuestions'
                  : (discoveryProducts[id.split(':')[0] ?? ''] ?? 'kdRelated'),
              ) +
              ' · ' +
              t(id.endsWith(':row') ? 'kdPriceRows' : 'kdPriceRequests', { count: quantity }) +
              ' × ' +
              decimal(unitPrice, locale) +
              ' ' +
              currency,
          ),
          ...(eurPerUsd ? ['1 USD = ' + decimal(eurPerUsd, locale) + ' EUR'] : []),
          t('kdTariff', { number: price.priceVersion }),
        ].join('\n')
        return {
          label: t('kdPart', { number: i + 1 }),
          quantity: price.purchased || undefined,
          amount: euro(price.maximumCents, locale),
          upTo: price.purchased > 0,
          hint,
          note: [
            ...(inProgress ? [t('kdSourceRunningTerms', { count: inProgress })] : []),
            ...(reused ? [t('kdFreeTerms', { count: reused })] : []),
            ...(emptyCents !== undefined
              ? [t(emptyCents ? 'kdEmptyCost' : 'kdEmptyFree', { price: euro(emptyCents, locale) })]
              : []),
          ].join(' · '),
        }
      })}
      note={skipped ? t('kdScopeLeft', { count: skipped }) : undefined}
    >
      <strong>{t('kdTotalMaximum', { price: euro(maximum, locale) })}</strong>
    </PurchaseFacts>
  )
}

export function BothSuppliers({
  comparison,
  discovery,
  run,
  request,
  unsent,
  title,
  close,
  change,
  track,
  retry,
  reused,
}: {
  comparison: Comparison
  discovery: Discovery
  run: RunSummary
  request: Related
  unsent: number
  title: string
  close: () => void
  change: Selector['change']
  track: (id: string) => void
  retry: Checkout['retry']
  reused: () => void
}) {
  const { t, locale } = usePage()
  const refresh = useRefresh(discovery)
  const first = usePart(discovery, run, request, comparison, 'dataforseo')
  const second = usePart(discovery, run, request, comparison, 'seranking')
  const { buy, busy } = useDiscoveryCheckout(discovery, run, request, retry)
  const [failure, fail] = useState<{ error: unknown; partial: boolean }>()
  const [sending, send] = useState(false)
  const offers = first.offer && second.offer ? [first.offer, second.offer] : []
  const maximum = Cents.parse(offers.reduce((sum, { price }) => sum + price.maximumCents, 0))
  const pending = offers.some(({ price }) => price.blocked === 'pending')
  const blocked = offers.some(({ price }) => blockedPrice({ ...price, maximumCents: maximum }))
  const rows = offers.reduce((sum, { price }) => sum + price.purchased, 0)
  const full = offers.some(({ price }) => !!price.omitted || rows > (price.availableRows ?? Infinity))
  const ready = !!offers.length && !blocked && !full && !failure && !sending
  async function confirm() {
    if (!ready) return
    send(true)
    let placed = false
    try {
      for (const { request, price } of offers) {
        if (!price.purchased) continue
        if (offers.some((part) => part.price.expiresAt <= Date.now())) throw new RequestError('conflict')
        const order = await buy(request, price, () => Promise.resolve())
        if (!order) throw new RequestError('conflict')
        track(order.id)
        placed = true
      }
      if (placed || offers.some(({ price }) => price.inProgress)) close()
      else reused()
    } catch (error) {
      fail({ partial: placed, error })
      refresh()
    } finally {
      send(false)
    }
  }
  function content() {
    if (failure)
      return (
        <>
          {failure.partial && <Notice tone="amber" title={t('kdFirstPlaced')} />}
          <LoadProblem error={failure.error} />
        </>
      )
    if (!comparison.rowCap || full) return <Notice tone="amber" title={t('kdPairFull')} />
    const problem = [first, second].find(({ query }) => query.isError)
    if (problem) return <LoadProblem priceCheck query={problem.query} />
    if (!offers.length) return <Loading label={t('kdPricing')} />
    if (pending) return <Notice tone="blue" title={t('kdKeywordsPending')} />
    return (
      <>
        <Prices offers={offers} maximum={maximum} skipped={unsent + comparison.skipped} />
        {blocked && (
          <Notice tone="amber" title={t('kdLimitReached', { price: euro(maximum, locale) })} />
        )}
      </>
    )
  }
  return (
    <StepDialog
      title={title}
      close={close}
      closeLabel={t('close')}
      busy={busy || sending}
      firm
      steps={[
        {
          id: 'price',
          label: t('evStepPrice'),
          content: (
            <>
              <SupplierChoice value="both" change={change} busy={busy || sending || !!failure} />
              {content()}
            </>
          ),
        },
      ]}
      finish={{
        label: maximum ? t('kdBuyFor', { price: euro(maximum, locale) }) : t('kdLoadFree'),
        ready,
        none: !ready,
        run: () => {
          confirm().catch(() => undefined)
        },
      }}
    />
  )
}
