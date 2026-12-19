import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type {
  BacklinkLinkRow,
  BacklinkModule,
  BacklinkPart,
  BacklinkPrices,
  BacklinkSource,
  BacklinkTableName,
  BacklinkView,
} from '@crawlfoundry/contracts/backlinks'
import { directStartCents } from '@crawlfoundry/contracts/backlinks'
import type { MarketQuote } from '@crawlfoundry/contracts/market-orders'
import { WebsiteDomain } from '@crawlfoundry/contracts/settings'
import {
  Button,
  Check,
  Dialog,
  Field,
  Icon,
  Loading,
  Notice,
  PageHeader,
  Select,
  Share,
  Table,
} from '@crawlfoundry/ui'
import { useProfileApi } from './domain-profile-api.ts'
import { RequestError } from './api.ts'
import { displayDate, usePage, type Search } from './context.ts'
import { useCommand } from './feature-state.tsx'
import { isLimit, LimitNotice } from './backlinks-limit.tsx'
import { LoadProblem } from './evidence.tsx'
import { euro } from './order-money.tsx'
import { reportNames } from './market-report-data.ts'
import { Card, CourseCard, LinkMap, Mark, RivalsCard, ScoreCard } from './backlinks-charts.tsx'
import { BacklinkList, DomainDetail, LinkDetail } from './backlinks-tables.tsx'
import {
  authorityTone,
  backlinkSearch,
  longDay,
  number,
  pageKey,
  percent,
  spamTone,
  tableSearch,
  useBacklinkPrices,
  useBacklinkTarget,
  useBacklinkView,
  useSearchPages,
  type BacklinkTarget,
  type SearchPage,
} from './backlinks-state.ts'

const today = () => new Date().toISOString().slice(0, 10)
const sourceNames = {
  profile: ['b2SrcProfile', 'b2SrcProfileHint'],
  domains: ['b2SrcDomains', 'b2SrcRows'],
  links: ['b2SrcLinks', 'b2SrcRows'],
  anchors: ['b2SrcAnchors', 'b2SrcRows'],
  rivals: ['b2SrcRivals', 'b2SrcRivalsHint'],
} as const
const tableTitles = {
  domains: 'b2Table_domains',
  links: 'b2Table_links',
  anchors: 'b2Table_anchors',
  pages: 'b2Table_pages',
} as const
const courseModules = new Set<BacklinkModule>(['linkTotals', 'linkDays', 'linkChanges', 'linkHistory'])
const sum = (parts: { maximumCents: number }[]) => parts.reduce((n, p) => n + p.maximumCents, 0)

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

export type Fetch = ReturnType<typeof useFetch>
export function useFetch(
  target: Pick<BacklinkTarget, 'domain'>,
  prices: BacklinkPrices | undefined,
  refresh: () => void,
  after?: () => void,
  // The saved and failed modules of the domain. The wait ends once the fetched ones ended.
  have?: Saved,
) {
  const { client, t } = usePage()
  const profile = useProfileApi()
  const command = useCommand('backlinks-fetch')
  // Competitors cost a history each and are only fetched when someone ticks them.
  const [off, setOff] = useState<BacklinkSource[]>(['rivals'])
  const [review, setReview] = useState<{ parts: BacklinkPart[]; quotes: MarketQuote[] }>()
  const [waiting, setWaiting] = useState<Waiting | undefined>(() => storedWait(target.domain))
  const done = !!waiting && arrived(waiting, have)
  useEffect(() => {
    if (!done) return
    sessionStorage.removeItem(waitKey(target.domain))
    setWaiting(undefined)
  }, [done, target.domain])
  // Competitors by month, or daily with gained and lost (dearer, finer).
  const [daily, setDaily] = useState(false)
  const sources = prices?.sources ?? []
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
  async function quote(part: BacklinkPart) {
    if (!prices) throw new RequestError('proxy')
    const day = today()
    const value = await client.quoteMarket({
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
      ...(part.module !== 'links' && { report: { type: part.module } }),
    })
    if (
      value.domain !== part.domain ||
      value.kind !== 'marketLinks' ||
      (part.module === 'links' ? value.report !== undefined : value.report?.type !== part.module)
    )
      throw new RequestError('forbidden')
    return value
  }
  // Buys one part after the other. When a later part is refused, the bought ones
  // still start and show as running, then the refusal shows.
  async function buy(quotes: MarketQuote[], list: BacklinkPart[]) {
    const bought: BacklinkPart[] = []
    for (const [i, q] of quotes.entries()) {
      if (!q.maximumCents || q.pending || q.documentId) continue
      try {
        await client.buyMarket({
          id: q.id,
          priceVersion: q.priceVersion,
          maximumCents: q.maximumCents,
          confirmed: true,
          ...(q.pricing && { externalUsd: q.pricing.externalUsd }),
        })
      } catch (error) {
        // A lost answer may follow an accepted order. The poll shows what arrived.
        if (!(
          error instanceof RequestError &&
          ['network', 'unavailable', 'proxy', 'internal_error'].includes(error.code)
        )) {
          if (bought.length) started(bought)
          throw error
        }
      }
      const part = list[i]
      if (part) bought.push(part)
    }
  }
  const started = (list: BacklinkPart[]) => {
    const wait = {
      since: Date.now(),
      modules: list.filter((p) => p.domain === target.domain).map((p) => p.module),
    }
    sessionStorage.setItem(waitKey(target.domain), JSON.stringify(wait))
    setWaiting(wait)
    after?.()
  }
  // Where a purchase started: its refusal shows there and nowhere else.
  const [origin, setOrigin] = useState<'page' | 'fill'>('page')
  function start(only?: BacklinkPart[], from: 'page' | 'fill' = 'page') {
    const list = only ?? parts
    if (!list.length || command.pending || !prices?.canBuy) return
    setOrigin(from)
    command.run(
      async () => {
        // This page fetched the domain on purpose: its full view opens from now on.
        await profile.opened({ domain: target.domain, surface: 'backlinks' })
        const quotes = await Promise.all(list.map(quote))
        const price = sum(quotes)
        const short = quotes.some((q) => q.availableCents < price)
        // Under the threshold a purchase starts at once (decision of the product owner).
        if (price < directStartCents && !short) {
          await buy(quotes, list)
          return { quotes, bought: true }
        }
        return { quotes, bought: false }
      },
      ({ quotes, bought }) => {
        if (bought) started(list)
        else setReview({ parts: list, quotes })
      },
    )
  }
  function confirm() {
    if (!review || command.pending) return
    const current = review
    if (current.quotes.some((q) => q.expiresAt <= Date.now())) return
    command.run(
      () => buy(current.quotes, current.parts),
      () => {
        setReview(undefined)
        started(current.parts)
      },
    )
  }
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
    cancel: () => setReview(undefined),
    waiting: !!waiting && !done,
    pending: command.pending,
    problem: isLimit(command.error) ? <LimitNotice close={command.clear} /> : command.problem,
    origin,
    canBuy: !!prices?.canBuy,
    label: t('b2Fetch'),
  }
}

function FetchButton({ fetch }: { fetch: Fetch }) {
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
  const total = sum(review.quotes)
  const available = Math.min(...review.quotes.map((q) => q.availableCents))
  const expires = Math.min(...review.quotes.map((q) => q.expiresAt))
  const short = available < total
  const simulated = review.quotes.some((q) => q.simulated)
  const sourceOf = (part: BacklinkPart) =>
    fetch.sources.find((s) => s.parts.some((p) => p.domain === part.domain && p.module === part.module))
      ?.id ?? 'profile'
  const groups = (Object.keys(sourceNames) as BacklinkSource[])
    .map((id) => {
      const lines = review.parts.flatMap((part, i) => (sourceOf(part) === id ? [i] : []))
      const domains = [...new Set(lines.map((i) => review.parts[i]?.domain ?? ''))]
      const cents = lines.reduce(
        (n, i) => n + (review.quotes[i]?.maximumCents ?? review.parts[i]?.maximumCents ?? 0),
        0,
      )
      return { id, lines, domains, cents }
    })
    .filter((g) => g.lines.length > 0)
  return (
    <Dialog title={t('b2ReviewTitle')} close={fetch.cancel} closeLabel={t('close')}>
      <div className="bl2-review">
        <p className="sub">{t(simulated ? 'b2ReviewText_simulated' : 'b2ReviewText')}</p>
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
                  </td>
                  <td className="num">{euro(g.cents, locale)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
        {short && <Notice tone="amber" title={t('mlOverBudget')} />}
        {fetch.problem}
        <div className="bl2-review-foot">
          <span className="sub">
            {t('b2ReviewFoot', {
              time: displayDate(expires, locale),
              payer: site.organization,
              available: euro(available, locale),
            })}
          </span>
          <span className="bl2-grow" />
          <Button onClick={fetch.cancel}>{t('cancel')}</Button>
          <Button
            variant="primary"
            icon={fetch.pending ? 'loading' : 'wallet'}
            disabled={fetch.pending || short}
            onClick={fetch.confirm}
          >
            {t('b2BuyFor', { price: euro(total, locale) })}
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
const moduleName = (m: BacklinkModule, t: ReturnType<typeof usePage>['t']) =>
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

function SourcesCard({
  fetch,
  view,
  prices,
  history,
  other,
}: {
  fetch: Fetch
  view: BacklinkView | undefined
  prices: {
    isError: boolean
    error: unknown
    refetch: () => Promise<unknown>
    data?: BacklinkPrices | undefined
  }
  history: () => void
  other: () => void
}) {
  const { t, locale } = usePage()
  const stand = view && Object.values(view.modules).toSorted().at(-1)
  const paid = fetch.sources.filter((s) => s.maximumCents > 0).length
  return (
    <Card
      title={t('b2Sources')}
      note={
        fetch.sources.length
          ? t('b2SourcesNote', { count: fetch.chosen.length, total: fetch.sources.length, paid })
          : undefined
      }
      className="bl2-sources"
      foot={
        <div className="bl2-source-actions">
          <Button icon="globe" onClick={other}>
            {t('b2OtherDomain')}
          </Button>
          <Button icon="history" disabled={!view?.states.length} onClick={history}>
            {t('b2History', { count: view?.states.length ?? 0 })}
          </Button>
        </div>
      }
    >
      {prices.isError ? (
        <LoadProblem
          error={prices.error}
          retry={() => {
            prices.refetch().catch(() => undefined)
          }}
        />
      ) : !prices.data ? (
        <Loading label={t('loading')} />
      ) : !fetch.sources.length ? (
        <p className="sub">{t('b2NoOffer')}</p>
      ) : (
        <>
          <ul className="bl2-source-list">
            {fetch.sources.map((source) => {
              const [name, hint] = sourceNames[source.id]
              const date =
                view &&
                source.parts
                  .filter((p) => p.domain === view.domain)
                  .map((p) => view.modules[p.module])
                  .filter(Boolean)
                  .toSorted()
                  .at(-1)
              return (
                <li key={source.id} className={fetch.off.includes(source.id) ? 'off' : undefined}>
                  <Check
                    label={t(name)}
                    checked={!fetch.off.includes(source.id)}
                    disabled={fetch.waiting}
                    change={(on) => fetch.toggle(source.id, on)}
                  />
                  <span className="sub bl2-source-hint">
                    {source.rows !== null
                      ? t('b2SrcRows', { count: number(source.rows, locale) })
                      : t(hint, { count: source.parts.length })}
                    {date && ' · ' + t('b2StandShort', { date: longDay(date, locale) })}
                  </span>
                  <b className="bl2-num">{euro(source.maximumCents, locale)}</b>
                </li>
              )
            })}
          </ul>
          <div className="bl2-source-sum">
            <span className="sub">
              {stand ? t('b2Stand', { date: longDay(stand, locale) }) : t('b2NoStand')}
            </span>
            <strong>
              {t('b2Sum')} {euro(fetch.total, locale)}
            </strong>
          </div>
        </>
      )}
      {!fetch.review && fetch.origin === 'page' && fetch.problem}
    </Card>
  )
}

// ---------------------------------------------------------------- next steps

type Step = {
  id: string
  mark: 'lost' | 'warn' | 'spam' | 'new' | 'active'
  title: string
  detail: string
  count: number
  // Shown instead of the count, such as the price of missing parts.
  value?: string
  go: () => void
}
function NextSteps({ steps }: { steps: Step[] }) {
  const { t, locale } = usePage()
  return (
    <Card title={t('b2NextSteps')} className="bl2-steps">
      {steps.length ? (
        <ul className="bl2-step-list">
          {steps.map((step) => (
            <li key={step.id}>
              <Button variant="ghost" onClick={step.go}>
                <span className={'bl2-step-icon ' + step.mark}>
                  <Mark kind={step.mark === 'warn' ? 'spam' : step.mark} />
                </span>
                <span className="bl2-step-text">
                  <strong>{step.title}</strong>
                  <span className="sub">{step.detail}</span>
                </span>
                <b className="bl2-num">{step.value ?? number(step.count, locale)}</b>
                <Icon name="next" />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub">{t('b2NoSteps')}</p>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------- cards

function TargetPages({
  view,
  pages,
  more,
}: {
  view: BacklinkView
  pages: Map<string, SearchPage> | undefined | 'loading'
  more: ReactNode
}) {
  const { t, locale } = usePage()
  const search = pages instanceof Map ? pages : undefined
  return (
    <Card
      title={t('b2TargetPages')}
      note={search ? t('b2TargetGsc') : t('b2TargetLinks')}
      className="bl2-targets"
      foot={more}
    >
      <div className="bl2-mini">
        <Table caption={t('b2TargetPages')}>
          <thead>
            <tr>
              <th>{t('b2Page')}</th>
              <th className="num">{t('b2Links')}</th>
              <th className="num">{t('b2DomainsShort')}</th>
              {search && <th className="num">{t('b2Clicks')}</th>}
              {search && <th className="num">{t('b2AvgPosition')}</th>}
            </tr>
          </thead>
          <tbody>
            {view.pages.map((page) => {
              const gsc = search?.get(pageKey(page.url) ?? '')
              return (
                <tr key={page.url}>
                  <td>
                    <code className="bl2-path">{URL.parse(page.url)?.pathname ?? page.url}</code>
                    {page.status !== null && page.status >= 400 && (
                      <span className="bl2-code bad">
                        <Mark kind="lost" /> {page.status}
                      </span>
                    )}
                  </td>
                  <td className="num">
                    <b>{number(page.links, locale)}</b>
                  </td>
                  <td className="num">{page.domains === null ? '–' : number(page.domains, locale)}</td>
                  {search && <td className="num">{gsc ? number(gsc.clicks, locale) : '–'}</td>}
                  {search && (
                    <td className="num">
                      {gsc?.position == null
                        ? '–'
                        : gsc.position.toLocaleString(locale, { maximumFractionDigits: 1 })}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </Table>
      </div>
    </Card>
  )
}

const anchorKinds = ['brand', 'topic', 'url', 'generic', 'empty'] as const
const kindLabel = {
  brand: 'b2KindBrand',
  topic: 'b2KindTopic',
  url: 'b2KindUrl',
  generic: 'b2KindGeneric',
  empty: 'b2KindEmpty',
} as const
function AnchorsCard({
  anchors,
  open,
}: {
  anchors: NonNullable<BacklinkView['anchors']>
  open: (filter?: string) => void
}) {
  const { t, locale } = usePage()
  const tone = anchors.risk >= 70 ? 'bad' : anchors.risk >= 40 ? 'warn' : 'good'
  return (
    <Card
      title={t('b2Anchors')}
      note={t('b2AnchorsNote', { count: anchors.distinct })}
      className="bl2-anchors"
    >
      <div className="bl2-stack" role="img" aria-label={t('b2AnchorsShare')}>
        {anchors.groups.map((g) => (
          <Share key={g.kind} size="grow" value={g.links} className={'bl2-kind-bar k-' + g.kind} />
        ))}
      </div>
      <ul className="bl2-share-list">
        {anchorKinds.map((kind) => {
          const links = anchors.groups.find((g) => g.kind === kind)?.links ?? 0
          return (
            <li key={kind}>
              <Button variant="ghost" onClick={() => open(kind)}>
                <span className={'bl2-swatch k-' + kind} aria-hidden="true" />
                <span>{t(kindLabel[kind])}</span>
                <b className="bl2-num">{number(links, locale)}</b>
                <span className="sub bl2-num">{percent(links, anchors.total, locale)}</span>
              </Button>
            </li>
          )
        })}
      </ul>
      {anchors.leaders.length > 0 && (
        <div className="bl2-leaders">
          <strong className="bl2-fact-label">{t('b2TopAnchors')}</strong>
          <ol>
            {anchors.leaders.map((row) => (
              <li key={row.anchor}>
                <span className={'bl2-swatch k-' + row.kind} aria-hidden="true" />
                <span className="bl2-clip">{row.anchor}</span>
                <b className="bl2-num">{number(row.links, locale)}</b>
              </li>
            ))}
          </ol>
        </div>
      )}
      <Button variant="ghost" className={'bl2-risk ' + tone} onClick={() => open('topic')}>
        <span
          className={'bl2-step-icon ' + (tone === 'good' ? 'new' : tone === 'warn' ? 'warn' : 'lost')}
        >
          <Mark kind={tone === 'good' ? 'new' : tone === 'warn' ? 'spam' : 'lost'} />
        </span>
        <span className="bl2-step-text">
          <strong>
            {t('b2AnchorRisk', { value: anchors.risk })} ·{' '}
            {t(tone === 'good' ? 'b2Unremarkable' : tone === 'warn' ? 'b2Watch' : 'b2Suspicious')}
          </strong>
          <span className="sub bl2-clip">
            {anchors.top
              ? t('b2TopTopic', {
                  anchor: anchors.top.anchor,
                  share: percent(anchors.top.links, anchors.total, locale),
                })
              : t('b2NoTopic')}
          </span>
        </span>
      </Button>
    </Card>
  )
}

function Split({
  title,
  rows,
  total,
  names,
}: {
  title: string
  rows: { name: string; count: number }[]
  total: number
  names: (name: string) => string
}) {
  const { locale } = usePage()
  const top = rows[0]
  return (
    <div className="bl2-split">
      <div className="bl2-split-head">
        <strong>{title}</strong>
        {top && (
          <span className="sub">
            {names(top.name)} {percent(top.count, total, locale)}
          </span>
        )}
      </div>
      <div className="bl2-stack">
        {rows.slice(0, 5).map((row, i) => (
          <Share key={row.name} size="grow" value={row.count} className={'bl2-part p' + i} />
        ))}
      </div>
      <div className="bl2-split-legend">
        {rows.slice(0, 5).map((row, i) => (
          <span key={row.name}>
            <span className={'bl2-swatch p' + i} aria-hidden="true" />
            {names(row.name)} <b>{percent(row.count, total, locale)}</b>
          </span>
        ))}
      </div>
    </div>
  )
}
function FeaturesCard({
  features,
  more,
}: {
  features: NonNullable<BacklinkView['features']>
  more: ReactNode
}) {
  const { t } = usePage()
  const total = (rows: { count: number }[]) => rows.reduce((n, r) => n + r.count, 0)
  const name = (prefix: string) => (value: string) => {
    const key = prefix + value
    const known = [
      'b2Type_text',
      'b2Type_image',
      'b2Type_redirect',
      'b2Type_other',
      'b2Pos_content',
      'b2Pos_sidebar',
      'b2Pos_footer',
      'b2Pos_navigation',
      'b2Pos_header',
      'b2Pos_other',
    ]
    return known.includes(key) ? t(key as 'b2Type_text') : value
  }
  return (
    <Card title={t('b2Features')} className="bl2-features" foot={more}>
      {features.attributes.length > 0 && (
        <Split
          title={t('b2Attribute')}
          rows={features.attributes}
          total={total(features.attributes)}
          names={(v) => v}
        />
      )}
      {features.types.length > 0 && (
        <Split
          title={t('b2LinkType')}
          rows={features.types}
          total={total(features.types)}
          names={name('b2Type_')}
        />
      )}
      {features.locations.length > 0 && (
        <Split
          title={t('b2Position')}
          rows={features.locations}
          total={total(features.locations)}
          names={name('b2Pos_')}
        />
      )}
    </Card>
  )
}

const signalsReady = ({ signals: s }: BacklinkView) =>
  s.spam !== null ||
  (s.follow !== null && !!s.links) ||
  s.brokenPages !== null ||
  s.brokenLinks !== null ||
  s.redirects !== null ||
  s.ips !== null ||
  (!!s.domains && !!s.links)
function SignalsCard({ view }: { view: BacklinkView }) {
  const { t, locale } = usePage()
  const s = view.signals
  const tiles: ReactNode[] = []
  if (s.spam !== null)
    tiles.push(
      <div key="spam" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2SpamSignals')}</span>
        <span className="bl2-tile-value">
          <b className={'bl2-num ' + spamTone(s.spam)}>{s.spam}</b>
        </span>
        <span className="sub">
          {s.spamLinks !== null && s.spamDomains !== null
            ? t('b2SpamFrom', {
                links: number(s.spamLinks, locale),
                domains: number(s.spamDomains, locale),
              })
            : t('b2SpamScoreHint')}
        </span>
      </div>,
    )
  if (s.follow !== null && s.links)
    tiles.push(
      <div key="follow" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2FollowShare')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              'bl2-num ' +
              (s.follow / s.links >= 0.6 ? 'good' : s.follow / s.links >= 0.4 ? 'warn' : 'bad')
            }
          >
            {percent(s.follow, s.links, locale)}
          </b>
        </span>
        <span className="sub">{t('b2FollowHint', { count: number(s.follow, locale) })}</span>
      </div>,
    )
  if (s.brokenPages !== null || s.brokenLinks !== null)
    tiles.push(
      <div key="broken" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2BrokenTargets')}</span>
        <span className="bl2-tile-value">
          <b>{number(s.brokenPages ?? 0, locale)}</b>
          {(s.brokenPages ?? 0) > 0 && (
            <span className="bl2-code bad">
              <Mark kind="lost" /> 4xx
            </span>
          )}
        </span>
        <span className="sub">{t('b2BrokenHint', { count: number(s.brokenLinks ?? 0, locale) })}</span>
      </div>,
    )
  if (s.redirects !== null)
    tiles.push(
      <div key="redirects" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2Redirects')}</span>
        <span className="bl2-tile-value">
          <b>{number(s.redirects, locale)}</b>
          {s.links ? <span className="sub">{percent(s.redirects, s.links, locale)}</span> : null}
        </span>
        <span className="sub">{t('b2RedirectsHint')}</span>
      </div>,
    )
  if (s.ips !== null)
    tiles.push(
      <div key="ips" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2Ips')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              s.domains
                ? 'bl2-num ' +
                  (s.ips / s.domains >= 0.7 ? 'good' : s.ips / s.domains >= 0.4 ? 'warn' : 'bad')
                : undefined
            }
          >
            {number(s.ips, locale)}
          </b>
        </span>
        <span className="sub">
          {s.subnets === null ? '' : t('b2NetsShort', { count: number(s.subnets, locale) })}
        </span>
      </div>,
    )
  if (s.domains && s.links)
    tiles.push(
      <div key="density" className="bl2-tile">
        <span className="bl2-fact-label">{t('b2LinksPerDomain')}</span>
        <span className="bl2-tile-value">
          <b
            className={
              'bl2-num ' +
              (s.links / s.domains <= 5 ? 'good' : s.links / s.domains <= 15 ? 'warn' : 'bad')
            }
          >
            {(s.links / s.domains).toLocaleString(locale, { maximumFractionDigits: 1 })}
          </b>
        </span>
        <span className="sub">{t('b2DensityShort')}</span>
      </div>,
    )
  if (!tiles.length) return null
  return (
    <Card title={t('b2Signals')} className="bl2-signals">
      <div className="bl2-tiles">{tiles}</div>
    </Card>
  )
}

function AuthorityCard({
  authority,
  more,
}: {
  authority: NonNullable<BacklinkView['authority']>
  more: ReactNode
}) {
  const { t, locale } = usePage()
  const [hover, setHover] = useState<number>()
  const peak = Math.max(1, ...authority.buckets)
  const groups = { good: 0, warn: 0, bad: 0 }
  authority.buckets.forEach((count, i) => (groups[authorityTone(i * 10)] += count))
  return (
    <Card
      title={t('b2AuthorityTitle')}
      note={
        <span className={'bl2-num ' + authorityTone(authority.median)}>
          {t('b2Median', { value: authority.median })}
        </span>
      }
      className="bl2-authority-card"
      foot={more}
    >
      <div
        className="bl2-histogram"
        role="img"
        aria-label={t('b2AuthorityAria', { count: authority.domains })}
      >
        {authority.buckets.map((count, i) => (
          <div
            key={i}
            className="bl2-bin"
            onPointerEnter={() => setHover(i)}
            onPointerLeave={() => setHover(undefined)}
            title={t('b2BinTitle', { from: i * 10, to: i * 10 + 9, count })}
          >
            <span className={'bl2-bin-count' + (hover === i ? ' on' : '')}>{number(count, locale)}</span>
            <Share
              size="height"
              value={Math.max(2, (count / peak) * 100)}
              className={'bl2-bin-bar ' + authorityTone(i * 10)}
            />
            <span className="bl2-axis-label">{i * 10}</span>
          </div>
        ))}
      </div>
      <div className="bl2-legend">
        {(['good', 'warn', 'bad'] as const).map((tone) => (
          <span key={tone}>
            <span className={'bl2-swatch ' + tone} aria-hidden="true" />
            {t(tone === 'good' ? 'b2Strong' : tone === 'warn' ? 'b2Middle' : 'b2Weak')}{' '}
            <b>{number(groups[tone], locale)}</b>
          </span>
        ))}
        <span className="sub">
          {t('b2MedianOf', { value: authority.median, count: number(authority.domains, locale) })}
          {authority.unrated > 0 &&
            ' · ' +
              t('b2Unrated', { count: authority.unrated, value: number(authority.unrated, locale) })}
        </span>
      </div>
    </Card>
  )
}

const platformKeys = {
  b2Platform_blogs: 1,
  b2Platform_news: 1,
  b2Platform_ecommerce: 1,
  b2Platform_cms: 1,
  b2Platform_message_boards: 1,
  b2Platform_organization: 1,
  b2Platform_wikis: 1,
  b2Platform_unknown: 1,
}

function OriginCard({ origin }: { origin: NonNullable<BacklinkView['origin']> }) {
  const { t, locale } = usePage()
  const regions = useMemo(() => new Intl.DisplayNames(locale, { type: 'region' }), [locale])
  const list = (rows: { name: string; count: number }[], name: (v: string) => string) => {
    const total = origin.links || rows.reduce((n, r) => n + r.count, 0)
    const peak = Math.max(1, ...rows.map((r) => r.count))
    return (
      <ul className="bl2-bars-list">
        {rows.slice(0, 7).map((row) => (
          <li key={row.name}>
            <span className="bl2-clip">{name(row.name)}</span>
            <span className="bl2-hbar">
              <Share value={(row.count / peak) * 100} />
            </span>
            <b className="bl2-num">{percent(row.count, total, locale)}</b>
          </li>
        ))}
      </ul>
    )
  }
  const country = (code: string) => {
    try {
      return /^[A-Z]{2}$/u.test(code) ? (regions.of(code) ?? code) : code
    } catch {
      return code
    }
  }
  const platformName = (name: string) => {
    const key = ('b2Platform_' + name.replaceAll('-', '_')) as 'b2Platform_blogs'
    return key in platformKeys ? t(key) : name
  }
  return (
    <Card
      title={t('b2Origin')}
      note={t('b2OriginNote', { count: number(origin.links, locale) })}
      className="bl2-origin"
    >
      <div className="bl2-origin-grid">
        {origin.tlds.length > 0 && (
          <div>
            <strong className="bl2-fact-label">{t('b2Tlds')}</strong>
            {list(origin.tlds, (v) => '.' + v.replace(/^\./u, ''))}
          </div>
        )}
        {origin.countries.length > 0 && (
          <div>
            <strong className="bl2-fact-label">{t('b2Countries')}</strong>
            {list(origin.countries, country)}
          </div>
        )}
      </div>
      {origin.platforms.length > 0 && (
        <Split
          title={t('b2Platforms')}
          rows={origin.platforms}
          total={origin.links}
          names={platformName}
        />
      )}
    </Card>
  )
}

function More({ label, go }: { label: string; go: () => void }) {
  return (
    <Button variant="ghost" className="bl2-more" onClick={go}>
      <span>{label}</span>
      <Icon name="next" />
    </Button>
  )
}

// A row of cards of equal height. Cards without data leave no hole.
function Row({ children, wide }: { children: ReactNode[]; wide?: boolean }) {
  const shown = children.filter(Boolean)
  if (!shown.length) return null
  return (
    <div className={'bl2-row n' + shown.length + (wide && shown.length === 2 ? ' wide' : '')}>
      {shown}
    </div>
  )
}

// ---------------------------------------------------------------- page

// A silhouette of one card of the situation: shapes only, never numbers.
export function Ghost({ kind }: { kind: 'line' | 'gauge' | 'dots' | 'bars' | 'list' | 'stack' }) {
  const stroke = {
    stroke: 'var(--viz-grid)',
    strokeWidth: 3,
    fill: 'none',
    strokeLinecap: 'round',
  } as const
  const fill = { fill: 'var(--viz-neutral-soft)' }
  return (
    <svg
      className="bl2-ghost"
      viewBox="0 0 120 56"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {kind === 'line' && <path d="M4 44 L28 38 L50 40 L72 26 L94 22 L116 12" {...stroke} />}
      {kind === 'gauge' && <path d="M34 50 A26 26 0 0 1 86 50" {...stroke} strokeWidth={8} />}
      {kind === 'dots' &&
        [
          [14, 40],
          [26, 22],
          [44, 34],
          [58, 14],
          [70, 42],
          [86, 26],
          [100, 36],
          [110, 16],
        ].map(([cx = 0, cy = 0]) => <circle key={cx} cx={cx} cy={cy} r={4} {...fill} />)}
      {kind === 'bars' &&
        [30, 42, 24, 36, 18, 28, 12].map((h, i) => (
          <rect key={i} x={6 + i * 16} y={52 - h} width={11} height={h} rx={2} {...fill} />
        ))}
      {kind === 'list' &&
        [10, 24, 38, 52].map((y, i) => (
          <rect key={y} x={4} y={y - 5} width={110 - i * 18} height={6} rx={3} {...fill} />
        ))}
      {kind === 'stack' && (
        <>
          <rect x={4} y={14} width={112} height={10} rx={5} {...fill} />
          <rect x={4} y={34} width={70} height={6} rx={3} {...fill} />
          <rect x={4} y={46} width={48} height={6} rx={3} {...fill} />
        </>
      )}
    </svg>
  )
}

function EmptyStart({
  fetch,
  own,
  domain,
  have,
}: {
  fetch: Fetch
  own: boolean
  domain: string
  have: BacklinkView['modules']
}) {
  const { t, locale } = usePage()
  const days = Object.values(have).toSorted()
  const newest = days.at(-1)
  const cards = [
    ['b3Course', 'line'],
    ['b2Strength', 'gauge'],
    ['b2Map', 'dots'],
    ['b2Rivals', 'line'],
    ['b2TargetPages', 'list'],
    ['b2Anchors', 'stack'],
    ['b2Features', 'stack'],
    ['b2Authority', 'bars'],
    ['b2Origin', 'list'],
  ] as const
  return (
    <section className="panel bl2-card bl2-empty-start">
      <header className="panel-title">
        <h2>{t(own ? 'b2EmptyTitle' : 'b2EmptyForeign', { domain })}</h2>
        <span className="sub bl2-note">{t('b2PreviewLead')}</span>
      </header>
      <div className="bl2-body">
        <ul className="bl2-preview">
          {cards.map(([title, kind]) => (
            <li key={title}>
              <strong>{t(title)}</strong>
              <Ghost kind={kind} />
            </li>
          ))}
        </ul>
      </div>
      <footer className="bl2-foot bl2-empty-action">
        <Icon name="wallet" />
        <span>{t('b2EmptyPrice', { price: euro(fetch.total, locale) })}</span>
        {newest && (
          <span className="sub">
            {t('b2HaveParts', { count: days.length, date: longDay(newest, locale) })}
          </span>
        )}
      </footer>
    </section>
  )
}

function DomainChoice({
  target,
  rivals,
  other,
}: {
  target: BacklinkTarget
  rivals: string[]
  other: () => void
}) {
  const { t, site, search, go } = usePage()
  const list = [...new Set([site.domain, ...(target.own ? [] : [target.domain]), ...rivals])]
  return (
    <Select
      label={t('b2DomainChoice')}
      className="select bl2-domain"
      value={target.domain}
      options={[
        ...list.map((domain) => ({
          value: domain,
          label: domain === site.domain ? t('b2OwnSite', { domain }) : domain,
        })),
        { value: '+', label: t('b2OtherDomainMenu') },
      ]}
      change={(value) => {
        if (value === '+') return other()
        go(
          '/backlinks',
          backlinkSearch(search, {
            blDomain: value,
            blAt: undefined,
            blTable: search.blTable,
          }),
        )
      }}
    />
  )
}

function OtherDomain({ close }: { close: () => void }) {
  const { t, search, go } = usePage()
  const [value, setValue] = useState('')
  const parsed = WebsiteDomain.safeParse(
    value
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//u, '')
      .replace(/\/.*$/u, '')
      .replace(/^www\./u, ''),
  )
  return (
    <Dialog title={t('b2OtherDomain')} close={close} closeLabel={t('close')} dismissible>
      <form
        className="bl2-other"
        onSubmit={(e) => {
          e.preventDefault()
          if (!parsed.success) return
          go(
            '/backlinks',
            backlinkSearch(search, {
              blDomain: parsed.data,
              blAt: undefined,
            }),
          )
          close()
        }}
      >
        <Field
          type="text"
          label={t('b2DomainInput')}
          placeholder="example.com"
          value={value}
          change={setValue}
          maxLength={253}
        />
        <p className="sub">{t('b2OtherHint')}</p>
        <div className="bl2-detail-actions">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button type="submit" variant="primary" disabled={!parsed.success}>
            {t('b2Check')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function HistoryDialog({ view, close }: { view: BacklinkView; close: () => void }) {
  const { t, locale, search, go } = usePage()
  const pick = (date: string | undefined) => {
    go('/backlinks', backlinkSearch(search, { blAt: date }))
    close()
  }
  const name = (m: BacklinkModule) => (m === 'links' ? t('b2SrcLinks') : t(reportNames[m]))
  return (
    <Dialog title={t('b2HistoryTitle')} close={close} closeLabel={t('close')} dismissible>
      <ul className="bl2-history">
        <li>
          <Button variant="ghost" aria-pressed={!search.blAt} onClick={() => pick(undefined)}>
            <strong>{t('b2Latest')}</strong>
            <span className="sub">{t('b2LatestHint')}</span>
          </Button>
        </li>
        {view.states.map((state) => (
          <li key={state.date}>
            <Button
              variant="ghost"
              aria-pressed={search.blAt === state.date}
              onClick={() => pick(state.date)}
            >
              <strong>{longDay(state.date, locale)}</strong>
              <span className="sub">{state.modules.map(name).join(' · ')}</span>
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}

export function BacklinkSituation() {
  const { t, locale, search, go } = usePage()
  const target = useBacklinkTarget()
  const view = useBacklinkView(target)
  const prices = useBacklinkPrices(target.domain, true)
  const { refetch } = view
  const refresh = useMemo(
    () => () => {
      refetch().catch(() => undefined)
    },
    [refetch],
  )
  const fetch = useFetch(target, prices.data, refresh, undefined, view.data)
  const data = view.data
  const [dialog, setDialog] = useState<'other' | 'history'>()
  const [domain, setDomain] = useState<string>()
  const [link, setLink] = useState<BacklinkLinkRow>()
  const table = search.blTable
  const open = (name: BacklinkTableName, patch: Partial<Search> = {}) =>
    go('/backlinks', tableSearch(search, name, patch))
  const home = () => go('/backlinks', backlinkSearch(search, {}))
  const rivals = data?.rivals.filter((r) => !r.own).map((r) => r.domain) ?? []
  // Parts other areas brought in stay a hint until this page fetched on its own.
  const empty = data && (Object.keys(data.modules).length === 0 || data.opened === null)
  const header = (
    <PageHeader
      lead={
        <Button
          variant="ghost"
          icon="left"
          className="bl2-back"
          onClick={table ? home : () => go('/backlinks', {})}
        >
          {t('blTitle')}
        </Button>
      }
      title={
        table ? (
          t(tableTitles[table])
        ) : (
          <span className="bl2-title">
            <bdi>{target.domain}</bdi>
            {target.own && <span className="bl3-own">{t('b3OwnSite')}</span>}
          </span>
        )
      }
      context={
        <>
          {table && <DomainChoice target={target} rivals={rivals} other={() => setDialog('other')} />}
          {target.at && (
            <Button
              icon="close"
              className="bl2-at"
              title={t('b2BackToLatest')}
              onClick={() => go('/backlinks', backlinkSearch(search, { blAt: undefined }))}
            >
              {t('b2StandShort', { date: longDay(target.at, locale) })}
            </Button>
          )}
        </>
      }
      actions={<FetchButton fetch={fetch} />}
    />
  )
  const overlays = (
    <>
      <ReviewDialog fetch={fetch} />
      {dialog === 'other' && <OtherDomain close={() => setDialog(undefined)} />}
      {dialog === 'history' && data && <HistoryDialog view={data} close={() => setDialog(undefined)} />}
      {domain && (
        <DomainDetail
          target={target}
          domain={domain}
          close={() => setDomain(undefined)}
          links={(d) => {
            setDomain(undefined)
            open('links', { blText: d, filter: undefined, page: undefined })
          }}
          check={(d) => {
            setDomain(undefined)
            go('/backlinks', backlinkSearch(search, { blDomain: d, blAt: undefined }))
          }}
        />
      )}
      {link && (
        <LinkDetail
          row={link}
          close={() => setLink(undefined)}
          narrow={(text) => {
            setLink(undefined)
            open('links', { blText: text, page: undefined })
          }}
        />
      )}
    </>
  )
  if (table)
    return (
      <div className="stack bl2">
        {header}
        <BacklinkList
          key={table}
          target={target}
          table={table}
          openDomain={setDomain}
          openLink={setLink}
        />
        {overlays}
      </div>
    )
  if (view.isError)
    return (
      <div className="stack bl2">
        {header}
        <LoadProblem
          error={view.error}
          retry={() => {
            view.refetch().catch(() => undefined)
          }}
        />
      </div>
    )
  if (!data)
    return (
      <div className="stack bl2">
        {header}
        <Loading label={t('loading')} />
      </div>
    )
  const sources = (
    <SourcesCard
      key="sources"
      fetch={fetch}
      view={data}
      prices={prices}
      history={() => setDialog('history')}
      other={() => setDialog('other')}
    />
  )
  if (empty)
    return (
      <div className="stack bl2">
        {header}
        <Row wide>
          {[
            <EmptyStart
              key="start"
              fetch={fetch}
              own={target.own}
              domain={target.domain}
              have={data.modules}
            />,
            sources,
          ]}
        </Row>
        {overlays}
      </div>
    )
  return (
    <div className="stack bl2">
      {header}
      <SituationSections target={target} data={data} fetch={fetch} prices={prices.data} side={sources} />
      {overlays}
    </div>
  )
}

// The situation of one domain below a header: trend, strength, link map, next steps,
// competitors, target pages, anchors, signals, authority and origin. The own website's
// entry shows the same sections below its merged list (docs/backlinks.md).
export function SituationSections({
  target,
  data,
  fetch,
  prices,
  side,
}: {
  target: BacklinkTarget
  data: BacklinkView
  fetch: Fetch
  prices: BacklinkPrices | undefined
  side?: ReactNode
}) {
  const { t, locale, search, go } = usePage()
  const pages = useSearchPages(target.span, target.own && !!data.pages.length)
  const [domain, setDomain] = useState<string>()
  const open = (name: BacklinkTableName, patch: Partial<Search> = {}) =>
    go('/backlinks', tableSearch(search, name, patch))
  const unlinked =
    pages instanceof Map && data.linked.length
      ? [...pages.entries()].filter(([key, page]) => page.clicks > 0 && !data.linked.includes(key))
      : []
  const stepGo = {
    lost: () => open('domains', { filter: 'lost' }),
    broken: () => open('pages', { filter: 'broken' }),
    spam: () => open('domains', { filter: 'spam' }),
  }
  const steps: Step[] = [
    ...data.steps.flatMap((step): Step[] =>
      step.id === 'unlinked'
        ? []
        : step.count === 0
          ? []
          : [
              {
                id: step.id,
                mark: step.id === 'lost' ? 'lost' : step.id === 'spam' ? 'spam' : 'warn',
                title: t(
                  step.id === 'lost'
                    ? 'b2StepLost'
                    : step.id === 'broken'
                      ? 'b2StepBroken'
                      : 'b2StepSpam',
                ),
                detail: t(
                  step.id === 'lost'
                    ? 'b2StepLostHint'
                    : step.id === 'broken'
                      ? 'b2StepBrokenHint'
                      : 'b2StepSpamHint',
                  {
                    count: number(step.detail, locale),
                  },
                ),
                count: step.count,
                go: stepGo[step.id],
              },
            ],
    ),
    ...(unlinked.length
      ? [
          {
            id: 'unlinked',
            mark: 'new' as const,
            title: t('b2StepUnlinked'),
            detail: t('b2StepUnlinkedHint'),
            count: unlinked.length,
            go: () => go('/backlinks', { ansicht: 'seiten', zeit: search.zeit }),
          },
        ]
      : []),
  ]
  const act = (action: NonNullable<BacklinkView['score']>['action']) => {
    if (action === 'fixBrokenTargets') return open('pages', { filter: 'broken' })
    if (action === 'reviewSpam') return open('domains', { filter: 'spam' })
    if (action === 'stopLosses') return open('domains', { filter: 'lost' })
    if (action === 'diversifyAnchors') return open('anchors', { filter: 'topic' })
    if (action === 'keepMomentum') return open('domains', { filter: 'new' })
    if (action === 'buildAuthority') return open('domains', { filter: 'strong' })
    return go('/backlinks', { ansicht: 'seiten', zeit: search.zeit })
  }
  const missing = missingParts(data, prices)
  const daily = dailyParts(data, prices)
  const fill = daily.length ? (
    <FillLine view={data} fetch={fetch} parts={daily} daily />
  ) : (
    <FillLine
      view={data}
      fetch={fetch}
      parts={missing.filter((p) => p.domain === data.domain && courseModules.has(p.module))}
      daily={false}
    />
  )
  if (missing.length && fetch.canBuy)
    steps.unshift({
      id: 'missing',
      mark: 'warn',
      title: t('b2StepMissing'),
      detail: [...new Set(missing.map((p) => moduleName(p.module, t)))].join(', '),
      count: missing.length,
      value: euro(sum(missing), locale),
      go: () => fetch.start(missing, 'fill'),
    })
  const hasDomains = !!data.modules.referrers
  const hasLinks = !!data.modules.links
  return (
    <>
      <Row wide>
        {[
          // Both cards keep their place while the parts of a fetch arrive.
          <CourseCard key="course" view={data} fill={fill} />,
          <ScoreCard key="score" score={data.score} act={act} />,
        ]}
      </Row>
      {/* The map keeps its place while referring domains arrive, the steps stay beside it. */}
      <div className="bl2-row wide n2">
        <LinkMap view={data} open={setDomain} />
        {side ? (
          <div className="bl2-column">
            {side}
            <NextSteps steps={steps} />
          </div>
        ) : (
          <NextSteps steps={steps} />
        )}
      </div>
      <Row>
        {[
          data.rivals.length > 1 ? (
            <RivalsCard
              key="rivals"
              view={data}
              gap={<More label={t('b2CompareRivals')} go={() => go('/domains', {})} />}
            />
          ) : null,
          data.pages.length ? (
            <TargetPages
              key="pages"
              view={data}
              pages={pages}
              more={
                unlinked.length ? (
                  <More
                    label={t('b2UnlinkedMore', { count: unlinked.length })}
                    go={() => go('/backlinks', { ansicht: 'seiten', zeit: search.zeit })}
                  />
                ) : (
                  <More label={t('b2AllPages')} go={() => open('pages')} />
                )
              }
            />
          ) : null,
        ]}
      </Row>
      <Row>
        {[
          data.anchors ? (
            <AnchorsCard
              key="anchors"
              anchors={data.anchors}
              open={(filter) => open('anchors', { filter })}
            />
          ) : null,
          data.features ? (
            <FeaturesCard
              key="features"
              features={data.features}
              more={
                hasLinks ? (
                  <More
                    label={t('b2AllLinks', { count: number(data.features.links, locale) })}
                    go={() => open('links')}
                  />
                ) : null
              }
            />
          ) : null,
          signalsReady(data) ? <SignalsCard key="signals" view={data} /> : null,
        ]}
      </Row>
      <Row>
        {[
          data.authority ? (
            <AuthorityCard
              key="authority"
              authority={data.authority}
              more={
                hasDomains ? (
                  <More
                    label={t('b2StrongDomainsMore')}
                    go={() => open('domains', { filter: 'strong' })}
                  />
                ) : null
              }
            />
          ) : null,
          data.origin ? <OriginCard key="origin" origin={data.origin} /> : null,
        ]}
      </Row>
      {domain && (
        <DomainDetail
          target={target}
          domain={domain}
          close={() => setDomain(undefined)}
          links={(d) => {
            setDomain(undefined)
            open('links', { blText: d, filter: undefined, page: undefined })
          }}
          check={(d) => {
            setDomain(undefined)
            go('/backlinks', backlinkSearch(search, { blDomain: d, blAt: undefined }))
          }}
        />
      )}
    </>
  )
}
