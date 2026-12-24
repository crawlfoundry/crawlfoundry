import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Notice } from '@crawlfoundry/ui'
import type { Site } from '@crawlfoundry/contracts/access'
import type { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type {
  ExportQuery,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
} from '@crawlfoundry/contracts/rankings'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useKeywordOrders, useOrderUpdates } from './keyword-orders.tsx'
import { matches, quoteCounts } from './keyword-orders-review.tsx'
import { useExpired } from './evidence.tsx'
import { SetupDialog, ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import { cost, euro, usdCeiling } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { Label } from './messages.ts'
import { usePurchasePreference, type QuietPurchase } from './purchase-preference.ts'
import { lineLabels, PurchasePreview } from './purchase-preview.tsx'
import type { Rankings } from './rankings-data.ts'
import {
  matchesOperator,
  matchesPrice,
  offerLines,
  priceKey,
  remainingQuotes,
  type Depth,
  type Operator,
  type Preview,
  type Versions,
} from './rankings-price.ts'

export type { Depth }
type ApprovedPreview = Preview & { quiet: QuietPurchase }
type Offer = MeasureQuotes & {
  depth: Depth
  retry: boolean
  scope: string
  uncertain?: boolean
  // Asks for a new price of the same selection.
  renew: () => void
}
const offerCents = ({
  operatorCost,
  maximumCents,
}: Pick<MeasureQuotes, 'operatorCost' | 'maximumCents'>) =>
  operatorCost ? operatorCost.cents : maximumCents
// A shown price. about: provider cost of the own access, an estimate in euro.
export type Price = { cents: number; about: boolean }
const busyStates = ['queued', 'running', 'waiting']
const limit = 100

export function priceText(
  price: Price,
  locale: Parameters<typeof euro>[1],
  t: (key: Label, values?: Record<string, string | number>) => string,
) {
  const text = cost(price.cents, locale)
  return price.about && price.cents ? t('rkAbout', { price: text }) : text
}
const rated = (value: string, rate: string) => Math.ceil(Number(value) * Number(rate) * 100 - 1e-6)
// Provider cost of one order in euro cents: used when known, else the reserved maximum.
export function operatorCents(order: KeywordOrder) {
  if (!order.budget && order.externalUsd == null) return undefined
  const rate = order.budget?.eurPerUsd
  const actual =
    order.budget?.usedCents ?? (order.actualUsd != null && rate ? rated(order.actualUsd, rate) : null)
  if (actual !== null) return { cents: actual, final: true }
  const most =
    order.budget?.maximumCents ??
    (order.externalUsd != null && rate ? rated(order.externalUsd, rate) : null)
  return most === null ? undefined : { cents: most, final: false }
}
function quoteOperator(quote: KeywordQuote): Operator {
  if (quote.externalUsd === null) return null
  const budget = quote.availability?.budget
  return {
    usd: quote.externalUsd,
    cents: budget ? Math.max(budget.maximumCents, rated(quote.externalUsd, budget.eurPerUsd)) : null,
  }
}

// The free price preview of the server (POST /measure/price): saved keywords
// by ids or query, or a number of new ones. The provider cost of the own
// access is an estimate in USD, the balance maximum is binding.
export type PriceRequest = Omit<MeasurePriceRequest, 'depth'> & { depth?: Depth }
export function useMeasurePrice(
  r: Rankings,
  request: PriceRequest | undefined,
  enabled: boolean,
  versions?: Versions,
) {
  const { site } = usePage()
  const input: MeasurePriceRequest = { depth: 100, ...request }
  const queryKey = priceKey(r.scope, site, input, versions)
  const value = useQuery({
    queryKey,
    queryFn: async () => {
      const answer = await r.api.measurePrice(input)
      if (answer.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      if (answer.depth !== input.depth) throw new RequestError('conflict')
      return answer
    },
    enabled: enabled && request !== undefined,
    retry: false,
    staleTime: 5 * 60000,
  })
  const data = value.data
  if (
    !enabled ||
    !request ||
    !data ||
    value.isFetching ||
    value.isPlaceholderData ||
    value.isError ||
    data.validUntil <= Date.now()
  )
    return undefined
  return {
    key: queryKey,
    data,
    byCount: input.count !== undefined,
    cents: data.operatorCost?.cents ?? data.maximumCents,
    about: data.operatorCost !== null,
  }
}

// Query and retry selections are resolved by the server. For explicit IDs
// also bind every known row revision, independent of order and chunking.
function checkQuotes(
  batch: MeasureQuotes,
  site: Site,
  simulated: boolean,
  depth: Depth,
  ids?: KeywordId[],
  versions?: Versions,
) {
  const { quotes, keywords, maximumCents, operatorCost } = batch
  if (batch.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
  const seen = new Set<KeywordId>()
  let units = 0
  for (const quote of quotes) {
    if (quote.workspaceId !== site.workspaceId || quote.organizationId !== site.organizationId)
      throw new RequestError('forbidden')
    const targets = quote.items.map(({ id, version }) => {
      if (seen.has(id)) throw new RequestError('conflict')
      seen.add(id)
      return { id, version: versions?.get(id) ?? version }
    })
    if (
      quote.simulated !== simulated ||
      quote.channel !== quotes[0]?.channel ||
      quote.priceVersion !== quotes[0]?.priceVersion ||
      !matches(quote, { kind: 'tracking', fresh: true, depth, targets })
    )
      throw new RequestError('conflict')
    units += quoteCounts(quote).units
  }
  if (
    seen.size !== keywords ||
    (ids && (ids.length !== keywords || ids.some((id) => !seen.has(id)))) ||
    new Set(quotes.map((q) => q.id)).size !== quotes.length ||
    maximumCents !== quotes.reduce((sum, q) => sum + q.maximumCents, 0) ||
    !matchesOperator(quotes, operatorCost)
  )
    throw new RequestError('conflict')
  return units
}

// Measuring now: binding quotes per click (one per order of at most 100
// keywords), the K4 purchase line with the price on the button, quiet small
// purchases by the same setting as in keyword research, then the orders are
// watched until they are final.
export function useMeasure(r: Rankings) {
  const { client, site, t, locale, feed, generation, linked } = usePage()
  const preference = usePurchasePreference()
  const queries = useQueryClient()
  const orders = useKeywordOrders(true)
  const enabled = orders.data?.enabled !== false
  const tracking = (orders.data?.orders ?? [])
    .filter((o) => o.kind === 'tracking')
    .toSorted((a, b) => b.createdAt - a.createdAt)
  const running = tracking.filter((o) => busyStates.includes(o.state))
  const progress = running.length
    ? {
        done: running.reduce((n, o) => n + (o.measured ?? o.cached), 0),
        total: running.reduce((n, o) => n + o.requested, 0),
      }
    : undefined
  const partial = !running.length && tracking[0]?.state === 'partial' ? tracking[0] : undefined
  const missing = partial ? Math.max(0, partial.requested - partial.delivered - partial.cached) : 0
  useOrderUpdates(running.length > 0, orders.check)

  const [offer, setOffer] = useState<Offer>()
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<Toast>()
  const [problem, setProblem] = useState<unknown>()
  const [setup, setSetup] = useState(false)

  const scope = hashKey([
    ...r.scope,
    site.organizationId,
    site.revision,
    r.device,
    orders.allowed,
    orders.data?.simulated,
    orders.data?.rateValidUntil,
  ])
  const activeScope = useRef<string | undefined>(scope)
  useLayoutEffect(() => {
    activeScope.current = scope
    return () => {
      activeScope.current = undefined
    }
  }, [scope])
  const active = (expected: string) =>
    expected === activeScope.current && feed.getSnapshot().generation === generation
  function approve(preview?: Preview): ApprovedPreview | undefined {
    if (!preview || preview.data.validUntil <= Date.now()) return
    const cents = offerCents(preview.data)
    const quiet = cents !== null && preference.quietPurchase(cents)
    return quiet ? { ...preview, quiet } : undefined
  }
  // Quotes of one selection: shown in the dialog, or bought at once when the
  // person allows quiet small purchases and the total stays below the limit.
  // With the own provider access the threshold counts the provider cost,
  // an unknown cost is never bought quietly.
  async function offerOf(
    batch: MeasureQuotes,
    depth: Depth,
    renew: () => void,
    request?: MeasureRequest,
    preview?: ApprovedPreview,
    versions?: Versions,
  ) {
    if (!orders.allowed || !orders.data || !active(scope)) throw new RequestError('conflict')
    const ids = request && 'ids' in request.selection ? request.selection.ids : undefined
    const units = checkQuotes(batch, site, orders.data.simulated, depth, ids, versions)
    if (!units) {
      setToast({ text: t('rkNothingToMeasure') })
      return
    }
    const blocked = batch.quotes.some((q) => !!q.availability?.reason)
    const next = { ...batch, depth, retry: !request, scope, renew }
    const shown = offerCents(batch)
    const expected = ids && preview?.byCount ? { count: ids.length, depth } : request
    const priced = expected && priceKey(r.scope, site, expected, versions)
    if (
      !blocked &&
      preview &&
      preview.quiet.cents === shown &&
      priced &&
      matchesPrice(preview, priced, batch, units, orders.data.rateValidUntil, Date.now())
    )
      await confirm(next, preview)
    else setOffer(next)
  }
  const keys = useRef(new Map<string, string>())
  async function confirm(chosen: Offer, preview?: ApprovedPreview) {
    if (!active(chosen.scope) || chosen.quotes.some((q) => q.expiresAt <= Date.now()))
      throw new RequestError('conflict')
    let count = 0
    for (const [index, value] of chosen.quotes.entries()) {
      if (!active(chosen.scope) || value.expiresAt <= Date.now()) throw new RequestError('conflict')
      try {
        if (preview && (!preview.quiet.allowed() || preview.data.validUntil <= Date.now()))
          throw new RequestError('conflict')
        count += await submit(value, preview?.quiet.cents)
      } catch (error) {
        if (!active(chosen.scope)) return
        if (!(error instanceof RequestError)) throw error
        const uncertain = error.retry === 'now'
        if (!uncertain && !(preview && error.code === 'conflict')) throw error
        if (index) orders.check()
        setOffer({ ...chosen, ...remainingQuotes(chosen.quotes.slice(index)), uncertain })
        return
      }
    }
    setOffer(undefined)
    orders.check()
    await queries.invalidateQueries({ queryKey: r.scope })
    setToast({
      text: t(preview ? 'rkQuietBought' : 'rkMeasureStarted', {
        price: offerPrice(chosen, linked, locale, t),
        count,
      }),
    })
  }
  async function submit(value: KeywordQuote, quietCents?: number) {
    const { id, priceVersion, maximumCents, externalUsd } = value
    const key = keys.current.get(id) ?? crypto.randomUUID()
    keys.current.set(id, key)
    const order = await client.confirmKeywordOrder(
      { id, priceVersion, maximumCents, externalUsd, confirmed: true },
      key,
      quietCents,
    )
    if (
      order.id !== id ||
      order.workspaceId !== value.workspaceId ||
      order.organizationId !== value.organizationId
    )
      throw new RequestError('forbidden')
    return order.requested
  }
  // Every start is fire and forget: failures land in the notice or the setup dialog.
  function run(work: () => Promise<void>) {
    attempt(work).catch(() => undefined)
  }
  async function attempt(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setProblem(undefined)
    try {
      if (!enabled) setSetup(true)
      else await work()
    } catch (error) {
      if (error instanceof RequestError && error.code === 'unavailable') setSetup(true)
      else setProblem(error)
    } finally {
      setBusy(false)
    }
  }
  const start = {
    // Keywords by id. Versions from the table spare a lookup, larger or unknown
    // selections are split by the server into binding quotes of 100.
    ids: (
      ids: string[],
      versions: Versions = new Map(),
      depth: Depth = 100,
      preview?: ApprovedPreview,
    ) =>
      run(async () => {
        const request = { selection: { ids: ids as KeywordId[] }, depth }
        const renew = () => start.ids(ids, versions, depth)
        const targets = ids.flatMap((id) => {
          const version = versions.get(id)
          return version === undefined ? [] : [{ id: id as KeywordId, version }]
        })
        if (ids.length <= limit && targets.length === ids.length) {
          const value = await client.keywordQuote({ kind: 'tracking', depth, targets, fresh: true })
          return offerOf(
            {
              workspaceId: value.workspaceId,
              quotes: [value],
              keywords: ids.length,
              maximumCents: value.maximumCents,
              operatorCost: quoteOperator(value),
            },
            depth,
            renew,
            request,
            preview,
            versions,
          )
        }
        await offerOf(await r.api.measureQuotes(request), depth, renew, request, preview, versions)
      }),
    // Every keyword the table filters select, in table order.
    query: (query: ExportQuery, preview?: ApprovedPreview) =>
      run(async () => {
        const request = { selection: { query }, depth: 100 as const }
        const renew = () => start.query(query)
        await offerOf(await r.api.measureQuotes(request), request.depth, renew, request, preview)
      }),
    // After a partial run: exactly the keywords that delivered nothing, at the order's depth.
    retry: (orderId = partial?.id) =>
      run(async () => {
        if (!orderId) return
        const depth = tracking.find((o) => o.id === orderId)?.depth ?? 100
        await offerOf(await r.api.retryQuotes({ orderId }), depth, () => start.retry(orderId))
      }),
  }
  const elements: ReactNode = (
    <>
      {offer && offer.scope === scope && (
        <MeasureDialog
          offer={offer}
          preference={preference}
          device={r.device}
          busy={busy}
          close={() => setOffer(undefined)}
          buy={(skipSmall) =>
            run(async () => {
              if (skipSmall) await preference.change(true).catch(() => false)
              await confirm(offer)
            })
          }
        />
      )}
      {setup && <SetupDialog close={() => setSetup(false)} />}
      {problem !== undefined && (
        <OwnLimit error={problem} close={() => setProblem(undefined)}>
          <Notice
            alert
            tone="red"
            title={t(errorLabel(problem))}
            action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
          />
        </OwnLimit>
      )}
      {toast && <ToastLine toast={toast} close={() => setToast(undefined)} />}
    </>
  )
  return {
    start,
    approve,
    busy,
    elements,
    enabled,
    allowed: site.canStart && enabled && orders.data?.canOrder !== false,
    known: !!orders.data,
    // Checked keywords of the measurements under way, their positions follow at the end.
    progress,
    missing: partial ? missing : 0,
    orders: tracking,
    // Reloads the orders, for example after stopping one.
    refresh: orders.check,
  }
}
export type Measure = ReturnType<typeof useMeasure>

// The end of an offer: its first quote to expire.
const offerEnd = (offer: Offer) => Math.min(...offer.quotes.map((q) => q.expiresAt))

// What the offer contains, who pays it and how long its price holds.
function MeasureItems({
  offer,
  device,
  price,
  blocked,
}: {
  offer: Offer
  device: 'desktop' | 'mobile'
  price: string
  blocked: boolean
}) {
  const { t, locale, site, linked } = usePage()
  const own = offer.operatorCost && !linked ? offer.operatorCost : undefined
  const head = offer.retry
    ? t('rkRetryLine', { count: offer.keywords })
    : t('rkMeasureLine', { count: offer.keywords })
  const where = t(device === 'mobile' ? 'rkMobile' : 'rkDesktop')
  return (
    <PurchasePreview
      icon="refresh"
      title={head}
      detail={
        offer.quotes.length > 1
          ? t('rkMeasureOrders', { device: where, depth: offer.depth, count: offer.quotes.length })
          : t('rkMeasureSub', { device: where, depth: offer.depth })
      }
      total={price}
      totalLabel={t(own ? 'ppProviderCost' : 'ppAtMost')}
      currency={own ? 'USD' : 'EUR'}
      lines={offerLines(offer.quotes).map((line) => ({
        label: t(lineLabels[line.id]),
        upTo: line.id === 'recheck',
        quantity: line.quantity,
        // At Crawl Foundry the installation knows the price in USD only.
        unit: linked ? undefined : line.unit,
        amount: own
          ? usdCeiling(line.usd ?? own.usd, locale)
          : line.cents === null
            ? price
            : euro(line.cents, locale),
      }))}
      payer={
        linked
          ? t('cnBalanceAt')
          : own
            ? t('ppOwnAccess')
            : offer.quotes[0]?.channel === 'connect'
              ? t('koConnectedPayer')
              : t('ppBalanceOf', { name: site.organization })
      }
      available={linked ? undefined : offer.quotes[0]?.availability?.availableCents}
      supplier={own && { maximumUsd: own.usd, budget: offerBudget(offer) }}
      expiresAt={offerEnd(offer)}
      blocked={blocked}
      note={offer.quotes.some((quote) => quote.recheck) ? t('ppRecheckNote') : undefined}
    />
  )
}

function MeasureDialog({
  offer,
  preference,
  device,
  busy,
  close,
  buy,
}: {
  offer: Offer
  preference: ReturnType<typeof usePurchasePreference>
  device: 'desktop' | 'mobile'
  busy: boolean
  close: () => void
  buy: (skipSmall: boolean) => void
}) {
  const { t, locale, site, linked, data, go } = usePage()
  const [skipSmall, setSkipSmall] = useState(false)
  const cents = offerCents(offer)
  const reason = offer.quotes.find((q) => q.availability?.reason)?.availability?.reason
  const availability = offer.quotes[0]?.availability
  // At Crawl Foundry only a reservation in euro can be confirmed.
  const unpriced = linked && cents === null
  // An uncertain confirmation may only be repeated for the same order.
  const expired = useExpired(offerEnd(offer)) && !offer.uncertain
  const price = offerPrice(offer, linked, locale, t)
  const own = offer.operatorCost && !linked ? offer.operatorCost : undefined
  const organization = data.directory?.organizations.find(
    (o) => o.organizationId === site.organizationId,
  )
  const topUp = reason === 'balance' && !offer.operatorCost && !!organization?.billing
  return (
    <Dialog title={t('rkMeasureTitle')} close={close} closeLabel={t('close')}>
      <div className="stack kd-buy">
        <MeasureItems offer={offer} device={device} price={price} blocked={!!reason || unpriced} />
        {unpriced && !reason && <Notice tone="amber" title={t('ppUnpriced')} />}
        {reason && (
          <OwnLimit
            needed={reason === 'balance' || reason === 'limit' ? (cents ?? undefined) : undefined}
            available={availability?.availableCents}
          >
            <p className="kd-short">{t(topUp ? 'rkMeasureNoBalance' : 'rkMeasureBlocked')}</p>
          </OwnLimit>
        )}
        {offer.uncertain && (
          <Notice tone="amber" title={t(offer.quotes.length === 1 ? 'koUncertain' : 'dvBuyUnclear')} />
        )}
        {!reason && cents !== null && cents < preference.limitCents && !preference.quiet && (
          <Check
            label={t('kdSkipSmall', { limit: euro(preference.limitCents, locale) })}
            checked={skipSmall}
            change={setSkipSmall}
          />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          {topUp ? (
            <Button
              variant="primary"
              icon="wallet"
              onClick={() => go('/org/guthaben', { org: site.organizationId })}
            >
              {t('payTopUp')}
            </Button>
          ) : (
            !reason && (
              <Button
                variant="primary"
                icon={busy ? 'loading' : 'refresh'}
                disabled={busy}
                onClick={() => (expired || unpriced ? offer.renew() : buy(skipSmall))}
              >
                {expired || unpriced
                  ? t('ppRenew')
                  : t('rkMeasureFor', { price: own ? price : t('ppAtMostPrice', { price }) })}
              </Button>
            )
          )}
        </div>
      </div>
    </Dialog>
  )
}

// The price of an offer: the provider cost in euro (an estimate) with the own
// access, in dollars when no rate is known, otherwise the balance charge.
function offerPrice(
  offer: Offer,
  linked: boolean,
  locale: Parameters<typeof euro>[1],
  t: (key: Label, values?: Record<string, string | number>) => string,
) {
  if (!offer.operatorCost) return cost(offer.maximumCents, locale)
  if (offer.operatorCost.cents === null && linked) return '–'
  if (offer.operatorCost.cents === null)
    return t('rkAbout', { price: usdCeiling(offer.operatorCost.usd, locale) })
  // Bought at Crawl Foundry the reservation is the binding maximum, not an estimate.
  return priceText({ cents: offer.operatorCost.cents, about: !linked }, locale, t)
}

// The reservation of the whole offer at the operator's exchange rate.
function offerBudget({ quotes, operatorCost }: Offer) {
  const eurPerUsd = quotes[0]?.availability?.budget?.eurPerUsd
  if (!eurPerUsd || !operatorCost || operatorCost.cents === null) return undefined
  return { eurPerUsd, maximumCents: operatorCost.cents }
}
