import './domain-view-buy.css'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { queryOptions, useQueries, useQueryClient } from '@tanstack/react-query'
import { Button, ChartFrame, Check, Icon, Notice, Pager } from '@crawlfoundry/ui'
import { targetText } from '@crawlfoundry/contracts/market-target'
import { isLinkModule, type OverviewModule } from '@crawlfoundry/contracts/domain-profile'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import type { MarketQuote, OrderBundle } from '@crawlfoundry/contracts/market-orders'
import { RequestError } from './api.ts'
import { payerText } from './balance-wording.ts'
import { usePage } from './context.ts'
import { Hint } from './budget-parts.tsx'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro, invoiceOf, Price, type Invoice } from './order-money.tsx'
import { OwnLimit } from './team-spending-request.tsx'
import type { Label, Translate } from './messages.ts'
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
import { marketChoices, marketKey } from './market-choices.ts'
import { pagerText } from './overview-pager.ts'
import { useNarrow, WindowFrame } from './window-frame.tsx'

export const moduleLabel = {
  ranked: 'dvModRanked',
  paid: 'mrPaid',
  lostKeywords: 'mrLostKeywords',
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
> &
  Partial<Pick<Shared, 'modules'>> & {
    // The day of a saved part when the documents themselves are not at hand.
    savedOn?: (module: OverviewModule) => string | undefined
  }
type BuySurface = 'domainOverview' | 'backlinks'

// Reopening the dialog must not consume another quote slot. Only unused,
// unexpired offers for the same access, selection and preview can be reused.
export type OfferLine = {
  key: string
  request: QuoteMarket
  // What the page showed for it before the offer, undefined without a price.
  shown?: { cents: number | undefined; rows: number | undefined } | undefined
}
export function useOffers(chosen: OfferLine[], bundle: OrderBundle['kind']) {
  const { client, generation, site, feed } = usePage()
  const cache = useQueryClient()
  const scope = ['dv-quote', generation, site.workspaceId, site.accessRevision]
  const options = chosen.map(({ request, shown }) =>
    queryOptions({
      queryKey: [...scope, request, shown?.rows, shown?.cents],
      queryFn: async () => checkedOffer(request, await client.quoteMarket(request)),
      retry: false,
      gcTime: 300000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      staleTime: ({ state }) => {
        const quote = state.data?.quote
        return quote?.maximumCents ? Math.max(0, quote.expiresAt - state.dataUpdatedAt) : 0
      },
    }),
  )
  const queries = useQueries({ queries: options })
  const offers = queries.flatMap((q) => (q.data ? [q.data] : []))
  const byLine = new Map(chosen.map(({ key }, i) => [key, queries[i]?.data?.quote]))
  const updated = chosen.some(({ key, shown }) => {
    const quote = byLine.get(key)
    return (
      quote &&
      shown &&
      quote.maximumCents > 0 &&
      (quote.maximumCents !== shown.cents || quote.rows !== shown.rows)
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
      newBundle(bundle),
    )
  const refresh = () => {
    for (const q of queries) if (!failure || q.isError) q.refetch().catch(() => undefined)
  }
  return { review, byLine, updated, ready, failure, limited, expired, active, send, refresh }
}

type Review = ReturnType<typeof reviewOffers>
export function reviewHint(t: Translate, review: Review) {
  if (!review.maximumCents || review.invalid) return undefined
  return review.simulated ? t('koSimulation') : t('dvBuyTerms', undefined, review.payer)
}

function reviewNote(t: Translate, review: Review) {
  if (review.simulated) return t('koSimulation')
  const label = review.externalUsd ? 'mlNativeConsent' : 'mlDirectBilling'
  return t(label, undefined, review.payer)
}

// What the supplier invoices for the whole purchase, on the own account only.
export const reviewInvoice = (review: Review): Invoice | undefined =>
  review.externalUsd === null
    ? undefined
    : {
        usd: review.externalUsd,
        rate: review.offers.find(({ quote }) => quote.pricing)?.quote.pricing?.eurPerUsd,
      }

export type Blocked = Exclude<Awaited<ReturnType<typeof buyReviewed>>, 'done'>

export function offerIssue(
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

export type Row = {
  key: string
  group?: Group
  name: string
  rows: number | undefined
  quote: MarketQuote | undefined
  cents: number | undefined
}
const groups = {
  keywords: 'dvKeywords',
  links: 'dvLinks',
  rivals: 'dvBlockRivals',
} as const satisfies Record<string, Label>
type Group = keyof typeof groups
const groupNames = Object.keys(groups) as Group[]
const groupOf = ({ module }: OrderLine): Group => {
  if (module === 'targetKeywords' || module === 'targetPages') return 'keywords'
  if (module === 'targetReferrers' || module === 'targetLinks') return 'links'
  if (module === 'rivals' || module === 'gap') return 'rivals'
  return isLinkModule(module) ? 'links' : 'keywords'
}

// Groups in columns of a fixed height, their headings included. A group stays in one piece
// unless it is higher than a column. What does not fit is on the next page.
type Stack = { name: Group; rows: Row[] }[]
const stackSize = (stack: Stack) => stack.reduce((sum, part) => sum + part.rows.length + 1, 0)
function stacked(rows: Row[], height: number, wide: boolean) {
  const parts = groupNames.flatMap((name) => {
    const own = rows.filter((row) => row.group === name)
    return Array.from({ length: Math.ceil(own.length / (height - 1)) }, (_, i) => ({
      name,
      rows: own.slice(i * (height - 1), (i + 1) * (height - 1)),
    }))
  })
  // A second column only when one does not hold everything.
  const columns = wide && stackSize(parts) > height ? 2 : 1
  const pages: Stack[][] = []
  for (const part of parts) {
    const free = pages
      .at(-1)
      ?.filter((stack) => stackSize(stack) + part.rows.length + 1 <= height)
      .toSorted((a, b) => stackSize(a) - stackSize(b))[0]
    if (free) free.push(part)
    else pages.push([[part], ...Array.from({ length: columns - 1 }, (): Stack => [])])
  }
  return pages
}

// One part of the purchase: its name, its quantity and its price.
export function BuyLine({
  row: { name, rows, quote, cents },
  checked,
  disabled,
  change,
}: {
  row: Row
  checked: boolean
  disabled: boolean
  change: (on: boolean) => void
}) {
  const { t, locale } = usePage()
  // What was already saved costs nothing. Without an offer the price is not known yet.
  const known = quote?.maximumCents ?? cents
  return (
    <li>
      <span title={name}>
        <Check label={name} checked={checked} disabled={disabled} change={change} />
      </span>
      <small className="sub">{rows !== undefined && t('dvBuyLineRows', { count: rows })}</small>
      <b>
        {quote?.documentId ? (
          t('ppFree')
        ) : (
          <Price invoice={quote?.pricing && invoiceOf(quote.pricing, quote.rows)}>
            {known === undefined ? '–' : euro(known, locale)}
          </Price>
        )}
      </b>
    </li>
  )
}

// Who pays, what is left and how long the price holds.
export function BuyTerms({ review }: { review: Review | undefined }) {
  const { t, locale, site } = usePage()
  const payer =
    review?.payer || review?.simulated
      ? payerText(t, review.payer ?? 'wallet', site.organization, review.simulated)
      : undefined
  const time = (at: number) =>
    new Intl.DateTimeFormat(locale, {
      ...(new Date(at).toDateString() !== new Date().toDateString() && { dateStyle: 'medium' }),
      timeStyle: 'short',
    }).format(at)
  // What the confirmation allows and who invoices it, without a paragraph of its own.
  const note = review && [reviewHint(t, review), reviewNote(t, review)].filter(Boolean).join(' ')
  const facts: { label: Label; value: ReactNode }[] = [
    { label: 'ppPayer', value: payer && note ? <Hint tip={payer + '. ' + note}>{payer}</Hint> : '–' },
    {
      label: 'koAvailable',
      value:
        review?.maximumCents && review.availableCents === null ? (
          <Hint tip={t('buHidden')}>–</Hint>
        ) : review?.availableCents == null ? (
          '–'
        ) : (
          euro(review.availableCents, locale)
        ),
    },
    {
      label: 'ppValid',
      value: review?.expiresAt ? t('ppTime', { time: time(review.expiresAt) }) : '–',
    },
  ]
  return (
    <dl className="dv-order-terms" aria-busy={!review}>
      {facts.map(({ label, value }) => (
        <div key={label}>
          <dt>{t(label)}</dt>
          <dd>{review ? value : <i className="win-bone" />}</dd>
        </div>
      ))}
    </dl>
  )
}

export function BuyDialog({
  shared,
  surface = 'domainOverview',
  page = false,
}: {
  shared: BuyScope
  surface?: BuySurface
  // The second page of a window, with the height of its first one.
  page?: boolean
}) {
  const { t, locale } = usePage()
  const profile = useProfileApi()
  const initial = shared.order ?? []
  const [checked, setChecked] = useState(
    () => new Set(initial.filter((l) => !('target' in l && l.unticked)).map(keyOf)),
  )
  const [leaf, turn] = useState(1)
  const aimed = initial.filter((l) => 'target' in l)
  const gaps = initial.filter((l): l is Line => l.module === 'gap')
  const savedOn = (line: OrderLine) => {
    if ('target' in line) return undefined
    if (line.module === 'gap') return shared.docs.gaps.get(line.rival ?? '')?.date
    return shared.savedOn?.(line.module) ?? moduleDate(shared.docs, line.module)
  }
  const whole: Line[] = [
    ...blockNames.flatMap((block) => blocks[block].map((module) => ({ module }))),
    ...gaps,
  ].filter((l) => shared.price(l) !== undefined || (l.module !== 'gap' && !!savedOn(l)))
  // The parts of a folder or page stand alone. Their price comes with the offer.
  const lines: OrderLine[] = aimed.length ? aimed : whole
  const priced = (l: OrderLine) => 'target' in l || (shared.isDue(l) && shared.price(l) !== undefined)
  const chosen = lines.filter((l) => checked.has(keyOf(l)) && priced(l))
  const offers = useOffers(
    chosen.map((line) => ({
      key: keyOf(line),
      request: domainRequest(shared, line),
      ...(!('target' in line) && {
        shown: { cents: shared.price(line), rows: shared.rowsOf(line) },
      }),
    })),
    surface === 'backlinks' ? 'links' : 'domain',
  )
  if (!shared.order) return null
  const { byLine } = offers
  const name = (line: OrderLine) =>
    'target' in line
      ? t(targetLabel[line.module])
      : t(moduleLabel[line.module]) + (line.rival ? ' · ' + line.rival : '')
  // Only what can be bought is a row. Current parts are one line, named in its tooltip.
  const rows: Row[] = lines.filter(priced).map((line) => {
    const key = keyOf(line)
    const quote = byLine.get(key)
    return {
      ...{ key, quote, group: groupOf(line), name: name(line), cents: shared.price(line) },
      rows: quote?.rows ?? shared.rowsOf(line),
    }
  })
  const reused = lines.flatMap((line) => {
    const day = shared.isDue(line) ? undefined : savedOn(line)
    return day ? [{ name: name(line), day }] : []
  })
  const noLosses =
    !aimed.length &&
    shared.modules?.some((m) => m.module === 'lostKeywords' && m.reason === 'not_configured')
  const { market } = shared
  const place = marketChoices(locale).find(({ value }) => value === marketKey(market))?.label
  const facts = [place, t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop')]

  return (
    <OrderPage
      title={t('dvBuyHead')}
      name={targetText(shared.domain, aimed[0]?.target)}
      facts={facts.join(' · ')}
      offers={offers}
      selected={chosen.length}
      page={page}
      close={shared.closeOrder}
      before={async () => {
        await profile.opened({ domain: shared.domain, surface })
      }}
      done={(result) => {
        if (result === 'done') shared.ordered()
        else shared.refresh()
      }}
      extra={
        <>
          <Reused parts={reused} />
          {noLosses && (
            <p className="sub dv-order-reused">
              <Icon name="info" />
              <span>
                {t('mrLostKeywords')} · {t('mrLossesUnavailable')}
              </span>
            </p>
          )}
        </>
      }
    >
      {({ narrow, trouble, locked, clear }) => {
        // Rows that fit, headings included. A pager takes the place of three of them, a notice of
        // more in a window that has the height of the one around it.
        const most =
          (narrow ? 13 : 9) - (reused.length > 0 ? 1 : 0) - (trouble && (narrow || page) ? 4 : 0)
        const whole = stacked(rows, most, !narrow)
        const height = whole.length > 1 ? most - (narrow || page ? 3 : 1) : most
        const pages = whole.length > 1 ? stacked(rows, height, !narrow) : whole
        const at = Math.min(leaf, Math.max(1, pages.length))
        const sizes = pages.map((columns) => columns.flat().reduce((n, part) => n + part.rows.length, 0))
        const before = sizes.slice(0, at - 1).reduce((n, size) => n + size, 0)
        const text = pagerText(t, locale)
        // As high as the fullest page, so turning one moves nothing.
        const tallest = Math.max(0, ...pages.flat().map(stackSize))
        return (
          <>
            <ChartFrame
              className="dv-order-lines"
              minHeight={pages.length > 1 ? tallest * (narrow ? 28 : 32) : 0}
            >
              {pages[at - 1]?.map((column, index) => (
                <div key={index}>
                  {column.map((part) => (
                    <section key={part.name}>
                      <h3>{t(groups[part.name])}</h3>
                      <ul>
                        {part.rows.map((row) => (
                          <BuyLine
                            key={row.key}
                            row={row}
                            checked={checked.has(row.key)}
                            disabled={locked}
                            change={(on) => {
                              clear()
                              setChecked((set) => {
                                const next = new Set(set)
                                if (on) next.add(row.key)
                                else next.delete(row.key)
                                return next
                              })
                            }}
                          />
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              ))}
            </ChartFrame>
            {pages.length > 1 && (
              <Pager
                compact
                page={at}
                pageSize={1}
                total={pages.length}
                sizes={[1]}
                change={(next) => turn(next.page)}
                text={{
                  ...text,
                  range: () => text.range(before + 1, before + (sizes[at - 1] ?? 0), rows.length),
                }}
              />
            )}
          </>
        )
      }}
    </OrderPage>
  )
}

type OrderRows = {
  narrow: boolean
  trouble: boolean
  locked: boolean
  clear: () => void
}
export function OrderPage({
  lists = false,
  title,
  name,
  facts,
  offers,
  selected,
  page = false,
  close,
  before,
  done,
  extra,
  children,
}: {
  lists?: boolean
  title: string
  name: string
  facts: string
  offers: ReturnType<typeof useOffers>
  selected: number
  page?: boolean
  close: () => void
  before?: () => Promise<void>
  done: (result: Blocked | 'done') => void
  extra?: ReactNode
  children: (rows: OrderRows) => ReactNode
}) {
  const { t, locale } = usePage()
  const { run, pending, problemIn, saleClosed, clear } = useCommand(
    lists ? 'competitor-lists' : 'domain-view-market',
  )
  const problem = problemIn(close)
  const [blocked, setBlocked] = useState<Blocked>()
  const frame = useRef<HTMLDivElement>(null)
  const narrow = useNarrow(frame, 600)
  const { review, updated, ready, failure, limited, active, send, refresh } = offers
  const { maximumCents, expiresAt } = review
  const issue = offerIssue(offers, blocked)
  const stopped = saleClosed || blocked === 'unclear' || blocked === 'stopped'
  // A limit is raised above the button, or fewer reports are chosen.
  const capped = issue === 'mlOverBudget' && review.short && !!review.limit
  const price = euro(maximumCents, locale)
  const known = ready && !review.invalid
  function buy() {
    if (stopped || !ready || pending || !active() || issue) return
    clear()
    setBlocked(undefined)
    run(
      async () => {
        if (!active() || !expiresAt || expiresAt <= Date.now()) return 'changed' as const

        if (before) await before()
        if (!active() || expiresAt <= Date.now()) return 'changed' as const
        return send()
      },
      (result) => {
        if (result !== 'done') setBlocked(result)
        done(result)
      },
    )
  }
  function recheck() {
    clear()
    setBlocked(undefined)
    refresh()
  }

  const stuck = !!failure && !limited
  const trouble = !!issue || !!problem || stuck || (ready && updated)
  return (
    <WindowFrame title={title} className="dv-order-window" close={() => !pending && close()} settled>
      {() => (
        <>
          <div className="dv-order" ref={frame} data-narrow={narrow || undefined}>
            <p className="dv-order-about">
              <strong>
                <bdi>{name}</bdi>
              </strong>
              <small className="sub">{facts}</small>
            </p>
            {children({ narrow, trouble, locked: pending || stopped, clear })}
            {extra}
            {problem}
            {ready && updated && !issue && <Notice tone="amber" title={t('dvBuyUpdated')} />}
            {stuck && (
              <OwnLimit error={failure.error}>
                <LoadProblem priceCheck error={failure.error} retry={recheck} />
              </OwnLimit>
            )}
            {issue ? (
              <OwnLimit
                refused={issue === 'spendingLimit'}
                needed={issue === 'mlOverBudget' && review.short ? maximumCents : undefined}
                available={review.availableCents}
                limit={review.limit}
                raised={recheck}
              >
                <Notice tone="amber" icon={stopped ? 'warning' : 'clock'} title={t(issue)} />
              </OwnLimit>
            ) : (
              ready && <OwnLimit fits needed={maximumCents} />
            )}
            {/* Stays in place with nothing chosen, so no tick moves the window. */}
            {(!issue || issue === 'mlOverBudget') && !stuck && !problem && (
              <div className="dv-order-sum">
                <BuyTerms review={known || !selected ? review : undefined} />
                <span className={lists ? 'dv-buy-sum' : undefined}>
                  <small className="sub">{t(lists ? 'dvBuyMax' : 'ppAtMost')}</small>
                  <strong>
                    <Price invoice={known && maximumCents ? reviewInvoice(review) : undefined}>
                      {known ? price : '–'}
                    </Price>
                  </strong>
                </span>
              </div>
            )}
          </div>
          <div className="win-foot">
            <span className="win-say" />
            <Button disabled={pending} onClick={close}>
              {t(page ? 'back' : stopped ? 'close' : 'cancel')}
            </Button>
            {stopped ? null : issue && !capped ? (
              <Button variant="primary" icon="refresh" disabled={pending} onClick={recheck}>
                {t('koReview')}
              </Button>
            ) : (
              <FetchButton
                lists={lists}
                price={ready && !issue && !problem ? price : undefined}
                free={!maximumCents}
                busy={pending || (!ready && !stuck && selected > 0)}
                blocked={capped}
                buy={buy}
              />
            )}
          </div>
        </>
      )}
    </WindowFrame>
  )
}

// The price stands on the button. Without a checked one nothing can be bought.
function FetchButton({
  lists,
  price,
  free,
  busy,
  blocked,
  buy,
}: {
  lists: boolean
  price: string | undefined
  free: boolean
  busy: boolean
  blocked: boolean
  buy: () => void
}) {
  const { t } = usePage()
  return (
    <Button
      review={price}
      variant={blocked ? 'plain' : 'primary'}
      icon={busy ? 'loading' : 'download'}
      disabled={busy || !price || blocked}
      onClick={buy}
    >
      {price && free
        ? t(lists ? 'cgTakeSaved' : 'dvOpenView')
        : lists
          ? t('dvBuyDirectConfirm', { price: price ?? '–' })
          : t('dvBuyFetch', { price: price ?? '–' })}
    </Button>
  )
}

// Current parts cost nothing and stay as they are.
function Reused({ parts }: { parts: { name: string; day: string }[] }) {
  const { t, locale } = usePage()
  const days = [...new Set(parts.map((part) => part.day))].sort()
  if (!days[0]) return null
  return (
    <p
      className="sub dv-order-reused"
      title={parts.map((part) => part.name + ' · ' + formatDay(part.day, locale)).join('\n')}
    >
      <Icon name="check" />
      <span>
        {t(days.length === 1 ? 'dvBuyReused' : 'dvBuyReusedSince', {
          count: parts.length,
          date: formatDay(days[0], locale),
        })}
      </span>
      <b>{t('ppFree')}</b>
    </p>
  )
}
