import { MetricMoney } from './order-money.tsx'
import { useEffect, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  Button,
  Dialog,
  HeldText,
  Notice,
  Loading,
  PageHeader,
  ToolButton,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import { isFresh } from '@crawlfoundry/contracts/domain-profile'
import { poolLimit } from '@crawlfoundry/contracts/competitors'
import type { Market } from '@crawlfoundry/contracts/keywords'
import type { Settings } from '@crawlfoundry/contracts/settings'
import { usePage, type Search } from './context.ts'
import { useFailureLabel } from './failure-reasons.ts'
import { LoadProblem } from './evidence.tsx'
import { formatDay } from './analytics-labels.ts'
import { euro } from './order-money.tsx'
import { useCompetitorTimeline } from './rankings-data.ts'
import { CompetitorWindow } from './competitor-pool.tsx'
import { MarketDialog } from './market-dialog.tsx'
import { Paged } from './paged.tsx'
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
import { TopicView } from './competitors-keywords.tsx'
import { Duel } from './competitors-duel.tsx'
import { EmptyPool, RankingsHint } from './competitors-gap.tsx'
import { useBuy } from './competitors-buy.tsx'
import { AnalysisEntry, useAnalysisOpened } from './competitors-entry.tsx'
import { type Shared, latestOf, Authority, authoritySteps, FetchButton } from './competitors-parts.tsx'
import { Overview } from './competitors-overview.tsx'
import { RowFetch } from './competitors-market.tsx'
import { WordsView } from './competitors-words.tsx'
import { StudyView, type HeadParts } from './competitor-study.tsx'
import { studySearch } from './competitor-study-data.ts'

const pendingLimit = 10 * 60000

// The analysis tabs need no data, so they stand in the head while the settings
// load. A duel has no tabs and no head of its own.
type AnalysisTab = 'overview' | 'topics' | 'keywords' | 'studies'
export function useAnalysisTabs(): HeaderTabs<AnalysisTab> | undefined {
  const { t, search, go, path, href } = usePage()
  const view = search.cpView
  if (view === 'duel') return undefined
  const tab: AnalysisTab = view ?? 'overview'
  return {
    label: t('caTabs'),
    items: [
      { id: 'overview' as const, label: t('caOverview') },
      { id: 'topics' as const, label: t('caTopics') },
      { id: 'keywords' as const, label: t('caKeywords') },
      { id: 'studies' as const, label: t('cyTab') },
    ],
    selected: tab,
    change: (id) => go(path, viewSearch(search, id === 'overview' ? undefined : id)),
    href: (id) => href(path, viewSearch(search, id === 'overview' ? undefined : id)),
  }
}

function selectedMarket(search: Search, settings: Settings): Market {
  return {
    market: search.kwMarket ?? settings.market,
    language: search.kwLanguage ?? settings.language,
    device: search.kwDevice ?? 'desktop',
    engine: 'google',
    location: search.kwLocation ?? null,
  }
}

function selection(search: Search, sides: Shared['sides']) {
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
  return { view, own, pair, domains, gapDomain, pairs, gapList }
}

// The analysis of the pool (W4): overview, topics, keywords and the duel of two domains.
export function CompetitorAnalysisPage({ settings }: { settings: Settings }) {
  const { t, locale, site, search, go, path } = usePage()
  const [pool, showPool] = useState(false)
  const [marketOpen, openMarket] = useState(false)
  const market = selectedMarket(search, settings)
  const r = useAnalysisScope(market)
  const analysis = useAnalysis(r)
  const data = analysis.data
  const sides = sidesOf(data)
  const { view, own, pair, domains, gapDomain, pairs, gapList } = selection(search, sides)
  const timeline = useCompetitorTimeline(r, 0)
  // Ordered modules until they are stored. A fetch that hangs gives the button
  // back after ten minutes; the server keeps the order, buying again joins it.
  const scope = JSON.stringify([r.scope, market, domains])
  const [order, setPending] = useState<{ scope: string; at: number; lines: Line[] }>()
  const pending = order?.scope === scope ? order : undefined
  const [now, setNow] = useState(() => Date.now())
  const [detail, setDetail] = useState<string>()
  const failureLabel = useFailureLabel()
  const [failed, setFailed] = useState<string>()
  const figures = useFigures(domains, market, r.period, !!data, own, pending?.lines)
  const rivals = pairs.map((p) => p.rival)
  const gaps = useGaps('linkGap', rivals, gapDomain, market, r.period, !!data)
  const keywordGaps = useGaps('gap', rivals, gapDomain, market, r.period, !!data)
  const refetch = () => {
    figures.refetch().catch(() => undefined)
    if (gaps.query.isEnabled) gaps.query.refetch().catch(() => undefined)
    if (keywordGaps.query.isEnabled) keywordGaps.query.refetch().catch(() => undefined)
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
  const today = new Date().toISOString().slice(0, 10)
  const due = (line: Line) => {
    const day = stored(line)
    return !day || !isFresh(line.module, line.domain === own, day, today)
  }
  const refresh = [
    ...gapList,
    ...domains.flatMap((domain) =>
      (['totals', 'pages', 'rivals', 'history', 'linkTotals', 'linkHistory'] as const).map((module) => ({
        domain,
        module,
      })),
    ),
  ].filter((line) => stored(line) && due(line))
  const entry = useAnalysisOpened(own, market)
  const loading = entry.loading || figures.loading || gaps.query.isLoading || keywordGaps.query.isLoading
  const readError = figures.problem || gaps.query.isError || keywordGaps.query.isError
  const canPrice = !!data && !loading && !readError
  const prices = usePrices(domains, gapList, refresh, market, r.period, canPrice)
  const priceFailed = canPrice && prices.isError
  const offers = canPrice && !prices.isError && !prices.isFetching ? prices.data : undefined
  const buyer = useBuy({
    before: entry.opened ? undefined : entry.mark,
    market,
    period: r.period,
    prices: offers,
    sides: sides.filter((s) => domains.includes(s.host)),
    gapDomain,
    stored,
    due,
    done: (lines) => {
      setFailed(undefined)
      setPending({ scope, at: Date.now(), lines })
      entry.refetch()
    },
  })
  const failure = figures.failures.find((f) => pending?.lines.some((l) => l.orderId === f.id))
  const open = pending?.lines.some(due)
  const waiting = pending && !failure && open && now - pending.at < pendingLimit ? pending.at : 0
  // Look again every six seconds while something is on its way.
  useEffect(() => {
    if (!pending) return
    refetch()
    const timer = window.setInterval(() => {
      setNow(Date.now())
      refetch()
    }, 6000)
    return () => window.clearInterval(timer)
  }, [pending])
  useEffect(() => {
    if (failure) setFailed(t(failureLabel(failure.reason)))
    if (pending && !waiting) setPending(undefined)
  }, [pending, waiting, failure?.id])
  const queries = useQueryClient()
  const tabs = useAnalysisTabs()
  const tab = tabs?.selected ?? 'overview'
  const shown = sides.filter((s) => domains.includes(s.host))
  // Market data: organic competitors of the own website once, the monthly history
  // of every domain. Link data: link figures and the link history of every domain.
  const affordable = (lines: Line[]) => lines.filter((l) => due(l) && priceOf(offers, [l]) !== undefined)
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
    gapProblem: keywordGaps.query.isError && <LoadProblem query={keywordGaps.query} />,
    linkProblem: gaps.query.isError && <LoadProblem query={gaps.query} />,
    gaps: gaps.gaps,
    keywordGaps: keywordGaps.gaps,
    gapDomain,
    measured: data.sample > 0,
    prices: offers,
    buy: (lines) => {
      setDetail(undefined)
      buyer.start(lines)
    },
    busy: buyer.busy || !!waiting,
    stored,
    due,
    renewals: affordable(refresh),
    marketLines,
    linkLines,
    timeline: timeline.data,
    fmt: formats(locale, data.eurPerUsd ?? site.eurPerUsd ?? null),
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
  const headerLines = affordable([
    ...marketLines,
    ...refresh.filter((l) => !marketLines.some((m) => m.domain === l.domain && m.module === l.module)),
  ])
  const marketPrice = priceOf(offers, headerLines)
  // One width from the first moment on: before the price, with it and while a fetch runs.
  const marketWords = (text?: string) => (
    <HeldText room={[`${t('caFetchAll')} · ${euro(88888, locale)}`, t('caRunningFor', { minutes: 88 })]}>
      {text}
    </HeldText>
  )
  function renderHeader(parts?: HeadParts) {
    return (
      tabs && (
        <PageHeader
          title={t('competition')}
          tabs={tabs}
          context={parts?.context}
          actions={
            <>
              {parts?.actions}
              <ToolButton
                icon="globe"
                label={t('caMarket') + ': ' + [market.market, market.language].join(' · ')}
                onClick={() => openMarket(true)}
              />
              <ToolButton
                icon="team"
                label={t('caPool', { count: poolCount, limit: poolLimit })}
                onClick={() => showPool(true)}
              />
            </>
          }
          main={
            parts ? (
              parts.main
            ) : priceFailed ? (
              <Button icon="wallet" disabled>
                {marketWords(t('caFetchAll'))}
              </Button>
            ) : waiting || (offers?.canBuy && headerLines.length > 0 && marketPrice !== undefined) ? (
              <Button
                // Among the keywords planning a page comes first, not another purchase.
                // Without competitors or with half an analysis the page itself names the next step.
                variant={
                  view === 'keywords' || sides.length < 2 || (halfView && view !== 'duel')
                    ? 'plain'
                    : 'primary'
                }
                icon={buyer.busy || waiting ? 'loading' : 'wallet'}
                disabled={buyer.busy || !!waiting}
                title={
                  waiting ? t('caRunningHint') : buyer.blocked ? t('mlOverBudget') : t('caMarketHint')
                }
                onClick={() => buyer.start(headerLines)}
              >
                {marketWords(
                  waiting
                    ? t('caRunningFor', { minutes: Math.max(1, Math.ceil((now - waiting) / 60000)) })
                    : `${t('caFetchAll')} · ${euro(marketPrice ?? 0, locale)}`,
                )}
              </Button>
            ) : offers?.canBuy ? (
              <Button icon="wallet" disabled title={t('dvStandCurrent')}>
                {marketWords(t('caFetchAll'))}
              </Button>
            ) : (
              !offers &&
              !analysis.isError &&
              !readError &&
              site.canStart && (
                <Button icon="wallet" disabled aria-label={t('loading')}>
                  {marketWords()}
                </Button>
              )
            )
          }
        />
      )
    )
  }
  function renderStudy() {
    return data ? (
      <StudyView
        r={r}
        market={market}
        hosts={sides.slice(1).map(({ host }) => host)}
        canBuy={!!offers?.canBuy}
        header={renderHeader}
        openPool={() => showPool(true)}
      />
    ) : (
      <>
        {renderHeader({})}
        {analysis.isError ? <LoadProblem query={analysis} /> : <Loading label={t('loading')} />}
      </>
    )
  }
  function renderAnalysis() {
    return analysis.isError ? (
      <LoadProblem query={analysis} />
    ) : !shared || loading ? (
      <Loading label={t('loading')} />
    ) : figures.problem && (view === 'duel' || tab === 'overview' || sides.length < 2) ? (
      <section className="panel ca-table-card">
        <LoadProblem error={figures.problem.error} retry={refetch} />
      </section>
    ) : view === 'duel' ? (
      <Duel shared={shared} a={pair[0] ?? ''} b={pair[1] ?? ''} />
    ) : sides.length < 2 ? (
      <EmptyPool
        shared={shared}
        changed={() => {
          queries.invalidateQueries({ queryKey: r.scope }).catch(() => undefined)
        }}
        open={() => showPool(true)}
      />
    ) : halfView && own && !readError ? (
      <AnalysisEntry
        domain={own}
        market={market}
        lines={entryLines}
        stored={stored}
        prices={offers}
        canBuy={!!offers?.canBuy}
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
      <WordsView shared={shared} />
    ) : (
      <Overview shared={shared} />
    )
  }

  // The deep analysis has a head and purchases of its own.
  function renderView() {
    if (view === 'studies') return renderStudy()
    return (
      <>
        {renderHeader()}
        {priceFailed && <LoadProblem priceCheck query={prices} />}
        {buyer.notice}
        {failed && (
          <Notice
            alert
            tone="red"
            title={failed}
            action={<Button onClick={() => setFailed(undefined)}>{t('close')}</Button>}
          />
        )}
        {renderAnalysis()}
      </>
    )
  }
  return (
    <div className="stack ca">
      {renderView()}
      {buyer.dialog}
      {shared && detail && (
        <DomainDetail shared={shared} host={detail} close={() => setDetail(undefined)} />
      )}
      {pool && (
        <CompetitorWindow
          source="analysis"
          close={() => showPool(false)}
          compare={(host) => {
            showPool(false)
            go(path, { ...search, cpView: 'duel', cpA: own, cpB: host, page: undefined })
          }}
          changed={() => {
            queries.invalidateQueries({ queryKey: r.scope }).catch(() => undefined)
          }}
        />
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
              cpOpen: undefined,
              page: undefined,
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
  const closed = { cpA: undefined, cpB: undefined, cpStudy: undefined, page: undefined }
  return { ...search, ...closed, cpView: view }
}

// Every stored market module of one domain, the own measurement beside it
// and the price of what is still missing.
export function DomainDetail({
  shared,
  host,
  close,
}: {
  shared: Shared
  host: string
  close: () => void
}) {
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
              <Fact
                label={t('caValueMonth')}
                value={<MetricMoney value={totals.organic?.trafficValueUsd} rate={fmt.eurPerUsd} />}
              />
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
                  links.links && links.nofollow != null
                    ? fmt.pct((1 - links.nofollow / links.links) * 100)
                    : '–'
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
            <Paged items={pages} most={5}>
              {(shown) => (
                <ul className="ca-list">
                  {shown.map((p) => (
                    <li key={p.url}>
                      <bdi className="ca-truncate" title={p.url}>
                        {p.url.replace(/^https?:\/\/[^/]+/, '') || '/'}
                      </bdi>
                      <span className="sub">{t('caTrafficMonth')}</span>
                      <b className="ca-num">{fmt.big(p.organic?.traffic)}</b>
                    </li>
                  ))}
                </ul>
              )}
            </Paged>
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
              icon="chart"
              onClick={() => {
                close()
                go(path, studySearch(search, host))
              }}
            >
              {t('cyTab')}
            </Button>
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
