import { useEffect, useRef, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Button, Dialog, Loading, Notice, Select, TextArea } from '@crawlfoundry/ui'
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
import { OwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

const most = 100
// One phrase per line or separated by commas, each once.
export function phrasesIn(text: string) {
  const found = new Map<string, string>()
  for (const part of text.split(/[\n,;\t]/)) {
    const phrase = Phrase.safeParse(part.trim())
    if (phrase.success && !found.has(normalize(phrase.data)))
      found.set(normalize(phrase.data), phrase.data)
  }
  return [...found.values()]
}

type Offer = NonNullable<ResultQuote['offer']>
function OfferView({
  wish,
  town,
  quote,
  offer,
  renew,
  leave,
  leaveText,
  close,
  bought,
}: {
  wish: ResultWish
  town: string | null
  quote: ResultQuote
  offer: Offer
  renew: () => void
  leave: () => void
  leaveText: string
  close: () => void
  bought: (order: ResultOrder) => void
}) {
  const page = usePage()
  const { t, locale, site, data } = page
  const api = useResultPages()
  const command = useCommand('result-pages')
  const expired = useExpired(offer.expiresAt)
  // A refused offer is used up. The same button would only fail again.
  const [refused, refuse] = useState(false)
  if (command.error && !command.retryable && !refused) refuse(true)
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  const price = euro(offer.maximumCents, locale)
  const count = offer.lines.reduce((sum, line) => sum + line.quantity, 0)
  const pages = wish.kind === 'serps'
  const rest = euro(quote.availableCents ?? 0, locale)
  const { oldestAt } = quote.current
  return (
    <>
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
          ...(quote.payer === 'wallet' && { unit: line.unitPrice }),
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
        payer={
          quote.payer === 'supplier' ? t('ppOwnAccess') : t('ppBalanceOf', { name: payer?.name ?? '' })
        }
        available={quote.availableCents}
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
          [quote.payer === 'wallet' && t('srpBilled'), quote.running > 0 && t('srpRunning')]
            .filter(Boolean)
            .join(' ') || undefined
        }
      />
      {offer.blocked && (
        <OwnLimit needed={offer.maximumCents} available={quote.availableCents} close={close}>
          <Notice
            tone="amber"
            icon="wallet"
            title={t(offer.blocked === 'balance' ? 'lvNoBalance' : 'lvNoLimit', { rest })}
            action={
              offer.blocked === 'balance' &&
              payer && <TopUpButton {...page} view={{ organization: payer }} variant="primary" />
            }
          />
        </OwnLimit>
      )}
      {command.problemIn(close)}
      <div className="actions end">
        <Button onClick={leave}>{leaveText}</Button>
        {expired || refused ? (
          <Button
            variant="primary"
            icon="refresh"
            onClick={() => {
              command.clear()
              refuse(false)
              renew()
            }}
          >
            {t('ppRenew')}
          </Button>
        ) : (
          <Button
            // A balance that is too low has its own way out above.
            variant={offer.blocked === 'balance' ? 'plain' : 'primary'}
            icon={pages ? 'search' : 'trend'}
            disabled={offer.blocked !== null || command.pending}
            onClick={() =>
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
              )
            }
          >
            {t('srpBuy', { price })}
          </Button>
        )}
      </div>
    </>
  )
}

// The preview is free but freezes an offer, so it is asked for once and again only on request.
function useQuote(wish: ResultWish) {
  const { site, generation } = usePage()
  const api = useResultPages()
  return useQuery({
    queryKey: ['result-quote', generation, site.workspaceId, site.accessRevision, wish],
    queryFn: ({ signal }) => api.quote(wish, signal),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

// What a wish costs and the consent to it.
export function ResultPreview({
  wish: asked,
  town,
  leave,
  leaveText,
  close,
  bought,
}: {
  wish: ResultWish
  town: string | null
  leave: () => void
  leaveText: string
  close: () => void
  bought: (order: ResultOrder) => void
}) {
  const { t } = usePage()
  const [again, setAgain] = useState(false)
  const wish = again ? { ...asked, fresh: true } : asked
  const query = useQuote(wish)
  const renew = () => {
    query.refetch().catch(() => undefined)
  }
  if (query.isError)
    return (
      <>
        <Notice
          alert
          tone="red"
          title={t(errorLabel(query.error))}
          action={<Button onClick={renew}>{t('retry')}</Button>}
        />
        <div className="actions end">
          <Button onClick={leave}>{leaveText}</Button>
        </div>
      </>
    )
  if (!query.data || query.isFetching) return <Loading label={t('loading')} />
  const quote = query.data
  if (quote.offer)
    return (
      <OfferView
        key={quote.offer.id}
        {...{ wish, town, quote, offer: quote.offer, renew, leave, leaveText, close, bought }}
      />
    )
  const current = quote.current.count > 0
  return (
    <>
      <Notice
        icon={current ? 'done' : 'clock'}
        title={t(current ? 'srpAllCurrent' : 'srpAllRunning')}
        description={current ? t('srpAllCurrentHint') : t('srpRunning')}
      />
      <div className="actions end">
        <Button onClick={leave}>{leaveText}</Button>
        {current && (
          <Button variant="primary" icon="refresh" onClick={() => setAgain(true)}>
            {t('srpAnyway')}
          </Button>
        )}
      </div>
    </>
  )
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
  const quote = useQuote(wish)
  if (group && !quote.data?.offer) return null
  return (
    <Dialog title={title} closeLabel={t('close')} close={close} dismissible>
      <div className="kd-buy">
        <div className="kd-buy-body srp-order">
          <ResultPreview
            {...{ wish, town, close, bought }}
            leave={close}
            leaveText={t(group ? 'srpWithout' : 'cancel')}
          />
        </div>
      </div>
    </Dialog>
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
  const phrases = phrasesIn(text)
  const settings = options.data
  const market = chosen ?? settings?.market
  function body() {
    if (wish)
      return (
        <ResultPreview
          wish={wish}
          leave={() => setWish(undefined)}
          leaveText={t('back')}
          close={close}
          town={town?.labelDe ?? null}
          bought={(order) =>
            bought(order, { ...wish, phrase: wish.phrases[0] ?? '', town: town?.labelDe ?? null })
          }
        />
      )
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
    const over = phrases.length > most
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
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon="next"
            disabled={!phrases.length || over}
            onClick={() =>
              setWish({
                ...{ kind: 'serps', phrases, market, language: settings.language, fresh: false },
                ...{ device, location: town?.name ?? null, depth },
              })
            }
          >
            {t('srpPrice')}
          </Button>
        </div>
      </>
    )
  }
  return (
    <Dialog title={t('srpLookUp')} closeLabel={t('close')} close={close}>
      <div className="kd-buy">
        <div className="kd-buy-body srp-order">{body()}</div>
      </div>
    </Dialog>
  )
}

const open = (order: ResultOrder) => order.state === 'queued' || order.state === 'running'
const reasons = {
  busy: 'srpReasonBusy',
  limit: 'srpReasonLimit',
  unavailable: 'srpReasonDown',
  not_exposed: 'srpReasonDown',
} as const
// Follows the purchases of this view and says in one sentence what came of each.
export function useOrders(told: (text: string) => void) {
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
          ? [t('srpFailed'), issue && t(reasons[issue])].filter(Boolean).join(' ')
          : done < count
            ? t('srpPartly', { done, count })
            : t('srpDelivered', { count })
    told(
      [result, chargedCents !== null && t('srpCharged', { price: euro(chargedCents, locale) })]
        .filter(Boolean)
        .join(' '),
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
