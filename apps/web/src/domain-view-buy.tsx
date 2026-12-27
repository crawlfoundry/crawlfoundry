import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { queryOptions, useQueries, useQueryClient } from '@tanstack/react-query'
import { Button, Check, Dialog, Icon, Notice, Table } from '@crawlfoundry/ui'
import { targetText } from '@crawlfoundry/contracts/market-target'
import type { OverviewModule } from '@crawlfoundry/contracts/domain-profile'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { decimal, euro, shortPrice, usdCeiling } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { Label } from './messages.ts'
import { blockNames, blocks, lineKey as keyOf, moduleDate } from '@crawlfoundry/contracts/domain-view'
import type { Line, OrderLine, Shared, TargetLine } from './domain-view-model.ts'
import {
  buyReviewed,
  checkedOffer,
  domainRequest,
  newBundle,
  reviewOffers,
} from './domain-view-purchase.ts'
import { useProfileApi } from './domain-profile-api.ts'
import { LoadProblem } from './evidence.tsx'

export const moduleLabel = {
  ranked: 'dvModRanked',
  totals: 'dvModTotals',
  history: 'dvModHistory',
  pages: 'dvModPages',
  rivals: 'dvModRivals',
  gap: 'dvModGap',
  linkTotals: 'dvModLinkTotals',
  anchors: 'dvModAnchors',
  referrers: 'dvModReferrers',
  linkPages: 'dvModLinkPages',
  linkHistory: 'dvModLinkHistory',
  linkDays: 'dvModLinkDays',
  linkChanges: 'dvModLinkChanges',
} as const satisfies Record<OverviewModule, Label>
const targetLabel = {
  targetKeywords: 'dvKeywords',
  targetPages: 'dvModPages',
  targetReferrers: 'dvRefDomains',
  targetLinks: 'dvLinks',
} as const satisfies Record<TargetLine['module'], Label>

// What the dialog reads. The backlinks use it for the lists of a folder or page.
export type BuyScope = Pick<
  Shared,
  | 'domain'
  | 'market'
  | 'today'
  | 'docs'
  | 'order'
  | 'price'
  | 'rowsOf'
  | 'isDue'
  | 'closeOrder'
  | 'ordered'
  | 'refresh'
>
type BuySurface = 'domainOverview' | 'backlinks'

// Reopening the dialog must not consume another quote slot. Only unused,
// unexpired offers for the same access, selection and preview can be reused.
function useOffers(shared: BuyScope, chosen: OrderLine[], surface: BuySurface) {
  const { client, generation, site, feed } = usePage()
  const cache = useQueryClient()
  const scope = ['dv-quote', generation, site.workspaceId, site.accessRevision]
  const options = chosen.map((line) => {
    const request = domainRequest(shared, line)
    return queryOptions({
      queryKey: [...scope, request, shared.rowsOf(line), shared.price(line)],
      queryFn: async () => checkedOffer(request, await client.quoteMarket(request)),
      retry: false,
      gcTime: 300000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      staleTime: ({ state }) => {
        const quote = state.data?.quote
        return quote?.maximumCents ? Math.max(0, quote.expiresAt - state.dataUpdatedAt) : 0
      },
    })
  })
  const queries = useQueries({ queries: options })
  const offers = queries.flatMap((q) => (q.data ? [q.data] : []))
  const byLine = new Map(chosen.map((line, i) => [keyOf(line), queries[i]?.data?.quote]))
  const updated = chosen.some((line) => {
    const quote = byLine.get(keyOf(line))
    return (
      quote &&
      !('target' in line) &&
      quote.maximumCents > 0 &&
      (quote.maximumCents !== shared.price(line) || quote.rows !== shared.rowsOf(line))
    )
  })
  const review = reviewOffers(offers)
  const { expiresAt } = review
  const ready = chosen.length > 0 && queries.every((q) => q.isSuccess && !q.isFetching)
  const failure = queries.find((q) => q.isError)
  const limited =
    failure?.error instanceof RequestError &&
    ['quotes_open', 'limit_reached'].includes(failure.error.code)
  const [expiredAt, expire] = useState<number>()
  useEffect(() => {
    if (!expiresAt) return
    const timer = window.setTimeout(() => expire(expiresAt), Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [expiresAt])
  const expired = !!expiresAt && expiredAt === expiresAt
  const signature = [site.workspaceId, site.accessRevision, review.signature].join(':')
  const current = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    current.current = signature
    return () => {
      current.current = undefined
    }
  }, [signature])
  const active = () => current.current === signature && feed.getSnapshot().generation === generation
  const send = () =>
    buyReviewed(
      review,
      active,
      (consent, request) => {
        // Even a lost response may follow a commit. Never reuse this ID next time.
        cache
          .invalidateQueries({ queryKey: [...scope, request], refetchType: 'none' })
          .catch(() => undefined)
        return client.buyMarket(consent)
      },
      newBundle(surface === 'backlinks' ? 'links' : 'domain'),
    )
  const refresh = () => {
    for (const q of queries) if (!failure || q.isError) q.refetch().catch(() => undefined)
  }
  return { review, byLine, updated, ready, failure, limited, expired, active, send, refresh }
}

export function QuoteTerms({ review }: { review: ReturnType<typeof reviewOffers> }) {
  const { t, locale, site } = usePage()
  const { maximumCents, expiresAt, availableCents, simulated } = review
  if (!maximumCents || availableCents === null || !expiresAt) return null
  const rate = review.offers.find(({ quote }) => quote.pricing)?.quote.pricing?.eurPerUsd
  return (
    <div className="sub">
      {rate && (
        <p>
          {t('dvBuyDirect')} {t('mlReserve')} · {euro(maximumCents, locale)} · 1 USD ={' '}
          {decimal(rate, locale)} EUR · {t('odRounding')}
        </p>
      )}
      <p>{t(simulated ? 'koSimulation' : rate ? 'mlNativeConsent' : 'mlDirectBilling')}</p>
      <p>
        <bdi>{site.organization}</bdi> · {t('mlBalance')} · {euro(availableCents, locale)} ·{' '}
        {t('koValid')} {displayDate(expiresAt, locale)}
      </p>
    </div>
  )
}

type Blocked = Exclude<Awaited<ReturnType<typeof buyReviewed>>, 'done'>

function offerIssue(
  { review, expired, limited }: ReturnType<typeof useOffers>,
  blocked?: Blocked,
): Label | undefined {
  if (blocked === 'unclear') return 'dvBuyUnclear'
  if (blocked === 'stopped') return 'dvBuyStopped'
  if (limited) return 'caTooManyOffers'
  if (expired) return 'koExpired'
  if (blocked === 'spending') return 'spendingLimit'
  if (review.invalid || blocked === 'changed') return 'koStale'
  if (review.short || blocked === 'budget') return 'mlOverBudget'
  return undefined
}

export function BuyDialog({
  shared,
  surface = 'domainOverview',
}: {
  shared: BuyScope
  surface?: BuySurface
}) {
  const { t, locale, linked } = usePage()
  const profile = useProfileApi()
  const { run, pending, problem, clear } = useCommand('domain-view-market')
  const initial = shared.order ?? []
  const [checked, setChecked] = useState(
    () => new Set(initial.filter((l) => !('target' in l && l.unticked)).map(keyOf)),
  )
  const [blocked, setBlocked] = useState<Blocked>()
  const aimed = initial.filter((l) => 'target' in l)
  const gaps = initial.filter((l): l is Line => l.module === 'gap')
  const whole: Line[] = [
    ...blockNames.flatMap((block) => blocks[block].map((module) => ({ module }))),
    ...gaps,
  ].filter(
    (l) => shared.price(l) !== undefined || !!(l.module !== 'gap' && moduleDate(shared.docs, l.module)),
  )
  // The parts of a folder or page stand alone. Their price comes with the offer.
  const lines: OrderLine[] = aimed.length ? aimed : whole
  const priced = (l: OrderLine) => 'target' in l || (shared.isDue(l) && shared.price(l) !== undefined)
  const chosen = lines.filter((l) => checked.has(keyOf(l)) && priced(l))
  const offers = useOffers(shared, chosen, surface)
  const { review, byLine, updated, ready, failure, limited, active, send, refresh } = offers
  const { maximumCents, externalUsd, expiresAt } = review
  const issue = offerIssue(offers, blocked)
  const stopped = blocked === 'unclear' || blocked === 'stopped'
  const price =
    externalUsd === null || linked ? euro(maximumCents, locale) : usdCeiling(externalUsd, locale)
  if (!shared.order) return null

  function buy() {
    if (!ready || pending || !active() || issue) return
    clear()
    setBlocked(undefined)
    run(
      async () => {
        if (!active() || !expiresAt || expiresAt <= Date.now()) return 'changed' as const
        // The page counts as opened by its own fetch from the first order on.
        await profile.opened({ domain: shared.domain, surface })
        return send()
      },
      (result) => {
        if (result === 'done') shared.ordered()
        else {
          setBlocked(result)
          shared.refresh()
        }
      },
    )
  }

  function recheck() {
    clear()
    setBlocked(undefined)
    refresh()
  }

  const rows = lines.map((line) => {
    const date =
      'target' in line
        ? undefined
        : line.module === 'gap'
          ? shared.docs.gaps.get(line.rival ?? '')?.date
          : moduleDate(shared.docs, line.module)
    return { line, date, cents: shared.price(line), quote: byLine.get(keyOf(line)) }
  })
  // Only what can be bought is a row. Current parts are one line, named in its tooltip.
  const buyable = rows.filter((r) => priced(r.line))
  const reused = rows.filter((r) => !shared.isDue(r.line) && r.date)
  const reusedDays = [...new Set(reused.map((r) => r.date!))].sort()
  const name = (line: OrderLine) =>
    'target' in line
      ? t(targetLabel[line.module])
      : t(moduleLabel[line.module]) + (line.rival ? ' · ' + line.rival : '')
  // What was already saved costs nothing. Without an offer the price is not known yet.
  const amount = (quote: ReturnType<typeof byLine.get>, cents: number | undefined) => {
    if (quote?.documentId) return t('ppFree')
    if (quote?.pricing && !linked) return usdCeiling(quote.pricing.externalUsd, locale)
    const known = quote?.maximumCents ?? cents
    return known === undefined ? '–' : euro(known, locale)
  }
  const title = t('dvBuyTitle', { domain: targetText(shared.domain, aimed[0]?.target) })
  return (
    <Dialog
      title={title}
      close={() => !pending && shared.closeOrder()}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="dv-buy">
        <Table caption={title}>
          <thead>
            <tr>
              <th scope="col">{t('dvBuyModule')}</th>
              <th scope="col" className="number">
                {t('dvBuyRows')}
              </th>
              <th scope="col" className="number">
                {t('dvBuyPrice')}
              </th>
            </tr>
          </thead>
          <tbody>
            {buyable.map(({ line, cents, quote }) => (
              <tr key={keyOf(line)}>
                <th scope="row">
                  <Check
                    label={name(line)}
                    checked={checked.has(keyOf(line))}
                    disabled={pending || stopped}
                    change={(on) => {
                      clear()
                      setChecked((set) => {
                        const next = new Set(set)
                        if (on) next.add(keyOf(line))
                        else next.delete(keyOf(line))
                        return next
                      })
                    }}
                  />
                  {quote?.pricing && !linked && !quote.documentId && (
                    <small className="sub">
                      {t('ppBaseFee')} {shortPrice(quote.pricing.baseUsd, locale, 'USD')} +{' '}
                      {quote.rows.toLocaleString(locale)} ×{' '}
                      {shortPrice(quote.pricing.rowUsd, locale, 'USD')}
                    </small>
                  )}
                </th>
                <td className="number">
                  {(quote?.rows ?? shared.rowsOf(line))?.toLocaleString(locale) ?? '–'}
                </td>
                <td className="number">{amount(quote, cents)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        {reused.length > 0 && (
          <p
            className="sub dv-buy-reused"
            title={reused.map((r) => name(r.line) + ' · ' + formatDay(r.date!, locale)).join('\n')}
          >
            <Icon name="check" />
            {reusedDays.length === 1
              ? t('dvBuyReused', { count: reused.length, date: formatDay(reusedDays[0]!, locale) })
              : t('dvBuyReusedSince', { count: reused.length, date: formatDay(reusedDays[0]!, locale) })}
          </p>
        )}
        {ready && !review.invalid && <QuoteTerms review={review} />}
        {problem}
        {ready && updated && !issue && <Notice tone="amber" title={t('dvBuyUpdated')} />}
        {failure && !limited && (
          <OwnLimit error={failure.error}>
            <LoadProblem error={failure.error} retry={recheck} />
          </OwnLimit>
        )}
        {issue && (
          <OwnLimit
            refused={issue === 'spendingLimit'}
            needed={issue === 'mlOverBudget' && review.short ? maximumCents : undefined}
            available={review.availableCents}
          >
            <Notice tone="amber" icon={stopped ? 'warning' : 'clock'} title={t(issue)} />
          </OwnLimit>
        )}
        <div className="dv-buy-foot">
          <span className="sub">
            {[shared.market.market, shared.market.language].join(' · ')} ·{' '}
            {formatDay(shared.today, locale)}
          </span>
          <span className="dv-grow" />
          <span className="dv-buy-sum" title={t('dvBuyTerms')}>
            {t('dvBuyMax')} <strong>{ready && !review.invalid ? price : '–'}</strong>
            <Icon name="info" />
          </span>
          <span className="dv-buy-actions">
            <Button disabled={pending} onClick={shared.closeOrder}>
              {t(stopped ? 'close' : 'cancel')}
            </Button>
            {stopped ? null : issue ? (
              <Button variant="primary" icon="refresh" disabled={pending} onClick={recheck}>
                {t('koReview')}
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={pending || (!ready && chosen.length > 0) ? 'loading' : 'wallet'}
                aria-label={ready && externalUsd ? t('dvBuyConfirm', { price }) : undefined}
                disabled={pending || !ready}
                onClick={buy}
              >
                {!ready
                  ? t('koReview')
                  : externalUsd && !linked
                    ? t('dvBuyDirectConfirm')
                    : maximumCents
                      ? t('dvBuyConfirm', { price })
                      : t('dvOpenView')}
              </Button>
            )}
          </span>
        </div>
      </div>
    </Dialog>
  )
}
