import { useSince } from './audit-period.tsx'
import { Badge, Button, Panel, Trend, type Tone } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { displayDate, usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { useInsights, type Insight } from './audit-state.tsx'
import { AuditAnchors } from './audit-anchors.tsx'
import { StatusBadge } from './audit-page-explorer.tsx'
import { Breakdown, Columns, Donut, RunChart, percent, type Slice } from './audit-statistics-charts.tsx'
import { measuredRuns, structureScore, useAuditStats } from './audit-statistics-data.tsx'
import type { TrendStats } from '@crawlfoundry/contracts/audit-stats'
import type { Placement } from '@crawlfoundry/contracts/evidence'

type Run = {
  summary: Pick<AuditSummary, 'auditId' | 'checkedAt' | 'pagesChecked'>
  links?: Insight<'links'> | undefined
  depth?: Insight<'depth'> | undefined
}
type Measure = {
  key: string
  label: Label
  tone: Tone
  value: (run: Run) => number | null
  to: Search
  // A rising value is good for internal links only.
  better?: 'up' | 'down'
}

function linkCount(run: Run, key: 'all' | 'redirect' | 'broken' | 'nofollow') {
  return run.links?.distribution?.[key] ?? null
}
// Average stored link occurrences per checked page of the run.
function perPage(run: Run) {
  const all = linkCount(run, 'all')
  return all === null || !run.summary.pagesChecked
    ? null
    : Math.round((10 * all) / run.summary.pagesChecked) / 10
}

// Area chart of one measure across the retained comparable runs, oldest first.
function DetailChart({ runs, measure }: { runs: Run[]; measure: Measure }) {
  const { t, locale } = usePage()
  const points = runs.map((run) => ({ run, value: measure.value(run) }))
  const known = points.filter((p): p is { run: Run; value: number } => p.value !== null)
  if (known.length < 2) return null
  const max = Math.max(...known.map((p) => p.value), 1)
  const x = (i: number) => 4 + (192 * i) / Math.max(1, points.length - 1)
  const y = (value: number) => 70 - (62 * value) / max
  const line = known.map((p) => [x(points.indexOf(p)), y(p.value)].join(',')).join(' ')
  const first = known[0],
    last = known.at(-1)
  const area =
    first && last ? `${x(points.indexOf(first))},70 ${line} ${x(points.indexOf(last))},70` : ''
  return (
    <figure className={'ax-chart ' + measure.tone}>
      <figcaption>
        <span>{t(measure.label)}</span>
        <strong>{last?.value.toLocaleString(locale)}</strong>
      </figcaption>
      <svg viewBox="0 0 200 74" role="img" aria-label={t(measure.label)} preserveAspectRatio="none">
        <title>
          {known
            .map(
              (p) =>
                displayDate(p.run.summary.checkedAt, locale) + ': ' + p.value.toLocaleString(locale),
            )
            .join(', ')}
        </title>
        <line x1="0" x2="200" y1="70" y2="70" className="ax-axis" />
        <polygon points={area} className="ax-area" />
        <polyline points={line} className="ax-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="ax-chart-axis sub">
        {points.map((p) => (
          <span key={p.run.summary.auditId}>
            {displayDate(p.run.summary.checkedAt, locale).split(',')[0]}
          </span>
        ))}
      </div>
    </figure>
  )
}

// While the shown run still loads the figure shows a placeholder, not a dash.
function Figure({
  runs,
  measure,
  pending,
  unassessable = false,
}: {
  runs: Run[]
  measure: Measure
  pending: boolean
  unassessable?: boolean
}) {
  const { t, locale, site, openSite } = usePage()
  const current = runs.at(-1)
  const previous = runs.at(-2)
  const value = current ? measure.value(current) : null
  const before = previous ? measure.value(previous) : null
  const delta = value !== null && before !== null ? Math.round((value - before) * 10) / 10 : null
  const series = runs.map(measure.value).filter((v): v is number => v !== null)
  const good = delta === null || delta === 0 ? null : delta > 0 === (measure.better === 'up')
  return (
    <Button
      variant="ghost"
      className={'ax-figure ax-kpi ' + measure.tone}
      disabled={value === null || unassessable}
      title={unassessable ? t('crNotAssessableHint') : undefined}
      aria-busy={pending && value === null}
      onClick={() => openSite(site, '/audit', measure.to)}
    >
      <span>{t(measure.label)}</span>
      <strong>
        {unassessable ? (
          <span className="as-unassessable">{t('crNotAssessable')}</span>
        ) : value !== null ? (
          value.toLocaleString(locale)
        ) : pending ? (
          <span className="ax-kpi-wait" aria-label={t('loading')} />
        ) : (
          '–'
        )}
      </strong>
      <span className="ax-kpi-foot">
        {delta !== null && delta !== 0 && (
          <Badge tone={good ? 'teal' : 'red'}>
            {(delta > 0 ? '+' : '') + delta.toLocaleString(locale)}
          </Badge>
        )}
        {series.length > 1 && <Trend label={t(measure.label)} values={series} />}
      </span>
    </Button>
  )
}

function PageList({
  title,
  rows,
  total,
  value,
  empty,
  more,
  open,
}: {
  title: string
  rows: PageInsight[] | undefined
  total: number | undefined
  value?: (row: PageInsight) => number
  empty: string
  more?: () => void
  open: (row: PageInsight) => void
}) {
  const { t, locale } = usePage()
  const max = Math.max(1, ...(rows ?? []).map((row) => value?.(row) ?? 0))
  return (
    <Panel
      className="ax-list"
      title={title}
      tools={
        total !== undefined && total > 0 ? (
          <Badge tone={value ? 'teal' : 'amber'}>{total.toLocaleString(locale)}</Badge>
        ) : null
      }
    >
      {!rows ? null : rows.length ? (
        <ol>
          {rows.map((row) => (
            <li key={row.urlId}>
              <div className="ax-page">
                <Button variant="link" className="audit-url" onClick={() => open(row)}>
                  <bdi>{row.path}</bdi>
                </Button>
                {row.facts?.title && <bdi className="sub">{row.facts.title}</bdi>}
              </div>
              {value ? (
                <span className="ax-list-value">
                  <svg
                    className="ax-bar teal"
                    viewBox="0 0 100 6"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <rect width="100" height="6" rx="3" className="ax-share-track" />
                    <rect width={(100 * value(row)) / max} height="6" rx="3" />
                  </svg>
                  <strong>{value(row).toLocaleString(locale)}</strong>
                </span>
              ) : (
                <StatusBadge status={row.status} />
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="ax-empty">
          <Badge tone="teal">{t('axCheckOk')}</Badge> {empty}
        </p>
      )}
      {more && total !== undefined && rows && total > rows.length && (
        <Button variant="link" onClick={more}>
          {t('axShowAll', { count: total })}
        </Button>
      )}
    </Panel>
  )
}

// Link occurrences per placement, counted on the server for each area.
function Placements({ auditId }: { auditId: AuditId }) {
  const { t, locale, site, openSite } = usePage()
  const navigation = useInsights(auditId, { part: 'links', page: '1', area: 'navigation' })
  const footer = useInsights(auditId, { part: 'links', page: '1', area: 'footer' })
  const content = useInsights(auditId, { part: 'links', page: '1', area: 'content' })
  const areas: [Placement, typeof navigation][] = [
    ['content', content],
    ['navigation', navigation],
    ['footer', footer],
  ]
  const tones = { content: 'teal', navigation: 'blue', footer: 'purple' } as const
  const pending = areas.find(([, query]) => !query.data)
  const rows: Slice[] = areas.map(([area, query]) => ({
    key: area,
    label: t(`place_${area}`),
    value: query.data?.distribution?.all ?? query.data?.occurrences ?? 0,
    tone: tones[area],
    open: () =>
      openSite(site, '/audit', {
        ansicht: 'links',
        report: auditId,
        auditMap: 'graph',
        auditArea: area,
      }),
  }))
  const total = rows.reduce((sum, row) => sum + row.value, 0)
  return (
    <Panel className="as-distribution" title={t('axPlacement')}>
      {pending ? (
        pending[1].status
      ) : (
        <Donut
          rows={rows}
          total={total}
          figure={percent(rows[0]!.value, total, locale)}
          caption={t('place_content')}
          label={t('axPlacement')}
          links
        />
      )}
    </Panel>
  )
}

// Distinct other referring pages per checked page from the stored run counts.
export function Sources({ auditId, stats }: { auditId: AuditId; stats: TrendStats | null | undefined }) {
  const { t, site, openSite } = usePage()
  const links = stats?.links
  const open = (patch: Search) => () => openSite(site, '/audit', { report: auditId, ...patch })
  return (
    <Panel className="as-distribution" title={t('asSourcesTitle')}>
      {links && stats ? (
        <Columns
          label={t('asSourcesTitle')}
          total={Math.max(0, stats.checked - 1)}
          rows={[
            {
              key: 'none',
              label: t('asSourcesNone'),
              value: links.noSources,
              tone: 'red',
              open: open({ ansicht: 'urls', auditLens: 'issues', auditCriterion: 'no_sources' }),
            },
            {
              key: 'one',
              label: t('asSourcesOne'),
              value: links.oneSource,
              tone: 'amber',
              open: open({ ansicht: 'links', auditMap: 'depth', filter: 'oneSource' }),
            },
            {
              key: 'more',
              label: t('asSourcesMore'),
              value: Math.max(0, stats.checked - 1 - links.noSources - links.oneSource),
              tone: 'teal',
            },
            {
              key: 'content',
              label: t('asNoContent'),
              value: links.noContent,
              tone: 'amber',
              open: open({ ansicht: 'links', auditMap: 'depth', filter: 'noContent' }),
            },
          ]}
        />
      ) : (
        <p className="as-empty sub">{t('asNoGraph')}</p>
      )}
    </Panel>
  )
}

const kinds = [
  ['redirect', 'axRedirectLinks', 'amber'],
  ['broken', 'axBrokenLinks', 'red'],
  ['nofollow', 'axNofollowLinks', 'blue'],
  ['noindex', 'auTargetNoindex', 'amber'],
  ['canonical', 'auTargetCanonical', 'blue'],
  ['empty', 'auEmptyAnchor', 'amber'],
  ['weak', 'auTargetWeak', 'purple'],
] as const
// Share of every link kind among all stored internal link occurrences.
function LinkKinds({ auditId, links }: { auditId: AuditId; links: Insight<'links'> | undefined }) {
  const { t, site, openSite } = usePage()
  const totals = links?.distribution
  return (
    <Panel className="as-distribution" title={t('asLinkKinds')}>
      {totals ? (
        <div className="as-lines">
          <Breakdown
            links
            total={totals.all}
            rows={kinds.flatMap(([key, label, tone]) => {
              const value = totals[key]
              // Zero rows beyond the three main kinds only add height.
              return value === null || (!value && !['redirect', 'broken', 'nofollow'].includes(key))
                ? []
                : [
                    {
                      key,
                      label: t(label),
                      value,
                      tone,
                      open: () =>
                        openSite(site, '/audit', {
                          ansicht: 'links',
                          report: auditId,
                          auditMap: 'graph',
                          filter: key,
                        }),
                    },
                  ]
            })}
          />
        </div>
      ) : (
        <p className="as-empty sub">{t('asNoGraph')}</p>
      )}
    </Panel>
  )
}

type SeriesMeasure = {
  key: Label
  tone: 'teal' | 'amber' | 'red' | 'blue'
  value: (s: TrendStats) => number | null
}
const seriesMeasures: SeriesMeasure[] = [
  { key: 'axInternalLinks', tone: 'teal', value: (s) => s.linkTotals?.all ?? null },
  {
    key: 'asStructure',
    tone: 'teal',
    value: (s) => (s.structure ? structureScore(s.structure).score : null),
  },
  { key: 'axNoIncomingPages', tone: 'red', value: (s) => s.links?.noSources ?? null },
  { key: 'asOneSource', tone: 'amber', value: (s) => s.links?.oneSource ?? null },
  { key: 'asNoContent', tone: 'amber', value: (s) => s.links?.noContent ?? null },
  { key: 'asWeak', tone: 'amber', value: (s) => s.links?.weak ?? null },
]

// Up to four comparable runs, the current one last.
function useRuns(auditId: AuditId, current: Run['summary'], prior: AuditSummary[]) {
  const ordered = [...prior.slice(0, 3).reverse(), current]
  // A fixed number of slots keeps the hook order stable across renders.
  const slots = [0, 1, 2, 3].map((i) => ordered[i])
  const links = slots.map((run) =>
    useInsights(run?.auditId ?? auditId, { part: 'links', page: '1' }, Boolean(run)),
  )
  const depth = slots.map((run) => useInsights(run?.auditId ?? auditId, { part: 'depth' }, Boolean(run)))
  return ordered.map((summary, i) => ({ summary, links: links[i]?.data, depth: depth[i]?.data }))
}

export function LinkOverview({ auditId, run }: { auditId: AuditId; run: Run['summary'] }) {
  const { t, site, openSite, locale } = usePage()
  const overview = useInsights(auditId, { part: 'overview' })
  const runs = useRuns(auditId, run, overview.data?.prior ?? [])
  const current = runs.at(-1)
  const orphans = useInsights(auditId, { part: 'inventory', page: '1', criterion: 'no_sources' })
  const popular = useInsights(auditId, {
    part: 'inventory',
    page: '1',
    order: 'incoming',
    direction: 'desc',
  })
  const all = { ansicht: 'links' as const, report: auditId, auditMap: 'graph' as const }
  const measures: Measure[] = [
    {
      key: 'all',
      label: 'axInternalLinks',
      tone: 'teal',
      value: (r) => linkCount(r, 'all'),
      to: all,
      better: 'up',
    },
    {
      key: 'avg',
      label: 'axPerPage',
      tone: 'teal',
      value: perPage,
      to: { ansicht: 'urls', report: auditId, auditLens: 'links', order: 'outgoing', direction: 'desc' },
      better: 'up',
    },
    {
      key: 'noSources',
      label: 'axNoIncomingPages',
      tone: 'amber',
      value: (r) => r.depth?.distribution?.noSources ?? null,
      to: { ansicht: 'urls', report: auditId, auditCriterion: 'no_sources' },
      better: 'down',
    },
    {
      key: 'orphans',
      label: 'axOrphans',
      tone: 'amber',
      value: (r) => r.depth?.distribution?.orphanCandidates ?? null,
      to: { ansicht: 'links', report: auditId, auditMap: 'depth', filter: 'orphans' },
      better: 'down',
    },
    {
      key: 'redirect',
      label: 'axRedirectLinks',
      tone: 'amber',
      value: (r) => linkCount(r, 'redirect'),
      to: { ...all, filter: 'redirect' },
      better: 'down',
    },
    {
      key: 'broken',
      label: 'axBrokenLinks',
      tone: 'red',
      value: (r) => linkCount(r, 'broken'),
      to: { ...all, filter: 'broken' },
      better: 'down',
    },
    {
      key: 'nofollow',
      label: 'axNofollowLinks',
      tone: 'blue',
      value: (r) => linkCount(r, 'nofollow'),
      to: { ...all, filter: 'nofollow' },
      better: 'down',
    },
  ]
  const explore = (row: PageInsight, side: 'in' | 'out') =>
    openSite(site, '/audit', { ansicht: 'links', report: auditId, url: row.urlId, auditSide: side })
  const series = useAuditStats({ part: 'series' })
  const selected = useAuditStats({ part: 'run', auditId })
  const stats = selected.data?.run.stats
  const since = useSince()
  const measured = measuredRuns(
    (series.data?.runs ?? []).filter((r) => r.checkedAt <= run.checkedAt && r.checkedAt >= since),
  )
  const charted = runs.filter((r) => r.summary.checkedAt >= since)
  const detailCharts = measures.filter(
    (measure) => charted.filter((r) => measure.value(r) !== null).length > 1,
  )
  const seriesCharts = seriesMeasures.flatMap((measure) => {
    const points = measured.flatMap((r) => {
      const value = measure.value(r.stats)
      return value === null ? [] : [{ time: r.checkedAt, value }]
    })
    return points.length > 1 ? [{ measure, points }] : []
  })
  const mostLinked = (
    <PageList
      title={t('axMostLinked')}
      rows={popular.data?.rows.slice(0, 10)}
      total={undefined}
      value={(row) => row.incoming}
      empty={t('auNoLinks')}
      open={(row) => explore(row, 'in')}
    />
  )
  const anchors = <AuditAnchors anchors={current?.links?.anchors} />
  return (
    <div className="stack">
      <div className="ax-figures ax-kpis">
        {measures.map((measure) => (
          <Figure
            key={measure.key}
            runs={runs}
            measure={measure}
            pending={!overview.failed && (!current?.links || !current.depth)}
            unassessable={
              selected.data?.run.extent?.linkMetrics === 'not_assessable' &&
              (measure.key === 'orphans' || measure.key === 'noSources')
            }
          />
        ))}
      </div>
      <div className="as-root as-grid three">
        <Placements auditId={auditId} />
        <Sources auditId={auditId} stats={stats} />
        <LinkKinds auditId={auditId} links={current?.links} />
      </div>
      {detailCharts.length + seriesCharts.length > 0 && (
        <Panel className="ax-trends" title={t('axTrend')}>
          <div className="ax-chart-grid">
            {detailCharts.map((measure) => (
              <DetailChart key={measure.key} runs={charted} measure={measure} />
            ))}
            {seriesCharts.map(({ measure, points }) => (
              <figure key={measure.key} className="ax-series">
                <figcaption>
                  <span>{t(measure.key)}</span>
                  <strong>{points.at(-1)!.value.toLocaleString(locale)}</strong>
                </figcaption>
                <RunChart
                  points={points}
                  tone={measure.tone}
                  name={t(measure.key)}
                  label={t('asTrendLabel', { metric: t(measure.key) })}
                />
              </figure>
            ))}
          </div>
        </Panel>
      )}
      {/* Without pages lacking incoming links the empty list gives its place to the anchor texts. */}
      {orphans.data?.total === 0 ? (
        <div className="ax-pair">
          {mostLinked}
          {anchors}
        </div>
      ) : (
        <>
          <div className="ax-pair">
            <PageList
              title={t('axNoIncomingPages')}
              rows={orphans.data?.rows.slice(0, 10)}
              total={orphans.data?.total}
              empty={t('axAllLinked')}
              more={() =>
                openSite(site, '/audit', {
                  ansicht: 'urls',
                  report: auditId,
                  auditCriterion: 'no_sources',
                })
              }
              open={(row) => explore(row, 'out')}
            />
            {mostLinked}
          </div>
          {anchors}
        </>
      )}
      {orphans.status ?? popular.status ?? overview.status ?? selected.status}
    </div>
  )
}
