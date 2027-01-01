import { MetricMoney, metricUsd, unitPrice } from './order-money.tsx'
import { useState } from 'react'
import { Button, Segments, SourcedValue, spokenTip, type Column } from '@crawlfoundry/ui'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'
import { formatDay } from './analytics-labels.ts'
import {
  authorityTone,
  bandLabels,
  bands,
  pageHost,
  pageKey,
  historySeries,
  intentSplit,
  trendPlaceholder,
  linkHistoryRows,
  linkSummary,
  entityRow,
  monthsBack,
  pageEntry,
  pageList,
  pageRows,
  referrerRows,
  strength,
  withinDays,
  type BandMeasure,
  type Kpi,
  type PageRow,
  type PageReportRow,
} from '@crawlfoundry/contracts/domain-view'
import {
  BarList,
  Columns,
  Ring,
  Spark,
  Stack,
  TimeChart,
  Swatch,
  CellBar,
} from './domain-view-charts.tsx'
import {
  AllLink,
  Card,
  Delta,
  Fit,
  FullList,
  Legend,
  Missing,
  Num,
  Renew,
  Row,
  SavedNote,
  savedText,
  Table,
  useFit,
  useMonthNote,
} from './domain-view-parts.tsx'
import { useDayText, type Shared } from './domain-view-model.ts'
import {
  BandValue,
  CompareSlot,
  Filled,
  firstColor,
  secondColor,
  useKeywordSource,
  usePageSource,
  useSecondBands,
  useShownKpis,
} from './domain-view-supplied.tsx'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { firstDay } from './supplied-title.tsx'
import { useWindow } from './domain-view-open.ts'
import { Whole } from './target-field.tsx'
import { OpenList, Outside } from './keyword-window.tsx'
import { RivalsCard } from './domain-view-rivals.tsx'
import { bandColors, intentStyle, keywordColumns, KeywordTable } from './domain-view-keywords.tsx'
import { followShare } from '@crawlfoundry/contracts/link-report'
import { LoadProblem } from './evidence.tsx'
import { toneColor, PageFindings } from './domain-view-opportunities.tsx'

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
  const { fmt, supplied } = shared
  const format = (key: Kpi['key'], v: number | null | undefined) =>
    key === 'value' ? fmt.money(v) : fmt.big(v)
  const list = useShownKpis(shared, (key) => t(kpiStyle[key].label), format)
  const [metric, setMetric] = useState<Kpi['key']>('traffic')
  const chosen = list.find((k) => k.key === metric) ?? list[0]!
  const placeholder = trendPlaceholder(chosen, chosen.foreign ? [] : shared.modules)
  const both = supplied?.shown === 'both'
  const monthText = useDayText()
  const dayText =
    chosen.grain === 'day' ? (day: string, long?: boolean) => formatDay(day, locale, !!long) : monthText
  // The line of the other supplier, only drawn where it has values.
  const course = (k: (typeof list)[number]) => {
    const values = both && k.course ? k.series.map((p) => k.course!(p.day)) : []
    return values.some((v) => v !== null) ? values : undefined
  }
  const beside = course(chosen)
  const names = beside && {
    first: supplierNames[chosen.foreign ? 'seranking' : 'dataforseo'],
    second: supplierNames[chosen.foreign ? 'dataforseo' : 'seranking'],
  }
  const hasFigures =
    shared.states.figures.state !== 'missing' || shared.ranked.length > 0 || !!supplied?.has
  const hasLinks = shared.states.links.state !== 'missing'
  const whole = !!shared.target
  return (
    <>
      {shared.target && (
        <Row>
          <TargetFigures shared={shared} />
        </Row>
      )}
      <Whole on={whole}>
        <Row>
          {supplied?.stored.error ? (
            <Card title={t('dvPerformance')} span={12} className="dv-hero">
              <LoadProblem query={supplied.stored} />
            </Card>
          ) : hasFigures || hasLinks ? (
            <Card
              title={t('dvPerformance')}
              span={12}
              className="dv-hero"
              tools={
                <>
                  {names && (
                    <Legend
                      items={[
                        { label: names.first, color: firstColor },
                        { label: names.second, color: secondColor, dashed: true },
                      ]}
                    />
                  )}
                  <Renew shared={shared} block="figures" />
                  <CompareSlot shared={shared} />
                </>
              }
            >
              <div className="dv-kpis" role="group" aria-label={t('dvPerformance')}>
                {list.map((k) => {
                  const style = kpiStyle[k.key]
                  const tone = k.key === 'authority' ? authorityTone(k.value) : 'neutral'
                  const info = t(style.info) + (k.coarse ? ' · ' + t(coarseNote(k)) : '')
                  const source = k.second?.tip ?? k.tip
                  const tip =
                    k.key === 'value' && k.value != null && fmt.eurPerUsd
                      ? {
                          title: source?.title ?? info,
                          rows: [
                            ...(source?.rows ?? []),
                            { name: t('mrOriginalPrice'), value: unitPrice(metricUsd(k.value), locale) },
                          ],
                          note: source?.note,
                        }
                      : source
                  const tile = (
                    <Button
                      key={k.key}
                      variant="ghost"
                      className={'dv-kpi' + (k.key === chosen.key ? ' on' : '')}
                      aria-pressed={k.key === chosen.key}
                      {...(tip ? { 'aria-description': spokenTip(tip) } : { title: info })}
                      onClick={() => setMetric(k.key)}
                    >
                      <span className="dv-kpi-label">
                        <Swatch color={style.color} />
                        {t(style.label)}
                      </span>
                      <span className="dv-kpi-value">
                        <span className={k.only ? 'src-v marked' : undefined}>
                          <Num big tone={tone} text={format(k.key, k.value)} />
                        </span>
                        <Delta
                          value={k.delta}
                          text={
                            k.key === 'value'
                              ? fmt.money(Math.abs(k.delta ?? 0))
                              : fmt.signed(k.delta ?? 0).replace(/^[+−]/, '')
                          }
                        />
                      </span>
                      {supplied?.both && (
                        <span className="dv-kpi-second">
                          {k.second && <span className="src-v marked">{k.second.text}</span>}
                        </span>
                      )}
                      <Spark
                        values={k.series.map((p) => p.value)}
                        color={both ? firstColor : style.color}
                        second={course(k)}
                      />
                    </Button>
                  )
                  return tip ? (
                    <SourcedValue key={k.key} tile="button" tip={tip}>
                      {tile}
                    </SourcedValue>
                  ) : (
                    tile
                  )
                })}
              </div>
              {placeholder ? (
                <p className="dv-quiet dv-chart-room">
                  {t(chosen.block === 'links' ? 'dvModLinkHistory' : 'dvModHistory')} · {t(placeholder)}
                </p>
              ) : (
                <TimeChart
                  label={t(kpiStyle[chosen.key].label)}
                  days={chosen.series.map((p) => p.day)}
                  plots={[
                    // The last one lies on top.
                    ...(names
                      ? [
                          {
                            key: 'second',
                            label: names.second,
                            color: secondColor,
                            values: beside,
                            dashed: true,
                          },
                        ]
                      : []),
                    {
                      key: chosen.key,
                      label: names?.first ?? t(kpiStyle[chosen.key].label),
                      color: names ? firstColor : kpiStyle[chosen.key].color,
                      values: chosen.series.map((p) => p.value),
                      area: true,
                    },
                  ]}
                  format={(v) => format(chosen.key, v)}
                  dayText={dayText}
                  note={chosen.coarse ? t(coarseNote(chosen)) : undefined}
                  height={190}
                />
              )}
            </Card>
          ) : (
            <Missing shared={shared} block="figures" title={t('dvPerformance')} span={12} />
          )}
        </Row>
      </Whole>
      <Row>
        <Filled shared={shared} part="keywords">
          <Distribution shared={shared} span={4} />
        </Filled>
        <Whole on={whole}>
          {shared.own ? (
            <Measured shared={shared} />
          ) : (
            <Filled shared={shared}>
              <BandsOverTime shared={shared} span={4} />
            </Filled>
          )}
        </Whole>
        {/* Search intent always comes from the first supplier. */}
        <Filled shared={shared}>
          <Intents shared={shared} />
        </Filled>
      </Row>
      <Row>
        <Filled shared={shared} part="keywords">
          <TopKeywords shared={shared} />
        </Filled>
        <Whole on={whole}>
          <Filled shared={shared} part="competitors">
            <RivalsCard shared={shared} span={5} />
          </Filled>
        </Whole>
      </Row>
      <Row>
        <Filled shared={shared} part="keywords">
          <TopPages shared={shared} span={7} />
        </Filled>
        <Whole on={whole}>
          <Filled shared={shared}>
            <Authority shared={shared} />
          </Filled>
        </Whole>
      </Row>
    </>
  )
}

// Key figures of one folder or page, counted from the saved keywords. An excerpt only
// proves a lower bound.
function TargetFigures({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const { ranked, fmt } = shared
  const saved = shared.docs.target?.rankings
  if (!ranked.length)
    return <Missing shared={shared} block="rankings" title={t('tgFigures')} span={12} />
  const value = (count: number) =>
    saved?.partial ? t('tgAtLeast', { value: fmt.int(count) }) : fmt.int(count)
  const within = (position: number) => ranked.filter((r) => r.position <= position).length
  const figures = [
    [t('dvKeywords'), ranked.length],
    [t('dvShowTop3'), within(3)],
    [t('dvShowTop10'), within(10)],
    [t('dvTraffic'), Math.round(ranked.reduce((sum, r) => sum + (r.traffic ?? 0), 0))],
  ] as const
  return (
    <Card
      title={t('tgFigures')}
      span={12}
      foot={<span className="sub">{savedText(ranked.length, saved, t, fmt.int)}</span>}
    >
      <dl className="dv-facts row">
        {figures.map(([label, count]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value(count)}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

export function Distribution({ shared, span }: { shared: Shared; span: 4 | 6 }) {
  const { t } = usePage()
  const [measure, setMeasure] = useState<BandMeasure>('keywords')
  const { open } = useWindow()
  const second = useSecondBands(shared, measure === 'keywords')
  const values = bands(shared.docs, shared.ranked, measure)
  if (!values)
    return <Missing shared={shared} block="rankings" title={t('dvDistribution')} span={span} />
  const total = values.reduce((s, v) => s + v, 0)
  const top10 = values[0]! + values[1]!
  const share = (value: number) => shared.fmt.pct(total ? (value / total) * 100 : null)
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
        <Num
          big
          text={shared.fmt.big(top10)}
          tone={!total ? 'neutral' : top10 / total >= 0.2 ? 'good' : 'warn'}
        />
        <span className="sub">{t('dvOnPageOne', { share: share(top10) })}</span>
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
          sub: second ? (
            <BandValue index={i} text={shared.fmt.big(v)} second={second} shared={shared} />
          ) : (
            share(v)
          ),
          second: second?.values[i],
          color: bandColors[i],
          open:
            v && shared.ranked.length
              ? () => open({ kind: 'keywords', axis: 'band', value: String(i) })
              : undefined,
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
  if (days.length < 2)
    return alone ? null : (
      <Filled shared={shared}>
        <BandsOverTime shared={shared} span={4} />
      </Filled>
    )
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
            label: t('dvEstimate') + (firstDay(shared.supplied) ? ' · ' + supplierNames.dataforseo : ''),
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
  const { open } = useWindow()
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
          open: r.keywords
            ? () => open({ kind: 'keywords', axis: 'intent', value: r.intent })
            : undefined,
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
          open: r.keywords
            ? () => open({ kind: 'keywords', axis: 'intent', value: r.intent })
            : undefined,
        }))}
      />
    </Card>
  )
}

function TopKeywords({ shared }: { shared: Shared }) {
  const { t } = usePage()
  const fit = useFit(12)
  const { open } = useWindow()
  const source = useKeywordSource(shared)
  if (!shared.ranked.length)
    return <Missing shared={shared} block="rankings" title={t('dvTopKeywords')} span={7} />
  const rows = [...shared.ranked].sort((a, b) => (b.traffic ?? 0) - (a.traffic ?? 0)).slice(0, fit.rows)
  return (
    <Card
      title={t('dvTopKeywords')}
      info={t('dvTopKeywordsInfo')}
      span={7}
      tools={<Renew shared={shared} block="rankings" />}
      foot={
        <AllLink
          count={shared.ranked.length}
          open={() => open({ kind: 'keywords', axis: 'band', value: 'all' })}
        />
      }
    >
      <Fit fit={fit}>
        <KeywordTable
          shared={shared}
          rows={rows}
          caption={t('dvTopKeywords')}
          columns={keywordColumns(shared, t, { source }).filter((c) => c.id !== 'url')}
        />
      </Fit>
    </Card>
  )
}

// ---------------------------------------------------------------------------
// Pages with the open findings of the newest site audit.
const pageSorts = {
  page: (p: PageRow) => pageKey(p.url),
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
  const { open } = useWindow()
  const source = usePageSource(shared)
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
        <span className="kw-page">
          {shared.ranked.length ? (
            <OpenList title={p.url} open={() => open({ kind: 'page', url: p.url })}>
              {shared.multipleHosts ? pageKey(p.url) : p.path === '/' ? t('dvHome') : p.path}
            </OpenList>
          ) : (
            <span className="kw-cut">
              {shared.multipleHosts ? pageKey(p.url) : p.path === '/' ? t('dvHome') : p.path}
            </span>
          )}
          <Outside url={p.url} />
        </span>
      ),
    },
    {
      id: 'keywords',
      title: t('dvKeywords'),
      numeric: true,
      sort: pageSorts.keywords,
      display: (p) => source(p, 'keywords', shared.fmt.int(p.keywords)),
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
      display: (p) =>
        source(
          p,
          'traffic',
          // The bar would lie across the second line.
          source.ranges ? (
            shared.fmt.big(p.traffic)
          ) : (
            <CellBar share={(p.traffic ?? 0) / max} text={shared.fmt.big(p.traffic)} />
          ),
        ),
    },
    ...(full
      ? [
          {
            id: 'value',
            title: t('dvValue'),
            numeric: true,
            sort: pageSorts.value,
            display: (p: PageRow) => <MetricMoney value={p.valueUsd} rate={shared.fmt.eurPerUsd} />,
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
            display: (p: PageRow) =>
              pageHost(p.url) === site.domain.replace(/^www\./, '') ? (
                <PageFindings path={p.path} audit={audit} />
              ) : (
                '–'
              ),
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
      foot={full ? undefined : <AllLink count={all.length} open={() => open({ kind: 'pages' })} />}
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
            pageRows(shared.docs).length && !shared.target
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
          text={(p) => pageKey(p.url)}
          tools={
            shared.docs.target?.pages && (
              <SavedNote shared={shared} count={all.length} saved={shared.docs.target.pages} />
            )
          }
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
  const follow = followShare(summary)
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
                text={follow === null ? '–' : shared.fmt.pct(follow)}
                tone={follow === null ? 'neutral' : follow >= 50 ? 'good' : 'warn'}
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
          parts={
            summary.nofollow === undefined
              ? []
              : [
                  {
                    key: 'f',
                    value: summary.links - summary.nofollow,
                    color: 'var(--viz-good)',
                    title: t('dvFollow'),
                  },
                  {
                    key: 'n',
                    value: summary.nofollow,
                    color: 'var(--viz-neutral)',
                    title: t('dvNofollow'),
                  },
                ]
          }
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
