import { useEffect, useState } from 'react'
import { Button, Dialog, Notice, ToolButton } from '@crawlfoundry/ui'
import type {
  ConfirmKeywordData,
  KeywordDataOrders,
  KeywordDataQuote,
  KeywordDataQuoteRequest,
} from '@crawlfoundry/contracts/data-suppliers'
import type { BatchQuote } from '@crawlfoundry/contracts/keyword-orders'
import { Cents } from '@crawlfoundry/contracts/access'
import type { KeywordRow } from '@crawlfoundry/contracts/keywords'
import { errorLabel, RequestError } from './api.ts'
import { fewerOf, fitting, limitOf } from './budget-data.ts'
import { LessButton, LessNote } from './budget-raise.tsx'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { checkedBatch, confirmedBatch, refusals, useBatch } from './keyword-orders-batch.tsx'
import type { OrderAccess } from './keyword-orders.tsx'
import { quoteCounts } from './keyword-orders-review.tsx'
import { shortPrice, euro } from './order-money.tsx'
import { PurchasePreview, type PurchaseLine } from './purchase-preview.tsx'
import { OwnLimit } from './team-spending-request.tsx'

// Figures of keywords while two suppliers are connected: one price and one confirmation for both.
// With one supplier the purchase of keyword-library-price.tsx stays as it is.
// less: only the first ones of the selection, by an express choice.
type Offer = { quote: KeywordDataQuote; key: string; less?: number | undefined }

// A price stays valid for ten minutes and every price is stored by the server, so the same
// question is asked once. At most ten new ones in five minutes leave room for a real purchase.
const kept = new Map<string, KeywordDataQuote>()
const asked: number[] = []
function mayAsk() {
  const now = Date.now()
  while (asked.length && now - asked[0]! > 5 * 60_000) asked.shift()
  if (asked.length >= 10) return false
  asked.push(now)
  return true
}
const fresh = (quote: KeywordDataQuote | undefined) =>
  quote && (quote.expiresAt === null || quote.expiresAt - Date.now() > 15_000) ? quote : undefined

function useQuote(status: OrderAccess, request: KeywordDataQuoteRequest, stamp: string, early: boolean) {
  const { client, site } = usePage()
  const name = [site.workspaceId, site.revision, status.supplied.length, stamp].join('|')
  const keyOf = (wish: KeywordDataQuoteRequest) => name + JSON.stringify(wish)
  const key = keyOf(request)
  // By request: a late answer about other keywords never replaces the price of these.
  const [found, setFound] = useState<Record<string, KeywordDataQuote | null>>({})
  const [failure, fail] = useState<{ key: string; error: unknown }>()
  const [attempt, repeat] = useState(0)
  const keep = (quote: KeywordDataQuote | null, name = key) =>
    setFound((all) => ({ ...all, [name]: quote }))
  const simulated = status.data?.simulated === true
  async function load(wish = request) {
    const quote = await client.keywordDataQuote(wish)
    if (quote.workspaceId !== site.workspaceId) throw new RequestError('forbidden')
    if (quote.first) checkedBatch(quote.first, site, simulated)
    kept.set(keyOf(wish), quote)
    keep(quote, keyOf(wish))
    return quote
  }
  useEffect(() => {
    if (!early) return
    const cached = fresh(kept.get(key))
    if (cached) return keep(cached)
    const timer = window.setTimeout(() => {
      if (mayAsk()) load().catch((error: unknown) => fail({ key, error }))
    }, 700)
    return () => window.clearTimeout(timer)
    // The key holds the whole request.
  }, [key, early, attempt])
  const quote = found[key] ?? undefined
  return {
    quote,
    load,
    current: () => fresh(kept.get(key)),
    forget: () => kept.delete(key),
    error: !quote && failure?.key === key ? failure.error : undefined,
    retry: () => repeat((n) => n + 1),
  }
}

const nothing = (quote: KeywordDataQuote) => !quote.first?.quotes.length && !quote.second
const waiting = (quote: KeywordDataQuote) => (quote.first?.pending ?? 0) + quote.counts.pending

// The price of a known order. Its place stays free until it arrives, so that nothing moves.
function Cost({ quote }: { quote: KeywordDataQuote | undefined }) {
  const { t, locale } = usePage()
  const most = (cents: number) => t('ppAtMostPrice', { price: euro(cents, locale) })
  if (!quote)
    return (
      <span className="kl-price pending" aria-hidden="true">
        {most(0)}
      </span>
    )
  return (
    <span className="kl-price" title={t('klPriceHint')}>
      {quote.maximumCents ? most(quote.maximumCents) : t('klPriceNone')}
    </span>
  )
}

export function DataOrder({
  status,
  request,
  rows,
  label,
  disabled,
  variant = 'primary',
  icon = 'refresh',
  other,
  title,
  replaces,
  stays,
  done,
  head,
}: {
  status: OrderAccess
  request: KeywordDataQuoteRequest
  // Known keywords, whose price is asked before the click.
  rows?: KeywordRow[] | undefined
  label: string
  disabled: boolean
  variant?: 'primary' | 'plain' | 'ghost'
  icon?: 'refresh' | 'compare'
  // Opens another kind of request instead, such as search results.
  other?: (() => void) | undefined
  title?: string | undefined
  // The day of the stored values this purchase replaces or leaves beside the new ones.
  replaces?: number | undefined
  stays?: number | undefined
  done?: ((message: string) => void) | undefined
  // In a page head: one icon among others, or its one button with words. The price stands inside.
  head?: 'icon' | 'main' | undefined
}) {
  const { t, client } = usePage()
  const command = useCommand('kw-data')
  const [offer, prepare] = useState<Offer>()
  const [buying, setBuying] = useState(false)
  const priceFailed = !buying && command.error !== undefined
  const [result, record] = useState<KeywordDataOrders>()
  const stamp = rows?.map((row) => row.id + ':' + row.version).join(',') ?? ''
  const price = useQuote(status, request, stamp, !!rows?.length)
  const { quote } = price
  // The order of the second supplier may still run while its keywords have no value yet.
  const running = !!quote && nothing(quote) && waiting(quote) > 0
  const ids = request.selection.kind === 'ids' ? request.selection.ids : undefined
  const open = (next: KeywordDataQuote, less?: number) =>
    prepare({ quote: next, key: crypto.randomUUID(), less })
  // A new price in the open window, for all of them or for the first ones only.
  function reprice(less?: number) {
    setBuying(false)
    price.forget()
    const wish: KeywordDataQuoteRequest =
      ids && less ? { ...request, selection: { kind: 'ids', ids: ids.slice(0, less) } } : request
    command.run(
      () => price.load(wish),
      (next) => open(next, less),
    )
  }
  function close() {
    prepare(undefined)
    record(undefined)
    command.clear()
  }
  function review() {
    setBuying(false)
    record(undefined)
    const ready = price.current()
    if (ready) return open(ready)
    prepare(undefined)
    command.run(
      () => price.load(),
      (next) => open(next),
    )
  }
  // Repeating the confirmation keeps the key, so nothing is ever bought twice.
  function buy({ quote, key }: Offer) {
    if (priceFailed) return
    setBuying(true)
    const { first, second, maximumCents } = payable(quote)
    const consent: ConfirmKeywordData = {
      first: first && confirmedBatch(first),
      second: second && {
        id: second.id,
        priceVersion: second.priceVersion,
        maximumCents: second.maximumCents,
      },
      maximumCents,
      confirmed: true,
    }
    command.run(
      () => client.confirmKeywordData(consent, key),
      (value) => {
        price.forget()
        status.check()
        if (value.open || value.first?.state === 'partial') return record(value)
        prepare(undefined)
        done?.(t('kbStarted', { count: first?.keywords ?? second?.keywords ?? 0 }))
      },
    )
  }
  const locked = disabled || running || command.pending || price.error !== undefined
  const shown = running ? t('kdoRunning') : label
  const cost = !running && !!rows?.length && <Cost quote={quote} />
  function problem() {
    if (command.error === undefined) return null
    return (
      <div className="kd-buy-body">{priceFailed ? command.priceProblem : command.problemIn(close)}</div>
    )
  }
  return (
    <span className="kl-priced">
      {head === 'icon' ? (
        <ToolButton
          icon={icon}
          label={shown}
          note={cost || undefined}
          busy={command.pending || running}
          disabled={locked}
          onClick={review}
        />
      ) : (
        <Button
          icon={command.pending || running ? 'loading' : icon}
          variant={offer || disabled || running ? 'plain' : variant}
          disabled={locked}
          onClick={review}
        >
          {shown}
          {head && cost && <span className="tool-note">{cost}</span>}
        </Button>
      )}
      {!head && cost}
      {price.error !== undefined && <LoadProblem priceCheck error={price.error} retry={price.retry} />}
      {(offer || command.error !== undefined) && (
        <Dialog title={title ?? t('koRequest')} closeLabel={t('close')} close={close}>
          <div className="stack kd-buy">
            {offer && !result && (
              <Review
                quote={offer.quote}
                replaces={replaces}
                stays={stays}
                gaps={request.source === 'leading'}
                simulated={status.data?.simulated === true}
                pending={command.pending}
                priceFailed={priceFailed}
                uncertain={buying && command.retryable}
                other={
                  other &&
                  (() => {
                    close()
                    other()
                  })
                }
                buy={() => buy(offer)}
                renew={() => reprice(offer.less)}
                all={ids?.length}
                less={offer.less}
                choose={reprice}
                close={close}
              />
            )}
            {result && (
              <>
                <div className="kd-buy-body">
                  <Partly result={result} />
                </div>
                <div className="actions end">
                  <Button onClick={close}>{t('close')}</Button>
                  <Button variant="primary" disabled={command.pending} onClick={review}>
                    {t('kbRest')}
                  </Button>
                </div>
              </>
            )}
            {problem()}
          </div>
        </Dialog>
      )}
    </span>
  )
}

function Partly({ result: { first, open } }: { result: KeywordDataOrders }) {
  const { t } = usePage()
  const split = first?.state === 'partial' ? first : undefined
  const reason = split?.reason ?? open
  return (
    <Notice
      tone="amber"
      title={
        split
          ? t('kbPartial', {
              done: split.orders.length,
              total: split.orders.length + split.open.length,
            })
          : t('kdoGapsOpen')
      }
      description={reason && t(errorLabel(new RequestError(reason)))}
    />
  )
}

// The part of the second supplier is left out while its limit does not allow it.
function payable(quote: KeywordDataQuote) {
  const second = quote.blocked ? null : quote.second
  const first = quote.first?.quotes.length ? quote.first : null
  const dropped = second ? 0 : (quote.second?.maximumCents ?? 0)
  return { first, second, maximumCents: Cents.parse(quote.maximumCents - dropped) }
}
const none: BatchQuote['quotes'] = []

// The part of the first supplier, empty while only the second one is asked.
function batchOf(quote: KeywordDataQuote) {
  const { first: part, workspaceId } = quote
  const { first } = payable(quote)
  const { reused = 0, pending = 0, unsuited = 0, left = 0 } = part ?? {}
  const { channel = 'selfhost', reusedAt = [], running = [] } = part ?? {}
  const { keywords = 0, maximumCents = Cents.parse(0), quotes = none } = first ?? {}
  return {
    ...{ workspaceId, reused, pending, unsuited, left, channel, reusedAt, running },
    ...{ keywords, maximumCents, quotes },
    externalUsd: first?.externalUsd ?? null,
    expiresAt: first?.expiresAt ?? null,
  }
}

type Words = ReturnType<typeof usePage>['t']

function remarks(t: Words, quote: KeywordDataQuote, notes: ReturnType<typeof useBatch>['notes']) {
  const { counts } = quote
  const { first } = payable(quote)
  return [
    notes,
    !first && counts.pending > 0 && t('koPendingCount', { count: counts.pending }),
    !first && counts.unsuited > 0 && t('kbUnsuited', { count: counts.unsuited }),
    !first && counts.left > 0 && t('kbLeft', { count: counts.left }),
    counts.unknown > 0 && t('kdoUnknown', { count: counts.unknown }),
  ]
    .filter(Boolean)
    .join(' · ')
}

// Values that cost nothing: those that stay beside the new ones, or those still current.
function freeOf(
  t: Words,
  day: (at: number) => string,
  { first, counts }: KeywordDataQuote,
  stays: number | undefined,
) {
  if (stays) return { label: t('kdoStays', { date: day(stays) }) }
  const count = (first?.reused ?? 0) + counts.reused
  return count > 0 ? { label: t('ppReused', { count }) } : undefined
}

function purchaseLines(
  t: Words,
  locale: ReturnType<typeof usePage>['locale'],
  {
    quote,
    gaps,
    batch: { own, rates, fees },
  }: { quote: KeywordDataQuote; gaps: boolean; batch: ReturnType<typeof useBatch> },
) {
  const { first, second, maximumCents } = payable(quote)
  const lines: PurchaseLine[] = []
  if (first)
    lines.push({
      label: t('kdoFigures'),
      quantity: first.quotes.reduce((sum, item) => sum + quoteCounts(item).units, 0),
      amount: euro(maximumCents - (second?.maximumCents ?? 0), locale),
      note: fees || undefined,
      ...(own && { usd: own.usd, ...rates }),
    })
  if (second) {
    const filling = !!first && gaps
    const units = t('kdoUnits', {
      units: second.units,
      price: shortPrice(second.eurPer1000Units, locale),
    })
    const price = second.markupPercent
      ? units + ' ' + t('kdoMarkup', { percent: second.markupPercent })
      : units
    lines.push({
      label: t(filling ? 'kdoGaps' : 'kdoFigures'),
      quantity: second.keywords,
      amount: euro(second.maximumCents, locale),
      upTo: true,
      note: filling ? price + ' ' + t('kdoNoGaps') : price,
    })
  }
  return lines
}

// Nothing to buy: everything is current, on its way or not orderable.
function Nothing({
  quote,
  after,
  other,
  close,
}: {
  quote: KeywordDataQuote
  after: string
  other: (() => void) | undefined
  close: () => void
}) {
  const { t } = usePage()
  const { counts } = quote
  const busy = waiting(quote) > 0
  const current = !busy && !counts.unknown && !quote.first?.unsuited && !counts.unsuited
  return (
    <>
      <div className="kd-buy-body">
        <Notice
          tone={current ? 'teal' : 'amber'}
          title={t(current ? 'koAllCurrent' : busy ? 'koPendingOnly' : 'kbNothing')}
          description={busy ? undefined : after}
        />
      </div>
      <div className="actions end">
        {other && (
          <Button variant="link" onClick={other}>
            {t('kdoOther')}
          </Button>
        )}
        <Button onClick={close}>{t('close')}</Button>
      </div>
    </>
  )
}

function Obstacles({
  quote,
  batch,
  reason,
  renew,
}: {
  quote: KeywordDataQuote
  batch: ReturnType<typeof useBatch>
  reason: ReturnType<typeof useBatch>['reason'] | undefined
  renew: () => void
}) {
  const { t } = usePage()
  const { first } = payable(quote)
  const other = reason === 'limit' ? undefined : reason
  return (
    <>
      {batch.unpriced && !reason && <Notice tone="amber" title={t('ppUnpriced')} />}
      {other ? (
        <OwnLimit
          needed={other === 'balance' ? (batch.needed ?? undefined) : undefined}
          available={batch.available}
        >
          <Notice tone="amber" title={t(refusals[other])} />
        </OwnLimit>
      ) : (
        // One limit for the parts of both suppliers.
        <OwnLimit
          needed={quote.maximumCents}
          available={quote.second ? quote.remainingCents : batch.available}
          fits={!reason && !quote.blocked}
          limit={limitOf([{ ...quote, blocked: reason ?? quote.blocked }])}
          raised={renew}
        >
          <Notice tone="amber" title={t('koNoBudget')} />
        </OwnLimit>
      )}
      {quote.blocked && !reason && first && <p className="sub">{t('kdoGapsLimit')}</p>}
    </>
  )
}
// How many keywords the rest of the limit covers, over the parts of both suppliers.
function fewerIn({ limit, first, second, maximumCents }: KeywordDataQuote) {
  if (first?.quotes.length) return fewerOf(limit, first.quotes, maximumCents)
  return second ? fitting(limit, second.keywords, maximumCents) : 0
}

function Price({
  quote,
  batch,
  replaces,
  stays,
  gaps,
  price,
  simulated,
  note,
}: {
  quote: KeywordDataQuote
  batch: ReturnType<typeof useBatch>
  replaces: number | undefined
  stays: number | undefined
  gaps: boolean
  price: string
  simulated: boolean
  note: string
}) {
  const { t, locale, site } = usePage()
  const { first, second } = payable(quote)
  const channel = quote.second?.channel
  const linked = (channel ?? quote.first?.channel) === 'connect'
  const day = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)
  function available() {
    if (!first || channel) return quote.remainingCents
    return linked ? undefined : batch.available
  }
  return (
    <PurchasePreview
      icon="refresh"
      title={t('kbLine', { count: first?.keywords ?? second?.keywords ?? 0 })}
      detail={replaces ? t('kdoReplaces', { date: day(replaces) }) : t('koMetricsHint')}
      total={price}
      totalLabel={t('ppAtMost')}
      currency="EUR"
      lines={purchaseLines(t, locale, { quote, gaps, batch })}
      reused={freeOf(t, day, quote, stays)}
      payer={first ? batch.payer : payerText(t, channel ?? 'selfhost', site.organization, simulated)}
      available={available()}
      limit={linked ? undefined : quote.limit}
      daily={(!first && !channel) || (!!first && !!batch.own)}
      // The total is an invoice in dollars only while the second supplier has no part in it.
      supplier={
        first && batch.own && !second ? { maximumUsd: batch.own.usd, budget: batch.budget } : undefined
      }
      expiresAt={quote.expiresAt}
      note={note}
      blocked={(!!first && !!batch.reason) || batch.unpriced || !!quote.blocked}
    />
  )
}

function Review({
  quote,
  replaces,
  stays,
  gaps,
  simulated,
  pending,
  priceFailed,
  uncertain,
  other,
  buy,
  renew,
  all,
  less,
  choose,
  close,
}: {
  quote: KeywordDataQuote
  replaces: number | undefined
  stays: number | undefined
  gaps: boolean
  simulated: boolean
  pending: boolean
  priceFailed: boolean
  uncertain: boolean
  other: (() => void) | undefined
  buy: () => void
  renew: () => void
  // The size of a selection made by hand, and how many of it this price is for.
  all: number | undefined
  less: number | undefined
  choose: (count?: number) => void
  close: () => void
}) {
  const { t, locale } = usePage()
  const { expiresAt } = quote
  const { first, second, maximumCents } = payable(quote)
  const batch = useBatch(batchOf(quote))
  const expired = useExpired(expiresAt ?? 0) && !uncertain
  const after = remarks(t, quote, batch.notes)
  if (nothing(quote)) return <Nothing quote={quote} after={after} other={other} close={close} />
  const reason = first ? batch.reason : undefined
  const blocked = !first && !second
  const price = euro(blocked ? quote.maximumCents : maximumCents, locale)
  const limited = reason === 'limit' || (!reason && !!quote.blocked)
  const fewer = all && limited ? fewerIn(quote) : 0
  return (
    <>
      <div className="kd-buy-body">
        {simulated && <p className="sub">{t('koSimulation')}</p>}
        <Price {...{ quote, batch, replaces, stays, gaps, price, simulated }} note={after} />
        {less && all && !limited && !reason ? (
          <LessNote count={less} all={all} back={() => choose()} />
        ) : (
          <Obstacles quote={quote} batch={batch} reason={reason} renew={renew} />
        )}
        {uncertain && <Notice tone="amber" title={t('koUncertain')} />}
      </div>
      <div className="actions end">
        {other && !uncertain && (
          <Button variant="link" disabled={pending} onClick={other}>
            {t('kdoOther')}
          </Button>
        )}
        <Button onClick={close}>{t('cancel')}</Button>
        <LessButton count={fewer} choose={() => choose(fewer)} disabled={pending} />
        {(!reason || limited) && (
          <Button
            review={confirmLabel() + ':' + price}
            variant={limited ? 'plain' : 'primary'}
            icon={pending ? 'loading' : 'refresh'}
            disabled={pending || priceFailed || !!reason || blocked}
            onClick={expired || batch.unpriced ? renew : buy}
          >
            {confirmLabel()}
          </Button>
        )}
      </div>
    </>
  )
  function confirmLabel() {
    if (expired || batch.unpriced) return t('ppRenew')
    if (uncertain) return t('koRetry')
    if (simulated) return t('koConfirmTest')
    return t('kdoFetchFor', { price })
  }
}
