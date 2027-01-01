import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Notice } from '@crawlfoundry/ui'
import { Cents, ErrorCode, type Site } from '@crawlfoundry/contracts/access'
import {
  batchOrders,
  type KeywordOrder,
  type KeywordQuote,
} from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { PurchaseLimit } from '@crawlfoundry/contracts/order-money'
import type {
  ExportQuery,
  MeasurePrice,
  MeasurePriceRequest,
  MeasureQuotes,
  MeasureRequest,
} from '@crawlfoundry/contracts/rankings'
import { errorLabel, missingSource, RequestError } from './api.ts'
import { fewerOf, limitOf, offered } from './budget-data.ts'
import { LessButton, LessNote } from './budget-raise.tsx'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { useKeywordOrders, useOrderUpdates } from './keyword-orders.tsx'
import { matches, quoteCounts } from './keyword-orders-review.tsx'
import { useExpired } from './evidence.tsx'
import { SetupDialog, ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import type { Translate } from './messages.ts'
import { euro } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import { PriceShort } from './price-short.tsx'
import { usePurchasePreference, type QuietPurchase } from './purchase-preference.ts'
import { lineLabels, PurchasePreview } from './purchase-preview.tsx'
import type { Rankings } from './rankings-data.ts'
import {
  matchesOperator,
  matchesPrice,
  offerBudget,
  offerLines,
  offerPrice,
  priceKey,
  priceText,
  remainingQuotes,
  samePrice,
  type Depth,
  type OfferLine,
  type Operator,
  type Preview,
  type Price,
  type Versions,
} from './rankings-price.ts'

export { priceText, type Depth, type Price }
// quiet: a small purchase without asking, by the setting of the person. Null: the person saw the
// items with their maximum and agreed to it with this very click.
type ApprovedPreview = Preview & { quiet: QuietPurchase | null }
type Offer = Ways &
  MeasureQuotes & {
    depth: Depth
    retry: boolean
    scope: string
    uncertain?: boolean
    // The person agreed to another price just before.
    changed?: boolean
    // The server accepted some orders and refused the next one.
    partial?: { done: number; total: number; reason: ErrorCode }
  }
type Ways = {
  // Asks for a new price of the same selection.
  renew: () => void
  // Only for keywords chosen one by one: a price for the first ones, and the way back to all.
  less?: (count: number) => void
  whole?: { count: number; back: () => void } | undefined
}
const offerCents = ({
  operatorCost,
  maximumCents,
}: Pick<MeasureQuotes, 'operatorCost' | 'maximumCents'>) =>
  operatorCost ? operatorCost.cents : maximumCents
const busyStates = ['queued', 'running', 'waiting']
const limit = 100

const rated = (value: string, rate: string) => Math.ceil(Number(value) * Number(rate) * 100 - 1e-6)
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
export const useMeasurePrice = (...args: Parameters<typeof useMeasureQuery>) =>
  useMeasureQuery(...args).price
// The same with what a window needs while the price is missing.
export function useMeasureQuery(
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
    // A new revision of the website asks for the same price again.
    placeholderData: (data, old) =>
      old && samePrice(r.scope, old.queryKey, queryKey) ? data : undefined,
  })
  const data = value.data
  const usable =
    enabled &&
    request &&
    data &&
    !value.isFetching &&
    !value.isPlaceholderData &&
    !value.isError &&
    data.validUntil > Date.now()
  return {
    price: usable
      ? {
          key: queryKey,
          data,
          byCount: input.count !== undefined,
          candidates: input.candidates,
          cents: data.operatorCost?.cents ?? data.maximumCents,
          about: data.operatorCost !== null,
        }
      : undefined,
    // The last price of the same request, only to show it while it is asked for again. Nothing
    // is bought with it.
    shown:
      enabled && request && data && !value.isError
        ? { cents: data.operatorCost?.cents ?? data.maximumCents, about: data.operatorCost !== null }
        : undefined,
    error: value.isFetching ? null : value.error,
    renew: () => {
      value.refetch().catch(() => undefined)
    },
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
  const { quotes, keywords, maximumCents, operatorCost, pending = 0, unsuited = 0, left = 0 } = batch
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
    (ids &&
      (ids.length !== keywords + pending + unsuited + left ||
        [...seen].some((id) => !ids.includes(id)))) ||
    new Set(quotes.map((q) => q.id)).size !== quotes.length ||
    maximumCents !== quotes.reduce((sum, q) => sum + q.maximumCents, 0) ||
    !matchesOperator(quotes, operatorCost)
  )
    throw new RequestError('conflict')
  return units
}

// The orders as last read. Every change of the website reads them again, and a failed read in
// between tells nothing new, so neither takes a running measurement off the screen.
function useSteadyOrders() {
  const { site, generation } = usePage()
  const orders = useKeywordOrders(true)
  const key = hashKey([generation, site.workspaceId, site.accessRevision])
  const [held, hold] = useState<{ key: string; data: NonNullable<typeof orders.data> }>()
  if (orders.data && (held?.data !== orders.data || held.key !== key)) hold({ key, data: orders.data })
  const data = orders.data ?? (held?.key === key ? held.data : undefined)
  return {
    ...{ data, check: orders.check, reread: orders.reread },
    allowed: !!data && data.enabled && data.canOrder && site.canStart,
    error: data ? null : orders.error,
  }
}

// How far the measurements bought together are. One that is done stays counted until the last
// one ends, so the count never goes back.
const together = 60_000
function progressOf(tracking: KeywordOrder[]) {
  const running = tracking.filter((o) => busyStates.includes(o.state))
  if (!running.length) return
  const first = Math.min(...running.map((o) => o.createdAt)) - together
  const wave = tracking.filter(
    (o) =>
      running.includes(o) ||
      (o.state !== 'cancelled' && o.createdAt >= first && (o.finishedAt ?? 0) > first + together),
  )
  return {
    done: wave.reduce((n, o) => n + (running.includes(o) ? (o.measured ?? o.cached) : o.requested), 0),
    total: wave.reduce((n, o) => n + o.requested, 0),
  }
}

// Measuring now: binding quotes per click (one per order of at most 100
// keywords) with one confirmation, the K4 purchase line with the price on the
// button, quiet small purchases by the same setting as in keyword research, then
// the orders are watched until they are final.
export function useMeasure(r: Rankings) {
  const { client, site, t, locale, feed, generation } = usePage()
  const preference = usePurchasePreference()
  const queries = useQueryClient()
  const orders = useSteadyOrders()
  const enabled = orders.data?.enabled !== false
  const tracking = (orders.data?.orders ?? [])
    .filter((o) => o.kind === 'tracking')
    .toSorted((a, b) => b.createdAt - a.createdAt)
  const progress = progressOf(tracking)
  const partial = !progress && tracking[0]?.state === 'partial' ? tracking[0] : undefined
  const missing = partial ? Math.max(0, partial.requested - partial.delivered - partial.cached) : 0
  useOrderUpdates(!!progress, orders.check)

  const [offer, setOffer] = useState<Offer>()
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<Toast>()
  const [problem, setProblem] = useState<unknown>()
  const [setup, setSetup] = useState(false)

  // Saving keywords changes the revision of the website. A purchase of exactly those keywords
  // stays valid with it, the server still compares the version of every keyword.
  const lasting = hashKey([
    ...r.scope,
    site.organizationId,
    r.device,
    orders.allowed,
    orders.data?.simulated,
    orders.data?.rateValidUntil,
  ])
  const scope = hashKey([lasting, site.revision])
  const activeScope = useRef<string[]>([])
  useLayoutEffect(() => {
    activeScope.current = [lasting, scope]
    return () => {
      activeScope.current = []
    }
  }, [lasting, scope])
  const active = (expected: string) =>
    activeScope.current.includes(expected) && feed.getSnapshot().generation === generation
  function approve(preview?: Preview): ApprovedPreview | undefined {
    if (!preview || preview.data.validUntil <= Date.now()) return
    const cents = offerCents(preview.data)
    const quiet = cents !== null && preference.quietPurchase(cents)
    return quiet ? { ...preview, quiet } : undefined
  }
  // Only for a button that names the maximum below its items (rankings-add.tsx).
  const agree = (preview: Preview): ApprovedPreview => ({ ...preview, quiet: null })
  // Quotes of one selection: shown in the dialog, or bought at once when the
  // person allows quiet small purchases and the total stays below the limit.
  // With the own provider access the threshold counts the provider cost,
  // an unknown cost is never bought quietly.
  async function offerOf(
    batch: MeasureQuotes,
    depth: Depth,
    ways: Ways,
    request?: MeasureRequest,
    preview?: ApprovedPreview,
    versions?: Versions,
  ) {
    const agreed = preview?.quiet === null
    const bound = agreed ? lasting : scope
    if (!orders.allowed || !orders.data || !active(bound)) throw new RequestError('conflict')
    const ids = request && 'ids' in request.selection ? request.selection.ids : undefined
    const units = checkQuotes(batch, site, orders.data.simulated, depth, ids, versions)
    if (!units) {
      const text = batch.unsuited
        ? t('koSkipOperator', { count: batch.unsuited })
        : t('rkNothingToMeasure')
      setToast({ text })
      return
    }
    const blocked = batch.quotes.some((q) => !!q.availability?.reason)
    const next = { ...batch, depth, retry: !request, scope: bound, ...ways }
    const shown = offerCents(batch)
    const expected =
      ids && preview?.byCount ? { count: ids.length, depth, candidates: preview.candidates } : request
    const priced = expected && priceKey(r.scope, site, expected, versions)
    if (
      !blocked &&
      !batch.unsuited &&
      preview &&
      (agreed || preview.quiet?.cents === shown) &&
      priced &&
      matchesPrice(preview, priced, batch, units, orders.data.rateValidUntil, Date.now(), agreed)
    )
      await confirm(next, preview)
    else setOffer({ ...next, changed: agreed && !blocked })
  }
  const keys = useRef(new Map<string, string>())
  async function confirm(chosen: Offer, preview?: ApprovedPreview) {
    if (!active(chosen.scope) || chosen.quotes.some((q) => q.expiresAt <= Date.now()))
      throw new RequestError('conflict')
    const quiet = preview?.quiet
    // An order that was already sent on its own is repeated on its own, with its key.
    if (!quiet && chosen.quotes.length > 1 && !chosen.quotes.some((q) => keys.current.has(q.id)))
      return confirmAll(chosen)
    let count = 0
    for (const [index, value] of chosen.quotes.entries()) {
      if (!active(chosen.scope) || value.expiresAt <= Date.now()) throw new RequestError('conflict')
      try {
        if (preview && (quiet?.allowed() === false || preview.data.validUntil <= Date.now()))
          throw new RequestError('conflict')
        count += await submit(value, quiet?.cents)
      } catch (error) {
        if (!active(chosen.scope)) return
        if (!(error instanceof RequestError)) throw error
        const uncertain = error.retry === 'now'
        if (!uncertain && !(quiet && error.code === 'conflict')) throw error
        if (index) orders.check()
        setOffer({ ...chosen, ...remainingQuotes(chosen.quotes.slice(index)), uncertain })
        return
      }
    }
    await started(chosen, count, !!quiet)
  }
  async function started(chosen: Offer, count: number, quiet = false) {
    setOffer(undefined)
    // The button turns from buying to measuring without the price in between.
    await Promise.all([
      orders.reread().catch(() => undefined),
      queries.invalidateQueries({ queryKey: r.scope }),
    ])
    setToast({
      text: t(quiet ? 'rkQuietBought' : 'rkMeasureStarted', {
        price: offerPrice(chosen, chosen.quotes[0]?.channel === 'connect', locale, t, site.eurPerUsd),
        count,
      }),
    })
  }
  // All orders of an offer with one click, ten with one key. Repeating never buys one twice.
  async function confirmAll(chosen: Offer) {
    const { quotes } = chosen
    let count = 0
    for (let at = 0; at < quotes.length; at += batchOrders) {
      const part = quotes.slice(at, at + batchOrders)
      const stopped = (open: KeywordQuote[], reason: ErrorCode) => {
        orders.check()
        const partial = { done: quotes.length - open.length, total: quotes.length, reason }
        setOffer({ ...chosen, ...remainingQuotes(open), partial, uncertain: false })
      }
      try {
        const result = await submitAll(part)
        if (!active(chosen.scope)) return
        if (result.state === 'partial')
          return stopped(quotes.slice(at + result.orders.length), result.reason)
        count += result.orders.reduce((sum, order) => sum + order.requested, 0)
      } catch (error) {
        if (!active(chosen.scope)) return
        if (!(error instanceof RequestError)) throw error
        const reason = ErrorCode.safeParse(error.code).data
        if (error.retry === 'now')
          setOffer({ ...chosen, ...remainingQuotes(quotes.slice(at)), uncertain: true })
        else if (at && reason) stopped(quotes.slice(at), reason)
        else throw error
        return
      }
    }
    await started(chosen, count)
    // The rest of a very large selection follows with its own price.
    if (chosen.left) chosen.renew()
  }
  async function submitAll(quotes: KeywordQuote[]) {
    const { maximumCents, operatorCost } = remainingQuotes(quotes)
    const name = quotes.map((q) => q.id).join()
    const key = keys.current.get(name) ?? crypto.randomUUID()
    keys.current.set(name, key)
    const result = await client.confirmKeywordBatch(
      {
        orders: quotes.map(({ id, priceVersion, maximumCents, externalUsd }) => ({
          ...{ id, priceVersion, maximumCents, externalUsd },
          confirmed: true,
        })),
        ...{ maximumCents: Cents.parse(maximumCents) },
        ...{ externalUsd: operatorCost?.usd ?? null, confirmed: true },
      },
      key,
    )
    if (result.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    return result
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
    if (busy) {
      setProblem(new RequestError('conflict'))
      return
    }
    setBusy(true)
    setProblem(undefined)
    try {
      if (!enabled) setSetup(true)
      else await work()
    } catch (error) {
      if (missingSource(error)) setSetup(true)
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
      // The keywords the person chose at first, when these are only some of them.
      all?: string[],
    ) =>
      run(async () => {
        const request = { selection: { ids: ids as KeywordId[] }, depth }
        const ways: Ways = {
          renew: () => start.ids(ids, versions, depth, undefined, all),
          less: (count) => start.ids(ids.slice(0, count), versions, depth, undefined, all ?? ids),
          whole: all && { count: all.length, back: () => start.ids(all, versions, depth) },
        }
        const targets = ids.flatMap((id) => {
          const version = versions.get(id)
          return version === undefined ? [] : [{ id: id as KeywordId, version }]
        })
        const direct = ids.length <= limit && targets.length === ids.length
        if (direct && !ids.some((id) => versions.operators?.has(id))) {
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
            ways,
            request,
            preview,
            versions,
          )
        }
        await offerOf(await r.api.measureQuotes(request), depth, ways, request, preview, versions)
      }),
    // Every keyword the table filters select, in table order.
    query: (query: ExportQuery, preview?: ApprovedPreview, depth: Depth = 100) =>
      run(async () => {
        const request = { selection: { query }, depth }
        const ways = { renew: () => start.query(query, undefined, depth) }
        await offerOf(await r.api.measureQuotes(request), request.depth, ways, request, preview)
      }),
    // After a partial run: exactly the keywords that delivered nothing, at the order's depth.
    retry: (orderId = partial?.id) =>
      run(async () => {
        if (!orderId) return
        const depth = tracking.find((o) => o.id === orderId)?.depth ?? 100
        const ways = { renew: () => start.retry(orderId) }
        await offerOf(await r.api.retryQuotes({ orderId }), depth, ways)
      }),
  }
  const stale = offer && offer.scope !== scope && offer.scope !== lasting
  const elements: ReactNode = (
    <>
      {stale && !busy && (
        <Notice
          alert
          tone="amber"
          title={t('rkMeasureChanged')}
          action={<Button onClick={() => setOffer(undefined)}>{t('close')}</Button>}
        />
      )}
      {offer && !stale && !setup && (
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
    agree,
    busy,
    elements,
    enabled,
    allowed: site.canStart && enabled && !!orders.data && orders.data.canOrder !== false,
    known: !!orders.data,
    orderError: orders.error,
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

// What a measurement contains, who pays it and how long its price holds.
type Items = {
  title: string
  detail: string
  price: string
  lines: OfferLine[]
  // Set where the own provider access pays.
  own: { usd: string } | undefined
  budget: ReturnType<typeof offerBudget>
  channel: MeasurePrice['channel'] | undefined
  simulated: boolean
  available: number | null | undefined
  limit: PurchaseLimit | null | undefined
  expiresAt: number
  blocked: boolean
  recheck: boolean
  left?: string | undefined
  reused?: { label: string; amount: string }
}
function MeasureItems({ price, lines, own, reused, ...items }: Items) {
  const { t, locale, site } = usePage()
  const linked = items.channel === 'connect'
  return (
    <PurchasePreview
      icon="refresh"
      title={items.title}
      detail={items.detail}
      total={price}
      totalLabel={t(own ? 'ppProviderCost' : 'ppAtMost')}
      currency={own ? 'USD' : 'EUR'}
      lines={[
        ...lines.map((line) => ({
          label: t(lineLabels[line.id]),
          upTo: line.id === 'recheck',
          quantity: line.quantity,
          // At Crawl Foundry the installation knows the price in USD only.
          unit: linked ? undefined : line.unit,
          ...(own
            ? { usd: line.usd ?? own.usd }
            : { amount: line.cents === null ? price : euro(line.cents, locale) }),
        })),
        ...(reused ? [reused] : []),
      ]}
      payer={payerText(t, items.channel ?? 'cloud', site.organization, items.simulated)}
      available={linked ? undefined : items.available}
      limit={linked ? undefined : items.limit}
      supplier={own && { maximumUsd: own.usd, budget: items.budget }}
      expiresAt={items.expiresAt}
      blocked={items.blocked}
      note={items.recheck ? t('ppRecheckNote') : undefined}
      left={items.left && <p className="sub">{items.left}</p>}
    />
  )
}
function OfferItems({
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
  const { t } = usePage()
  const { quotes, depth, keywords: count } = offer
  const [first] = quotes
  const where = t(device === 'mobile' ? 'rkMobile' : 'rkDesktop')
  return (
    <MeasureItems
      title={t(offer.retry ? 'rkRetryLine' : 'rkMeasureLine', { count })}
      detail={
        quotes.length > 1
          ? t('rkMeasureOrders', { device: where, depth, count: quotes.length })
          : t('rkMeasureSub', { device: where, depth })
      }
      price={price}
      lines={offerLines(quotes)}
      own={offer.operatorCost ?? undefined}
      simulated={!!first?.simulated}
      budget={offerBudget(offer)}
      channel={first?.channel}
      available={first?.availability?.availableCents}
      limit={first?.limit}
      expiresAt={offerEnd(offer)}
      blocked={blocked}
      recheck={quotes.some((quote) => quote.recheck)}
      left={leftOut(offer, t)}
    />
  )
}

// The same for keywords that are not saved yet, from the free price of the server.
export function PriceItems({
  price,
  renew,
  ...shown
}: Pick<Items, 'title' | 'detail' | 'reused'> & {
  price: Price & { data: MeasurePrice }
  renew: () => void
}) {
  const { t, locale } = usePage()
  const { operatorCost, offer, channel, rechecks, validUntil } = price.data
  return (
    <>
      <MeasureItems
        {...shown}
        price={priceText(price, locale, t)}
        lines={(offer?.lines ?? []).map(({ externalUsd: usd, ...line }) => ({ ...line, usd }))}
        own={operatorCost ?? undefined}
        simulated={price.data.simulated}
        budget={
          offer?.eurPerUsd && operatorCost
            ? { eurPerUsd: offer.eurPerUsd, maximumCents: operatorCost.cents }
            : undefined
        }
        channel={channel}
        available={offer?.availableCents}
        limit={offer?.limit}
        expiresAt={validUntil}
        blocked={!!offer?.blocked}
        recheck={!!rechecks}
      />
      {offer && (
        <PriceShort
          offer={{ ...offer, maximumCents: price.cents }}
          available={offer.availableCents}
          raised={renew}
        />
      )}
    </>
  )
}

// What this offer leaves out.
function leftOut({ pending = 0, unsuited = 0, left = 0 }: Offer, t: Translate) {
  return [
    pending > 0 && t('koPendingCount', { count: pending }),
    unsuited > 0 && t('koSkipOperator', { count: unsuited }),
    left > 0 && t('kbLeft', { count: left }),
  ]
    .filter((note) => note !== false)
    .join(' · ')
}

// Why this offer cannot be bought, or that it fits now.
function Obstacle({
  offer,
  reason,
  limit,
  topUp,
}: {
  offer: Offer
  reason: string | null | undefined
  limit: ReturnType<typeof limitOf>
  topUp: boolean
}) {
  const { t } = usePage()
  const { whole, quotes, keywords } = offer
  if (whole && !reason) return <LessNote count={keywords} all={whole.count} back={whole.back} />
  const counted = !reason || reason === 'balance' || reason === 'limit'
  return (
    <OwnLimit
      needed={counted ? (offerCents(offer) ?? undefined) : undefined}
      available={quotes[0]?.availability?.availableCents}
      fits={!reason}
      limit={limit}
      raised={offer.renew}
    >
      <p className="kd-short">{t(topUp ? 'rkMeasureNoBalance' : 'rkMeasureBlocked')}</p>
    </OwnLimit>
  )
}

export function MeasureDialog({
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
  const { t, locale, site, data, go } = usePage()
  const { partial } = offer
  const linked = offer.quotes[0]?.channel === 'connect'
  const [skipSmall, setSkipSmall] = useState(false)
  const cents = offerCents(offer)
  const reason = offer.quotes.find((q) => q.availability?.reason)?.availability?.reason
  // At Crawl Foundry only a reservation in euro can be confirmed.
  const unpriced = linked && cents === null
  // An uncertain confirmation may only be repeated for the same order.
  const expired = useExpired(offerEnd(offer)) && !offer.uncertain
  // A refusal is final for this price. The rest is priced again.
  const again = expired || unpriced || !!offer.partial
  const price = offerPrice(offer, linked, locale, t, site.eurPerUsd)
  const own = offer.operatorCost && !linked ? offer.operatorCost : undefined
  const organization = data.directory?.organizations.find(
    (o) => o.organizationId === site.organizationId,
  )
  const topUp = reason === 'balance' && !linked && !offer.operatorCost && !!organization?.billing
  const limited = reason === 'limit'
  const tight = limited ? limitOf(offer.quotes.map(offered)) : undefined
  const fewer = offer.less ? fewerOf(tight, offer.quotes, cents ?? 0) : 0
  return (
    <Dialog title={t('rkMeasureTitle')} close={close} closeLabel={t('close')}>
      <div className="kd-buy">
        <div className="kd-buy-body">
          {offer.changed && <Notice tone="amber" title={t('rkPriceChanged')} />}
          <OfferItems offer={offer} device={device} price={price} blocked={!!reason || unpriced} />
          {unpriced && !reason && <Notice tone="amber" title={t('ppUnpriced')} />}
          <Obstacle offer={offer} reason={reason} limit={tight} topUp={topUp} />
          {partial && (
            <Notice
              tone="amber"
              title={t('kbPartial', { done: partial.done, total: partial.total })}
              description={t(errorLabel(new RequestError(partial.reason)))}
            />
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
        </div>
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <LessButton count={fewer} choose={() => offer.less?.(fewer)} disabled={busy} />
          {topUp ? (
            <Button
              variant="primary"
              icon="wallet"
              onClick={() => go('/org/guthaben', { org: site.organizationId })}
            >
              {t('payTopUp')}
            </Button>
          ) : (
            (!reason || limited) && (
              <Button
                review={again ? undefined : price}
                variant={limited ? 'plain' : 'primary'}
                icon={busy ? 'loading' : 'refresh'}
                disabled={busy || limited}
                onClick={() => (again ? offer.renew() : buy(skipSmall))}
              >
                {again
                  ? t(offer.partial ? 'kbRest' : 'ppRenew')
                  : t('rkMeasureFor', { price: own ? price : t('ppAtMostPrice', { price }) })}
              </Button>
            )
          )}
        </div>
      </div>
    </Dialog>
  )
}
