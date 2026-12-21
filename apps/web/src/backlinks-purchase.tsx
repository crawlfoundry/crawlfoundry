import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  type BacklinkModule,
  type BacklinkPart,
  type BacklinkPrices,
  type BacklinkSource,
  type BacklinkView,
  directStartCents,
} from '@crawlfoundry/contracts/backlinks'
import type { QuoteMarket } from '@crawlfoundry/contracts/market-library'
import { Button, Dialog, Notice, Table } from '@crawlfoundry/ui'
import { useProfileApi } from './domain-profile-api.ts'
import { buyTracked, checkedOffer, reviewOffers, type buyReviewed } from './domain-view-purchase.ts'
import { useExpired } from './evidence.tsx'
import { RequestError } from './api.ts'
import { displayDate, usePage } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { usePurchasePreference, type QuietPurchase } from './purchase-preference.ts'
import { isLimit, LimitNotice } from './backlinks-limit.tsx'
import { decimal, euro, usd } from './order-money.tsx'
import { reportNames } from './market-report-data.ts'
import { Mark } from './backlinks-charts.tsx'
import type { BacklinkTarget } from './backlinks-state.ts'

const today = () => new Date().toISOString().slice(0, 10)
export const sourceNames = {
  profile: ['b2SrcProfile', 'b2SrcProfileHint'],
  domains: ['b2SrcDomains', 'b2SrcRows'],
  links: ['b2SrcLinks', 'b2SrcRows'],
  anchors: ['b2SrcAnchors', 'b2SrcRows'],
  rivals: ['b2SrcRivals', 'b2SrcRivalsHint'],
} as const
export const courseModules = new Set<BacklinkModule>([
  'linkTotals',
  'linkDays',
  'linkChanges',
  'linkHistory',
])
export const sum = (parts: { maximumCents: number }[]) => parts.reduce((n, p) => n + p.maximumCents, 0)

// ---------------------------------------------------------------- purchase

// A started fetch survives the step from the entry to the situation of its domain.
const waitKey = (domain: string) => 'cf-backlinks-wait:' + domain
const waitMs = 180000
type Waiting = { since: number; modules: BacklinkModule[] }
function storedWait(domain: string): Waiting | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(waitKey(domain)) ?? 'null') as Waiting | null
    return value && Date.now() - value.since < waitMs ? value : undefined
  } catch {
    return undefined
  }
}
type Saved = Pick<BacklinkView, 'modules' | 'failed'>
// A fetch has ended once every awaited module carries a day from its start on or failed since.
const arrived = (wait: Waiting, have: Saved | undefined) => {
  if (!have) return false
  const day = new Date(wait.since).toISOString().slice(0, 10)
  const list = wait.modules.length ? wait.modules : (Object.keys(have.modules) as BacklinkModule[])
  return (
    list.length > 0 &&
    list.every(
      (m) =>
        (have.modules[m] ?? '') >= day ||
        have.failed.some((f) => f.module === m && f.at >= wait.since - 60000),
    )
  )
}

type Review = ReturnType<typeof reviewOffers> & {
  parts: BacklinkPart[]
  changed: boolean
  scope: string
  active: () => boolean
}
export type Fetch = ReturnType<typeof useFetch>
export function useFetch(
  target: Pick<BacklinkTarget, 'domain'> & { draft?: string },
  prices: BacklinkPrices | undefined,
  refresh: () => void,
  after?: () => void,
  // The saved and failed modules of the domain. The wait ends once the fetched ones ended.
  have?: Saved,
) {
  const { client, t, site, feed, generation } = usePage()
  const profile = useProfileApi()
  const command = useCommand('backlinks-fetch')
  const preference = usePurchasePreference()
  // Competitors cost a history each and are only fetched when someone ticks them.
  const [off, setOff] = useState<BacklinkSource[]>(['rivals'])
  const [saved, setReview] = useState<Review>()
  const [waiting, setWaiting] = useState<Waiting | undefined>(() => storedWait(target.domain))
  const done = !!waiting && arrived(waiting, have)
  useEffect(() => {
    if (!done) return
    sessionStorage.removeItem(waitKey(target.domain))
    setWaiting(undefined)
  }, [done, target.domain])
  // Competitors by month, or daily with gained and lost (dearer, finer).
  const [daily, setDaily] = useState(false)
  const matches = prices?.workspaceId === site.workspaceId && prices?.domain === target.domain
  const canBuy = matches && !!prices?.canBuy
  const sources = matches ? prices.sources : []
  const chosen = sources.filter((s) => !off.includes(s.id))
  const partsOf = (s: BacklinkPrices['sources'][number]) =>
    s.id === 'rivals' && daily ? [...s.parts, ...s.detail] : s.parts
  const parts = chosen.flatMap(partsOf)
  const total = sum(parts)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => {
      if (Date.now() - waiting.since > waitMs) {
        sessionStorage.removeItem(waitKey(target.domain))
        setWaiting(undefined)
      } else refresh()
    }, 4000)
    return () => window.clearInterval(timer)
  }, [waiting, refresh, target.domain])
  // A new draft, price list, permission or workspace invalidates a request in
  // flight as well as an already open review. A price can expire between parts.
  const scope = JSON.stringify([
    site.workspaceId,
    site.organizationId,
    site.revision,
    site.accessRevision,
    generation,
    target.domain,
    target.draft,
    prices,
    off,
    daily,
  ])
  const ticket = useRef(0)
  useLayoutEffect(
    () => () => {
      ticket.current++
    },
    [scope],
  )
  const review = saved?.scope === scope ? saved : undefined
  const [blocked, setBlocked] = useState<Exclude<Awaited<ReturnType<typeof buyReviewed>>, 'done'>>()
  const [origin, setOrigin] = useState<'page' | 'fill'>('page')
  const expired = useExpired(review?.expiresAt ?? 0)
  const cancel = () => {
    ticket.current++
    setReview(undefined)
    setBlocked(undefined)
    command.clear()
  }

  async function buy(order: Review, quiet?: QuietPurchase) {
    const { outcome, running, declined } = await buyTracked(order, order.active, client.buyMarket, quiet)
    if (!order.active()) return
    if (running.size) {
      const wait = {
        since: waiting?.since ?? Date.now(),
        modules: [
          ...(waiting?.modules ?? []),
          ...order.parts.flatMap((p, i) =>
            p.domain === target.domain && running.has(order.offers[i]!.quote.id) ? [p.module] : [],
          ),
        ],
      }
      sessionStorage.setItem(waitKey(target.domain), JSON.stringify(wait))
      setWaiting(wait)
    }
    if (declined) {
      const remaining = order.offers.flatMap(({ quote }, i) =>
        running.has(quote.id) || quote.documentId ? [] : [i],
      )
      return setReview({
        ...order,
        ...reviewOffers(remaining.map((i) => order.offers[i]!)),
        parts: remaining.map((i) => order.parts[i]!),
        changed: running.size > 0,
      })
    }
    if (outcome !== 'done') return setBlocked(outcome)
    setReview(undefined)
    if (!running.size) refresh()
    after?.()
  }
  function start(only?: BacklinkPart[], from: 'page' | 'fill' = 'page') {
    const list = only ?? parts
    if (!list.length || command.pending || review || (waiting && !done) || !canBuy || !prices) return
    const quiet = preference.quietPurchase(sum(list))
    const requestId = ++ticket.current
    const day = today()
    const active = () =>
      ticket.current === requestId && feed.getSnapshot().generation === generation && today() === day
    setOrigin(from)
    setBlocked(undefined)
    command.run(async () => {
      if (!active()) return
      // Partial fetches may select only parts of this site's current preview.
      const offered = sources.flatMap((s) =>
        [...s.parts, ...s.detail].filter((p) =>
          s.id === 'rivals'
            ? target.domain === site.domain && p.domain !== target.domain
            : p.domain === target.domain,
        ),
      )
      if (
        list.some((p) => !offered.includes(p)) ||
        new Set(list.map((p) => p.domain + ':' + p.module)).size !== list.length
      )
        throw new RequestError('conflict')
      const opened = await profile.opened({ domain: target.domain, surface: 'backlinks' })
      if (!active()) return
      if (opened.workspaceId !== site.workspaceId || opened.domain !== target.domain)
        throw new RequestError('proxy')
      const offers = await Promise.all(
        list.map(async (part) => {
          const request: QuoteMarket = {
            selection: {
              kind: 'marketLinks',
              domain: part.domain,
              market: prices.market,
              from: day,
              to: day,
              page: 1,
            },
            refresh: true,
            rows: part.rows,
            ...(part.previewId && { previewId: part.previewId }),
            ...(part.module !== 'links' && { report: { type: part.module } }),
          }
          return checkedOffer(request, await client.quoteMarket(request))
        }),
      )
      if (!active()) return
      const terms = reviewOffers(offers)
      if (terms.invalid) return setBlocked('changed')
      const changed = offers.some(
        ({ request, quote }, i) =>
          quote.maximumCents !== list[i]!.maximumCents ||
          (quote.maximumCents > 0 &&
            (!request.previewId ||
              quote.matchesPreview !== true ||
              quote.rows !== list[i]!.rows ||
              !!quote.pricing !== prices.direct)),
      )
      const order = { ...terms, parts: list, changed, scope, active }
      // A matched small purchase starts directly. A newly free batch costs
      // nothing. All other changes require a fresh, explicit confirmation.
      if (
        terms.maximumCents &&
        (changed ||
          terms.maximumCents >= directStartCents ||
          !quiet?.allowed() ||
          terms.short ||
          !terms.expiresAt ||
          terms.expiresAt <= Date.now())
      )
        setReview(order)
      else await buy(order, terms.maximumCents > 0 ? quiet : undefined)
    })
  }
  const disabled = !!blocked || !!review?.short || expired
  function confirm() {
    if (!review || command.pending || disabled) return
    command.run(() => buy(review))
  }
  const problem =
    blocked === 'budget' || isLimit(command.error) ? (
      <LimitNotice close={cancel} />
    ) : blocked ? (
      <Notice
        tone="amber"
        title={t(
          blocked === 'unclear' ? 'dvBuyUnclear' : blocked === 'stopped' ? 'dvBuyStopped' : 'koStale',
        )}
        action={<Button onClick={cancel}>{t('close')}</Button>}
      />
    ) : (
      command.problem
    )
  return {
    sources,
    chosen,
    parts,
    total,
    off,
    toggle: (id: BacklinkSource, on: boolean) => setOff(on ? off.filter((x) => x !== id) : [...off, id]),
    daily,
    setDaily,
    partsOf,
    start,
    confirm,
    review,
    cancel,
    disabled,
    expired,
    waiting: !!waiting && !done,
    pending: command.pending,
    problem,
    origin,
    canBuy,
    label: t('b2Fetch'),
  }
}

export function FetchButton({ fetch }: { fetch: Fetch }) {
  const { t, locale } = usePage()
  return (
    <Button
      variant="primary"
      icon={fetch.waiting || fetch.pending ? 'loading' : 'refresh'}
      disabled={!fetch.canBuy || !fetch.parts.length || fetch.pending || fetch.waiting}
      title={fetch.canBuy ? undefined : t('b2NoBuyRight')}
      onClick={() => fetch.start()}
    >
      {fetch.waiting ? t('b2Fetching') : t('b2FetchPrice', { price: euro(fetch.total, locale) })}
    </Button>
  )
}

// The domains of a part as a short list: two names and the count of the rest.
export function shortList(domains: string[], t: ReturnType<typeof usePage>['t']) {
  const shown = domains.slice(0, 2).join(', ')
  return domains.length > 2 ? t('b3MoreNames', { names: shown, count: domains.length - 2 }) : shown
}
const partHints = {
  profile: 'b3TileProfile',
  domains: 'b3TileDomains',
  links: 'b3TileLinks',
  anchors: 'b3TileAnchors',
  rivals: 'b2SrcRivalsHint',
} as const

// One line per chosen part (Baustein) with its domains, request count and summed price.
export function ReviewDialog({ fetch }: { fetch: Fetch }) {
  const { t, locale, site } = usePage()
  const review = fetch.review
  if (!review) return null
  const { maximumCents: total, availableCents, expiresAt, short, simulated, externalUsd } = review
  const rate = review.offers.find(({ quote }) => quote.maximumCents > 0)?.quote.pricing?.eurPerUsd
  const sourceOf = (part: BacklinkPart) =>
    fetch.sources.find((s) =>
      [...s.parts, ...s.detail].some((p) => p.domain === part.domain && p.module === part.module),
    )?.id ?? 'profile'
  const groups = (Object.keys(sourceNames) as BacklinkSource[])
    .map((id) => {
      const lines = review.parts.flatMap((part, i) => (sourceOf(part) === id ? [i] : []))
      const domains = [...new Set(lines.map((i) => review.parts[i]?.domain ?? ''))]
      const cents = lines.reduce((n, i) => n + review.offers[i]!.quote.maximumCents, 0)
      return { id, lines, domains, cents }
    })
    .filter((g) => g.lines.length > 0)
  return (
    <Dialog title={t('b2ReviewTitle')} close={fetch.cancel} closeLabel={t('close')}>
      <div className="bl2-review">
        <p className="sub">
          {t(simulated ? 'b2ReviewText_simulated' : rate ? 'mlUsdBilling' : 'b2ReviewText')}
        </p>
        {rate && externalUsd && (
          <p className="sub">
            {t('dvBuyMax')} {usd(externalUsd, locale)} · 1 USD = {decimal(rate, locale)} EUR ·{' '}
            {t('mlReserve')} {euro(total, locale)}
          </p>
        )}
        {review.changed && <Notice tone="amber" title={t('dvBuyUpdated')} />}
        <div className="bl2-review-grid">
          <Table caption={t('b2ReviewTitle')}>
            <thead>
              <tr>
                <th scope="col">{t('b2ReviewPart')}</th>
                <th scope="col">{t('b2Domain')}</th>
                <th scope="col" className="num">
                  {t('b2Price')}
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id} className={g.id === 'rivals' ? undefined : 'own'}>
                  <th scope="row">
                    <span className="bl2-part">
                      <strong>{t(sourceNames[g.id][0])}</strong>
                      <span className="sub">
                        {t(partHints[g.id], { count: g.domains.length })} ·{' '}
                        {t('b2ReviewCalls', { count: g.lines.length })}
                      </span>
                    </span>
                  </th>
                  <td>
                    <bdi title={g.domains.join(', ')}>{shortList(g.domains, t)}</bdi>
                    {review.changed &&
                      g.lines.map((i) => {
                        const part = review.parts[i]!
                        const quote = review.offers[i]!.quote
                        return (
                          <div key={quote.id} className="sub">
                            {moduleName(part.module, t)} · {t('b2SrcRows', { count: quote.rows })} ·{' '}
                            {euro(quote.maximumCents, locale)}
                          </div>
                        )
                      })}
                  </td>
                  <td className="num">{euro(g.cents, locale)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
        {fetch.expired && <Notice tone="amber" title={t('koExpired')} />}
        {short && <Notice tone="amber" title={t('mlOverBudget')} />}
        {fetch.problem}
        <div className="bl2-review-foot">
          <span className="sub">
            {t('b2ReviewFoot', {
              time: displayDate(expiresAt ?? undefined, locale),
              payer: site.organization,
              available: euro(availableCents ?? 0, locale),
            })}
          </span>
          <span className="bl2-grow" />
          <Button onClick={fetch.cancel}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={fetch.pending ? 'loading' : 'wallet'}
            disabled={fetch.pending || fetch.disabled}
            onClick={fetch.confirm}
          >
            {t('b2BuyFor', {
              price: externalUsd === null ? euro(total, locale) : usd(externalUsd, locale),
            })}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

// Parts the saved state lacks: failed ones, also of competitors, and parts of a source
// older than its newest part after a partial or refused fetch.
export function missingParts(view: BacklinkView | undefined, prices: BacklinkPrices | undefined) {
  if (!view || !prices || prices.domain !== view.domain) return []
  const failed = (p: BacklinkPart) =>
    view.failed.some((f) => f.domain === p.domain && f.module === p.module)
  return prices.sources.flatMap((source) => {
    if (source.id === 'rivals') return [...source.parts, ...source.detail].filter(failed)
    const own = source.parts.filter((p) => p.domain === view.domain)
    const days = own.map((p) => view.modules[p.module]).filter((d): d is string => !!d)
    const newest = days.toSorted().at(-1)
    return own.filter((p) => failed(p) || (!!newest && (view.modules[p.module] ?? '') < newest))
  })
}
// A compact line in the trend card: what is missing, and one button with the price.
export function FillLine({
  view,
  fetch,
  parts,
  daily,
}: {
  view: BacklinkView
  fetch: Fetch
  parts: BacklinkPart[]
  daily: boolean
}) {
  const { t, locale } = usePage()
  if (!parts.length || !fetch.canBuy) return null
  const busy = fetch.pending || fetch.waiting
  const failed = !daily && parts.some((p) => view.failed.some((f) => f.module === p.module))
  return (
    <div className="bl2-fill">
      <Mark kind="spam" />
      <span className="sub">
        {t(daily ? 'b2OnlyMonths' : failed ? 'b2PartsFailed' : 'b2PartsMissing', {
          names: [...new Set(parts.map((p) => moduleName(p.module, t)))].join(', '),
        })}
      </span>
      <Button
        icon={busy ? 'loading' : 'refresh'}
        disabled={busy}
        onClick={() => fetch.start(parts, 'fill')}
      >
        {t(daily ? 'b2FetchDaily' : failed ? 'b2Retry' : 'b2FetchMissing', {
          price: euro(sum(parts), locale),
        })}
      </Button>
      {!fetch.review && fetch.origin === 'fill' && fetch.problem && (
        <div className="bl2-fill-problem">{fetch.problem}</div>
      )}
    </div>
  )
}
export const moduleName = (m: BacklinkModule, t: ReturnType<typeof usePage>['t']) =>
  m === 'links' ? t('b2SrcLinks') : t(reportNames[m])

// Parts the trend needs for days with gained and lost, when it only has months.
export function dailyParts(view: BacklinkView, prices: BacklinkPrices | undefined) {
  if (view.course?.unit !== 'month' || !prices || prices.domain !== view.domain) return []
  return (prices.sources.find((s) => s.id === 'profile')?.parts ?? []).filter(
    (p) =>
      p.domain === view.domain &&
      (p.module === 'linkDays' || p.module === 'linkChanges') &&
      !freshCopy(view, p.module),
  )
}
// A link part saved in the last seven days is reused, never offered for sale again.
function freshCopy(view: BacklinkView, module: BacklinkModule) {
  const saved = view.modules[module]
  return !!saved && Date.parse(view.period.to) - Date.parse(saved) < 7 * 86400000
}
