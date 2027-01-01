import { useEffect, useRef, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Button, Loading, Notice, Select, StepDialog, TextArea } from '@crawlfoundry/ui'
import { Device, normalize, Phrase } from '@crawlfoundry/contracts/keywords'
import { RankDepth, rankDepths } from '@crawlfoundry/contracts/keyword-orders'
import type { Place } from '@crawlfoundry/contracts/market-places'
import {
  ConfirmResults,
  type ResultOrder,
  type ResultQuote,
  type ResultWish,
} from '@crawlfoundry/contracts/result-pages'
import { errorLabel } from './api.ts'
import { fitting } from './budget-data.ts'
import { LessButton, LessNote } from './budget-raise.tsx'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { useExpired } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { marketNames } from './keyword-dialogs.tsx'
import { euro } from './order-money.tsx'
import { PlaceField } from './place-field.tsx'
import { PurchasePreview } from './purchase-preview.tsx'
import {
  countryText,
  placeText,
  useResultPages,
  useStoredChanged,
  type Subject,
} from './result-pages-data.ts'
import { useSiteOptions } from './site-options.ts'
import { PriceShort } from './price-short.tsx'

const most = 100
// One phrase per line or separated by commas, each once.
export function phrasesIn(text: string) {
  const found = new Map<string, string>()
  let tooLong = 0
  for (const part of text.split(/[\n,;\t]/)) {
    if (part.trim().length > 180) tooLong++
    const phrase = Phrase.safeParse(part.trim())
    if (phrase.success && !found.has(normalize(phrase.data)))
      found.set(normalize(phrase.data), phrase.data)
  }
  return { phrases: [...found.values()], tooLong }
}

export type Offer = NonNullable<ResultQuote['offer']>
// Quantity, unit prices, payer, what is free already and how long the offer holds.
export function OfferPreview({
  wish,
  town,
  quote,
  offer,
}: {
  wish: ResultWish
  town: string | null
  quote: ResultQuote
  offer: Offer
}) {
  const { t, locale, site, data } = usePage()
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const price = euro(offer.maximumCents, locale)
  const count = offer.lines.reduce((sum, line) => sum + line.quantity, 0)
  const pages = wish.kind === 'serps'
  const { oldestAt } = quote.current
  return (
    <PurchasePreview
      icon={pages ? 'search' : 'trend'}
      title={t(pages ? 'srpBuyPages' : 'srpBuyCourse', { count })}
      detail={
        pages
          ? t('srpBuyPagesHint', { place: placeText({ ...wish, town }, locale, t), depth: wish.depth })
          : t('srpBuyCourseHint', { place: countryText(wish.market, locale) })
      }
      total={price}
      totalLabel={t('ppAtMost')}
      currency="EUR"
      lines={offer.lines.map((line) => ({
        label: t(line.item === 'result_page' ? 'srpLinePage' : 'srpLineCourse'),
        quantity: line.quantity,
        // With the own account the unit price is in US dollars. Its ceiling stands below.
        ...(quote.payer !== 'supplier' && { unit: line.unitPrice }),
        amount: euro(line.cents, locale),
      }))}
      reused={
        quote.current.count > 0 && oldestAt !== null
          ? {
              label: t('srpCurrent', {
                count: quote.current.count,
                date: new Date(oldestAt).toLocaleDateString(locale),
              }),
            }
          : undefined
      }
      payer={payerText(t, quote.payer, payer?.name ?? '')}
      available={quote.availableCents}
      limit={offer.limit}
      supplier={
        offer.supplier
          ? {
              maximumUsd: offer.supplier.maximumUsd,
              budget: { eurPerUsd: offer.supplier.eurPerUsd, maximumCents: offer.maximumCents },
            }
          : undefined
      }
      expiresAt={offer.expiresAt}
      blocked={offer.blocked !== null}
      note={
        [quote.payer !== 'supplier' && t('srpBilled'), quote.running > 0 && t('srpRunning')]
          .filter(Boolean)
          .join(' ') || undefined
      }
    />
  )
}
// The preview is free but freezes an offer, so it is asked for once and again only on request.
export function useResultQuote(wish: ResultWish | undefined, enabled = true) {
  const { site, generation } = usePage()
  const api = useResultPages()
  return useQuery({
    queryKey: ['result-quote', generation, site.workspaceId, site.accessRevision, wish],
    queryFn: ({ signal }) => api.quote(wish!, signal),
    enabled: enabled && !!wish,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

// What a wish costs, what stands in the way and the one click that buys it.
function useResultOffer(
  asked: ResultWish | undefined,
  town: string | null,
  close: () => void,
  bought: (order: ResultOrder) => void,
) {
  const { t, locale } = usePage()
  const api = useResultPages()
  const command = useCommand('result-pages')
  // The wish whose phrases are looked up again although they are up to date.
  const [again, setAgain] = useState<ResultWish>()
  // Only its first phrases, by an express choice while a limit covers no more.
  const [part, choose] = useState<{ of: ResultWish; count: number }>()
  const less = part && part.of === asked ? part.count : undefined
  const wish = asked && {
    ...asked,
    ...(again === asked && { fresh: true }),
    phrases: asked.phrases.slice(0, less),
  }
  const query = useResultQuote(wish)
  const quote = query.isFetching ? undefined : query.data
  const offer = quote?.offer
  const expired = useExpired(offer?.expiresAt ?? Infinity)
  // A refused offer is used up. The same button would only fail again.
  const [refused, refuse] = useState<string>()
  if (offer && command.error && !command.retryable && refused !== offer.id) refuse(offer.id)
  const current = !!quote && quote.current.count > 0
  const units = offer?.lines.reduce((sum, { quantity }) => sum + quantity, 0) ?? 0
  const fewer = offer?.blocked === 'limit' ? fitting(offer.limit, units, offer.maximumCents) : 0
  function renew() {
    command.clear()
    query.refetch().catch(() => undefined)
  }
  function body() {
    if (!wish) return null
    if (query.isError) return <Notice alert tone="red" title={t(errorLabel(query.error))} />
    if (!quote) return <Loading label={t('loading')} />
    if (!offer)
      return (
        <Notice
          icon={current ? 'done' : 'clock'}
          title={t(current ? 'srpAllCurrent' : 'srpAllRunning')}
          description={current ? t('srpAllCurrentHint') : t('srpRunning')}
        />
      )
    return (
      <>
        <OfferPreview {...{ wish, town, quote, offer }} />
        {less && asked && !offer.blocked ? (
          <LessNote count={less} all={asked.phrases.length} back={() => choose(undefined)} />
        ) : (
          <PriceShort offer={offer} available={quote.availableCents} raised={renew} close={close} />
        )}
        <LessButton
          count={fewer}
          choose={() => asked && choose({ of: asked, count: fewer })}
          disabled={command.pending}
        />
        {command.problemIn(close)}
      </>
    )
  }
  function finish(): Parameters<typeof StepDialog>[0]['finish'] {
    if (query.isError) return { label: t('retry'), icon: 'refresh', run: renew }
    if (!quote || !wish) return { label: t('loading'), icon: 'loading', ready: false, run: renew }
    if (!offer)
      return current
        ? { label: t('srpAnyway'), icon: 'refresh', run: () => setAgain(asked) }
        : { label: t('close'), run: close }
    if (expired || refused === offer.id) return { label: t('ppRenew'), icon: 'refresh', run: renew }
    return {
      label: t('srpBuy', { price: euro(offer.maximumCents, locale) }),
      icon: wish.kind === 'serps' ? 'search' : 'trend',
      ready: offer.blocked === null,
      first: offer.blocked !== null,
      run: () =>
        command.run(
          () =>
            api.confirm(
              ConfirmResults.parse({
                kind: wish.kind,
                id: offer.id,
                priceVersion: offer.priceVersion,
                maximumCents: offer.maximumCents,
                confirmed: true,
              }),
            ),
          bought,
        ),
    }
  }
  return {
    known: !!query.data?.offer || query.isError || (query.isFetching && query.errorUpdatedAt > 0),
    busy: command.pending,
    // The window keeps its size while the price is on its way.
    step: {
      id: 'cost',
      label: t('koStepCost'),
      content: <div className="stack compact srp-order ln-cost">{body()}</div>,
    },
    finish: finish(),
  }
}

// A known wish: what it costs, nothing to fill in. group: the phrases are open already and only
// what is missing has a price, so without one there is nothing to ask.
export function ResultOrderDialog({
  title,
  wish,
  town,
  group,
  close,
  bought,
}: {
  title: string
  wish: ResultWish
  town: string | null
  group: boolean
  close: () => void
  bought: (order: ResultOrder) => void
}) {
  const { t } = usePage()
  const offer = useResultOffer(wish, town, close, bought)
  if (group && !offer.known) return null
  return (
    <StepDialog
      title={title}
      closeLabel={t('close')}
      close={close}
      wide
      busy={offer.busy}
      steps={[{ ...offer.step, closed: group }]}
      other={group ? { label: t('srpWithout'), run: close } : undefined}
      finish={offer.finish}
    />
  )
}

// New phrases. Country and language come from the website, a town only on request.
export function LookUpDialog({
  start = '',
  close,
  bought,
}: {
  start?: string
  close: () => void
  bought: (order: ResultOrder, first: Subject) => void
}) {
  const { t, locale } = usePage()
  const options = useSiteOptions()
  const [text, setText] = useState(start)
  const [chosen, setChosen] = useState<Subject['market']>()
  const [town, setTown] = useState<Place | null>(null)
  const [device, setDevice] = useState<Subject['device']>('desktop')
  const [depth, setDepth] = useState<RankDepth>(10)
  const [wish, setWish] = useState<Extract<ResultWish, { kind: 'serps' }>>()
  const { phrases, tooLong } = phrasesIn(text)
  const over = phrases.length > most
  const settings = options.data
  const market = chosen ?? settings?.market
  const place = town?.labelDe ?? null
  const offer = useResultOffer(wish, place, close, (order) => {
    if (wish) bought(order, { ...wish, phrase: wish.phrases[0] ?? '', town: place })
  })
  function fields() {
    if (options.isError && !settings)
      return (
        <Notice
          alert
          tone="red"
          title={t(errorLabel(options.error))}
          action={
            <Button
              onClick={() => {
                options.refetch().catch(() => undefined)
              }}
            >
              {t('retry')}
            </Button>
          }
        />
      )
    if (!settings || !market) return <Loading label={t('loading')} />
    return (
      <>
        <TextArea
          label={t('srpPhrasesField')}
          value={text}
          change={setText}
          rows={6}
          placeholder={t('srpPhrasesHint')}
          describedBy="srp-count"
          invalid={over}
        />
        <p id="srp-count" className={'sub' + (over ? ' danger' : '')}>
          {t(over ? 'srpTooMany' : 'srpCount', { count: phrases.length })}
          {tooLong > 0 && <span role="status"> · {t('srpTooLong', { count: tooLong })}</span>}
        </p>
        <div className="srp-choices">
          <Select
            label={t('kwMarket')}
            value={market}
            options={marketNames(locale)}
            change={(next) => {
              setChosen(next)
              setTown(null)
            }}
          />
          <Select
            label={t('srpDevice')}
            value={device}
            options={Device.options.map((value) => ({
              value,
              label: t(value === 'mobile' ? 'kwMobile' : 'kwDesktop'),
            }))}
            change={setDevice}
          />
          <Select
            label={t('srpDepth')}
            value={String(depth)}
            options={rankDepths.map((value) => ({
              value: String(value),
              label: t('srpDepthOf', { depth: value }),
            }))}
            change={(value) => setDepth(RankDepth.parse(Number(value)))}
          />
        </div>
        <PlaceField key={market} market={market} service="results" value={town} change={setTown} />
      </>
    )
  }
  return (
    <StepDialog
      title={t('srpLookUp')}
      closeLabel={t('close')}
      close={close}
      wide
      busy={offer.busy}
      steps={[
        {
          id: 'phrases',
          label: t('srpPhrases'),
          ready: !!settings && !!market && phrases.length > 0 && !over,
          content: fields(),
          next: {
            label: t('srpPrice'),
            icon: 'next',
            run: (go) => {
              if (!settings || !market) return
              setWish({
                ...{ kind: 'serps', phrases, market, language: settings.language, fresh: false },
                ...{ device, location: town?.name ?? null, depth },
              })
              go()
            },
          },
        },
        offer.step,
      ]}
      finish={offer.finish}
    />
  )
}

const open = (order: ResultOrder) => order.state === 'queued' || order.state === 'running'
const reasons = {
  busy: 'srpReasonBusy',
  limit: 'srpReasonLimit',
  unavailable: 'srpReasonDown',
  model_price: 'aiModelPriceChanged',
  not_exposed: 'srpReasonDown',
} as const
// Follows the purchases of this view and says in one sentence what came of each.
export function useOrders(told: (text: string, order?: ResultOrder) => void) {
  const { t, locale, site, generation } = usePage()
  const api = useResultPages()
  const changed = useStoredChanged()
  const [ids, setIds] = useState<string[]>([])
  const answered = useRef(new Set<string>())
  const orders = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['result-order', generation, site.workspaceId, site.accessRevision, id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.order(id, signal),
      refetchInterval: ({ state }: { state: { data?: ResultOrder | undefined } }) =>
        state.data && !open(state.data) ? (false as const) : 2500,
      retry: false,
      gcTime: 0,
    })),
  })
  const ended = orders.flatMap(({ data }) => (data && !open(data) ? [data] : []))
  const news = ended.find(({ id }) => !answered.current.has(id))
  useEffect(() => {
    if (!news) return
    answered.current.add(news.id)
    const { requested: count, delivered: done, chargedCents, issue, state } = news
    const result =
      state === 'unresolved'
        ? t('srpUnclear')
        : done === 0
          ? t('srpFailed')
          : done < count
            ? t('srpPartly', { done, count })
            : t('srpDelivered', { count })
    const why = news.reason
      ? t(news.reason === 'balance' ? 'dvReasonBalance' : 'dvReasonAccount')
      : state !== 'unresolved' && done === 0 && issue && t(reasons[issue])
    told(
      [result, why, chargedCents !== null && t('srpCharged', { price: euro(chargedCents, locale) })]
        .filter(Boolean)
        .join(' '),
      news,
    )
    changed().catch(() => undefined)
  }, [news?.id])
  return {
    waiting: orders.some(({ data }) => !data || open(data)),
    add: (order: ResultOrder) => {
      setIds((old) => [...old, order.id])
      told(t('srpOrdered', { count: order.requested }))
      changed().catch(() => undefined)
    },
  }
}
