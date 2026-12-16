import type { ReactNode } from 'react'
import { Badge, Button, Notice, Panel } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import {
  runHealth,
  type RunDetail,
  type RunStats,
  type TrendStats,
} from '@crawlfoundry/contracts/audit-stats'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import {
  Breakdown,
  Change,
  Meter,
  RunChart,
  ShareFigure,
  type Slice,
  type Tone,
} from './audit-statistics-charts.tsx'
import {
  grade,
  gradeTone,
  httpErrors,
  measuredRuns,
  structureScore,
  useAuditStats,
} from './audit-statistics-data.tsx'

type AuditCriterion = NonNullable<Search['auditCriterion']>
type Measured = ReturnType<typeof measuredRuns>[number]
type Trend = {
  key: Label
  tone: Tone
  value: (stats: TrendStats) => number | null
  positive?: boolean
  open?: Search
}
const trends: Trend[] = [
  { key: 'asHealth', tone: 'teal', value: (s) => runHealth(s), positive: true },
  { key: 'asCrawled', tone: 'teal', value: (s) => s.checked, positive: true, open: { ansicht: 'urls' } },
  {
    key: 'asBroken',
    tone: 'red',
    value: httpErrors,
    open: { ansicht: 'urls', auditLens: 'issues', auditCriterion: 'http_4xx' },
  },
  {
    key: 'asNoindex',
    tone: 'amber',
    value: (s) => s.noindex,
    open: { ansicht: 'urls', auditLens: 'issues', auditCriterion: 'noindex' },
  },
  {
    key: 'asNoCanonical',
    tone: 'amber',
    value: (s) => s.canonical.none,
    open: { ansicht: 'urls', auditLens: 'issues', auditCriterion: 'no_canonical' },
  },
  {
    key: 'asHreflangProblems',
    tone: 'red',
    value: (s) => s.hreflang.problems,
    open: { ansicht: 'urls', auditLens: 'issues', auditCriterion: 'missing_return' },
  },
  { key: 'asOutsideSitemap', tone: 'blue', value: (s) => s.sitemap?.outside ?? null },
  { key: 'asWeak', tone: 'amber', value: (s) => s.links?.weak ?? null },
]

export function useOpen(run: RunDetail | undefined) {
  const { site, openSite } = usePage()
  return (patch: Search | undefined) =>
    run?.details && patch ? () => openSite(site, '/audit', { report: run.auditId, ...patch }) : undefined
}
const criterion = (value: AuditCriterion): Search => ({
  ansicht: 'urls',
  auditLens: 'issues',
  auditCriterion: value,
})

function TrendCard({ trend, runs, run }: { trend: Trend; runs: Measured[]; run: RunDetail }) {
  const { t, locale } = usePage()
  const open = useOpen(run)
  const index = runs.findIndex((r) => r.auditId === run.auditId)
  const current = run.stats ? trend.value(run.stats) : null
  const before = index > 0 ? trend.value(runs[index - 1]!.stats) : null
  const points = runs.slice(0, index + 1).flatMap((r) => {
    const value = trend.value(r.stats)
    return value === null ? [] : [{ time: r.checkedAt, value }]
  })
  const action = open(trend.open)
  const figure = current === null ? '–' : current.toLocaleString(locale)
  return (
    <Panel className="as-trend" title={t(trend.key)}>
      <div className="as-trend-figure">
        {action && current ? (
          <Button variant="link" className="as-figure-link" onClick={action}>
            {figure}
          </Button>
        ) : (
          <strong>{figure}</strong>
        )}
        {current !== null && before !== null && (
          <Change value={current - before} positive={trend.positive} />
        )}
      </div>
      {points.length > 1 ? (
        <RunChart
          points={points}
          tone={trend.tone}
          label={t('asTrendLabel', { metric: t(trend.key) })}
        />
      ) : (
        <p className="as-empty sub">{t(current === null ? 'asNotMeasured' : 'asOneRun')}</p>
      )}
    </Panel>
  )
}

function Distribution({
  title,
  tools,
  children,
}: {
  title: string
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <Panel className="as-distribution" title={title} tools={tools}>
      {children}
    </Panel>
  )
}

export function DepthRows({ run }: { run: RunDetail }) {
  const { t } = usePage()
  const open = useOpen(run)
  const depth = run.stats?.depth
  if (!depth || !run.stats) return <p className="as-empty sub">{t('asNoGraph')}</p>
  const bucket = (key: string, label: Label, value: number, tone: Tone = 'teal'): Slice => ({
    key,
    label: t(label),
    value,
    tone,
    open: open({ ansicht: 'links', auditMap: 'depth', filter: key }),
  })
  const rows = [
    bucket('zero', 'asDepthStart', depth.zero),
    bucket('one', 'asDepthOne', depth.one),
    bucket('two', 'asDepthTwo', depth.two),
    bucket('three', 'asDepthThree', depth.three),
    bucket('fourFive', 'asDepthFourFive', depth.fourFive, 'amber'),
    bucket('sixPlus', 'asDepthSixPlus', depth.sixPlus, 'red'),
    bucket('unreachable', 'asDepthUnreachable', depth.unreachable, 'red'),
  ].filter((row) => row.value > 0 || ['zero', 'one', 'two', 'three'].includes(row.key))
  return <Breakdown rows={rows} total={run.stats.checked} />
}

function LinkStructure({ run }: { run: RunDetail }) {
  const { t, locale } = usePage()
  const open = useOpen(run)
  const stats = run.stats
  if (!stats?.structure || !stats.links)
    return (
      <Panel className="as-structure" title={t('asStructure')}>
        <p className="as-empty sub">{t('asNoGraph')}</p>
      </Panel>
    )
  const { score, weakest, level } = structureScore(stats.structure)
  const parts = [
    ['hierarchy', 'asHierarchy'],
    ['distribution', 'asDistribution'],
    ['density', 'asDensity'],
  ] as const
  const others = Math.max(0, stats.checked - 1)
  return (
    <Panel
      className="as-structure"
      title={t('asStructure')}
      tools={
        <Badge tone={gradeTone[level]}>
          {t(level === 'good' ? 'asGood' : level === 'fair' ? 'asFair' : 'asWeakLevel')}
        </Badge>
      }
    >
      <div className="as-structure-body">
        <div className="as-score">
          <strong>{score}</strong>
          <small>/ 100</small>
          <p>{t(`asNext_${weakest}`)}</p>
        </div>
        <ul className="as-parts">
          {parts.map(([key, label]) => (
            <li key={key}>
              <span>{t(label)}</span>
              <Meter
                value={stats.structure![key]}
                total={100}
                tone={gradeTone[grade(stats.structure![key])]}
              />
              <span className="as-share">{stats.structure![key]} %</span>
            </li>
          ))}
        </ul>
        <Breakdown
          bars={false}
          total={others}
          rows={[
            { key: 'none', label: t('asNoSources'), value: stats.links.noSources, tone: 'red' },
            {
              key: 'one',
              label: t('asOneSource'),
              value: stats.links.oneSource,
              tone: 'amber',
              open: open({ ansicht: 'links', auditMap: 'depth', filter: 'oneSource' }),
            },
            {
              key: 'content',
              label: t('asNoContent'),
              value: stats.links.noContent,
              tone: 'amber',
              open: open({ ansicht: 'links', auditMap: 'depth', filter: 'noContent' }),
            },
          ]}
        />
      </div>
      <p className="as-foot sub">
        {t('asStructureBasis', { count: stats.checked, pages: others.toLocaleString(locale) })}
      </p>
    </Panel>
  )
}

function RunDistributions({ run }: { run: RunDetail }) {
  const { t } = usePage()
  const open = useOpen(run)
  const stats = run.stats
  if (!stats) return <Notice tone="amber" icon="warning" title={t('asNoStats')} />
  const { checked } = stats
  const crit = (value: AuditCriterion) => open(criterion(value))
  const markupOpen = (filter: string) => open({ ansicht: 'daten', filter })
  const depth = stats.depth
  return (
    <>
      <div className="as-grid three">
        <Distribution title={t('asHttp')}>
          <ShareFigure value={httpErrors(stats)} total={checked} tone="red" caption={t('asHttpErrors')}>
            <Breakdown
              bars={false}
              total={checked}
              rows={[
                { key: 'ok', label: t('auHttpOk'), value: stats.http.ok, tone: 'teal' },
                {
                  key: 'redirect',
                  label: t('auHttpRedirect'),
                  value: stats.http.redirect,
                  tone: 'blue',
                },
                {
                  key: 'client',
                  label: t('auHttpClient'),
                  value: stats.http.clientError,
                  tone: 'amber',
                  open: crit('http_4xx'),
                },
                {
                  key: 'server',
                  label: t('auHttpServer'),
                  value: stats.http.serverError,
                  tone: 'red',
                  open: crit('http_5xx'),
                },
                ...(stats.http.unknown
                  ? [
                      {
                        key: 'unknown',
                        label: t('auHttpUnknown'),
                        value: stats.http.unknown,
                        tone: 'neutral' as const,
                      },
                    ]
                  : []),
              ]}
            />
          </ShareFigure>
        </Distribution>
        <Distribution
          title={t('asDepth')}
          tools={
            depth && (
              <span className="as-tools sub">
                {t('asDepthSummary', { median: depth.median, p90: depth.p90, max: depth.max })}
              </span>
            )
          }
        >
          <DepthRows run={run} />
        </Distribution>
        <Distribution title={t('asIndexability')}>
          <ShareFigure value={stats.indexable} total={checked} tone="teal" caption={t('asIndexable')}>
            <Breakdown
              bars={false}
              total={checked}
              rows={[
                { key: 'indexable', label: t('asIndexable'), value: stats.indexable, tone: 'teal' },
                {
                  key: 'noindex',
                  label: t('asNoindex'),
                  value: stats.noindex,
                  tone: 'amber',
                  open: crit('noindex'),
                },
                {
                  key: 'other',
                  label: t('asNotAnalyzed'),
                  value: Math.max(0, checked - stats.indexable - stats.noindex),
                  tone: 'neutral',
                },
              ]}
            />
          </ShareFigure>
        </Distribution>
      </div>
      <div className="as-grid wide">
        <LinkStructure run={run} />
        <Distribution title={t('asSitemap')}>
          {stats.sitemap ? (
            <ShareFigure
              value={stats.sitemap.listed}
              total={stats.sitemap.listed + stats.sitemap.outside}
              tone="blue"
              caption={t('asInSitemap')}
            >
              <Breakdown
                total={stats.sitemap.listed + stats.sitemap.outside}
                rows={[
                  { key: 'listed', label: t('asInSitemap'), value: stats.sitemap.listed, tone: 'teal' },
                  {
                    key: 'outside',
                    label: t('asCrawlOnly'),
                    value: stats.sitemap.outside,
                    tone: 'amber',
                  },
                ]}
              />
            </ShareFigure>
          ) : (
            <p className="as-empty sub">{t('asNoSitemap')}</p>
          )}
        </Distribution>
      </div>
      <div className={'as-grid ' + (stats.size ? 'four' : 'three')}>
        <Distribution title={t('asMarkup')}>
          <ShareFigure
            value={stats.markup.with}
            total={stats.markup.measured}
            tone="teal"
            caption={t('asWithMarkup')}
          >
            <Breakdown
              bars={false}
              total={checked}
              rows={[
                {
                  key: 'with',
                  label: t('asWithMarkup'),
                  value: stats.markup.with,
                  tone: 'teal',
                  open: markupOpen('with'),
                },
                {
                  key: 'without',
                  label: t('asWithoutMarkup'),
                  value: stats.markup.measured - stats.markup.with,
                  tone: 'neutral',
                  open: markupOpen('without'),
                },
                {
                  key: 'attention',
                  label: t('auAttention'),
                  value: stats.markup.attention,
                  tone: 'amber',
                  open: markupOpen('attention'),
                },
                {
                  key: 'unmeasured',
                  label: t('auNotChecked'),
                  value: checked - stats.markup.measured,
                  tone: 'neutral',
                  open: markupOpen('unmeasured'),
                },
              ]}
            />
          </ShareFigure>
        </Distribution>
        <Distribution title={t('asCanonical')}>
          <ShareFigure
            value={stats.canonical.self}
            total={checked}
            tone="teal"
            caption={t('asCanonicalSelf')}
          >
            <Breakdown
              bars={false}
              total={checked}
              rows={[
                { key: 'self', label: t('asCanonicalSelf'), value: stats.canonical.self, tone: 'teal' },
                {
                  key: 'other',
                  label: t('asCanonicalOther'),
                  value: stats.canonical.other,
                  tone: 'blue',
                  open: crit('different_canonical'),
                },
                {
                  key: 'none',
                  label: t('asCanonicalNone'),
                  value: stats.canonical.none,
                  tone: 'amber',
                  open: crit('no_canonical'),
                },
                {
                  key: 'problem',
                  label: t('asCanonicalProblem'),
                  value: stats.canonical.problem,
                  tone: 'red',
                  open: crit('canonical_problem'),
                },
              ]}
            />
          </ShareFigure>
        </Distribution>
        <Distribution title={t('asHreflang')}>
          <ShareFigure
            value={stats.hreflang.with}
            total={stats.hreflang.with + stats.hreflang.without}
            tone="blue"
            caption={t('asWithHreflang')}
          >
            <Breakdown
              bars={false}
              total={stats.hreflang.with + stats.hreflang.without}
              rows={[
                {
                  key: 'ok',
                  label: t('asHreflangOk'),
                  value: stats.hreflang.with - stats.hreflang.problems,
                  tone: 'teal',
                },
                {
                  key: 'problems',
                  label: t('asHreflangProblems'),
                  value: stats.hreflang.problems,
                  tone: 'red',
                  open: crit('missing_return'),
                },
                {
                  key: 'without',
                  label: t('asWithoutHreflang'),
                  value: stats.hreflang.without,
                  tone: 'neutral',
                },
              ]}
            />
          </ShareFigure>
        </Distribution>
        {stats.size && (
          <PageSize size={stats.size} open={open({ ansicht: 'findings', rule: 'html_large' })} />
        )}
      </div>
    </>
  )
}

function PageSize({
  size,
  open,
}: {
  size: NonNullable<RunStats['size']>
  open: (() => void) | undefined
}) {
  const { t, locale } = usePage()
  const kb = (bytes: number) => Math.round(bytes / 1024).toLocaleString(locale)
  return (
    <Distribution
      title={t('asSize')}
      tools={
        size.median !== null && (
          <span className="as-tools sub">{t('asSizeMedian', { size: kb(size.median) })}</span>
        )
      }
    >
      <ShareFigure
        value={size.measured - size.large}
        total={size.measured}
        tone="teal"
        caption={t('asSizeBelow')}
      >
        <Breakdown
          total={size.measured}
          rows={[
            { key: 'under50', label: t('asSizeUnder', { size: 50 }), value: size.under50, tone: 'teal' },
            {
              key: 'under100',
              label: t('asSizeRange', { from: 50, to: 100 }),
              value: size.under100,
              tone: 'teal',
            },
            {
              key: 'under250',
              label: t('asSizeRange', { from: 100, to: 250 }),
              value: size.under250,
              tone: 'blue',
            },
            {
              key: 'under500',
              label: t('asSizeRange', { from: 250, to: 500 }),
              value: size.under500,
              tone: 'amber',
            },
            { key: 'large', label: t('asSizeLarge'), value: size.large, tone: 'red', open },
          ]}
        />
      </ShareFigure>
    </Distribution>
  )
}

export function AuditStatistics({ result }: { result: AuditSummary }) {
  const { t } = usePage()
  const series = useAuditStats({ part: 'series' })
  const selected = useAuditStats({ part: 'run', auditId: result.auditId })
  if (!series.data) return series.status
  if (!selected.data) return selected.status
  const run = selected.data.run
  const runs = measuredRuns(series.data.runs.filter((r) => r.checkedAt <= run.checkedAt))
  if (run.stats && !runs.some((r) => r.auditId === run.auditId)) runs.push({ ...run, stats: run.stats })
  return (
    <div className="stack as-root">
      <div className="as-grid four">
        {trends.map((trend) => (
          <TrendCard key={trend.key} trend={trend} runs={runs} run={run} />
        ))}
      </div>
      <RunDistributions run={run} />
      <p className="as-foot sub">{t('asSeriesNote', { count: runs.length })}</p>
    </div>
  )
}

// Without a published run there is nothing to measure or compare.
export function StatisticsSample() {
  const { t } = usePage()
  return (
    <Panel>
      <Notice icon="history" tone="teal" title={t('asSampleEmpty')} />
    </Panel>
  )
}
