import { useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Icon, Notice } from '@crawlfoundry/ui'
import type { KeywordOrder, KeywordQuote } from '@crawlfoundry/contracts/keyword-orders'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type {
  ExportQuery,
  MeasurePriceRequest,
  MeasureSelection,
  RankingRow,
} from '@crawlfoundry/contracts/rankings'
import { errorLabel, RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useKeywordOrders, useOrderUpdates } from './keyword-orders.tsx'
import { SetupDialog, ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import { cost, euro, usd } from './order-money.tsx'
import type { Label } from './messages.ts'
import { usePurchasePreference } from './purchase-preference.ts'
import type { Rankings } from './rankings-data.ts'

type Target = { id: KeywordId; version: RankingRow['version'] }
export type Depth = 10 | 100
// Provider cost the operator pays with the instance's own account, null when
// the organization's balance pays. cents is null without a known rate.
type Operator = { usd: string; cents: number | null } | null
type Offer = {
  quotes: KeywordQuote[]
  count: number
  cents: number
  operator: Operator
  depth: Depth
  retry: boolean
}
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
export function useMeasurePrice(r: Rankings, request: PriceRequest | undefined, enabled: boolean) {
  const { site } = usePage()
  const value = useQuery({
    queryKey: [...r.scope, 'measure-price', request],
    queryFn: async () => {
      const answer = await r.api.measurePrice({ depth: 100, ...request })
      if (answer.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
      return answer
    },
    enabled: enabled && request !== undefined,
    retry: false,
    staleTime: 5 * 60000,
    placeholderData: keepPreviousData,
  })
  const data = value.data
  if (!data || request === undefined) return undefined
  return data.operatorCost
    ? { cents: data.operatorCost.cents, about: true }
    : { cents: data.maximumCents, about: false }
}

// Measuring now: binding quotes per click (one per order of at most 100
// keywords), the K4 purchase line with the price on the button, quiet small
// purchases by the same setting as in keyword research, then the orders are
// watched until they are final.
export function useMeasure(r: Rankings) {
  const { client, site, t, locale } = usePage()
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
        done: running.reduce((n, o) => n + o.delivered + o.cached, 0),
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

  const mine = <T extends { workspaceId: string }>(value: T) => {
    if (value.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    return value
  }
  // Quotes of one selection: shown in the dialog, or bought at once when the
  // person allows quiet small purchases and the total stays below the limit.
  // With the own provider access the threshold counts the provider cost,
  // an unknown cost is never bought quietly.
  async function offerOf(
    quotes: KeywordQuote[],
    count: number,
    operator: Operator,
    depth: Depth,
    retry: boolean,
  ) {
    if (!quotes.length || !count) {
      setToast({ text: t('rkNothingToMeasure') })
      return
    }
    for (const quote of quotes) mine(quote)
    const cents = quotes.reduce((n, q) => n + q.maximumCents, 0)
    const blocked = quotes.some((q) => !!q.availability?.reason)
    const next = { quotes, count, cents, operator, depth, retry }
    const shown = operator ? operator.cents : cents
    if (!blocked && preference.quiet && shown !== null && shown < preference.limitCents)
      await confirm(next, true)
    else setOffer(next)
  }
  // Keywords whose version the table already holds: one quote, no lookup.
  async function quoteTargets(targets: Target[], depth: Depth) {
    const value = await client.keywordQuote({ kind: 'tracking', depth, targets, fresh: true })
    await offerOf([value], targets.length, quoteOperator(value), depth, false)
  }
  async function quoteSelection(selection: MeasureSelection, depth: Depth) {
    const value = mine(await r.api.measureQuotes({ selection, depth }))
    await offerOf(value.quotes, value.keywords, value.operatorCost, depth, false)
  }
  const keys = useRef(new Map<string, string>())
  async function confirm(chosen: Offer, silent: boolean) {
    let count = 0
    for (const value of chosen.quotes) {
      const key = keys.current.get(value.id) ?? crypto.randomUUID()
      keys.current.set(value.id, key)
      const order = await client.confirmKeywordOrder(
        {
          id: value.id,
          priceVersion: value.priceVersion,
          maximumCents: value.maximumCents,
          externalUsd: value.externalUsd,
          confirmed: true,
        },
        key,
      )
      count += order.requested
    }
    setOffer(undefined)
    orders.check()
    await queries.invalidateQueries({ queryKey: r.scope })
    setToast({
      text: t(silent ? 'rkQuietBought' : 'rkMeasureStarted', {
        price: offerPrice(chosen, locale, t),
        count,
      }),
    })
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
      versions: ReadonlyMap<string, Target['version']> = new Map(),
      depth: Depth = 100,
    ) =>
      run(async () => {
        const targets = ids.flatMap((id) => {
          const version = versions.get(id)
          return version === undefined ? [] : [{ id: id as KeywordId, version }]
        })
        if (ids.length <= limit && targets.length === ids.length) return quoteTargets(targets, depth)
        await quoteSelection({ ids: ids as KeywordId[] }, depth)
      }),
    // Every keyword the table filters select, in table order.
    query: (query: ExportQuery) => run(async () => quoteSelection({ query }, 100)),
    // After a partial run: exactly the keywords that delivered nothing, at the order's depth.
    retry: (orderId = partial?.id) =>
      run(async () => {
        if (!orderId) return
        const depth = tracking.find((o) => o.id === orderId)?.depth === 10 ? 10 : 100
        const value = mine(await r.api.retryQuotes({ orderId }))
        await offerOf(value.quotes, value.keywords, value.operatorCost, depth, true)
      }),
  }
  const elements: ReactNode = (
    <>
      {offer && (
        <MeasureDialog
          offer={offer}
          device={r.device}
          busy={busy}
          close={() => setOffer(undefined)}
          buy={(skipSmall) =>
            run(async () => {
              if (skipSmall) await preference.change(true).catch(() => false)
              await confirm(offer, false)
            })
          }
        />
      )}
      {setup && <SetupDialog close={() => setSetup(false)} />}
      {problem !== undefined && (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(problem))}
          action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
        />
      )}
      {toast && <ToastLine toast={toast} close={() => setToast(undefined)} />}
    </>
  )
  return {
    start,
    busy,
    elements,
    enabled,
    allowed: site.canStart && enabled && orders.data?.canOrder !== false,
    known: !!orders.data,
    progress,
    missing: partial ? missing : 0,
    orders: tracking,
  }
}
export type Measure = ReturnType<typeof useMeasure>

function MeasureDialog({
  offer,
  device,
  busy,
  close,
  buy,
}: {
  offer: Offer
  device: 'desktop' | 'mobile'
  busy: boolean
  close: () => void
  buy: (skipSmall: boolean) => void
}) {
  const { t, locale } = usePage()
  const preference = usePurchasePreference()
  const [skipSmall, setSkipSmall] = useState(false)
  const cents = offer.operator ? offer.operator.cents : offer.cents
  const reason = offer.quotes.find((q) => q.availability?.reason)?.availability?.reason
  const price = offerPrice(offer, locale, t)
  const head = offer.retry
    ? t('rkRetryLine', { count: offer.count })
    : t('rkMeasureLine', { count: offer.count })
  const where = t(device === 'mobile' ? 'rkMobile' : 'rkDesktop')
  return (
    <Dialog title={t('rkMeasureTitle')} close={close} closeLabel={t('close')}>
      <div className="stack kd-buy">
        <div className="kd-order">
          <span className={'tile ' + (reason ? 'amber' : 'teal')}>
            <Icon name="refresh" />
          </span>
          <div>
            <strong>{head}</strong>
            <span className="sub">
              {offer.quotes.length > 1
                ? t('rkMeasureOrders', {
                    device: where,
                    depth: offer.depth,
                    count: offer.quotes.length,
                  })
                : t('rkMeasureSub', { device: where, depth: offer.depth })}
            </span>
          </div>
          <span className="rk-k4-price">
            <b className="kd-price">{price}</b>
            {offer.operator && <small className="sub">{t('rkOperatorCost')}</small>}
          </span>
        </div>
        {reason && <p className="kd-short">{t('rkMeasureBlocked')}</p>}
        {!reason && cents !== null && cents < preference.limitCents && !preference.quiet && (
          <Check
            label={t('kdSkipSmall', { limit: euro(preference.limitCents, locale) })}
            checked={skipSmall}
            change={setSkipSmall}
          />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          {!reason && (
            <Button
              variant="primary"
              icon={busy ? 'loading' : 'refresh'}
              disabled={busy}
              onClick={() => buy(skipSmall)}
            >
              {t('rkMeasureFor', { price })}
            </Button>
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
  locale: Parameters<typeof euro>[1],
  t: (key: Label, values?: Record<string, string | number>) => string,
) {
  if (!offer.operator) return cost(offer.cents, locale)
  if (offer.operator.cents === null) return t('rkAbout', { price: usd(offer.operator.usd, locale) })
  return priceText({ cents: offer.operator.cents, about: true }, locale, t)
}
