import { useEffect, useRef, type ReactNode } from 'react'
import {
  ConfirmResults,
  type ResultComparison,
  type ResultWish,
} from '@crawlfoundry/contracts/result-pages'
import type { PageKind } from '@crawlfoundry/contracts/agent/serp-benchmarks'
import { Button, EmptyState, Icon, Popover, Share, Table } from '@crawlfoundry/ui'
import { errorLabel, RequestError } from './api.ts'
import { announce } from './closure-api.ts'
import { GhostFacts, useFigures } from './content-parts.tsx'
import { limitOf } from './budget-data.ts'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { LoadProblem, useExpired } from './evidence.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { euro } from './order-money.tsx'
import {
  stored,
  subjectKey,
  useResultPages,
  useStoredChanged,
  type Subject,
} from './result-pages-data.ts'
import { OfferPreview, useOrders, useResultQuote, type Offer } from './result-pages-order.tsx'
import { useSiteOptions } from './site-options.ts'
import { OwnLimit } from './team-spending-request.tsx'
import { TopUpButton } from './top-up.tsx'

export type Compared = NonNullable<ResultComparison['comparison']>
const same = (a: string, b: string) => a === b || URL.parse(a)?.href === URL.parse(b)?.href

const placeOf = (options: { market: string; language: string } | undefined) =>
  ({
    market: options?.market ?? 'DE',
    language: options?.language ?? 'de',
    device: 'desktop',
    location: null,
  }) as Omit<Subject, 'phrase'>
// Nothing compared yet. A stored result page makes the comparison free.
const openState = (stored: boolean, only: boolean, starts: boolean) =>
  stored && only ? 'stored' : !starts ? 'locked' : stored ? 'free' : 'offer'

// The own page beside the first page of Google for one query. Reading those pages is free.
// Only a result page nobody stored yet is bought, with one click on its price.
// Undefined: the query is not known yet. Without a page only the result page itself is wanted.
export function useComparison(
  phrase: string | null | undefined,
  url: string | null,
  market?: Omit<Subject, 'phrase'>,
) {
  const { site } = usePage()
  const api = useResultPages()
  const options = useSiteOptions()
  const changed = useStoredChanged()
  const command = useCommand('content-compare')
  const orders = useOrders((text) => announce({ text }))
  const on = !!site.modules?.includes('keywords')
  const place = market
    ? {
        market: market.market,
        language: market.language,
        device: market.device,
        location: market.location,
      }
    : placeOf(options.data)
  const subject: Subject | null = on && phrase && (market || options.data) ? { phrase, ...place } : null
  const key = subject ? subjectKey(subject) : ''
  const query = useSiteQuery(
    [stored, { part: 'compare ' + key }],
    (signal) => api.comparison(subject!, signal),
    !!subject,
    (value) => value.comparison?.state === 'running',
  )
  const found = subject ? query.data : undefined
  const last = found?.comparison
  const mine = last && (!url || same(last.url, url)) ? last : undefined
  const running = mine?.state === 'running'
  const wish = {
    ...{ kind: 'serps', fresh: false, depth: 10, phrases: [phrase ?? ''] },
    ...place,
  } as ResultWish
  const buys = !!found && !found.source && !mine && site.canStart && !orders.waiting
  const quote = useResultQuote(wish, buys)
  const start = () => {
    if (!subject || !url) return
    command.run(
      () => api.compare(subject, url, false),
      () => {
        changed().catch(() => undefined)
      },
    )
  }
  // Whoever paid for the result page wanted the comparison, so it starts by itself.
  const bought = useRef('')
  const arrived = !!url && !!found?.source && !found.source.empty && !mine && !!key
  useEffect(() => {
    if (!arrived || bought.current !== key) return
    bought.current = ''
    start()
  }, [arrived, key])
  const confirm = ({ id, priceVersion, maximumCents }: Offer) =>
    command.run(
      () =>
        api.confirm(
          ConfirmResults.parse({ kind: 'serps', id, priceVersion, maximumCents, confirmed: true }),
        ),
      (order) => {
        bought.current = key
        orders.add(order)
      },
    )
  const failed = !market && options.isError ? options : query.isError ? query : undefined
  function comparisonState() {
    if (!on) return 'off'
    if (phrase === null) return 'nothing'
    if (failed) return 'failed'
    if (!found) return 'loading'
    if (orders.waiting || running) return 'running'
    if (mine) return 'done'
    return openState(!!found.source, !url || !!found.source?.empty, site.canStart)
  }
  const state = comparisonState()
  return {
    ...{ state, subject, wish, quote, command, start, confirm, failed },
    label: url ? ('coCompare' as const) : ('coFetchResults' as const),
    done: state === 'done' ? mine : undefined,
    progress: running && mine ? { done: mine.done, total: mine.total } : undefined,
    measuredAt: found?.source?.measuredAt ?? null,
    empty: found?.source?.empty,
  }
}
export type Comparing = ReturnType<typeof useComparison>

// The button with its price. The line below it names what is bought and who pays. The page has one
// main button already, the agent.
export function CompareAction({ compare }: { compare: Comparing }) {
  const page = usePage()
  const { t, locale, data, site } = page
  const { state, quote, command, wish } = compare
  const { data: found } = quote
  const offer = found?.offer
  const expired = useExpired(offer?.expiresAt ?? Infinity)
  const renew = () => {
    command.clear()
    quote.refetch().catch(() => undefined)
  }
  const again = (
    <Button icon="refresh" onClick={renew}>
      {t('ppRenew')}
    </Button>
  )
  if (command.error) return command.retryable ? command.problem : again
  if (compare.label === 'coFetchResults' && !offer && !quote.isError) return null
  if (
    state === 'free' ||
    (state === 'offer' && found && !offer && !found.running && compare.label === 'coCompare')
  )
    return (
      <Button icon="search" disabled={command.pending} onClick={compare.start}>
        {t(compare.label)}
      </Button>
    )
  if (state !== 'offer') return null
  // Without a supplier another price changes nothing. The line beside it says who can help.
  if (quote.isError)
    return quote.error instanceof RequestError && quote.error.code === 'not_configured' ? null : again
  if (!found || quote.isFetching || !offer)
    return (
      <Button icon="loading" disabled>
        {t('coPricing')}
      </Button>
    )
  const payer = data.directory?.organizations.find((o) => o.organizationId === site.organizationId)
  if (offer.blocked)
    return (
      <OwnLimit
        needed={offer.maximumCents}
        available={found.availableCents}
        limit={offer.blocked === 'limit' ? limitOf([offer]) : undefined}
        raised={renew}
      >
        {offer.blocked === 'balance' && payer ? (
          <TopUpButton {...page} view={{ organization: payer }} renew={renew} />
        ) : (
          again
        )}
      </OwnLimit>
    )
  if (expired) return again
  return (
    <span className="cx-buy">
      <Button
        review={offer.maximumCents}
        icon={command.pending ? 'loading' : 'search'}
        disabled={command.pending}
        onClick={() => compare.confirm(offer)}
      >
        {t('coAtMost', {
          action: t(compare.label),
          price: euro(offer.maximumCents, locale),
        })}
      </Button>
      <Popover
        label={t('coOfferDetails')}
        look="icon-only ghost"
        face={
          <>
            <Icon name="info" />
            <span className="sr">{t('coOfferDetails')}</span>
          </>
        }
      >
        <div className="cx-terms">
          <OfferPreview {...{ wish, offer }} town={null} quote={found} />
        </div>
      </Popover>
    </span>
  )
}
// What the purchase is and who pays it, in one line below the button.
export function CompareTerms({ compare }: { compare: Comparing }) {
  const { t, locale, site } = usePage()
  const { state, quote } = compare
  const { data: found } = quote
  const failed = compare.command.error ?? (quote.isError && state === 'offer' ? quote.error : null)
  if (failed) return <>{t(errorLabel(failed))}</>
  const offer = found?.offer
  if (state === 'offer' && found && !offer && found.running) return <>{t('srpRunning')}</>
  if (compare.label === 'coFetchResults' && !offer) return null
  if (state === 'free' || (state === 'offer' && found && !offer)) return <>{t('coCompareFree')}</>
  if (state !== 'offer' || !found || !offer) return null
  // The box of the action explains a limit.
  if (offer.blocked === 'limit' && offer.limit) return null
  if (offer.blocked) {
    const wallet = offer.blocked === 'balance'
    if (found.availableCents === null)
      return (
        <>
          {t(wallet ? 'koNoBalance' : 'koNoBudget')}. {t('buHidden')}
        </>
      )
    const rest = euro(found.availableCents, locale)
    return <>{t(wallet ? 'lvNoBalance' : 'lvNoLimit', { rest })}</>
  }
  const until = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  return (
    <>
      {t('coOfferTerms', {
        payer: payerText(t, found.payer, site.organization),
        time: until.format(offer.expiresAt),
      })}
    </>
  )
}

// In place of a comparison: what it would show and what it costs, or how far it is.
export function CompareGate({
  compare,
  part,
  ask,
}: {
  compare: Comparing
  part: 'topics' | 'intent'
  // Without a query nobody knows which first page to read.
  ask?: ReactNode
}) {
  const { t } = usePage()
  const { day } = useFigures()
  const { state, progress, failed } = compare
  const { ask: locked } = useLocked(state === 'locked')
  const backdrop = <GhostFacts />
  if (failed) return <LoadProblem query={failed} />
  if (compare.empty && compare.measuredAt && state === 'stored')
    return (
      <EmptyState
        state="empty"
        backdrop={backdrop}
        title={t('coEmptyResults', { date: day(compare.measuredAt) })}
      />
    )
  if (state === 'loading') return <EmptyState state="running" backdrop={backdrop} title={t('loading')} />
  if (state === 'running')
    return (
      <EmptyState
        state="running"
        {...{ backdrop }}
        title={t('coReadingFirst')}
        note={t('coKeepWorking')}
        progress={
          progress && {
            ...progress,
            label: t('coReadPages', { done: progress.done, total: progress.total }),
          }
        }
      />
    )
  return (
    <EmptyState
      state={state === 'locked' ? 'locked' : 'start'}
      {...{ backdrop }}
      title={t(part === 'topics' ? 'coTopicsLocked' : 'coIntentLocked')}
      note={t(
        state === 'off'
          ? 'coCompareOff'
          : state === 'nothing'
            ? 'coCompareWhich'
            : part === 'topics'
              ? 'coTopicsLockedText'
              : 'coIntentLockedText',
      )}
      action={state === 'nothing' ? ask : <CompareAction compare={compare} />}
      fine={<CompareTerms compare={compare} />}
      ask={locked}
    />
  )
}

// The words the first page writes about, this page beside every result that was read.
export function TopicMatrix({ found, most = 12 }: { found: Compared; most?: number }) {
  const { t } = usePage()
  const read = found.pages.filter(({ state, position }) => state === 'read' && position !== null)
  const rows = found.all.coverage.slice(0, most)
  if (!rows.length) return <p className="cx-say cx-alone">{t('coNoSharedTopics')}</p>
  return (
    <div className="cx-mx">
      <Table caption={t('coTopicsByPage')}>
        <thead>
          <tr>
            <th scope="col">{t('coTopic')}</th>
            <th scope="col" className="own">
              {t('coYou')}
            </th>
            {read.map(({ position, host }) => (
              <th key={position} scope="col" className="wide-cell">
                <span title={t('coPlaceOf', { position: position ?? 0, host })}>{position}</span>
              </th>
            ))}
            <th scope="col">{t('coFirstPage')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ word, own, positions }) => (
            <tr key={word} className={own === false ? 'miss' : undefined}>
              <th scope="row">{word}</th>
              <td className="own">
                {own === null ? (
                  <span title={t('coNotRead')}>–</span>
                ) : (
                  <span className={own ? 'c-good' : 'c-bad'}>
                    <Icon name={own ? 'done' : 'close'} />
                    <span className="sr">{t(own ? 'yes' : 'no')}</span>
                  </span>
                )}
              </td>
              {read.map(({ position }) => {
                const there = positions.includes(position ?? 0)
                return (
                  <td key={position} className="wide-cell">
                    <span className={'cx-dot' + (there ? '' : ' no')} />
                    <span className="sr">{t(there ? 'yes' : 'no')}</span>
                  </td>
                )
              })}
              <td className="num">{t('coOfTotal', { value: positions.length, total: read.length })}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

const kinds = ['offer', 'guide', 'home', 'other'] as const satisfies readonly PageKind[]
// Which kind of page stands on the first page, and which kind this one is.
export function PageKinds({ found }: { found: Compared }) {
  const { t } = usePage()
  const read = found.pages.flatMap(({ kind }) => (kind ? [kind] : []))
  const own = found.own.kind
  const counts = kinds.map((kind) => ({ kind, count: read.filter((k) => k === kind).length }))
  const [top] = [...counts].sort((a, b) => b.count - a.count)
  const phrase = found.own.kind && top?.count ? top.kind : null
  return (
    <>
      <div className="cx-kinds">
        {counts.map(({ kind, count }) => (
          <div key={kind} className={kind === own ? 'me' : undefined}>
            <span>
              {t(`coKind_${kind}`)}
              {kind === own && ', ' + t('coYou').toLowerCase()}
            </span>
            <span className="track">
              <Share value={read.length ? (100 * count) / read.length : 0} className="part" />
            </span>
            <span className="num">{t('coOfTotal', { value: count, total: read.length })}</span>
          </div>
        ))}
      </div>
      {phrase && (
        <p className="cx-say">
          {t(phrase === own ? 'coKindFits' : 'coKindDiffers', { kind: t(`coKind_${phrase}`) })}
        </p>
      )}
    </>
  )
}
