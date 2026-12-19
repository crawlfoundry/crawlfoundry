import { useEffect, useId, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Check,
  Dialog,
  Loading,
  Notice,
  PageHeader,
  Segments,
  SelectionBar,
  Table,
} from '@crawlfoundry/ui'
import {
  directPurchaseCents,
  poolLimit,
  type AnalysisPrices,
  type CompetitorAnalysis,
} from '@crawlfoundry/contracts/competitors'
import { reportKind } from '@crawlfoundry/contracts/market-reports'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Settings } from '@crawlfoundry/contracts/settings'
import type { CompetitorTimeline } from '@crawlfoundry/contracts/rankings'
import { RequestError } from './api.ts'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useCommand } from './feature-state.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { rangeShort } from './period-range.ts'
import { useCompetitorTimeline, type Rankings } from './rankings-data.ts'
import { CompetitorPool } from './competitor-pool.tsx'
import { MarketDialog } from './domains.tsx'
import {
  authorityOf,
  formats,
  linkRow,
  marketBands,
  marketWindow,
  missing,
  monthsOf,
  pageRows,
  priceOf,
  shortHost,
  sidesOf,
  totalsRow,
  useAnalysis,
  useAnalysisScope,
  useFigures,
  useGaps,
  usePrices,
  type Figures,
  type Gap,
  type KeywordGap,
  type Line,
  type LinkGap,
  type Side,
} from './competitors-data.ts'
import { Delta, LineChart, Mark, Meter, Sparkline, ValueBar } from './competitors-chart.tsx'
import { KeywordView, TopicView } from './competitors-keywords.tsx'
import { Duel } from './competitors-duel.tsx'
import { EmptyPool, KeywordGapCard, KeywordGapTable, RankingsHint } from './competitors-gap.tsx'

export type Shared = {
  r: Rankings
  data: CompetitorAnalysis
  sides: Side[]
  market: Market
  figures: Map<string, Figures>
  // Saved link and keyword gaps of gapDomain, newest per rival.
  gaps: Map<string, { date: string; report: LinkGap }>
  keywordGaps: Map<string, { date: string; report: KeywordGap }>
  gapDomain: string | undefined
  // The own rankings measurement has at least one keyword. Without it market data stands alone.
  measured: boolean
  prices: AnalysisPrices | undefined
  buy: (lines: Line[]) => void
  busy: boolean
  timeline: CompetitorTimeline | undefined
  fmt: ReturnType<typeof formats>
  // Monthly supplier estimates times this factor give the estimated sum of the period.
  months: number
  detail: (host: string) => void
}

// The analysis of the pool (W4): overview, topics, keywords and the duel of two domains.
export function CompetitorAnalysisPage({ settings }: { settings: Settings }) {
  const { t, locale, search, go, path, href } = usePage()
  const r = useAnalysisScope()
  const analysis = useAnalysis(r)
  const data = analysis.data
  const sides = sidesOf(data)
  const [pool, showPool] = useState(false)
  const [marketOpen, openMarket] = useState(false)
  const market: Market = {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
  const view = search.cpView
  const own = sides[0]?.host
  // The own website always stands on the left of a duel.
  const pair = view === 'duel' ? leftOwn(search.cpA, search.cpB, own) : []
  const domains = view === 'duel' ? pair.filter((x): x is string => !!x) : sides.map((s) => s.host)
  const gapDomain = view === 'duel' ? pair[0] : own
  const pairs =
    view === 'duel'
      ? pair[0] && pair[1]
        ? [{ domain: pair[0], rival: pair[1] }]
        : []
      : own
        ? sides.slice(1).map((s) => ({ domain: own, rival: s.host }))
        : []
  const gapList: Gap[] = pairs.flatMap((p) => [
    { ...p, module: 'gap' as const },
    { ...p, module: 'linkGap' as const },
  ])
  const timeline = useCompetitorTimeline(r, 0)
  const [waiting, wait] = useState(0)
  const [detail, setDetail] = useState<string>()
  const figures = useFigures(domains, market, r.period, !!data, own)
  const gaps = useGaps('linkGap', gapDomain, market, r.period, !!data)
  const keywordGaps = useGaps('gap', gapDomain, market, r.period, !!data)
  const prices = usePrices(domains, gapList, market, r.period, !!data)
  const refetch = () => {
    figures.refetch().catch(() => undefined)
    gaps.query.refetch().catch(() => undefined)
    keywordGaps.query.refetch().catch(() => undefined)
  }
  const buyer = useBuy(market, r.period, prices.data, () => {
    wait(Date.now())
    refetch()
  })
  // A bought module arrives within about a minute: look again for two minutes.
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => {
      if (Date.now() - waiting > 120000) return wait(0)
      refetch()
    }, 6000)
    return () => window.clearInterval(timer)
  }, [waiting])
  const queries = useQueryClient()
  const tab = view === 'topics' || view === 'keywords' ? view : 'overview'
  const shared: Shared | undefined = data && {
    r,
    data,
    sides,
    market,
    figures: figures.figures,
    gaps: gaps.gaps,
    keywordGaps: keywordGaps.gaps,
    gapDomain,
    measured: (data?.sample ?? 0) > 0,
    prices: prices.data,
    buy: buyer.start,
    busy: buyer.busy,
    timeline: timeline.data,
    fmt: formats(locale, data.eurPerUsd),
    months: monthsOf(r.period),
    detail: setDetail,
  }
  const poolCount = Math.max(0, sides.length - 1)
  // Every market module the analysis still lacks: figures and pages of every
  // domain, organic competitors of the own website, keyword and link gaps.
  const complete: Line[] = !shared
    ? []
    : [
        ...sides.flatMap((s) =>
          missing(figures.figures.get(s.host), [
            'totals',
            'linkTotals',
            'pages',
            ...(s.own ? (['rivals'] as const) : []),
          ]).map((module) => ({ domain: s.host, module })),
        ),
        ...(own
          ? sides
              .slice(1)
              .flatMap((s) => [
                ...(keywordGaps.gaps.has(s.host)
                  ? []
                  : [{ domain: own, module: 'gap' as const, rival: s.host }]),
                ...(gaps.gaps.has(s.host)
                  ? []
                  : [{ domain: own, module: 'linkGap' as const, rival: s.host }]),
              ])
          : []),
      ].filter((line) => priceOf(prices.data, [line]) !== undefined)
  const completePrice = priceOf(prices.data, complete)
  const header =
    view === 'duel' ? null : (
      <PageHeader
        title={t('competition')}
        tabs={{
          label: t('caTabs'),
          items: [
            { id: 'overview', label: t('caOverview') },
            { id: 'topics', label: t('caTopics') },
            { id: 'keywords', label: t('caKeywords') },
          ],
          selected: tab,
          change: (id) => go(path, viewSearch(search, id === 'overview' ? undefined : id)),
          href: (id) => href(path, viewSearch(search, id === 'overview' ? undefined : id)),
        }}
        actions={
          <>
            <Button icon="globe" onClick={() => openMarket(true)} title={t('caMarket')}>
              {[market.market, market.language].join(' · ')}
            </Button>
            <Button icon="plus" onClick={() => showPool(true)}>
              {t('caPool', { count: poolCount, limit: poolLimit })}
            </Button>
            {prices.data?.canBuy && complete.length > 0 && completePrice !== undefined && (
              <Button
                variant="primary"
                icon={buyer.busy || waiting ? 'loading' : 'wallet'}
                disabled={buyer.busy || !!waiting}
                title={
                  waiting ? t('caRunningHint') : buyer.blocked ? t('mlOverBudget') : t('caCompleteHint')
                }
                onClick={() => buyer.start(complete)}
              >
                {waiting ? t('caRunning') : `${t('caComplete')} · ${euro(completePrice, locale)}`}
              </Button>
            )}
          </>
        }
      />
    )
  return (
    <div className="stack ca">
      {header}
      {buyer.notice}
      {analysis.isError ? (
        <LoadProblem
          error={analysis.error}
          retry={() => {
            analysis.refetch().catch(() => undefined)
          }}
        />
      ) : !shared ? (
        <Loading label={t('loading')} />
      ) : view === 'duel' ? (
        <Duel shared={shared} a={pair[0] ?? ''} b={pair[1] ?? ''} />
      ) : sides.length < 2 ? (
        <EmptyPool
          shared={shared}
          changed={() => {
            queries.invalidateQueries({ queryKey: r.scope }).catch(() => undefined)
          }}
        />
      ) : tab === 'topics' ? (
        shared.measured ? (
          <TopicView shared={shared} />
        ) : (
          <>
            <RankingsHint />
            <KeywordGapTable shared={shared} />
          </>
        )
      ) : tab === 'keywords' ? (
        <>
          {shared.measured && <KeywordView shared={shared} />}
          <KeywordGapTable shared={shared} />
        </>
      ) : (
        <Overview shared={shared} />
      )}
      {buyer.dialog}
      {shared && detail && (
        <DomainDetail shared={shared} host={detail} close={() => setDetail(undefined)} />
      )}
      {pool && (
        <Dialog
          title={t('caPoolTitle')}
          close={() => showPool(false)}
          closeLabel={t('close')}
          dismissible
        >
          <CompetitorPool
            source="analysis"
            changed={() => {
              queries.invalidateQueries({ queryKey: r.scope }).catch(() => undefined)
            }}
          />
        </Dialog>
      )}
      {marketOpen && (
        <MarketDialog
          initial={market}
          close={() => openMarket(false)}
          apply={(next) => {
            openMarket(false)
            go(path, {
              ...search,
              kwMarket: next.market,
              kwLanguage: next.language,
              kwDevice: next.device,
              kwLocation: next.location ?? undefined,
            })
          }}
        />
      )}
    </div>
  )
}

function leftOwn(a: string | undefined, b: string | undefined, own: string | undefined) {
  return b && b === own ? [b, a] : [a, b]
}

function viewSearch(search: Search, view: Search['cpView']): Search {
  return { ...search, cpView: view, cpA: undefined, cpB: undefined, page: undefined }
}

// Market modules: the price shows on the button. Below ten cents the fetch starts
// at once, from there a confirmation lists every module and the maximum.
function useBuy(
  market: Market,
  period: { from: string },
  prices: AnalysisPrices | undefined,
  done: () => void,
) {
  const { t, locale, client } = usePage()
  const { run, pending, problem, clear } = useCommand('competitor-market')
  const [confirm, setConfirm] = useState<{ lines: Line[]; cents: number }>()
  // Another request of the website (such as a rankings measurement) or the budget
  // holds the purchase back. The quote says so before anything is ordered.
  const [blocked, setBlocked] = useState(false)
  const { from, to } = marketWindow(period)
  function buy(lines: Line[]) {
    clear()
    setBlocked(false)
    run(
      async () => {
        let ordered = 0
        for (const line of lines) {
          const selection = {
            kind: reportKind(line.module),
            domain: line.domain,
            market,
            from,
            to,
            page: 1,
          }
          const quote = await client.quoteMarket({
            selection,
            refresh: false,
            report: { type: line.module, ...(line.rival && { rival: line.rival }) },
          })
          if (quote.domain !== line.domain || quote.kind !== selection.kind)
            throw new RequestError('forbidden')
          if (quote.documentId || quote.pending || !quote.maximumCents) {
            ordered += quote.pending ? 1 : 0
            continue
          }
          if (quote.availableCents < quote.maximumCents) return { ordered, blocked: true }
          try {
            await client.buyMarket({
              id: quote.id,
              priceVersion: quote.priceVersion,
              maximumCents: quote.maximumCents,
              confirmed: true,
              ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
            })
          } catch (error) {
            if (error instanceof RequestError && error.code === 'limit_reached')
              return { ordered, blocked: true }
            throw error
          }
          ordered++
        }
        return { ordered, blocked: false }
      },
      (result) => {
        setConfirm(undefined)
        setBlocked(result.blocked)
        // Whatever was ordered arrives without a reload.
        if (result.ordered) done()
      },
    )
  }
  function start(lines: Line[]) {
    const cents = priceOf(prices, lines)
    if (cents === undefined) return
    if (cents < directPurchaseCents) buy(lines)
    else setConfirm({ lines, cents })
  }
  const names = {
    totals: 'caModuleTotals',
    linkTotals: 'caModuleLinkTotals',
    pages: 'caModulePages',
    rivals: 'caModuleRivals',
    gap: 'caModuleGap',
    linkGap: 'caModuleLinkGap',
  } as const
  const dialog = confirm && (
    <Dialog
      title={t('caConfirmTitle')}
      close={() => {
        if (!pending) setConfirm(undefined)
      }}
      closeLabel={t('close')}
      dismissible={!pending}
    >
      <div className="stack ca-confirm">
        <p className="sub">{t('caConfirmText')}</p>
        <div className="ca-receipt">
          <Table caption={t('caConfirmTitle')}>
            <tbody>
              {confirm.lines.map((line) => (
                <tr key={line.domain + line.module + (line.rival ?? '')}>
                  <th scope="row">
                    <bdi>{line.domain}</bdi>
                    {line.rival && (
                      <>
                        {' → '}
                        <bdi>{line.rival}</bdi>
                      </>
                    )}
                  </th>
                  <td>{t(names[line.module])}</td>
                  <td className="number">{euro(priceOf(prices, [line]) ?? 0, locale)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2}>
                  {t('caConfirmTotal')}
                </th>
                <td className="number">
                  <strong>{euro(confirm.cents, locale)}</strong>
                </td>
              </tr>
            </tfoot>
          </Table>
        </div>
        <p className="sub">
          {[
            market.market,
            market.language,
            t(market.device === 'mobile' ? 'kwMobile' : 'kwDesktop'),
          ].join(' · ')}{' '}
          · {formatDay(from, locale)} – {formatDay(to, locale)}
        </p>
        {problem}
        <div className="actions end">
          <Button disabled={pending} onClick={() => setConfirm(undefined)}>
            {t('cancel')}
          </Button>
          <Button
            variant="primary"
            icon={pending ? 'loading' : 'wallet'}
            disabled={pending}
            onClick={() => buy(confirm.lines)}
          >
            {t('caConfirmBuy', { price: euro(confirm.cents, locale) })}
          </Button>
        </div>
      </div>
    </Dialog>
  )
  // A running fetch shows on the button of the full analysis, a failure here.
  const notice = (
    <>
      {!confirm && problem}
      {blocked && (
        <Notice
          tone="amber"
          icon="clock"
          title={t('mlOverBudget')}
          action={<Button onClick={() => setBlocked(false)}>{t('close')}</Button>}
        />
      )}
    </>
  )
  return { start, busy: pending, blocked, dialog, notice }
}

export function usePriceText(shared: Shared, lines: Line[]) {
  const { locale } = usePage()
  const cents = priceOf(shared.prices, lines)
  return cents === undefined ? undefined : euro(cents, locale)
}

export function useSpan() {
  const { t } = usePage()
  const r = useAnalysisScope()
  return rangeShort(t, r.range)
}

// Latest timeline values of a host: visibility, top 10 and average position.
export function latestOf(timeline: CompetitorTimeline | undefined, side: Side) {
  const series = side.own ? timeline?.own : timeline?.items.find((i) => i.host === side.host)
  const points = (series?.points ?? []).filter((p) => p.sample > 0)
  return points.at(-1)
}

type Point = CompetitorTimeline['own']['points'][number]
export type Metric = 'visibility' | 'top10' | 'position'
const pick = (metric: Metric) => (p: Point) =>
  p.sample === 0
    ? null
    : metric === 'visibility'
      ? p.visibility
      : metric === 'top10'
        ? p.top10
        : p.averagePosition

// The measured days of the period and one value per day of a side.
export function dayList(timeline: CompetitorTimeline | undefined) {
  return [...new Set((timeline?.own.points ?? []).map((p) => p.day))].sort()
}
export function seriesOf(
  timeline: CompetitorTimeline | undefined,
  side: Side,
  days: string[],
  metric: Metric,
) {
  const series = side.own ? timeline?.own : timeline?.items.find((i) => i.host === side.host)
  const value = pick(metric)
  const byDay = new Map((series?.points ?? []).map((p) => [p.day, value(p)]))
  return days.map((d) => byDay.get(d) ?? null)
}
// First and last measured value of the period and their difference.
export function changeOf(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null)
  const first = known[0]
  const last = known.at(-1)
  return { last, change: first === undefined || last === undefined ? undefined : last - first }
}

function Overview({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { data, sides, figures, fmt } = shared
  const [picked, pick] = useState<string[]>([])
  const span = useSpan()
  const missingLines = sides.flatMap((s) =>
    missing(figures.get(s.host), ['totals', 'linkTotals']).map((module) => ({ domain: s.host, module })),
  )
  const allPrice = usePriceText(shared, missingLines)
  const marketDate = sides
    .map((s) => figures.get(s.host)?.totals?.date)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  const days = dayList(shared.timeline)
  const sums = (s: Side) => {
    const row = totalsRow(figures.get(s.host))
    return {
      traffic: row?.organic?.traffic == null ? undefined : row.organic.traffic * shared.months,
      value:
        row?.organic?.trafficValueUsd == null ? undefined : row.organic.trafficValueUsd * shared.months,
      keywords: row?.organic?.keywords,
    }
  }
  const max = {
    traffic: Math.max(0, ...sides.map((s) => sums(s).traffic ?? 0)),
    value: Math.max(0, ...sides.map((s) => sums(s).value ?? 0)),
    keywords: Math.max(0, ...sides.map((s) => sums(s).keywords ?? 0)),
    domains: Math.max(0, ...sides.map((s) => linkRow(figures.get(s.host))?.domains ?? 0)),
  }
  const duel = (hosts: string[]) => {
    const own = sides[0]!.host
    const [a, b] = hosts.length === 1 ? [own, hosts[0]!] : [hosts[0]!, hosts[1]!]
    const ordered = b === own ? [b, a] : [a, b]
    go(path, { ...search, cpView: 'duel', cpA: ordered[0], cpB: ordered[1], page: undefined })
  }
  const duelLabel =
    picked.length === 1 ? t('caDuelYou') : picked.length > 2 ? t('caDuelTooMany') : t('caDuel')
  const pickedLines = picked.flatMap((host) =>
    missing(figures.get(host), ['totals', 'linkTotals']).map((module) => ({ domain: host, module })),
  )
  const pickedPrice = usePriceText(shared, pickedLines)
  return (
    <>
      <section className="panel ca-table-card">
        <header className="panel-title ca-toolbar">
          <h2>{t('caCompare')}</h2>
          <span className="ca-note">{t('caCompareNote')}</span>
          <span className="ca-grow" />
          {shared.prices?.canBuy && missingLines.length > 0 && allPrice && (
            <Button icon="download" disabled={shared.busy} onClick={() => shared.buy(missingLines)}>
              {t('caFetchAll')} · {allPrice}
            </Button>
          )}
        </header>
        <div className="ca-scroll">
          <div className="ca-compare">
            <Table caption={t('caCompare')}>
              <colgroup>
                <col className="ca-col-check" />
                <col className="ca-col-domain" />
                <col className="ca-col-vis" />
                <col className="ca-col-small" />
                <col className="ca-col-moves" />
                <col className="ca-col-small" />
                {Array.from({ length: 5 }, (_, i) => (
                  <col key={i} className="ca-col-num" />
                ))}
              </colgroup>
              <thead>
                <tr className="ca-groups">
                  <th colSpan={2} />
                  <th colSpan={4} scope="colgroup" className="ca-group own">
                    {t('caOwnGroup')} ·{' '}
                    {data.day ? t('caAsOf', { date: formatDay(data.day, locale) }) : t('caOwnEmpty')}
                  </th>
                  <th colSpan={5} scope="colgroup" className="ca-group market">
                    {marketDate
                      ? t('caMarketGroup', {
                          date: t('caAsOf', { date: formatDay(marketDate, locale) }),
                        })
                      : t('caMarketGroupNone')}
                  </th>
                </tr>
                <tr>
                  <th scope="col" className="ca-check">
                    <span className="ca-hidden">{t('caSelection')}</span>
                  </th>
                  <th scope="col">{t('caDomain')}</th>
                  <Head label={t('caVisibility')} note={t('caTodayChange', { span })} />
                  <Head label={t('caTop10')} note={t('caNow')} number />
                  <Head label={t('caNewLost')} note={t('caIn', { span })} />
                  <Head label={t('caAvg')} note={t('caNow')} number />
                  <Head
                    label={t('caTraffic')}
                    note={t('caSumIn', { span })}
                    title={t('caSumHint')}
                    number
                    first
                  />
                  <Head
                    label={t('caValue')}
                    note={t('caSumIn', { span })}
                    title={t('caSumHint')}
                    number
                  />
                  <Head label={t('caKeywordsCol')} note={t('caNow')} number />
                  <Head label={t('caDomainsShort')} note={t('caNow')} number />
                  <Head label={t('caAuthority')} note={t('caScale')} number />
                </tr>
              </thead>
              <tbody>
                {sides.map((side, i) => {
                  const host = data.hosts[i]!
                  const latest = latestOf(shared.timeline, side)
                  const visibility = seriesOf(shared.timeline, side, days, 'visibility')
                  const { change } = changeOf(visibility)
                  const sum = sums(side)
                  const links = linkRow(figures.get(side.host))
                  const authority = authorityOf(links?.rank)
                  const has = !!figures.get(side.host)?.totals || !!links
                  const lines = missing(figures.get(side.host), ['totals', 'linkTotals']).map(
                    (module) => ({ domain: side.host, module }),
                  )
                  return (
                    <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
                      <td className="ca-check">
                        {!side.own && (
                          <Check
                            hiddenLabel
                            label={t('caSelect', { domain: side.host })}
                            checked={picked.includes(side.host)}
                            change={(on) =>
                              pick((list) =>
                                on ? [...list, side.host] : list.filter((h) => h !== side.host),
                              )
                            }
                          />
                        )}
                      </td>
                      <th scope="row">
                        <DomainButton shared={shared} side={side} />
                      </th>
                      {!shared.measured ? (
                        // Without an own measurement one cell over every row points to rankings.
                        i === 0 && (
                          <td colSpan={4} rowSpan={sides.length} className="ca-own-cell">
                            <RankingsHint compact />
                          </td>
                        )
                      ) : (
                        <>
                          <td>
                            <span className="ca-vis">
                              <b>{latest ? fmt.pct(latest.visibility) : '–'}</b>
                              <Sparkline
                                values={visibility}
                                side={side}
                                label={t('caSparkline', { domain: side.host })}
                              />
                              <Delta
                                value={change}
                                text={change == null ? '–' : fmt.signed(change, 1)}
                              />
                            </span>
                          </td>
                          <td className="number">
                            <b className="ca-num">{fmt.int(host.top10)}</b>
                          </td>
                          <td>
                            <Moves entered={host.entered} left={host.left} fmt={fmt} />
                          </td>
                          <td className="number">
                            <b className="ca-num">{fmt.dec(latest?.averagePosition)}</b>
                          </td>
                        </>
                      )}
                      {has ? (
                        <>
                          <td className="ca-first-market">
                            <ValueBar
                              value={sum.traffic}
                              max={max.traffic}
                              side={side}
                              text={fmt.big(sum.traffic)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={sum.value}
                              max={max.value}
                              side={side}
                              text={fmt.money(sum.value)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={sum.keywords}
                              max={max.keywords}
                              side={side}
                              text={fmt.big(sum.keywords)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={links?.domains}
                              max={max.domains}
                              side={side}
                              text={fmt.big(links?.domains)}
                            />
                          </td>
                          <td className="number">
                            <Authority value={authority} />
                          </td>
                        </>
                      ) : (
                        <td colSpan={5} className="ca-first-market ca-fetch-cell">
                          <FetchButton shared={shared} lines={lines} domain={side.host} />
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </Table>
          </div>
        </div>
        {picked.length > 0 && (
          <SelectionBar
            label={t('caSelection')}
            count={t('caSelected', { count: picked.length })}
            actions={[
              {
                id: 'duel',
                label: duelLabel,
                short: picked.length === 1 ? t('caDuelYou') : t('caDuel'),
                icon: 'compare',
                priority: 0,
                disabled: picked.length > 2,
                run: () => duel(picked),
              },
              ...(shared.prices?.canBuy && pickedLines.length && pickedPrice
                ? [
                    {
                      id: 'fetch',
                      label: t('caFetchAll'),
                      short: t('caFetch'),
                      icon: 'download' as const,
                      price: pickedPrice,
                      priority: 1,
                      busy: shared.busy,
                      disabled: shared.busy,
                      run: () => shared.buy(pickedLines),
                    },
                  ]
                : []),
            ]}
            close={() => pick([])}
            closeLabel={t('close')}
            moreLabel={t('more')}
          />
        )}
      </section>
      {shared.measured && <History shared={shared} />}
      <div className="ca-cards">
        <Distribution shared={shared} />
        <MovesCard shared={shared} span={span} />
        {shared.measured ? <Features shared={shared} /> : <KeywordGapCard shared={shared} />}
        <PaidCard shared={shared} span={span} />
        <LinkCard shared={shared} />
        <AiCard shared={shared} span={span} />
      </div>
      <LinkGapCard shared={shared} />
    </>
  )
}

function Head({
  label,
  note,
  title,
  number = false,
  first = false,
}: {
  label: string
  note: string
  title?: string
  number?: boolean
  first?: boolean
}) {
  return (
    <th
      scope="col"
      title={title}
      className={[number ? 'number' : '', first ? 'ca-first-market' : ''].join(' ').trim() || undefined}
    >
      <span className="ca-head">{label}</span>
      <small>{note}</small>
    </th>
  )
}

// Top-ten keywords gained and lost in the period as two chips.
export function Moves({ entered, left, fmt }: { entered: number; left: number; fmt: Shared['fmt'] }) {
  const { t } = usePage()
  return (
    <span className="ca-moves" aria-label={`${t('caWon')} ${entered}, ${t('caLost')} ${left}`}>
      <span className="ca-delta up">
        <span aria-hidden="true">▲</span>
        {fmt.int(entered)}
      </span>
      <span className="ca-delta down">
        <span aria-hidden="true">▼</span>
        {fmt.int(left)}
      </span>
    </span>
  )
}

export function Authority({ value }: { value: ReturnType<typeof authorityOf> }) {
  const { t, locale } = usePage()
  if (!value) return <span className="ca-num">–</span>
  return (
    <span className={'ca-authority ' + value.tone} title={t('caScaleHint')}>
      <b>{value.value.toLocaleString(locale)}</b>
      <span>{t(authorityWords[value.tone])}</span>
    </span>
  )
}
const authorityWords = { good: 'caStrong', warn: 'caMiddle', bad: 'caWeak' } as const
const authoritySteps = { good: 'caStepStrong', warn: 'caStepMiddle', bad: 'caStepWeak' } as const

export const pct = (v: number, locale: string) =>
  v.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' %'

export function DomainName({ side, short = false }: { side: Side; short?: boolean }) {
  const { t } = usePage()
  return (
    <span className={'ca-domain' + (side.own ? ' own' : '')}>
      <Mark side={side} />
      <bdi className="ca-truncate" title={side.host}>
        {short ? shortHost(side.label ?? side.host) : (side.label ?? side.host)}
      </bdi>
      {side.own && <span className="ca-you">{t('caYou')}</span>}
    </span>
  )
}

// The domain name opens its detail with every stored market module.
function DomainButton({ shared, side }: { shared: Shared; side: Side }) {
  const { t } = usePage()
  return (
    <Button
      variant="link"
      className="ca-domain-button"
      aria-label={t('caDetailOpen', { domain: side.host })}
      onClick={() => shared.detail(side.host)}
    >
      <DomainName side={side} />
    </Button>
  )
}

export function FetchButton({
  shared,
  lines,
  domain,
  label,
  small = false,
}: {
  shared: Shared
  lines: Line[]
  domain: string
  label?: string
  small?: boolean
}) {
  const { t } = usePage()
  const price = usePriceText(shared, lines)
  if (!lines.length) return null
  if (!shared.prices?.canBuy || !price)
    return (
      <span className="sub ca-muted">
        {!shared.prices
          ? t('caNoMarket')
          : !shared.prices.canManage
            ? t('caCannotBuy')
            : t('caNoSupplier')}
      </span>
    )
  return (
    <Button
      variant="ghost"
      icon="download"
      className={small ? 'ca-fetch small' : 'ca-fetch'}
      disabled={shared.busy}
      aria-label={t('caFetchFor', { domain })}
      onClick={() => shared.buy(lines)}
    >
      {small ? price : `${label ?? t('caFetch')} · ${price}`}
    </Button>
  )
}

// A card of the grid: title, one short note, the content and an optional foot.
export function Card({
  title,
  note,
  foot,
  tools,
  children,
  className = '',
}: {
  title: string
  note?: ReactNode
  foot?: ReactNode
  tools?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'panel ca-card ' + className}>
      <header className="panel-title ca-card-head">
        <h2>{title}</h2>
        {tools}
        {note && <span className="ca-note">{note}</span>}
      </header>
      <div className="ca-card-body">{children}</div>
      {foot && <footer className="ca-card-foot">{foot}</footer>}
    </section>
  )
}

function History({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const metric: Metric = search.cpMetric ?? 'visibility'
  const span = useSpan()
  const timeline = shared.timeline
  const days = dayList(timeline)
  const count = shared.sides.length
  const columns = count <= 5 ? count : Math.ceil(count / Math.ceil(count / 5))
  const { fmt } = shared
  const format = (v: number) =>
    metric === 'visibility' ? fmt.pct(v) : metric === 'top10' ? fmt.int(v) : fmt.dec(v)
  return (
    <section className="panel ca-history">
      <header className="panel-title ca-toolbar">
        <h2>{t('caHistory')}</h2>
        <Segments
          label={t('caMetric')}
          value={metric}
          options={[
            { value: 'visibility', label: t('caVisibility') },
            { value: 'top10', label: t('caTop10') },
            { value: 'position', label: t('caAvg') },
          ]}
          change={(next) =>
            go(path, { ...search, cpMetric: next === 'visibility' ? undefined : next }, true)
          }
        />
        <span className="ca-grow" />
        <span className="ca-note">{t('caHistoryNote', { span })}</span>
      </header>
      {!timeline ? (
        <Loading label={t('loading')} />
      ) : (
        <div className={'ca-multiples cols-' + columns}>
          {shared.sides.map((side, i) => {
            const values = seriesOf(timeline, side, days, metric)
            const { last, change } = changeOf(values)
            return (
              <div
                key={side.host}
                // The last chart takes the rest of an incomplete row, so no row keeps a hole.
                className={
                  'ca-multiple' +
                  (side.own ? ' own' : '') +
                  (i === count - 1 && count % columns
                    ? ' span-' + (columns - (count % columns) + 1)
                    : '')
                }
              >
                <div className="ca-multiple-head">
                  <DomainName side={side} short />
                </div>
                <div className="ca-multiple-value">
                  <b>{last === undefined ? '–' : format(last)}</b>
                  <Delta
                    value={change}
                    invert={metric === 'position'}
                    text={change == null ? '–' : fmt.signed(change, metric === 'top10' ? 0 : 1)}
                  />
                </div>
                <LineChart
                  days={days}
                  lines={[{ key: side.host, side, values }]}
                  format={format}
                  dayText={(d) => formatDay(d, locale, false)}
                  invert={metric === 'position'}
                  height={104}
                  width={columns >= 5 ? 190 : columns >= 3 ? 300 : 460}
                  label={side.host}
                />
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

const bandNames = ['1–3', '4–10', '11–20', '21–50', '51–100']
export function BandLegend() {
  return (
    <span className="ca-legend" aria-hidden="true">
      {bandNames.map((name, i) => (
        <span key={name}>
          <i className={'ca-rank r' + (i + 1)} />
          {name}
        </span>
      ))}
    </span>
  )
}

// Rows of a card: one per side, the own website first and outlined.
function SideRows({
  shared,
  caption,
  head,
  row,
  className = '',
}: {
  shared: Shared
  caption: string
  head: ReactNode
  row: (side: Side, i: number) => ReactNode
  className?: string
}) {
  const { t } = usePage()
  return (
    <div className={'ca-mini ' + className}>
      <Table caption={caption}>
        <thead>
          <tr>
            <th scope="col">
              <span className="ca-hidden">{t('caDomain')}</span>
            </th>
            {head}
          </tr>
        </thead>
        <tbody>
          {shared.sides.map((side, i) => (
            <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
              <th scope="row">
                <DomainName side={side} short />
              </th>
              {row(side, i)}
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}

function Distribution({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  if (!shared.measured) return <MarketDistribution shared={shared} />
  return (
    <Card
      title={t('caDistribution')}
      note={t('caAsOf', { date: shared.data.day ? formatDay(shared.data.day, locale) : '–' })}
      foot={<BandLegend />}
    >
      <SideRows
        shared={shared}
        caption={t('caDistribution')}
        head={
          <>
            <th scope="col">{t('caShare')}</th>
            <th scope="col" className="number">
              {t('caKeywordsCol')}
            </th>
          </>
        }
        row={(_, i) => {
          const host = shared.data.hosts[i]!
          const total = host.bands.reduce((a, b) => a + b, 0)
          return (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-bands"
                  role="img"
                  aria-label={host.bands
                    .map((b, k) => `${t('caBands', { band: bandNames[k]! })}: ${b}`)
                    .join(', ')}
                  title={host.bands.map((b, k) => `${bandNames[k]}: ${fmt.int(b)}`).join(' · ')}
                >
                  <Meter
                    parts={host.bands.map((b, k) => ({
                      share: total ? b / total : 0,
                      className: 'ca-rank r' + (k + 1),
                    }))}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">{fmt.int(host.keywords)}</b>
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

// Without the own measurement: rank bands of the organic market keywords per domain.
function MarketDistribution({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caDistribution')}
      note={date ? t('caMarketAsOf', { date: formatDay(date, locale, false) }) : t('caMarket')}
      foot={<BandLegend />}
    >
      <SideRows
        shared={shared}
        caption={t('caDistribution')}
        head={
          <>
            <th scope="col">{t('caShare')}</th>
            <th scope="col" className="number">
              {t('caKeywordsCol')}
            </th>
          </>
        }
        row={(side) => {
          const bands = marketBands(shared.figures.get(side.host))
          if (!bands)
            return (
              <td colSpan={2} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="totals" />
              </td>
            )
          const total = bands.reduce((a, b) => a + b, 0)
          return (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-bands"
                  role="img"
                  aria-label={bands
                    .map((b, k) => `${t('caBands', { band: bandNames[k]! })}: ${b}`)
                    .join(', ')}
                  title={bands.map((b, k) => `${bandNames[k]}: ${fmt.int(b)}`).join(' · ')}
                >
                  <Meter
                    parts={bands.map((b, k) => ({
                      share: total ? b / total : 0,
                      className: 'ca-rank r' + (k + 1),
                    }))}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">
                  {fmt.big(totalsRow(shared.figures.get(side.host))?.organic?.keywords)}
                </b>
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

// Gained and lost top-ten keywords around a middle axis: gained to the right,
// lost hatched to the left, with the balance as a chip.
export function Diverge({ left, entered, max }: { left: number; entered: number; max: number }) {
  const id = useId()
  const half = 48
  const l = max ? (left / max) * half : 0
  const r = max ? (entered / max) * half : 0
  return (
    <svg className="ca-diverge" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <pattern
          id={id}
          width="3"
          height="10"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <rect width="3" height="10" className="ca-hatch-bg" />
          <line x1="0" y1="0" x2="0" y2="10" className="ca-hatch" />
        </pattern>
      </defs>
      {l > 0 && (
        <rect x={50 - l} y="1" width={l} height="8" fill={`url(#${id})`} className="ca-lost-bar" />
      )}
      {r > 0 && <rect x="50" y="1" width={r} height="8" className="ca-won-bar" />}
      <line x1="50" x2="50" y1="0" y2="10" className="ca-axis" />
    </svg>
  )
}

function MovesCard({ shared, span }: { shared: Shared; span: string }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  // Without the own measurement the market counts new and lost organic keywords.
  const market = !shared.measured
  const moves = shared.sides.map((side, i) => {
    if (!market) {
      const h = shared.data.hosts[i]!
      return { entered: h.entered, left: h.left }
    }
    const o = totalsRow(shared.figures.get(side.host))?.organic
    return o ? { entered: o.new ?? 0, left: o.lost ?? 0 } : undefined
  })
  const max = Math.max(1, ...moves.flatMap((m) => (m ? [m.entered, m.left] : [])))
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caMoves')}
      note={
        !market
          ? t('caTop10In', { span })
          : date
            ? t('caMarketAsOf', { date: formatDay(date, locale, false) })
            : t('caMarket')
      }
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key lost" />▼ {t('caLost')}
          </span>
          <span>
            <i className="ca-key won" />▲ {t('caWon')}
          </span>
          <span className="ca-grow" />
          <span>{t(market ? 'caMovesMarketNote' : 'caMovesNote')}</span>
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caMoves')}
        className="ca-moves-table"
        head={
          <>
            <th scope="col" className="number">
              {t('caLost')}
            </th>
            <th scope="col">
              <span className="ca-hidden">{t('caMoves')}</span>
            </th>
            <th scope="col">{t('caWon')}</th>
            <th scope="col" className="number">
              {t('caBalance')}
            </th>
          </>
        }
        row={(side, i) => {
          const h = moves[i]
          if (!h)
            return (
              <td colSpan={4} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="totals" />
              </td>
            )
          const balance = h.entered - h.left
          return (
            <>
              <td className="number ca-lost-num">{fmt.int(h.left)}</td>
              <td className="ca-bar-cell">
                <Diverge left={h.left} entered={h.entered} max={max} />
              </td>
              <td className="ca-won-num">{fmt.int(h.entered)}</td>
              <td className="number">
                <Delta value={balance} text={fmt.signed(balance)} />
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

// A value in a cell tinted by its share of the column maximum.
function Heat({ value, max, text, own }: { value: number; max: number; text: string; own: boolean }) {
  const level = max ? Math.ceil((value / max) * 5) : 0
  return <span className={'ca-heatcell h' + level + (own ? ' own' : '')}>{text}</span>
}
function HeatLegend({ low, high }: { low: string; high: string }) {
  return (
    <span className="ca-legend">
      <span>
        <i className="ca-heatkey h1" />
        {low}
      </span>
      <span>
        <i className="ca-heatkey h3" />
        <i className="ca-heatkey h5" />
        {high}
      </span>
    </span>
  )
}

function Features({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const has = shared.data.hosts.some((h) => h.ai !== null)
  const cols = ['ai', 'snippet', 'local'] as const
  const max = Object.fromEntries(
    cols.map((c) => [c, Math.max(0, ...shared.data.hosts.map((h) => h[c] ?? 0))]),
  ) as Record<(typeof cols)[number], number>
  return (
    <Card
      title={t('caFeatures')}
      note={t('caHitsAsOf', {
        date: shared.data.day ? formatDay(shared.data.day, locale, false) : '–',
      })}
      foot={<HeatLegend low={t('caFew')} high={t('caMany')} />}
    >
      {!has ? (
        <Notice icon="info" title={t('caFeaturesNone')} />
      ) : (
        <SideRows
          shared={shared}
          caption={t('caFeatures')}
          className="ca-heat-table"
          head={
            <>
              <th scope="col">{t('caFeatureAi')}</th>
              <th scope="col">{t('caFeatureSnippet')}</th>
              <th scope="col">{t('caFeatureLocal')}</th>
            </>
          }
          row={(side, i) => {
            const h = shared.data.hosts[i]!
            return cols.map((c) => (
              <td key={c}>
                <Heat value={h[c] ?? 0} max={max[c]} text={fmt.int(h[c])} own={side.own} />
              </td>
            ))
          }}
        />
      )}
    </Card>
  )
}

// One missing module of a row: the price on a small button.
function RowFetch({ shared, side, module }: { shared: Shared; side: Side; module: Line['module'] }) {
  return <FetchButton shared={shared} lines={[{ domain: side.host, module }]} domain={side.host} small />
}

function PaidCard({ shared, span }: { shared: Shared; span: string }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const value = (s: Side) => {
    const row = totalsRow(shared.figures.get(s.host))
    return {
      organic: (row?.organic?.trafficValueUsd ?? 0) * shared.months,
      paid: (row?.paid?.trafficValueUsd ?? 0) * shared.months,
      has: !!row,
    }
  }
  const max = Math.max(1, ...shared.sides.map((s) => value(s).organic + value(s).paid))
  const date = newest(shared, 'totals')
  return (
    <Card
      title={t('caPaid')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : t('caSumIn', { span })}
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key organic" />
            {t('caOrganic')}
          </span>
          <span>
            <i className="ca-key paid" />
            {t('caPaidShort')}
          </span>
          <span className="ca-grow" />
          <span>{t('caValueSum', { span, currency: fmt.currency })}</span>
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caPaid')}
        head={
          <>
            <th scope="col">{t('caValueSplit')}</th>
            <th scope="col" className="number">
              {t('caValue')}
            </th>
          </>
        }
        row={(side) => {
          const v = value(side)
          return v.has ? (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-stack"
                  title={`${t('caOrganic')}: ${fmt.money(v.organic)} · ${t('caPaidShort')}: ${fmt.money(v.paid)}`}
                >
                  <Meter
                    parts={[
                      { share: v.organic / max, color: side.color },
                      { share: v.paid / max, className: 'paid' },
                    ]}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">{fmt.money(v.organic + v.paid)}</b>
              </td>
            </>
          ) : (
            <td colSpan={2} className="ca-row-fetch">
              <RowFetch shared={shared} side={side} module="totals" />
            </td>
          )
        }}
      />
    </Card>
  )
}

function newest(shared: Shared, module: 'totals' | 'linkTotals') {
  return shared.sides
    .map((s) => {
      const f = shared.figures.get(s.host)
      return (module === 'totals' ? f?.totals : f?.links)?.date
    })
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
}

function LinkCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const date = newest(shared, 'linkTotals')
  const own = authorityOf(linkRow(shared.figures.get(shared.sides[0]!.host))?.rank)
  return (
    <Card
      title={t('caLinks')}
      note={date ? t('caAsOf', { date: formatDay(date, locale, false) }) : undefined}
      foot={
        <span className="ca-legend">
          <span>
            <i className="ca-key follow" />
            Follow
          </span>
          <span>
            <i className="ca-key nofollow" />
            Nofollow
          </span>
          <span className="ca-grow" />
          {own && <span className="ca-step">{t(authoritySteps[own.tone])}</span>}
        </span>
      }
    >
      <SideRows
        shared={shared}
        caption={t('caLinks')}
        head={
          <>
            <th scope="col">{t('caFollow')}</th>
            <th scope="col" className="number">
              {t('caDomainsShort')}
            </th>
            <th scope="col" className="number">
              {t('caAuthority')}
            </th>
          </>
        }
        row={(side) => {
          const row = linkRow(shared.figures.get(side.host))
          if (!row)
            return (
              <td colSpan={3} className="ca-row-fetch">
                <RowFetch shared={shared} side={side} module="linkTotals" />
              </td>
            )
          const domains = row.domains ?? 0
          const nofollow = row.nofollowDomains ?? 0
          const follow = domains ? (domains - nofollow) / domains : 0
          return (
            <>
              <td className="ca-bar-cell">
                <span
                  className="ca-stack"
                  title={`Follow ${fmt.pct(follow * 100)} · ${t('caSpam')} ${fmt.int(row.spam)}`}
                >
                  <Meter
                    parts={[
                      { share: follow, className: 'follow' },
                      { share: domains ? nofollow / domains : 0, className: 'nofollow' },
                    ]}
                  />
                </span>
              </td>
              <td className="number">
                <b className="ca-num">{fmt.big(row.domains)}</b>
              </td>
              <td className="number">
                <Authority value={authorityOf(row.rank)} />
              </td>
            </>
          )
        }}
      />
    </Card>
  )
}

function AiCard({ shared, span }: { shared: Shared; span: string }) {
  const { t } = usePage()
  const { fmt } = shared
  const { answers } = shared.data
  const models = answers.models.slice(0, 4)
  const share = (m: (typeof models)[number], i: number) =>
    m.answers ? ((m.cited[i] ?? 0) / m.answers) * 100 : 0
  const max = Math.max(1, ...models.flatMap((m) => shared.sides.map((_, i) => share(m, i))))
  return (
    <Card
      title={t('caAi')}
      note={answers.total ? t('caAiNote', { count: fmt.int(answers.total), span }) : t('caIn', { span })}
      foot={<HeatLegend low={t('caRare')} high={t('caOften')} />}
    >
      {!models.length ? (
        <Notice icon="bot" title={t('caAiNone')} />
      ) : (
        <SideRows
          shared={shared}
          caption={t('caAi')}
          className="ca-heat-table"
          head={models.map((m) => (
            <th key={m.model} scope="col" title={m.model}>
              {modelName(m.model)}
            </th>
          ))}
          row={(side, i) =>
            models.map((m) => (
              <td key={m.model}>
                <Heat value={share(m, i)} max={max} text={fmt.int(share(m, i)) + ' %'} own={side.own} />
              </td>
            ))
          }
        />
      )}
    </Card>
  )
}
// Short column names: the model family without version noise.
function modelName(model: string) {
  const name = model.split(/[/:]/).at(-1) ?? model
  return name.length > 12 ? name.slice(0, 11) + '…' : name
}

// Referring domains that link to competitors but not to the own website.
function LinkGapCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { fmt } = shared
  const rivals = shared.sides.slice(1)
  const own = shared.gapDomain
  const rows = new Map<
    string,
    { domain: string; rivals: Side[]; links: number; rank: number; spam: number; first?: string }
  >()
  for (const side of rivals) {
    const gap = shared.gaps.get(side.host)
    for (const row of gap?.report.rows ?? []) {
      const entry = rows.get(row.domain) ?? {
        domain: row.domain,
        rivals: [],
        links: 0,
        rank: 0,
        spam: 0,
      }
      entry.rivals.push(side)
      entry.links += row.links
      entry.rank = Math.max(entry.rank, row.rank ?? 0)
      entry.spam = Math.max(entry.spam, row.spam ?? 0)
      if (row.first && (!entry.first || row.first < entry.first)) entry.first = row.first
      rows.set(row.domain, entry)
    }
  }
  const list = [...rows.values()]
    .toSorted((a, b) => b.rivals.length - a.rivals.length || b.rank - a.rank || b.links - a.links)
    .slice(0, 10)
  const lines: Line[] = own
    ? rivals
        .filter((s) => !shared.gaps.has(s.host))
        .map((s) => ({ domain: own, module: 'linkGap', rival: s.host }))
    : []
  const dates = [...shared.gaps.values()].map((g) => g.date).sort()
  return (
    <Card
      title={t('caLinkGap')}
      className="ca-wide"
      note={
        dates.length
          ? t('caLinkGapNote', {
              count: fmt.int(rows.size),
              date: t('caAsOf', { date: formatDay(dates.at(-1)!, locale, false) }),
            })
          : t('caLinkGapIntro')
      }
      tools={
        lines.length > 0 && (
          <FetchButton
            shared={shared}
            lines={lines}
            domain={t('caLinkGap')}
            label={dates.length ? t('caLinkGapMore', { count: lines.length }) : t('caLinkGapFetch')}
          />
        )
      }
      foot={
        list.length > 0 && (
          <span className="ca-legend">
            <span>
              {t('caLinkGapFoot', {
                shown: fmt.int(list.length),
                total: fmt.int(rows.size),
                fetched: fmt.int(shared.gaps.size),
                rivals: fmt.int(rivals.length),
              })}
            </span>
          </span>
        )
      }
    >
      {list.length ? (
        <div className="ca-mini ca-gap-table">
          <Table caption={t('caLinkGap')}>
            <thead>
              <tr>
                <th scope="col">{t('caReferrer')}</th>
                <th scope="col">{t('caLinksTo')}</th>
                <th scope="col" className="number">
                  {t('caLinksCount')}
                </th>
                <th scope="col" className="number">
                  {t('caAuthority')}
                </th>
                <th scope="col" className="number">
                  {t('caSpam')}
                </th>
                <th scope="col" className="number">
                  {t('caFirstSeen')}
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((row) => (
                <tr key={row.domain}>
                  <th scope="row">
                    <bdi className="ca-truncate">{row.domain}</bdi>
                  </th>
                  <td>
                    <span className="ca-marks">
                      {row.rivals.map((side) => (
                        <span key={side.host} title={side.host} className="ca-mark-chip">
                          <Mark side={side} />
                          {shortHost(side.host)}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className="number">{fmt.int(row.links)}</td>
                  <td className="number">
                    <Authority value={authorityOf(row.rank)} />
                  </td>
                  <td className="number">{fmt.int(row.spam)}</td>
                  <td className="number">{row.first ? formatDay(row.first, locale, false) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      ) : (
        <Notice
          icon="link"
          title={t(dates.length ? 'caLinkGapEmpty' : 'caLinkGapNone')}
          description={t('caLinkGapHint')}
        />
      )}
    </Card>
  )
}

// Every stored market module of one domain, the own measurement beside it
// and the price of what is still missing.
function DomainDetail({ shared, host, close }: { shared: Shared; host: string; close: () => void }) {
  const { t, locale, search, go, path } = usePage()
  const { fmt } = shared
  const index = shared.sides.findIndex((s) => s.host === host)
  const side = shared.sides[index]
  if (!side) return null
  const standing = shared.data.hosts[index]!
  const latest = latestOf(shared.timeline, side)
  const f = shared.figures.get(host)
  const totals = totalsRow(f)
  const links = linkRow(f)
  const pages = pageRows(f).slice(0, 5)
  const lines = missing(f, [
    'totals',
    'linkTotals',
    'pages',
    ...(side.own ? (['rivals'] as const) : []),
  ]).map((module) => ({
    domain: host,
    module,
  }))
  const authority = authorityOf(links?.rank)
  const domains = links?.domains ?? 0
  return (
    <Dialog title={host} close={close} closeLabel={t('close')} dismissible>
      <div className="stack ca-detail">
        {shared.measured && (
          <section>
            <h3>{t('caOwnGroup')}</h3>
            <dl className="ca-facts">
              <Fact label={t('caKeywordsCol')} value={fmt.int(standing.keywords)} />
              <Fact label={t('caTop10')} value={fmt.int(standing.top10)} />
              <Fact label={t('caVisibility')} value={latest ? fmt.pct(latest.visibility) : '–'} />
              <Fact label={t('caAvg')} value={fmt.dec(latest?.averagePosition)} />
            </dl>
          </section>
        )}
        <section>
          <h3>
            {t('caModuleTotals')}
            {f?.totals && <small> · {t('caAsOf', { date: formatDay(f.totals.date, locale) })}</small>}
          </h3>
          {totals ? (
            <dl className="ca-facts">
              <Fact label={t('caKeywordsCol')} value={fmt.big(totals.organic?.keywords)} />
              <Fact label={t('caTrafficMonth')} value={fmt.big(totals.organic?.traffic)} />
              <Fact label={t('caValueMonth')} value={fmt.money(totals.organic?.trafficValueUsd)} />
              <Fact label={t('caPaidKeywords')} value={fmt.big(totals.paid?.keywords)} />
            </dl>
          ) : (
            <RowFetch shared={shared} side={side} module="totals" />
          )}
        </section>
        <section>
          <h3>
            {t('caModuleLinkTotals')}
            {f?.links && <small> · {t('caAsOf', { date: formatDay(f.links.date, locale) })}</small>}
          </h3>
          {links ? (
            <dl className="ca-facts">
              <Fact label={t('caLinksCount')} value={fmt.big(links.links)} />
              <Fact label={t('caDomainsShort')} value={fmt.big(links.domains)} />
              <Fact
                label={t('caFollow')}
                value={
                  domains ? fmt.pct(((domains - (links.nofollowDomains ?? 0)) / domains) * 100) : '–'
                }
              />
              <Fact label={t('caAuthority')} value={<Authority value={authority} />} />
            </dl>
          ) : (
            <RowFetch shared={shared} side={side} module="linkTotals" />
          )}
          {authority && side.own && <p className="sub">{t(authoritySteps[authority.tone])}</p>}
        </section>
        <section>
          <h3>{t('caModulePages')}</h3>
          {pages.length ? (
            <ul className="ca-list">
              {pages.map((p) => (
                <li key={p.url}>
                  <bdi className="ca-truncate" title={p.url}>
                    {p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}
                  </bdi>
                  <span className="sub">{t('caTrafficMonth')}</span>
                  <b className="ca-num">{fmt.big(p.organic?.traffic)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <RowFetch shared={shared} side={side} module="pages" />
          )}
        </section>
        <div className="actions end">
          {lines.length > 1 && (
            <FetchButton shared={shared} lines={lines} domain={host} label={t('caFetchAll')} />
          )}
          {!side.own && (
            <Button
              onClick={() => {
                close()
                go('/domains', {
                  site: search.site,
                  rivals: host,
                  kwMarket: shared.market.market,
                  kwLanguage: shared.market.language,
                })
              }}
            >
              {t('caResearch')}
            </Button>
          )}
          {!side.own && (
            <Button
              variant="primary"
              icon="compare"
              onClick={() => {
                close()
                go(path, {
                  ...search,
                  cpView: 'duel',
                  cpA: shared.sides[0]!.host,
                  cpB: host,
                  page: undefined,
                })
              }}
            >
              {t('caDuelYou')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}
