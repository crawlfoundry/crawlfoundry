import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button, Dialog, Loading, PageHeader, type HeaderTabs } from '@crawlfoundry/ui'
import { poolLimit } from '@crawlfoundry/contracts/competitors'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { useCompetitorTimeline } from './rankings-data.ts'
import { CompetitorPool } from './competitor-pool.tsx'
import { MarketDialog } from './market-dialog.tsx'
import {
  authorityOf,
  formats,
  linkRow,
  marketRow,
  missing,
  moduleOf,
  monthsOf,
  pageRows,
  priceOf,
  sidesOf,
  totalsRow,
  useAnalysis,
  useAnalysisScope,
  useFigures,
  useGaps,
  usePrices,
  type Gap,
  type Line,
} from './competitors-data.ts'
import { KeywordView, TopicView } from './competitors-keywords.tsx'
import { Duel } from './competitors-duel.tsx'
import { EmptyPool, KeywordGapTable, RankingsHint } from './competitors-gap.tsx'
import { useBuy } from './competitors-buy.tsx'
import { AnalysisEntry, useAnalysisOpened } from './competitors-entry.tsx'
import { type Shared, latestOf, Authority, authoritySteps, FetchButton } from './competitors-parts.tsx'
import { Overview } from './competitors-overview.tsx'
import { RowFetch } from './competitors-market.tsx'

const pendingLimit = 10 * 60000

// The analysis tabs need no data, so they stand in the head while the settings
// load. A duel has no tabs and no head of its own.
type AnalysisTab = 'overview' | 'topics' | 'keywords'
export function useAnalysisTabs(): HeaderTabs<AnalysisTab> | undefined {
  const { t, search, go, path, href } = usePage()
  const view = search.cpView
  if (view === 'duel') return undefined
  const tab: AnalysisTab = view === 'topics' || view === 'keywords' ? view : 'overview'
  return {
    label: t('caTabs'),
    items: [
      { id: 'overview' as const, label: t('caOverview') },
      { id: 'topics' as const, label: t('caTopics') },
      { id: 'keywords' as const, label: t('caKeywords') },
    ],
    selected: tab,
    change: (id) => go(path, viewSearch(search, id === 'overview' ? undefined : id)),
    href: (id) => href(path, viewSearch(search, id === 'overview' ? undefined : id)),
  }
}

// The analysis of the pool (W4): overview, topics, keywords and the duel of two domains.
export function CompetitorAnalysisPage({ settings }: { settings: Settings }) {
  const { t, locale, search, go, path } = usePage()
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
  // Ordered modules until they are stored. A fetch that hangs gives the button
  // back after ten minutes; the server keeps the order, buying again joins it.
  const [pending, setPending] = useState<{ at: number; lines: Line[] }>()
  const [now, setNow] = useState(() => Date.now())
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
  const markets = new Map(
    sides.flatMap((s) => {
      const row = marketRow(figures.figures, s.host, own)
      return row ? [[s.host, row] as const] : []
    }),
  )
  // The date of a stored module or gap in the period window, undefined while missing.
  const stored = (line: Line) => {
    if (line.module === 'gap') return keywordGaps.gaps.get(line.rival ?? '')?.date
    if (line.module === 'linkGap') return gaps.gaps.get(line.rival ?? '')?.date
    return moduleOf(figures.figures.get(line.domain), line.module)?.date
  }
  // Until an own fetch opened the analysis, saved market data shows an entry.
  const entry = useAnalysisOpened(own, market)
  const buyer = useBuy({
    before: entry.opened ? undefined : entry.mark,
    market,
    period: r.period,
    prices: prices.data,
    sides: sides.filter((s) => domains.includes(s.host)),
    gapDomain,
    stored,
    done: (lines) => {
      setPending({ at: Date.now(), lines })
      refetch()
      entry.refetch()
    },
  })
  const open = pending?.lines.filter((l) => !stored(l)) ?? []
  const waiting = pending && open.length > 0 && now - pending.at < pendingLimit ? pending.at : 0
  // Look again every six seconds while something is on its way.
  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(() => {
      setNow(Date.now())
      refetch()
    }, 6000)
    return () => window.clearInterval(timer)
  }, [pending])
  useEffect(() => {
    if (pending && !waiting) setPending(undefined)
  }, [pending, waiting])
  const queries = useQueryClient()
  const tabs = useAnalysisTabs()
  const tab = tabs?.selected ?? 'overview'
  const shown = sides.filter((s) => domains.includes(s.host))
  // Market data: organic competitors of the own website once, the monthly history
  // of every domain. Link data: link figures and the link history of every domain.
  const affordable = (lines: Line[]) =>
    lines.filter((l) => !stored(l) && priceOf(prices.data, [l]) !== undefined)
  const marketLines = affordable([
    ...(own && domains.includes(own) ? [{ domain: own, module: 'rivals' as const }] : []),
    ...shown.map((s) => ({ domain: s.host, module: 'history' as const })),
  ])
  const linkLines = affordable(
    shown.flatMap((s) => [
      { domain: s.host, module: 'linkTotals' as const },
      { domain: s.host, module: 'linkHistory' as const },
    ]),
  )
  const shared: Shared | undefined = data && {
    r,
    data,
    sides,
    market,
    figures: figures.figures,
    markets,
    gaps: gaps.gaps,
    keywordGaps: keywordGaps.gaps,
    gapDomain,
    measured: (data?.sample ?? 0) > 0,
    prices: prices.data,
    buy: buyer.start,
    busy: buyer.busy || !!waiting,
    stored,
    marketLines,
    linkLines,
    timeline: timeline.data,
    fmt: formats(locale, data.eurPerUsd),
    months: monthsOf(r.period),
    detail: setDetail,
  }
  const poolCount = Math.max(0, sides.length - 1)
  // Market data that other areas saved, without an own measurement or fetch,
  // would draw half an analysis: the entry names it and offers the rest.
  const entryLines: Line[] = own
    ? [
        { domain: own, module: 'rivals' },
        ...shown.flatMap((s) => [
          { domain: s.host, module: 'history' as const },
          { domain: s.host, module: 'linkTotals' as const },
          { domain: s.host, module: 'linkHistory' as const },
        ]),
      ]
    : []
  const halfView = !entry.opened && !!data && data.sample === 0 && entryLines.some((l) => !!stored(l))
  const marketPrice = priceOf(prices.data, marketLines)
  function renderHeader() {
    return (
      tabs && (
        <PageHeader
          title={t('competition')}
          tabs={tabs}
          actions={
            <>
              <Button icon="globe" onClick={() => openMarket(true)} title={t('caMarket')}>
                {[market.market, market.language].join(' · ')}
              </Button>
              <Button icon="plus" onClick={() => showPool(true)}>
                {t('caPool', { count: poolCount, limit: poolLimit })}
              </Button>
              {prices.data?.canBuy &&
                (waiting || (marketLines.length > 0 && marketPrice !== undefined)) && (
                  <Button
                    variant="primary"
                    icon={buyer.busy || waiting ? 'loading' : 'wallet'}
                    disabled={buyer.busy || !!waiting}
                    title={
                      waiting
                        ? t('caRunningHint')
                        : buyer.blocked
                          ? t('mlOverBudget')
                          : t('caMarketHint')
                    }
                    onClick={() => buyer.start(marketLines)}
                  >
                    {waiting
                      ? t('caRunningFor', { minutes: Math.max(1, Math.ceil((now - waiting) / 60000)) })
                      : `${t('caFetchAll')} · ${euro(marketPrice ?? 0, locale)}`}
                  </Button>
                )}
            </>
          }
        />
      )
    )
  }
  function renderAnalysis() {
    return analysis.isError ? (
      <LoadProblem query={analysis} />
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
    ) : halfView && own ? (
      <AnalysisEntry
        domain={own}
        market={market}
        lines={entryLines}
        stored={stored}
        prices={prices.data}
        canBuy={!!prices.data?.canBuy}
        busy={buyer.busy || !!waiting}
        buy={buyer.start}
        open={async () => {
          await entry.mark()
          entry.refetch()
        }}
      />
    ) : tab === 'topics' ? (
      shared.measured ? (
        <TopicView shared={shared} />
      ) : (
        <RankingsHint />
      )
    ) : tab === 'keywords' ? (
      <>
        {shared.measured && <KeywordView shared={shared} />}
        <KeywordGapTable shared={shared} />
      </>
    ) : (
      <Overview shared={shared} />
    )
  }

  return (
    <div className="stack ca">
      {renderHeader()}
      {buyer.notice}
      {renderAnalysis()}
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
          settled
        >
          <CompetitorPool
            source="analysis"
            window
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
