import { useEffect, useState, type ReactNode } from 'react'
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
  type AnalysisModule,
  type AnalysisPrices,
  type CompetitorAnalysis,
  type HostStanding,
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
  linkRow,
  marketWindow,
  missing,
  priceOf,
  reportModules,
  sidesOf,
  totalsRow,
  useAnalysis,
  useAnalysisScope,
  useFigures,
  usePrices,
  type Figures,
  type Side,
} from './competitors-data.ts'
import { LineChart, Mark, Meter, ValueBar } from './competitors-chart.tsx'
import { KeywordView, TopicView } from './competitors-keywords.tsx'
import { Duel } from './competitors-duel.tsx'

type Line = { domain: string; module: AnalysisModule }
export type Shared = {
  r: Rankings
  data: CompetitorAnalysis
  sides: Side[]
  market: Market
  figures: Map<string, Figures>
  prices: AnalysisPrices | undefined
  buy: (lines: Line[]) => void
  busy: boolean
  timeline: CompetitorTimeline | undefined
}

// The analysis of the pool (W4): overview, topics, keywords and the duel of two domains.
export function CompetitorAnalysisPage({ settings }: { settings: Settings }) {
  const { t, search, go, path, href, site, openSite } = usePage()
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
  const pair = view === 'duel' ? [search.cpA, search.cpB] : []
  const domains = view === 'duel' ? pair.filter((x): x is string => !!x) : sides.map((s) => s.host)
  const timeline = useCompetitorTimeline(r, 0)
  const [waiting, wait] = useState(0)
  const figures = useFigures(domains, market, r.period, !!data)
  const prices = usePrices(domains, market, r.period, !!data)
  const buyer = useBuy(market, r.period, prices.data, () => {
    wait(Date.now())
    figures.refetch().catch(() => undefined)
  })
  // A bought module arrives within about a minute: look again for two minutes.
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => {
      if (Date.now() - waiting > 120000) return wait(0)
      figures.refetch().catch(() => undefined)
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
    prices: prices.data,
    buy: buyer.start,
    busy: buyer.busy,
    timeline: timeline.data,
  }
  const poolCount = Math.max(0, sides.length - 1)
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
          </>
        }
      />
    )
  return (
    <div className="stack ca">
      {header}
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
        <Duel shared={shared} a={search.cpA ?? ''} b={search.cpB ?? ''} />
      ) : sides.length < 2 ? (
        <Empty
          shared={shared}
          add={() => showPool(true)}
          changed={() => {
            queries.invalidateQueries({ queryKey: r.scope }).catch(() => undefined)
          }}
        />
      ) : !shared.data.sample ? (
        <section className="panel ca-empty-head">
          <Notice
            icon="chart"
            title={t('caNoMeasure')}
            action={<Button onClick={() => openSite(site, '/rankings')}>{t('caOpenRankings')}</Button>}
          />
        </section>
      ) : tab === 'topics' ? (
        <TopicView shared={shared} />
      ) : tab === 'keywords' ? (
        <KeywordView shared={shared} />
      ) : (
        <Overview shared={shared} />
      )}
      {buyer.notice}
      {buyer.dialog}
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
  const [started, setStarted] = useState(false)
  const { from, to } = marketWindow(period)
  function buy(lines: Line[]) {
    clear()
    run(
      async () => {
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
            report: { type: line.module },
          })
          if (quote.domain !== line.domain || quote.kind !== selection.kind)
            throw new RequestError('forbidden')
          if (quote.documentId || quote.pending || !quote.maximumCents) continue
          await client.buyMarket({
            id: quote.id,
            priceVersion: quote.priceVersion,
            maximumCents: quote.maximumCents,
            confirmed: true,
            ...(quote.pricing && { externalUsd: quote.pricing.externalUsd }),
          })
        }
      },
      () => {
        setConfirm(undefined)
        setStarted(true)
        done()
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
                <tr key={line.domain + line.module}>
                  <th scope="row">
                    <bdi>{line.domain}</bdi>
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
  const notice = (
    <>
      {!confirm && problem}
      {started && !pending && <Notice tone="teal" icon="clock" title={t('caStarted')} />}
    </>
  )
  return { start, busy: pending, dialog, notice }
}

export function usePriceText(shared: Shared, lines: Line[]) {
  const { locale } = usePage()
  const cents = priceOf(shared.prices, lines)
  return cents === undefined ? undefined : euro(cents, locale)
}

// The pool is empty: what the analysis shows and what market data costs.
function Empty({ shared, add, changed }: { shared: Shared; add: () => void; changed: () => void }) {
  const { t } = usePage()
  const price = usePriceText(
    shared,
    reportModules.map((module) => ({ domain: shared.data.hosts[0]!.host, module })),
  )
  return (
    <div className="stack ca-empty">
      <section className="panel ca-empty-head">
        <Notice
          icon="compare"
          title={t('caEmptyTitle')}
          description={price ? t('caEmptyText', { price }) : t('caEmptyTextFree')}
          action={
            <Button variant="primary" icon="plus" onClick={add}>
              {t('caPool', { count: 0, limit: poolLimit })}
            </Button>
          }
        />
      </section>
      <CompetitorPool source="analysis" changed={changed} />
    </div>
  )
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

function Overview({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const { data, sides, figures } = shared
  const [picked, pick] = useState<string[]>([])
  const span = useSpan()
  const n = (v: number | null | undefined) => (v == null ? '–' : Math.round(v).toLocaleString(locale))
  const missingLines = sides.flatMap((s) =>
    missing(figures.get(s.host), ['totals', 'linkTotals']).map((module) => ({ domain: s.host, module })),
  )
  const allPrice = usePriceText(shared, missingLines)
  const marketDate = sides
    .map((s) => figures.get(s.host)?.totals?.date)
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  const cols = {
    keywords: Math.max(...data.hosts.map((h) => h.keywords)),
    top3: Math.max(...data.hosts.map((h) => h.top3)),
    top10: Math.max(...data.hosts.map((h) => h.top10)),
    visibility: Math.max(...sides.map((s) => latestOf(shared.timeline, s)?.visibility ?? 0)),
    traffic: Math.max(0, ...sides.map((s) => totalsRow(figures.get(s.host))?.organic?.traffic ?? 0)),
    value: Math.max(
      0,
      ...sides.map((s) => totalsRow(figures.get(s.host))?.organic?.trafficValueUsd ?? 0),
    ),
    rank: 1000,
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
                {Array.from({ length: 9 }, (_, i) => (
                  <col key={i} className="ca-col-num" />
                ))}
              </colgroup>
              <thead>
                <tr className="ca-groups">
                  <th colSpan={2} />
                  <th colSpan={5} scope="colgroup" className="ca-group own">
                    {t('caOwnGroup')} ·{' '}
                    {t('caAsOf', { date: data.day ? formatDay(data.day, locale) : '–' })}
                  </th>
                  <th colSpan={4} scope="colgroup" className="ca-group market">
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
                  <th scope="col" className="number">
                    {t('caKeywordsCol')}
                  </th>
                  <th scope="col" className="number">
                    {t('caTop3')}
                  </th>
                  <th scope="col" className="number">
                    {t('caTop10')}
                  </th>
                  <th scope="col" className="number">
                    {t('caVisibility')}
                  </th>
                  <th scope="col" className="number">
                    {t('caAvg')}
                  </th>
                  <th scope="col" className="number ca-first-market" title={t('caTrafficNote')}>
                    {t('caTraffic')}
                    <small>{t('caTrafficNote')}</small>
                  </th>
                  <th scope="col" className="number">
                    {t('caValue')}
                    <small>USD</small>
                  </th>
                  <th scope="col" className="number">
                    {t('caAuthority')}
                    <small>0–1000</small>
                  </th>
                  <th scope="col" className="number">
                    {t('caDomains')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sides.map((side, i) => {
                  const host = data.hosts[i]!
                  const latest = latestOf(shared.timeline, side)
                  const row = totalsRow(figures.get(side.host))
                  const links = linkRow(figures.get(side.host))
                  const lines = missing(figures.get(side.host), ['totals', 'linkTotals']).map(
                    (module) => ({
                      domain: side.host,
                      module,
                    }),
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
                        <DomainName side={side} />
                      </th>
                      <td>
                        <ValueBar
                          value={host.keywords}
                          max={cols.keywords}
                          side={side}
                          text={n(host.keywords)}
                        />
                      </td>
                      <td>
                        <ValueBar value={host.top3} max={cols.top3} side={side} text={n(host.top3)} />
                      </td>
                      <td>
                        <ValueBar value={host.top10} max={cols.top10} side={side} text={n(host.top10)} />
                      </td>
                      <td>
                        <ValueBar
                          value={latest?.visibility}
                          max={cols.visibility}
                          side={side}
                          text={latest ? pct(latest.visibility, locale) : '–'}
                        />
                      </td>
                      <td>
                        <ValueBar
                          value={latest?.averagePosition}
                          max={100}
                          invert
                          side={side}
                          text={
                            latest?.averagePosition == null ? '–' : latest.averagePosition.toFixed(1)
                          }
                        />
                      </td>
                      {row || links ? (
                        <>
                          <td className="ca-first-market">
                            <ValueBar
                              value={row?.organic?.traffic}
                              max={cols.traffic}
                              side={side}
                              text={n(row?.organic?.traffic)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={row?.organic?.trafficValueUsd}
                              max={cols.value}
                              side={side}
                              text={n(row?.organic?.trafficValueUsd)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={links?.rank}
                              max={cols.rank}
                              side={side}
                              text={n(links?.rank)}
                            />
                          </td>
                          <td>
                            <ValueBar
                              value={links?.domains}
                              max={cols.domains}
                              side={side}
                              text={n(links?.domains)}
                            />
                          </td>
                        </>
                      ) : (
                        <td colSpan={4} className="ca-first-market ca-fetch-cell">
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
      <History shared={shared} />
      <div className="ca-cards">
        <Distribution shared={shared} />
        <Moves shared={shared} span={span} />
        <Features shared={shared} />
        <PaidCard shared={shared} />
        <LinkCard shared={shared} />
        <AiCard shared={shared} />
      </div>
    </>
  )
}

export const pct = (v: number, locale: string) =>
  v.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' %'

export function DomainName({ side }: { side: Side }) {
  const { t } = usePage()
  return (
    <span className={'ca-domain' + (side.own ? ' own' : '')}>
      <Mark side={side} />
      <bdi className="ca-truncate" title={side.host}>
        {side.label ?? side.host}
      </bdi>
      {side.own && <span className="ca-you">{t('caYou')}</span>}
    </span>
  )
}

export function FetchButton({
  shared,
  lines,
  domain,
  label,
}: {
  shared: Shared
  lines: Line[]
  domain: string
  label?: string
}) {
  const { t } = usePage()
  const price = usePriceText(shared, lines)
  if (!lines.length) return null
  if (!shared.prices?.canBuy || !price)
    return (
      <span className="sub ca-muted">
        {shared.prices && !shared.prices.canBuy ? t('caCannotBuy') : t('caNoMarket')}
      </span>
    )
  return (
    <Button
      variant="ghost"
      icon="download"
      disabled={shared.busy}
      aria-label={t('caFetchFor', { domain })}
      onClick={() => shared.buy(lines)}
    >
      {label ?? t('caFetch')} · {price}
    </Button>
  )
}

// A card of the grid: title, one short note on the right, content filling the height.
export function Card({
  title,
  note,
  children,
  className = '',
}: {
  title: string
  note?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={'panel ca-card ' + className}>
      <header className="panel-title ca-card-head">
        <h2>{title}</h2>
        {note && <span className="ca-note">{note}</span>}
      </header>
      <div className="ca-card-body">{children}</div>
    </section>
  )
}

function History({ shared }: { shared: Shared }) {
  const { t, locale, search, go, path } = usePage()
  const metric = search.cpMetric ?? 'visibility'
  const timeline = shared.timeline
  const days = [...new Set([...(timeline?.own.points ?? []).map((p) => p.day)])].sort()
  const valueOf = (p: {
    visibility: number
    top10: number
    averagePosition: number | null
    sample: number
  }) =>
    p.sample === 0
      ? null
      : metric === 'visibility'
        ? p.visibility
        : metric === 'top10'
          ? p.top10
          : p.averagePosition
  const count = shared.sides.length
  const columns = count <= 5 ? count : Math.ceil(count / Math.ceil(count / 5))
  const format = (v: number) =>
    metric === 'visibility'
      ? pct(v, locale)
      : metric === 'top10'
        ? Math.round(v).toLocaleString(locale)
        : v.toFixed(0)
  return (
    <section className="panel ca-history">
      <header className="panel-title ca-toolbar">
        <h2>{t('caHistory')}</h2>
        <span className="ca-note">{t('caHistoryNote')}</span>
        <span className="ca-grow" />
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
      </header>
      {!timeline ? (
        <Loading label={t('loading')} />
      ) : (
        <div className={'ca-multiples cols-' + columns}>
          {shared.sides.map((side, i) => {
            const series = side.own ? timeline.own : timeline.items.find((i) => i.host === side.host)
            const byDay = new Map((series?.points ?? []).map((p) => [p.day, valueOf(p)]))
            const values = days.map((d) => byDay.get(d) ?? null)
            const last = values.filter((v): v is number => v !== null).at(-1)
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
                  <DomainName side={side} />
                  <b>{last === undefined ? '–' : format(last)}</b>
                </div>
                <LineChart
                  days={days}
                  lines={[{ key: side.host, side, values }]}
                  format={format}
                  dayText={(d) => formatDay(d, locale, false)}
                  invert={metric === 'position'}
                  height={96}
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
export function BandBar({ host, side }: { host: HostStanding; side: Side }) {
  const { t, locale } = usePage()
  const total = host.bands.reduce((a, b) => a + b, 0)
  return (
    <span
      className="ca-bands"
      role="img"
      title={host.bands
        .map((b, i) => `${t('caBands', { band: bandNames[i]! })}: ${b.toLocaleString(locale)}`)
        .join(' · ')}
      aria-label={host.bands.map((b, i) => `${t('caBands', { band: bandNames[i]! })}: ${b}`).join(', ')}
    >
      <Meter
        parts={host.bands.map((b, i) => ({
          share: total ? b / total : 0,
          ...(i === 0 ? { color: side.color } : { className: 'ca-band b' + i }),
        }))}
      />
    </span>
  )
}
export function BandLegend() {
  return (
    <span className="ca-legend" aria-hidden="true">
      {bandNames.map((name, i) => (
        <span key={name}>
          <i className={'ca-band b' + i} />
          {name}
        </span>
      ))}
    </span>
  )
}

function Distribution({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  return (
    <Card title={t('caDistribution')} note={<BandLegend />}>
      <ul className="ca-rows">
        {shared.sides.map((side, i) => (
          <li key={side.host} className={side.own ? 'own' : undefined}>
            <DomainName side={side} />
            <BandBar host={shared.data.hosts[i]!} side={side} />
            <b>{shared.data.hosts[i]!.keywords.toLocaleString(locale)}</b>
          </li>
        ))}
      </ul>
      <p className="ca-foot">
        {t('caAsOf', { date: shared.data.day ? formatDay(shared.data.day, locale) : '–' })}
      </p>
    </Card>
  )
}

function Moves({ shared, span }: { shared: Shared; span: string }) {
  const { t, locale } = usePage()
  const max = Math.max(1, ...shared.data.hosts.flatMap((h) => [h.entered, h.left]))
  return (
    <Card title={t('caMoves')} note={t('caIn', { span })}>
      <ul className="ca-rows">
        {shared.sides.map((side, i) => {
          const h = shared.data.hosts[i]!
          return (
            <li key={side.host} className={side.own ? 'own' : undefined}>
              <DomainName side={side} />
              <span
                className="ca-diverge"
                aria-label={`${t('caWon')} ${h.entered}, ${t('caLost')} ${h.left}`}
              >
                <span className="ca-neg">
                  <b>{h.left ? '−' + h.left.toLocaleString(locale) : '0'}</b>
                  <Meter flip parts={[{ share: h.left / max, className: 'bad' }]} />
                </span>
                <span className="ca-pos">
                  <Meter parts={[{ share: h.entered / max, className: 'good' }]} />
                  <b>{h.entered ? '+' + h.entered.toLocaleString(locale) : '0'}</b>
                </span>
              </span>
            </li>
          )
        })}
      </ul>
      <p className="ca-foot">{t('caMovesNote')}</p>
    </Card>
  )
}

function Features({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const has = shared.data.hosts.some((h) => h.ai !== null)
  const max = Math.max(1, ...shared.data.hosts.flatMap((h) => [h.ai ?? 0, h.snippet ?? 0, h.local ?? 0]))
  return (
    <Card
      title={t('caFeatures')}
      note={t('caAsOf', { date: shared.data.day ? formatDay(shared.data.day, locale) : '–' })}
    >
      {!has ? (
        <Notice icon="info" title={t('caFeaturesNone')} />
      ) : (
        <div className="ca-mini">
          <Table caption={t('caFeatures')}>
            <thead>
              <tr>
                <th scope="col">
                  <span className="ca-hidden">{t('caDomain')}</span>
                </th>
                <th scope="col" className="number">
                  {t('caFeatureAi')}
                </th>
                <th scope="col" className="number">
                  {t('caFeatureSnippet')}
                </th>
                <th scope="col" className="number">
                  {t('caFeatureLocal')}
                </th>
              </tr>
            </thead>
            <tbody>
              {shared.sides.map((side, i) => {
                const h = shared.data.hosts[i]!
                return (
                  <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
                    <th scope="row">
                      <DomainName side={side} />
                    </th>
                    {[h.ai, h.snippet, h.local].map((v, k) => (
                      <td key={k}>
                        <ValueBar
                          value={v}
                          max={max}
                          side={side}
                          text={(v ?? 0).toLocaleString(locale)}
                        />
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      )}
    </Card>
  )
}

function MarketCard({
  shared,
  title,
  module,
  children,
}: {
  shared: Shared
  title: string
  module: 'totals' | 'linkTotals'
  children: (sides: Side[]) => ReactNode
}) {
  const { t, locale } = usePage()
  const have = shared.sides.filter((s) =>
    module === 'totals' ? !!shared.figures.get(s.host)?.totals : !!shared.figures.get(s.host)?.links,
  )
  const lines = shared.sides
    .filter((s) => !have.includes(s))
    .map((s): Line => ({ domain: s.host, module }))
  const date = shared.sides
    .map(
      (s) =>
        (module === 'totals' ? shared.figures.get(s.host)?.totals : shared.figures.get(s.host)?.links)
          ?.date,
    )
    .filter((d): d is string => !!d)
    .sort()
    .at(-1)
  return (
    <Card title={title} note={date ? t('caAsOf', { date: formatDay(date, locale) }) : undefined}>
      {have.length ? (
        <>
          {children(have)}
          {lines.length > 0 && (
            <div className="ca-foot">
              <FetchButton
                shared={shared}
                lines={lines}
                domain={lines.map((l) => l.domain).join(', ')}
              />
            </div>
          )}
        </>
      ) : (
        <div className="ca-card-empty">
          <p className="sub">{t('caEmptyCard')}</p>
          <FetchButton shared={shared} lines={lines} domain={t('caFetchAll')} label={t('caFetchAll')} />
        </div>
      )}
    </Card>
  )
}

function PaidCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  return (
    <MarketCard shared={shared} title={t('caPaid')} module="totals">
      {(sides) => {
        const max = Math.max(
          1,
          ...sides.map((s) => {
            const row = totalsRow(shared.figures.get(s.host))
            return (row?.organic?.traffic ?? 0) + (row?.paid?.traffic ?? 0)
          }),
        )
        return (
          <ul className="ca-rows">
            {sides.map((side) => {
              const row = totalsRow(shared.figures.get(side.host))
              const org = row?.organic?.traffic ?? 0
              const paid = row?.paid?.traffic ?? 0
              return (
                <li key={side.host} className={side.own ? 'own' : undefined}>
                  <DomainName side={side} />
                  <span
                    className="ca-stack"
                    title={`${t('caOrganic')}: ${org.toLocaleString(locale)} · ${t('caPaidShort')}: ${paid.toLocaleString(locale)}`}
                  >
                    <Meter
                      parts={[
                        { share: org / max, color: side.color },
                        { share: paid / max, className: 'paid' },
                      ]}
                    />
                  </span>
                  <b>
                    {org.toLocaleString(locale)} · {paid.toLocaleString(locale)}
                  </b>
                </li>
              )
            })}
          </ul>
        )
      }}
    </MarketCard>
  )
}

function LinkCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  return (
    <MarketCard shared={shared} title={t('caLinks')} module="linkTotals">
      {(sides) => (
        <div className="ca-mini">
          <Table caption={t('caLinks')}>
            <thead>
              <tr>
                <th scope="col">
                  <span className="ca-hidden">{t('caDomain')}</span>
                </th>
                <th scope="col" className="number">
                  {t('caFollow')}
                </th>
                <th scope="col" className="number">
                  {t('caSpam')}
                </th>
                <th scope="col" className="number">
                  {t('caAuthority')}
                </th>
              </tr>
            </thead>
            <tbody>
              {sides.map((side) => {
                const row = linkRow(shared.figures.get(side.host))
                const domains = row?.domains ?? 0
                const follow = domains ? ((domains - (row?.nofollowDomains ?? 0)) / domains) * 100 : null
                return (
                  <tr key={side.host} className={side.own ? 'ca-own' : undefined}>
                    <th scope="row">
                      <DomainName side={side} />
                    </th>
                    <td>
                      <ValueBar
                        value={follow}
                        max={100}
                        side={side}
                        text={follow === null ? '–' : pct(follow, locale)}
                      />
                    </td>
                    <td>
                      <ValueBar
                        value={row?.spam}
                        max={100}
                        side={side}
                        text={row?.spam == null ? '–' : String(row.spam)}
                      />
                    </td>
                    <td>
                      <ValueBar
                        value={row?.rank}
                        max={1000}
                        side={side}
                        text={row?.rank == null ? '–' : String(row.rank)}
                      />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
        </div>
      )}
    </MarketCard>
  )
}

function AiCard({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const { answers } = shared.data
  const cited = shared.sides.map((_, i) => answers.models.reduce((sum, m) => sum + (m.cited[i] ?? 0), 0))
  const max = Math.max(1, ...cited)
  return (
    <Card
      title={t('caAi')}
      note={answers.total ? t('caAiNote', { count: answers.total.toLocaleString(locale) }) : undefined}
    >
      {!answers.total ? (
        <Notice icon="bot" title={t('caAiNone')} />
      ) : (
        <ul className="ca-rows">
          {shared.sides.map((side, i) => (
            <li key={side.host} className={side.own ? 'own' : undefined}>
              <DomainName side={side} />
              <span
                className="ca-stack"
                title={t('caAiCited', { count: cited[i]!, total: answers.total })}
              >
                <Meter parts={[{ share: cited[i]! / max, color: side.color }]} />
              </span>
              <b>{cited[i]!.toLocaleString(locale)}</b>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}
