import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Icon, Segments, type Column } from '@crawlfoundry/ui'
import type { Intent } from '@crawlfoundry/contracts/keywords'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { serpLabel } from './rankings-serp-types.ts'
import { formatDay } from './analytics-labels.ts'
import {
  authorityTone,
  bandLabels,
  bands,
  brandSplit,
  chances,
  depthOf,
  difficultyTone,
  historySeries,
  intentSplit,
  kpis,
  withTrends,
  linkHistoryRows,
  linkSummary,
  entityRow,
  monthsBack,
  pageEntry,
  pageList,
  pageRows,
  positionTone,
  pushing,
  referrerRows,
  strength,
  trafficAtRisk,
  withinDays,
  zoneOf,
  zoneTotals,
  type BandMeasure,
  type Kpi,
  type PageRow,
  type PageReportRow,
  type Ranked,
  type Zone,
} from './domain-view-data.ts'
import {
  BarList,
  Columns,
  Ring,
  Scatter,
  Spark,
  Stack,
  TimeChart,
  Swatch,
  CellBar,
} from './domain-view-charts.tsx'
import {
  AllLink,
  Bar,
  Card,
  Delta,
  Fit,
  FullList,
  Legend,
  Missing,
  Num,
  Renew,
  Row,
  Table,
  pickColumn,
  useChosen,
  useFit,
  useKeywordActions,
  useMonthNote,
  useOpenList,
  usePickColumn,
  type ListId,
  type ServerList,
} from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import { RivalsCard } from './domain-view-market.tsx'

export const bandColors = [
  'var(--viz-rank-1)',
  'var(--viz-rank-2)',
  'var(--viz-rank-3)',
  'var(--viz-rank-4)',
  'var(--viz-rank-5)',
]
export const intentStyle = {
  informational: { label: 'dvIntentInformational', color: 'var(--viz-info)' },
  navigational: { label: 'dvIntentNavigational', color: 'var(--viz-domain-7)' },
  commercial: { label: 'dvIntentCommercial', color: 'var(--viz-warn)' },
  transactional: { label: 'dvIntentTransactional', color: 'var(--viz-domain-2)' },
} as const satisfies Record<Intent, { label: Label; color: string }>
export const zoneStyle = {
  top: { label: 'dvZoneTop', color: 'var(--viz-good)' },
  strike: { label: 'dvZoneStrike', color: 'var(--viz-info)' },
  page2: { label: 'dvZonePage2', color: 'var(--viz-warn)' },
  far: { label: 'dvZoneFar', color: 'var(--viz-neutral)' },
} as const satisfies Record<Zone, { label: Label; color: string }>
const kpiStyle = {
  traffic: { label: 'dvTraffic', color: 'var(--viz-info)', info: 'dvTrafficInfo' },
  keywords: { label: 'dvKeywords', color: 'var(--viz-domain-7)', info: 'dvKeywordsInfo' },
  value: { label: 'dvValue', color: 'var(--viz-warn)', info: 'dvValueInfo' },
  authority: { label: 'dvAuthority', color: 'var(--viz-domain-2)', info: 'dvAuthorityInfo' },
  domains: { label: 'dvDomains', color: 'var(--viz-domain-4)', info: 'dvDomainsInfo' },
  links: { label: 'dvLinks', color: 'var(--viz-domain-3)', info: 'dvLinksInfo' },
} as const satisfies Record<Kpi['key'], { label: Label; color: string; info: Label }>

// ---------------------------------------------------------------------------
// Overview
const coarseNote = (k: Kpi) => (k.grain === 'month' ? 'dvMonthlyNote' : 'dvCoarseNote')
export function OverviewTab({ shared }: { shared: Shared }) {
  const { t, locale } = usePage()
  const list = withTrends(kpis(shared.docs, shared.span), shared.trends)
  const [metric, setMetric] = useState<Kpi['key']>('traffic')
  const chosen = list.find((k) => k.key === metric) ?? list[0]!
  const { fmt } = shared
  const monthText = useDayText()
  const dayText =
    chosen.grain === 'day' ? (day: string, long?: boolean) => formatDay(day, locale, !!long) : monthText
  const format = (key: Kpi['key'], v: number | null | undefined) =>
    key === 'value' ? fmt.money(v) : fmt.big(v)
  const hasFigures = shared.states.figures.state !== 'missing' || shared.ranked.length > 0
  const hasLinks = shared.states.links.state !== 'missing'
  return (
    <>
      <Row>
        {hasFigures || hasLinks ? (
          <Card
            title={t('dvPerformance')}
            span={12}
            className="dv-hero"
            tools={<Renew shared={shared} block="figures" />}
          >
            <div className="dv-kpis" role="group" aria-label={t('dvPerformance')}>
              {list.map((k) => {
                const style = kpiStyle[k.key]
                const tone = k.key === 'authority' ? authorityTone(k.value) : 'neutral'
                return (
                  <Button
                    key={k.key}
                    variant="ghost"
                    className={'dv-kpi' + (k.key === chosen.key ? ' on' : '')}
                    aria-pressed={k.key === chosen.key}
                    title={t(style.info) + (k.coarse ? ' · ' + t(coarseNote(k)) : '')}
                    onClick={() => setMetric(k.key)}
                  >
                    <span className="dv-kpi-label">
                      <Swatch color={style.color} />
                      {t(style.label)}
                    </span>
                    <span className="dv-kpi-value">
                      <Num big tone={tone} text={format(k.key, k.value)} />
                      <Delta
                        value={k.delta}
                        text={
                          k.key === 'value'
                            ? fmt.money(Math.abs(k.delta ?? 0))
                            : fmt.signed(k.delta ?? 0).replace(/^[+−]/, '')
                        }
                      />
                    </span>
                    <Spark values={k.series.map((p) => p.value)} color={style.color} />
                  </Button>
                )
              })}
            </div>
            {chosen.series.length > 1 ? (
              <TimeChart
                label={t(kpiStyle[chosen.key].label)}
                days={chosen.series.map((p) => p.day)}
                plots={[
                  {
                    key: chosen.key,
                    label: t(kpiStyle[chosen.key].label),
                    color: kpiStyle[chosen.key].color,
                    values: chosen.series.map((p) => p.value),
                    area: true,
                  },
                ]}
                format={(v) => format(chosen.key, v)}
                dayText={dayText}
                note={chosen.coarse ? t(coarseNote(chosen)) : undefined}
                height={190}
              />
            ) : (
              <p className="dv-quiet dv-chart-room">{t('dvNoSeries')}</p>
            )}
          </Card>
        ) : (
          <Missing shared={shared} block="figures" title={t('dvPerformance')} span={12} />
        )}
      </Row>
      <Row>
        <Distribution shared={shared} span={4} />
        {shared.own ? <Measured shared={shared} /> : <BandsOverTime shared={shared} span={4} />}
        <Intents shared={shared} />
      </Row>
      <Row>
        <TopKeywords shared={shared} />
        <RivalsCard shared={shared} span={5} />
      </Row>
      <Row>
        <TopPages shared={shared} span={7} />
        <Authority shared={shared} />
      </Row>
    </>
  )
}

export function Distribution({ shared, span }: { shared: Shared; span: 4 | 6 }) {
  const { t } = usePage()
  const [measure, setMeasure] = useState<BandMeasure>('keywords')
  const values = bands(shared.docs, shared.ranked, measure)
  if (!values)
    return <Missing shared={shared} block="rankings" title={t('dvDistribution')} span={span} />
  const total = values.reduce((s, v) => s + v, 0)
  const top10 = values[0]! + values[1]!
  return (
    <Card
      title={t('dvDistribution')}
      info={t('dvDistributionInfo')}
      span={span}
      switcher={
        <Segments
          label={t('dvMeasure')}
          value={measure}
          change={setMeasure}
          options={[
            { value: 'keywords', label: t('dvKeywords') },
            { value: 'volume', label: t('dvVolume') },
            { value: 'traffic', label: t('dvTraffic') },
          ]}
        />
      }
    >
      <div className="dv-lead">
        <Num big text={shared.fmt.big(top10)} tone={top10 / (total || 1) >= 0.2 ? 'good' : 'warn'} />
        <span className="sub">
          {t('dvOnPageOne', { share: shared.fmt.pct((top10 / (total || 1)) * 100) })}
        </span>
      </div>
      <Stack
        label={t('dvDistribution')}
        parts={values.map((v, i) => ({
          key: bandLabels[i]!,
          value: v,
          color: bandColors[i]!,
          title: bandLabels[i] + ': ' + shared.fmt.big(v),
        }))}
      />
      <BarList
        rows={values.map((v, i) => ({
          key: bandLabels[i]!,
          label: (
            <>
              <Swatch color={bandColors[i]!} />
              {t('dvPosition')} {bandLabels[i]}
            </>
          ),
          value: v,
          text: shared.fmt.big(v),
          sub: shared.fmt.pct((v / (total || 1)) * 100),
          color: bandColors[i],
        }))}
      />
    </Card>
  )
}

// Measured visitors and search clicks against the estimate of the market.
// The own website's measured clicks and visitors beside the estimate. Without
// own measurements the card shows the ranking bands instead, or nothing alone.
export function Measured({
  shared,
  span = 4,
  alone = false,
}: {
  shared: Shared
  span?: 4 | 12
  alone?: boolean
}) {
  const { t, site, locale, openSite } = usePage()
  // Days of the period from the measured sources.
  const visitors = withinDays(site.indicators?.traffic?.current?.days ?? [], shared.span)
  const clicks = withinDays(site.indicators?.search?.current?.days ?? [], shared.span)
  const estimate = new Map(historySeries(shared.docs, 24).map((p) => [p.day.slice(0, 7), p.traffic]))
  const days = [...new Set([...visitors.map((d) => d.date), ...clicks.map((d) => d.date)])].sort()
  if (days.length < 2) return alone ? null : <BandsOverTime shared={shared} span={4} />
  const byDay = <T extends { date: string }>(rows: T[], pick: (r: T) => number) =>
    new Map(rows.map((r) => [r.date, pick(r)]))
  const v = byDay(visitors, (r) => r.visitors ?? 0)
  const c = byDay(clicks, (r) => r.clicks)
  const perDay = (day: string) => {
    const month = estimate.get(day.slice(0, 7))
    if (month == null) return null
    const [y, m] = day.split('-').map(Number) as [number, number]
    return month / new Date(Date.UTC(y, m, 0)).getUTCDate()
  }
  const plots = [
    ...(visitors.length
      ? [
          {
            key: 'v',
            label: t('dvVisitors'),
            color: 'var(--viz-info)',
            values: days.map((d) => v.get(d) ?? null),
          },
        ]
      : []),
    ...(clicks.length
      ? [
          {
            key: 'c',
            label: t('dvClicks'),
            color: 'var(--viz-warn)',
            values: days.map((d) => c.get(d) ?? null),
          },
        ]
      : []),
    ...(estimate.size
      ? [
          {
            key: 'e',
            label: t('dvEstimate'),
            color: 'var(--viz-neutral)',
            dashed: true,
            values: days.map(perDay),
          },
        ]
      : []),
  ]
  return (
    <Card
      title={t('dvMeasured')}
      info={t('dvMeasuredInfo')}
      span={span}
      tools={
        <Legend items={plots.map((p) => ({ label: p.label, color: p.color, dashed: 'dashed' in p }))} />
      }
    >
      <TimeChart
        label={t('dvMeasured')}
        days={days}
        plots={plots}
        format={(x) => shared.fmt.big(x)}
        dayText={(day, long) => formatDay(day, locale, !!long)}
        height={180}
      />
      {clicks.length > 0 && (
        <div className="dv-card-foot">
          <Button variant="link" onClick={() => openSite(site, '/uebersicht', { tab: 'google' })}>
            {t('ovAllSearch')}
          </Button>
        </div>
      )}
    </Card>
  )
}

export function BandsOverTime({ shared, span }: { shared: Shared; span: 4 | 6 | 8 | 12 }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
  const points = historySeries(shared.docs, monthsBack(shared.span)).filter((p) => p.bands)
  if (points.length < 2)
    return <Missing shared={shared} block="figures" title={t('dvBandsOverTime')} span={span} />
  return (
    <Card
      title={t('dvBandsOverTime')}
      info={t('dvBandsOverTimeInfo')}
      span={span}
      tools={<Legend items={bandLabels.map((b, i) => ({ label: b, color: bandColors[i]! }))} />}
    >
      <TimeChart
        stacked
        label={t('dvBandsOverTime')}
        days={points.map((p) => p.day)}
        plots={bandLabels.map((b, i) => ({
          key: b,
          label: t('dvPosition') + ' ' + b,
          color: bandColors[i]!,
          values: points.map((p) => p.bands?.[i] ?? null),
        }))}
        format={(v) => shared.fmt.big(v)}
        dayText={dayText}
        note={note}
        height={200}
      />
    </Card>
  )
}

function Intents({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const split = intentSplit(shared.ranked)
  if (!split.total) return <Missing shared={shared} block="rankings" title={t('dvIntents')} span={4} />
  return (
    <Card title={t('dvIntents')} info={t('dvIntentsInfo')} span={4}>
      <Stack
        label={t('dvIntents')}
        parts={split.rows.map((r) => ({
          key: r.intent,
          value: r.keywords,
          color: intentStyle[r.intent].color,
          title: t(intentStyle[r.intent].label) + ': ' + shared.fmt.int(r.keywords),
        }))}
      />
      <BarList
        rows={split.rows.map((r) => ({
          key: r.intent,
          label: (
            <>
              <Swatch color={intentStyle[r.intent].color} />
              {t(intentStyle[r.intent].label)}
            </>
          ),
          value: r.keywords,
          text: shared.fmt.pct(r.share * 100),
          sub: t('dvVisitsShort', { count: shared.fmt.big(r.traffic) }),
          color: intentStyle[r.intent].color,
        }))}
      />
      <Columns
        label={t('dvIntentTraffic')}
        height={120}
        format={(v) => shared.fmt.big(v)}
        items={split.rows.map((r) => ({
          label: t(intentStyle[r.intent].label),
          value: r.traffic,
          color: intentStyle[r.intent].color,
          tip: t('dvIntentTraffic'),
        }))}
      />
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Keyword tables.
export function keywordColumns(
  shared: Shared,
  t: ReturnType<typeof usePage>['t'],
  options: { serp?: boolean; gain?: boolean; full?: boolean } = {},
): Column<Ranked & { gain?: number; gap?: number | null }>[] {
  const { fmt } = shared
  const money = (r: Ranked) =>
    r.cpcMinor == null || !r.currency
      ? '–'
      : new Intl.NumberFormat(shared.locale, { style: 'currency', currency: r.currency }).format(
          r.cpcMinor / 100,
        )
  return [
    {
      id: 'phrase',
      title: t('dvKeyword'),
      mobile: true,
      sort: (r) => r.phrase,
      display: (r) => (
        <span className="dv-kw" title={r.phrase}>
          <bdi>{r.phrase}</bdi>
          {r.branded && (
            <span className="dv-mark" title={t('dvBrandInfo')}>
              ®
            </span>
          )}
        </span>
      ),
    },
    {
      id: 'position',
      title: t('dvPos'),
      numeric: true,
      mobile: true,
      sort: (r) => r.position,
      display: (r) => (
        <span className="dv-pos">
          <Num text={String(r.position)} tone={positionTone(r.position)} />
          {r.change && r.change.state !== 'same' && (
            <Delta
              value={r.change.state === 'new' ? 1 : r.change.state === 'up' ? 1 : -1}
              text={
                r.change.state === 'new' ? t('dvNew') : r.change.by ? String(Math.abs(r.change.by)) : ''
              }
            />
          )}
        </span>
      ),
    },
    {
      id: 'volume',
      title: t('dvVolume'),
      numeric: true,
      sort: (r) => r.volume ?? -1,
      display: (r) => fmt.big(r.volume),
    },
    ...(options.gain
      ? [
          {
            id: 'gain',
            title: t('dvGain'),
            numeric: true,
            sort: (r: Ranked & { gain?: number }) => r.gain ?? 0,
            display: (r: Ranked & { gain?: number }) => (
              <Num text={'+' + fmt.big(r.gain ?? 0)} tone="good" />
            ),
          },
        ]
      : [
          {
            id: 'traffic',
            title: t('dvTraffic'),
            numeric: true,
            sort: (r: Ranked) => r.traffic ?? -1,
            display: (r: Ranked) => fmt.big(r.traffic),
          },
        ]),
    {
      id: 'kd',
      title: t('dvKd'),
      numeric: true,
      sort: (r) => r.difficulty ?? -1,
      display: (r) => (
        <Num
          text={r.difficulty == null ? '–' : String(r.difficulty)}
          tone={difficultyTone(r.difficulty)}
          title={t('dvKdInfo')}
        />
      ),
    },
    ...(options.gain
      ? [
          {
            id: 'gap',
            title: t('dvLinkGap'),
            numeric: true,
            sort: (r: Ranked & { gap?: number | null }) => r.gap ?? -999,
            display: (r: Ranked & { gap?: number | null }) =>
              r.gap == null ? (
                '–'
              ) : (
                <Num
                  text={(r.gap > 0 ? '−' : '+') + Math.abs(r.gap)}
                  tone={r.gap > 15 ? 'bad' : r.gap > 0 ? 'warn' : 'good'}
                  title={t('dvLinkGapInfo')}
                />
              ),
          },
        ]
      : []),
    ...(options.full
      ? [
          {
            id: 'intent',
            title: t('dvIntent'),
            sort: (r: Ranked) => r.intent ?? '',
            display: (r: Ranked) =>
              r.intent ? (
                <span className="dv-intent">
                  <Swatch color={intentStyle[r.intent].color} />
                  {t(intentStyle[r.intent].label)}
                </span>
              ) : (
                '–'
              ),
          },
          {
            id: 'cpc',
            title: t('dvCpc'),
            numeric: true,
            sort: (r: Ranked) => r.cpcMinor ?? -1,
            display: money,
          },
          {
            id: 'trend',
            title: t('dvVolumeTrend'),
            display: (r: Ranked) => (
              <span className="dv-cell-spark" title={t('dvVolumeTrendInfo')}>
                <Spark values={r.trend} color="var(--viz-info)" />
              </span>
            ),
          },
        ]
      : []),
    ...(options.serp
      ? [
          {
            id: 'serp',
            title: t('dvSerp'),
            sort: (r: Ranked) => r.serpTypes.length,
            display: (r: Ranked) => (
              <span className="dv-serp" title={r.serpTypes.map((s) => serpLabel(s, t)).join(', ')}>
                {r.serpTypes.length ? r.serpTypes.length : '–'}
              </span>
            ),
          },
        ]
      : []),
    {
      id: 'url',
      title: t('dvPage'),
      sort: (r) => r.url,
      display: (r) => (
        <a className="dv-url" href={r.url} target="_blank" rel="noreferrer noopener" title={r.url}>
          {pathLabel(r.url)}
        </a>
      ),
    },
  ]
}
export const pathLabel = (url: string) => {
  try {
    const u = new URL(url)
    return u.pathname === '/' ? u.hostname.replace(/^www\./, '') : u.pathname
  } catch {
    return url
  }
}

export function KeywordTable<T extends Ranked>({
  shared,
  rows,
  caption,
  columns,
}: {
  shared: Shared
  rows: T[]
  caption: string
  columns: Column<T>[]
}) {
  const { t } = usePage()
  const chosen = useChosen()
  const { actions, modal } = useKeywordActions(chosen, shared.market)
  const pick = usePickColumn<T>(
    chosen,
    rows.map((r) => r.phrase),
    (r) => r.phrase,
    (r) => r.phrase,
  )
  const allowed = !!shared.groups.length
  return (
    <>
      <Table
        caption={caption}
        rows={rows}
        columns={allowed ? [pick, ...columns] : columns}
        identify={(r) => r.phrase}
      />
      <Bar chosen={chosen} actions={actions} />
      {modal}
      <span className="sr">{t('dvChooseHint')}</span>
    </>
  )
}

function TopKeywords({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const fit = useFit(12)
  const openList = useOpenList()
  if (!shared.ranked.length)
    return <Missing shared={shared} block="rankings" title={t('dvTopKeywords')} span={7} />
  const rows = [...shared.ranked].sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0)).slice(0, fit.rows)
  return (
    <Card
      title={t('dvTopKeywords')}
      info={t('dvTopKeywordsInfo')}
      span={7}
      tools={<Renew shared={shared} block="rankings" />}
      foot={<AllLink count={shared.ranked.length} open={() => openList('keywords', 'rankings')} />}
    >
      <Fit fit={fit}>
        <KeywordTable
          shared={shared}
          rows={rows}
          caption={t('dvTopKeywords')}
          columns={keywordColumns(shared, t).filter((c) => c.id !== 'url')}
        />
      </Fit>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Pages with the open findings of the newest site audit.
const pageSorts = {
  page: (p: PageRow) => p.path,
  keywords: (p: PageRow) => p.keywords ?? -1,
  top: (p: PageRow) => p.top10 ?? -1,
  traffic: (p: PageRow) => p.traffic ?? -1,
  value: (p: PageRow) => p.valueUsd ?? -1,
  links: (p: PageRow) => p.links ?? -1,
}
// Pages in the overview as many as fit, in the rankings tab as the full list.
export function TopPages({
  shared,
  span,
  full = false,
}: {
  shared: Shared
  span: 7 | 12
  full?: boolean
}) {
  const { t, site } = usePage()
  const fit = useFit(12)
  const openList = useOpenList()
  const all = pageList(shared.docs, shared.ranked)
  const pages = all.slice(0, fit.rows)
  const audit =
    shared.own &&
    site.latest?.workspaceId === site.workspaceId &&
    site.latest.domain === site.domain &&
    site.latest.source !== 'sample'
      ? site.latest
      : undefined
  if (!all.length) return <Missing shared={shared} block="pages" title={t('dvTopPages')} span={span} />
  const max = Math.max(1, ...all.map((p) => p.traffic ?? 0))
  const columns: Column<PageRow>[] = [
    {
      id: 'page',
      title: t('dvPage'),
      mobile: true,
      sort: pageSorts.page,
      display: (p) => (
        <a className="dv-url" href={p.url} target="_blank" rel="noreferrer noopener" title={p.url}>
          {depthOf(p.path) === 0 ? t('dvHome') : p.path}
        </a>
      ),
    },
    {
      id: 'keywords',
      title: t('dvKeywords'),
      numeric: true,
      sort: pageSorts.keywords,
      display: (p) => shared.fmt.int(p.keywords),
    },
    ...(full
      ? [
          {
            id: 'top',
            title: t('dvShowTop10'),
            numeric: true,
            sort: pageSorts.top,
            display: (p: PageRow) => shared.fmt.int(p.top10),
          },
        ]
      : []),
    {
      id: 'traffic',
      title: t('dvTraffic'),
      numeric: true,
      mobile: true,
      sort: pageSorts.traffic,
      display: (p) => <CellBar share={(p.traffic ?? 0) / max} text={shared.fmt.big(p.traffic)} />,
    },
    ...(full
      ? [
          {
            id: 'value',
            title: t('dvValue'),
            numeric: true,
            sort: pageSorts.value,
            display: (p: PageRow) => shared.fmt.money(p.valueUsd),
          },
        ]
      : []),
    {
      id: 'links',
      title: t('dvRefDomains'),
      numeric: true,
      sort: pageSorts.links,
      display: (p) => shared.fmt.int(p.links),
    },
    ...(audit
      ? [
          {
            id: 'audit',
            title: t('dvFindings'),
            numeric: true,
            display: (p: PageRow) => <PageFindings path={p.path} audit={audit} />,
          },
        ]
      : []),
  ]
  return (
    <Card
      title={t('dvTopPages')}
      info={audit ? t('dvTopPagesAuditInfo') : undefined}
      span={span}
      tools={<Renew shared={shared} block="pages" />}
      foot={full ? undefined : <AllLink count={all.length} open={() => openList('pages', 'rankings')} />}
    >
      {full ? (
        <FullList
          shared={shared}
          list="pages"
          title={t('dvTopPages')}
          rows={all}
          // Pages of the pages report come paged from the profile. Without it the
          // ranked keywords grouped by page are cut here.
          server={
            pageRows(shared.docs).length
              ? {
                  kind: 'page',
                  read: (e) => pageEntry(shared.docs)(entityRow<PageReportRow>(e)),
                  sorts: { page: 'key', keywords: 'keywords', traffic: 'traffic', value: 'value' },
                  state: 'current',
                }
              : undefined
          }
          columns={columns}
          sorts={pageSorts}
          text={(p) => p.path}
          fallback="-traffic"
          identify={(p) => p.url}
        />
      ) : (
        <Fit fit={fit}>
          <Table caption={t('dvTopPages')} rows={pages} columns={columns} identify={(p) => p.url} />
        </Fit>
      )}
    </Card>
  )
}

function Authority({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const dayText = useDayText()
  const summary = linkSummary(shared.docs)
  if (!summary) return <Missing shared={shared} block="links" title={t('dvAuthorityLinks')} span={5} />
  const value = summary.rank === undefined ? null : Math.round(summary.rank / 10)
  const tone = authorityTone(value)
  const s = strength(referrerRows(shared.docs))
  const top = [...referrerRows(shared.docs)].sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0)).slice(0, 5)
  const follow = summary.links - (summary.nofollow ?? 0)
  return (
    <Card
      title={t('dvAuthorityLinks')}
      info={t('dvAuthorityInfo')}
      span={5}
      tools={<Renew shared={shared} block="links" />}
    >
      <div className="dv-auth">
        <Ring value={value} tone={tone} title={t('dvAuthority') + ' ' + (value ?? '–')} />
        <dl className="dv-facts">
          <div>
            <dt>{t('dvDomains')}</dt>
            <dd>{shared.fmt.big(summary.domains)}</dd>
          </div>
          <div>
            <dt>{t('dvLinks')}</dt>
            <dd>{shared.fmt.big(summary.links)}</dd>
          </div>
          <div>
            <dt>{t('dvFollow')}</dt>
            <dd>
              <Num
                text={shared.fmt.pct((follow / (summary.links || 1)) * 100)}
                tone={follow / (summary.links || 1) >= 0.5 ? 'good' : 'warn'}
              />
            </dd>
          </div>
        </dl>
      </div>
      {s.known === 0 && linkHistoryRows(shared.docs).length > 1 ? (
        <TimeChart
          label={t('dvDomains')}
          days={linkHistoryRows(shared.docs).map((r) => r.date.slice(0, 8) + '01')}
          plots={[
            {
              key: 'd',
              label: t('dvDomains'),
              color: 'var(--viz-domain-4)',
              values: linkHistoryRows(shared.docs).map((r) => r.domains ?? null),
              area: true,
            },
          ]}
          format={(v) => shared.fmt.big(v)}
          dayText={dayText}
          height={150}
        />
      ) : s.known > 0 ? (
        <Columns
          label={t('dvStrength')}
          height={110}
          format={(v) => shared.fmt.int(v)}
          items={[
            { label: '0–29', value: s.weak, color: 'var(--viz-bad)', tip: t('dvReferrers') },
            { label: '30–59', value: s.medium, color: 'var(--viz-warn)', tip: t('dvReferrers') },
            { label: '60–100', value: s.strong, color: 'var(--viz-good)', tip: t('dvReferrers') },
          ]}
        />
      ) : (
        <Stack
          label={t('dvFollow')}
          parts={[
            { key: 'f', value: follow, color: 'var(--viz-good)', title: t('dvFollow') },
            {
              key: 'n',
              value: summary.nofollow ?? 0,
              color: 'var(--viz-neutral)',
              title: t('dvNofollow'),
            },
          ]}
        />
      )}
      {top.length > 0 && (
        <BarList
          rows={top.map((r) => {
            const v = r.rank === undefined ? 0 : Math.round(r.rank / 10)
            return {
              key: r.domain,
              label: <bdi>{r.domain}</bdi>,
              value: v,
              text: String(v),
              tone: authorityTone(v),
              color: toneColor[authorityTone(v)],
              title: r.domain + ' · ' + t('dvAuthority') + ' ' + v,
            }
          })}
          max={100}
        />
      )}
    </Card>
  )
}
const toneColor = {
  good: 'var(--viz-good)',
  warn: 'var(--viz-warn)',
  bad: 'var(--viz-bad)',
  neutral: 'var(--viz-neutral)',
}

// ---------------------------------------------------------------------------
// Opportunities
export function OpportunitiesTab({ shared }: { shared: Shared }) {
  const { t } = usePage()
  if (!shared.ranked.length)
    return (
      <>
        <Row>
          <Missing shared={shared} block="rankings" title={t('dvPotential')} span={8} />
          <Missing shared={shared} block="rankings" title={t('dvZones')} span={4} />
        </Row>
        <Row>
          <Missing shared={shared} block="rankings" title={t('dvChances')} span={8} />
          <Missing shared={shared} block="rankings" title={t('dvRisk')} span={4} />
        </Row>
        <Row>
          <Reach shared={shared} />
          <Missing shared={shared} block="rankings" title={t('dvAuthorityGap')} span={4} />
          <Missing shared={shared} block="rankings" title={t('dvBrand')} span={4} />
        </Row>
      </>
    )
  return (
    <>
      <Row>
        <Potential shared={shared} />
        <Zones shared={shared} />
      </Row>
      <Row>
        <Chances shared={shared} />
        <Risk shared={shared} />
      </Row>
      <Row>
        <Reach shared={shared} />
        <AuthorityGap shared={shared} />
        <Brand shared={shared} />
      </Row>
    </>
  )
}

function Chances({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const fit = useFit(12)
  const openList = useOpenList()
  const all = chances(shared.ranked)
  const columns = keywordColumns(shared, t, { gain: true }).filter((c) => c.id !== 'url')
  return (
    <Card
      title={t('dvChances')}
      info={t('dvChancesInfo')}
      span={8}
      tools={<Renew shared={shared} block="rankings" />}
      foot={all.length > 0 && <AllLink count={all.length} open={() => openList('chances')} />}
    >
      <Fit fit={fit}>
        <KeywordTable
          shared={shared}
          rows={all.slice(0, fit.rows)}
          caption={t('dvChances')}
          columns={columns}
        />
      </Fit>
      <KeywordList
        shared={shared}
        list="chances"
        title={t('dvChances')}
        rows={all}
        columns={keywordColumns(shared, t, { gain: true, full: true })}
        fallback="-gain"
        dialog
      />
    </Card>
  )
}

function Potential({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = shared.ranked.filter((r) => r.position <= 50 && (r.volume ?? 0) > 0)
  const maxTraffic = Math.max(1, ...rows.map((r) => r.traffic ?? 0))
  return (
    <Card
      title={t('dvPotential')}
      info={t('dvPotentialInfo')}
      span={8}
      tools={
        <Legend
          items={(['top', 'strike', 'page2', 'far'] as const).map((z) => ({
            label: t(zoneStyle[z].label),
            color: zoneStyle[z].color,
          }))}
        />
      }
    >
      <Scatter
        label={t('dvPotential')}
        xLabel={t('dvPosition')}
        yLabel={t('dvVolume')}
        xRange={[1, 50]}
        logY
        height={280}
        zones={[
          { from: 1, to: 3.5, color: 'var(--viz-good)', label: t('dvZoneTop') },
          { from: 3.5, to: 10.5, color: 'var(--viz-info)', label: t('dvZoneStrike') },
          { from: 10.5, to: 20.5, color: 'var(--viz-warn)', label: t('dvZonePage2') },
        ]}
        format={(v) => shared.fmt.big(v)}
        formatX={(v) => String(Math.round(v))}
        dots={rows.map((r) => {
          const zone = zoneOf(r.position)
          return {
            key: r.phrase,
            x: r.position,
            y: r.volume ?? 1,
            r: 3 + 9 * Math.sqrt((r.traffic ?? 0) / maxTraffic),
            color: zoneStyle[zone].color,
            title: r.phrase,
            tip: [
              { label: t('dvPosition'), text: String(r.position) },
              { label: t('dvVolume'), text: shared.fmt.big(r.volume) },
              { label: t('dvTraffic'), text: shared.fmt.big(r.traffic) },
              { label: t('dvKd'), text: r.difficulty == null ? '–' : String(r.difficulty) },
            ],
          }
        })}
      />
    </Card>
  )
}

function Zones({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const zones = zoneTotals(shared.ranked)
  const gain = zones.reduce((s, z) => s + z.gain, 0)
  return (
    <Card title={t('dvZones')} info={t('dvZonesInfo')} span={4}>
      <div className="dv-lead">
        <Num big text={'+' + shared.fmt.big(gain)} tone="good" />
        <span className="sub">{t('dvGainLead')}</span>
      </div>
      <BarList
        rows={zones.map((z) => ({
          key: z.zone,
          label: (
            <>
              <Swatch color={zoneStyle[z.zone].color} />
              {t(zoneStyle[z.zone].label)}
            </>
          ),
          value: z.keywords,
          text: t('dvKeywordsShort', { count: shared.fmt.int(z.keywords) }),
          sub: z.gain
            ? t('dvGainVisits', { count: shared.fmt.big(z.gain) })
            : t('dvVisitsShort', { count: shared.fmt.big(z.traffic) }),
          color: zoneStyle[z.zone].color,
          title: t('dvZoneRow', {
            keywords: shared.fmt.int(z.keywords),
            traffic: shared.fmt.big(z.traffic),
          }),
        }))}
      />
    </Card>
  )
}

// Where elements of the result page take clicks: the visits of the top 10
// keywords below such elements and the share they probably take, by element.
function Risk({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const risk = trafficAtRisk(shared.ranked)
  const known = shared.ranked.some((r) => r.serpTypes.length)
  if (!known) return <Missing shared={shared} block="rankings" title={t('dvRisk')} span={4} />
  const share = (risk.share ?? 0) * 100
  const { fmt } = shared
  return (
    <Card title={t('dvRisk')} info={t('dvRiskInfo')} span={4}>
      <div className="dv-lead">
        <Num
          big
          text={'≈ ' + fmt.pct(share)}
          tone={share >= 20 ? 'bad' : share >= 8 ? 'warn' : 'good'}
          title={t('dvRiskShareInfo')}
        />
        <span className="sub">
          {t('dvRiskLead', { lost: fmt.big(risk.lost), total: fmt.big(risk.total) })}
        </span>
      </div>
      <p className="sub dv-risk-exposed">
        {t('dvRiskExposed', {
          visits: fmt.big(risk.exposed),
          keywords: fmt.int(risk.keywords),
        })}
      </p>
      <BarList
        slots={6}
        rows={risk.byType.slice(0, 6).map((x) => ({
          key: x.type,
          label: serpLabel(x.type, t),
          value: x.lost,
          text: '−' + fmt.big(x.lost),
          sub: t('dvRiskRowSub', { visits: fmt.big(x.traffic), keywords: fmt.int(x.keywords) }),
          color: 'var(--viz-warn)',
          title: t('dvRiskRow', {
            element: serpLabel(x.type, t),
            lost: fmt.big(x.lost),
            visits: fmt.big(x.traffic),
            keywords: fmt.int(x.keywords),
            weight: fmt.int(x.weight * 100),
          }),
        }))}
      />
      <h3 className="dv-sub-title">{t('dvRiskKeywords')}</h3>
      <BarList
        slots={5}
        rows={risk.rows.slice(0, 5).map((r) => ({
          key: r.phrase,
          label: <bdi>{r.phrase}</bdi>,
          value: r.lost,
          text: '−' + fmt.big(r.lost),
          sub: t('dvVisitsShort', { count: fmt.big(r.traffic) }),
          color: 'var(--viz-bad)',
          title:
            r.phrase +
            ' · ' +
            t('dvPosition') +
            ' ' +
            r.position +
            ' · ' +
            r.serpTypes
              .filter((x) => pushing.includes(x))
              .map((x) => serpLabel(x, t))
              .join(', '),
        }))}
      />
    </Card>
  )
}

function Reach({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const dayText = useDayText()
  const note = useMonthNote(shared)
  const points = historySeries(shared.docs, monthsBack(shared.span)).filter((p) => p.strike !== null)
  if (points.length < 2) return <Missing shared={shared} block="figures" title={t('dvReach')} span={4} />
  return (
    <Card
      title={t('dvReach')}
      info={t('dvReachInfo')}
      span={4}
      tools={
        <Legend
          items={[
            { label: '4–10', color: 'var(--viz-info)' },
            { label: '11–20', color: 'var(--viz-warn)' },
          ]}
        />
      }
    >
      <TimeChart
        label={t('dvReach')}
        days={points.map((p) => p.day)}
        plots={[
          {
            key: 's',
            label: t('dvZoneStrike'),
            color: 'var(--viz-info)',
            values: points.map((p) => p.strike),
          },
          {
            key: 'p',
            label: t('dvZonePage2'),
            color: 'var(--viz-warn)',
            values: points.map((p) => p.page2),
          },
        ]}
        format={(v) => shared.fmt.big(v)}
        dayText={dayText}
        note={note}
        height={170}
      />
    </Card>
  )
}

function AuthorityGap({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const rows = chances(shared.ranked).filter((r) => r.gap !== null)
  if (!rows.length)
    return <Missing shared={shared} block="rankings" title={t('dvAuthorityGap')} span={4} />
  const avg = Math.round(rows.reduce((s, r) => s + r.gap!, 0) / rows.length)
  const top = [...rows].sort((a, b) => b.gap! - a.gap!).slice(0, 6)
  return (
    <Card title={t('dvAuthorityGap')} info={t('dvAuthorityGapInfo')} span={4}>
      <div className="dv-lead">
        <Num
          big
          text={(avg > 0 ? '−' : '+') + Math.abs(avg)}
          tone={avg > 15 ? 'bad' : avg > 0 ? 'warn' : 'good'}
        />
        <span className="sub">{t('dvAuthorityGapLead')}</span>
      </div>
      <BarList
        rows={top.map((r) => ({
          key: r.phrase,
          label: <bdi>{r.phrase}</bdi>,
          value: Math.max(0, r.gap!),
          text: t('dvPoints', { value: (r.gap! > 0 ? '−' : '+') + Math.abs(r.gap!) }),
          tone: r.gap! > 15 ? 'bad' : r.gap! > 0 ? 'warn' : 'good',
          color: r.gap! > 15 ? 'var(--viz-bad)' : 'var(--viz-warn)',
          title: r.phrase + ' · ' + t('dvPosition') + ' ' + r.position,
        }))}
      />
    </Card>
  )
}

function Brand({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const split = brandSplit(shared.ranked)
  const share = (split.share ?? 0) * 100
  return (
    <Card title={t('dvBrand')} info={t('dvBrandInfo')} span={4}>
      <div className="dv-lead">
        <Num big text={shared.fmt.pct(share)} tone={share >= 60 ? 'warn' : 'neutral'} />
        <span className="sub">{t('dvBrandLead')}</span>
      </div>
      <Stack
        label={t('dvBrand')}
        parts={[
          {
            key: 'b',
            value: split.brand.traffic,
            color: 'var(--viz-domain-2)',
            title: t('dvBrandKeywords'),
          },
          {
            key: 'o',
            value: split.other.traffic,
            color: 'var(--viz-info)',
            title: t('dvOtherKeywords'),
          },
        ]}
      />
      <BarList
        rows={[
          {
            key: 'b',
            label: (
              <>
                <Swatch color={'var(--viz-domain-2)'} />
                {t('dvBrandKeywords')}
              </>
            ),
            value: split.brand.traffic,
            text: shared.fmt.big(split.brand.traffic),
            sub: t('dvKeywordsShort', { count: shared.fmt.int(split.brand.keywords) }),
            color: 'var(--viz-domain-2)',
          },
          {
            key: 'o',
            label: (
              <>
                <Swatch color={'var(--viz-info)'} />
                {t('dvOtherKeywords')}
              </>
            ),
            value: split.other.traffic,
            text: shared.fmt.big(split.other.traffic),
            sub: t('dvKeywordsShort', { count: shared.fmt.int(split.other.keywords) }),
            color: 'var(--viz-info)',
          },
        ]}
      />
    </Card>
  )
}

// Findings of the latest site audit for one page, read when the row shows.
function PageFindings({
  path,
  audit,
}: {
  path: string
  audit: NonNullable<ReturnType<typeof usePage>['site']['latest']>
}) {
  const { t, site, client, openSite } = usePage()
  const address = path.split('?')[0]!
  const q = useQuery({
    queryKey: ['dv-audit-page', site.workspaceId, audit.auditId, address],
    retry: false,
    staleTime: 300000,
    queryFn: async ({ signal }) => {
      const answer = await client.insights(
        audit.auditId,
        { part: 'inventory', page: '1', term: address },
        signal,
      )
      if (answer.part !== 'inventory') return null
      const clean = (x: string) => x.replace(/\/$/, '') || '/'
      return answer.rows.find((r) => clean(r.path) === clean(address)) ?? null
    },
  })
  const hit = q.data
  if (q.isPending) return <span className="sub">…</span>
  if (!hit)
    return (
      <span className="sub" title={t('dvNotAudited')}>
        –
      </span>
    )
  const n = hit.issues.length
  return (
    <Button
      variant="link"
      title={t('dvOpenAudit')}
      onClick={() =>
        openSite(site, '/audit', { ansicht: 'urls', report: audit.auditId, url: hit.urlId })
      }
    >
      <Num text={String(n)} tone={n === 0 ? 'good' : n > 3 ? 'bad' : 'warn'} />
      <Icon name="audit" />
    </Button>
  )
}

// A full keyword list with selection: in a tab or as a dialog.
export function KeywordList<T extends Ranked>({
  shared,
  list,
  title,
  rows,
  server,
  columns,
  fallback,
  dialog = false,
  tools,
}: {
  shared: Shared
  list: ListId
  title: string
  rows: T[]
  server?: ServerList<T> | undefined
  columns: Column<T>[]
  fallback: string
  dialog?: boolean
  tools?: ReactNode
}) {
  const { t } = usePage()
  const chosen = useChosen()
  const { actions, modal } = useKeywordActions(chosen, shared.market)
  const sorts = Object.fromEntries(columns.flatMap((c) => (c.sort ? [[c.id, c.sort]] : [])))
  const allowed = !!shared.groups.length
  return (
    <FullList
      shared={shared}
      list={list}
      title={title}
      rows={rows}
      server={server}
      columns={(page) =>
        allowed
          ? [
              pickColumn<T>(
                t,
                chosen,
                page.map((r) => r.phrase),
                (r) => r.phrase,
                (r) => r.phrase,
              ),
              ...columns,
            ]
          : columns
      }
      sorts={sorts}
      text={(r) => r.phrase + ' ' + r.url}
      fallback={fallback}
      identify={(r) => r.phrase}
      dialog={dialog}
      tools={tools}
      after={
        <>
          <Bar chosen={chosen} actions={actions} />
          {modal}
        </>
      }
    />
  )
}
