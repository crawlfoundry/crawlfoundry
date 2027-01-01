import { PeriodPicker, useSince } from './audit-period.tsx'
import type { ReactNode } from 'react'
import { Badge, Button, Panel, State } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import {
  runHealth,
  type RunDetail,
  type RunStats,
  type TrendStats,
} from '@crawlfoundry/contracts/audit-stats'
import { usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { Rule } from '@crawlfoundry/contracts/evidence'
import type { IssueRow } from './audit-rule.ts'
import {
  Breakdown,
  Change,
  Columns,
  Donut,
  Meter,
  RunChart,
  StackedBars,
  percent,
  type Slice,
  type Tone,
} from './audit-statistics-charts.tsx'
import {
  categories,
  grade,
  gradeTone,
  healthNote,
  httpErrors,
  measuredRuns,
  ruleRows,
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
    key: 'asErrorPages',
    tone: 'red',
    value: (s) => s.errors,
    open: { ansicht: 'findings', auditSeverity: 'error' },
  },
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
  { key: 'asWeak', tone: 'amber', value: (s) => s.links?.weak ?? null },
  { key: 'asOutsideSitemap', tone: 'blue', value: (s) => s.sitemap?.outside ?? null },
]
// Eight cards: the sitemap card only when the run evaluated a sitemap,
// otherwise hreflang problems take its place.
const shownTrends = (stats: RunStats | null) =>
  trends.filter((trend) =>
    trend.key === 'asOutsideSitemap'
      ? Boolean(stats?.sitemap)
      : trend.key === 'asHreflangProblems'
        ? !stats?.sitemap
        : true,
  )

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

function TrendCard({
  trend,
  runs,
  run,
  period,
}: {
  trend: Trend
  runs: Measured[]
  run: RunDetail
  // The first card of the row carries the period of all of them.
  period: boolean
}) {
  const { t, locale } = usePage()
  const open = useOpen(run)
  const since = useSince()
  const index = runs.findIndex((r) => r.auditId === run.auditId)
  const health = trend.key === 'asHealth'
  const note = health ? healthNote(t, runs[index - 1], run) : undefined
  const current = run.stats ? trend.value(run.stats) : null
  const before = index > 0 ? trend.value(runs[index - 1]!.stats) : null
  const points = runs.slice(0, index + 1).flatMap((r, i) => {
    const value = trend.value(r.stats)
    return value === null || r.checkedAt < since
      ? []
      : [{ time: r.checkedAt, value, note: health ? healthNote(t, runs[i - 1], r) : undefined }]
  })
  const action = open(trend.open)
  // Link structure figures of a partial run do not describe the whole website.
  const unassessable = trend.key === 'asWeak' && run.extent?.linkMetrics === 'not_assessable'
  const figure = unassessable
    ? t('crNotAssessable')
    : current === null
      ? '–'
      : current.toLocaleString(locale)
  return (
    <Panel className="as-trend" title={t(trend.key)} tools={period && <PeriodPicker />}>
      <div className="as-trend-figure">
        {unassessable ? (
          <strong className="as-unassessable" title={t('crNotAssessableHint')}>
            {figure}
          </strong>
        ) : action && current ? (
          <Button variant="link" className="as-figure-link" onClick={action}>
            {figure}
          </Button>
        ) : (
          <strong>{figure}</strong>
        )}
        {note ? (
          <span className="sub">{note}</span>
        ) : (
          !unassessable &&
          current !== null &&
          before !== null && <Change value={current - before} positive={trend.positive} />
        )}
      </div>
      {points.length > 1 && (
        <RunChart
          points={points}
          tone={trend.tone}
          {...(trend.key === 'asHealth' && { max: 100 })}
          name={t(trend.key)}
          label={t('asTrendLabel', { metric: t(trend.key) })}
        />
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

const shortDepth: Record<string, string> = {
  zero: '0',
  one: '1',
  two: '2',
  three: '3',
  fourFive: '4–5',
  sixPlus: '6+',
  unreachable: '–',
}
export function DepthRows({ run }: { run: RunDetail }) {
  const { t } = usePage()
  const open = useOpen(run)
  const depth = run.stats?.depth
  if (!depth || !run.stats) return <p className="as-empty sub">{t('asNoGraph')}</p>
  const bucket = (key: string, label: Label, value: number, tone: Tone = 'teal'): Slice => ({
    key,
    label: t(label),
    short: shortDepth[key],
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
  return <Columns rows={rows} total={run.stats.checked} label={t('asDepth')} />
}

function LinkStructure({ run }: { run: RunDetail }) {
  const { t } = usePage()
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
            {
              key: 'none',
              label: t('asNoSources'),
              value: stats.links.noSources,
              tone: 'red',
              open: open(criterion('no_sources')),
            },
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
    </Panel>
  )
}

const severityTone = { error: 'red', warning: 'amber', info: 'blue' } as const
const severityLabel = { error: 'errors', warning: 'warnings', info: 'auHints' } as const
const severities = ['error', 'warning', 'info'] as const

// Findings of the stored rule counts: by severity, by category and the largest rules.
function Findings({ run, rules }: { run: RunDetail; rules: IssueRow[] }) {
  const { t, locale } = usePage()
  const open = useOpen(run)
  const total = rules.reduce((sum, row) => sum + row.count, 0)
  const bySeverity = severities.map((severity) => ({
    key: severity,
    label: t(severityLabel[severity]),
    value: rules.filter((row) => row.severity === severity).reduce((sum, row) => sum + row.count, 0),
    tone: severityTone[severity],
    open: open({ ansicht: 'findings', auditSeverity: severity }),
  }))
  const ruleOpen = (row: IssueRow) => open({ ansicht: 'urls', rule: row.rule })
  return (
    <>
      <Distribution title={t('asBySeverity')}>
        <Donut
          rows={bySeverity}
          total={total}
          figure={total.toLocaleString(locale)}
          caption={t('asFindings')}
          label={t('asBySeverity')}
        />
      </Distribution>
      <Distribution title={t('asByCategory')}>
        {rules.length ? (
          <>
            <StackedBars
              label={t('asByCategory')}
              rows={categories(rules).map((group) => ({
                key: group.kind,
                label: t(group.kind),
                open: open({ ansicht: 'findings', filter: group.kind.replace(/^auCat_/, '') }),
                parts: group.rules.map((row) => ({
                  key: row.key,
                  label: t(row.title),
                  value: row.count,
                  tone: severityTone[row.severity],
                  open: ruleOpen(row),
                })),
              }))}
            />
            <Legend rows={bySeverity} />
          </>
        ) : (
          <p className="as-empty sub">{t('asNoIssues')}</p>
        )}
      </Distribution>
      <Distribution title={t('asTopRules')}>
        {rules.length ? (
          <div className="as-lines">
            <Breakdown
              total={run.stats?.checked ?? 0}
              rows={rules.slice(0, 5).map((row) => ({
                key: row.key,
                label: t(row.title),
                value: row.count,
                tone: severityTone[row.severity],
                open: ruleOpen(row),
              }))}
            />
          </div>
        ) : (
          <p className="as-empty sub">{t('asNoIssues')}</p>
        )}
      </Distribution>
    </>
  )
}

function Legend({ rows }: { rows: Slice[] }) {
  return (
    <div className="as-legend small" aria-hidden="true">
      {rows.map((row) => (
        <span key={row.key}>
          <span className={'as-dot ' + row.tone} />
          {row.label}
        </span>
      ))}
    </div>
  )
}

// Missing, short, long and duplicate titles and descriptions from the stored rule counts.
function MetaLengths({ run }: { run: RunDetail }) {
  const { t } = usePage()
  const open = useOpen(run)
  const rules = run.stats?.rules ?? {}
  const kinds = [
    ['missing', 'asMissing', 'red'],
    ['short', 'asTooShort', 'amber'],
    ['long', 'asTooLong', 'blue'],
    ['duplicate', 'asDuplicate', 'purple'],
  ] as const
  const row = (key: 'title' | 'description', label: Label) => ({
    key,
    label: t(label),
    parts: kinds.flatMap(([kind, kindLabel, tone]) => {
      const rule = Rule.safeParse(key + '_' + kind)
      return rule.success
        ? [
            {
              key: kind,
              label: t(kindLabel),
              value: rules[rule.data] ?? 0,
              tone,
              open: open({ ansicht: 'urls', rule: rule.data }),
            },
          ]
        : []
    }),
  })
  const thin = rules.content_thin ?? 0
  return (
    <Distribution title={t('asMeta')}>
      <StackedBars
        label={t('asMeta')}
        rows={[
          row('title', 'asTitles'),
          row('description', 'asDescriptions'),
          {
            key: 'content',
            label: t('asThinContent'),
            parts: [
              {
                key: 'thin',
                label: t('asThinContent'),
                value: thin,
                tone: 'amber',
                open: open({ ansicht: 'urls', rule: 'content_thin' }),
              },
            ],
          },
        ]}
      />
      <Legend
        rows={kinds.map(([kind, label, tone]) => ({ key: kind, label: t(label), value: 0, tone }))}
      />
    </Distribution>
  )
}

function RunDistributions({ run }: { run: RunDetail }) {
  const { t, locale } = usePage()
  const open = useOpen(run)
  const stats = run.stats
  if (!stats) return <State kind="error" title={t('asNoStats')} />
  const { checked } = stats
  const crit = (value: AuditCriterion) => open(criterion(value))
  const markupOpen = (filter: string) => open({ ansicht: 'daten', filter })
  const depth = stats.depth
  const rules = ruleRows(stats)
  const share = (value: number, total: number) => percent(value, total, locale)
  const hreflangTotal = stats.hreflang.with + stats.hreflang.without
  const tail = [
    <Distribution key="markup" title={t('asMarkup')}>
      <Donut
        label={t('asMarkup')}
        total={checked}
        figure={share(stats.markup.with, stats.markup.measured)}
        caption={t('asWithMarkup')}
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
            key: 'unmeasured',
            label: t('auNotChecked'),
            value: checked - stats.markup.measured,
            tone: 'purple',
            open: markupOpen('unmeasured'),
          },
        ]}
      />
    </Distribution>,
    <Distribution key="canonical" title={t('asCanonical')}>
      <Donut
        label={t('asCanonical')}
        total={checked}
        figure={share(stats.canonical.self, checked)}
        caption={t('asCanonicalSelf')}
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
          ...(stats.canonical.unmeasured
            ? [
                {
                  key: 'unmeasured',
                  label: t('auNotChecked'),
                  value: stats.canonical.unmeasured,
                  tone: 'neutral' as const,
                },
              ]
            : []),
        ]}
      />
    </Distribution>,
    <Distribution key="hreflang" title={t('asHreflang')}>
      <Donut
        label={t('asHreflang')}
        total={hreflangTotal}
        figure={share(stats.hreflang.with, hreflangTotal)}
        caption={t('asWithHreflang')}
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
    </Distribution>,
    ...(stats.size
      ? [<PageSize key="size" size={stats.size} open={open({ ansicht: 'urls', rule: 'html_large' })} />]
      : []),
    ...(stats.sitemap
      ? [
          <Distribution key="sitemap" title={t('asSitemap')}>
            <Donut
              label={t('asSitemap')}
              total={stats.sitemap.listed + stats.sitemap.outside}
              figure={share(stats.sitemap.listed, stats.sitemap.listed + stats.sitemap.outside)}
              caption={t('asInSitemap')}
              rows={[
                { key: 'listed', label: t('asInSitemap'), value: stats.sitemap.listed, tone: 'teal' },
                { key: 'outside', label: t('asCrawlOnly'), value: stats.sitemap.outside, tone: 'amber' },
              ]}
            />
          </Distribution>,
        ]
      : []),
  ]
  // An imported folder has no server. Without a single answer nothing was measured.
  const answered = stats.http.unknown < checked
  return (
    <>
      <div className="as-grid three fill">
        <Distribution title={t('asHttp')}>
          <Donut
            label={t('asHttp')}
            total={checked}
            figure={answered ? share(stats.http.ok, checked) : '–'}
            caption={t('auHttpOk')}
            rows={[
              ...(answered
                ? [
                    { key: 'ok', label: t('auHttpOk'), value: stats.http.ok, tone: 'teal' as const },
                    {
                      key: 'redirect',
                      label: t('auHttpRedirect'),
                      value: stats.http.redirect,
                      tone: 'blue' as const,
                    },
                    {
                      key: 'client',
                      label: t('auHttpClient'),
                      value: stats.http.clientError,
                      tone: 'amber' as const,
                      open: crit('http_4xx'),
                    },
                    {
                      key: 'server',
                      label: t('auHttpServer'),
                      value: stats.http.serverError,
                      tone: 'red' as const,
                      open: crit('http_5xx'),
                    },
                  ]
                : []),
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
          <Donut
            label={t('asIndexability')}
            total={checked}
            figure={share(stats.indexable, checked)}
            caption={t('asIndexable')}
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
        </Distribution>
        <Findings run={run} rules={rules} />
      </div>
      <div className="as-grid wide">
        <LinkStructure run={run} />
        <MetaLengths run={run} />
      </div>
      <div className={'as-grid ' + (tail.length === 4 ? 'four' : 'three fill')}>{tail}</div>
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
  const kb = (bytes: number) => Math.round(bytes / 1000).toLocaleString(locale)
  return (
    <Distribution
      title={t('asSize')}
      tools={
        size.median !== null && (
          <span className="as-tools sub">{t('asSizeMedian', { size: kb(size.median) })}</span>
        )
      }
    >
      <Columns
        label={t('asSizeAxis')}
        total={size.measured}
        rows={[
          {
            key: 'under50',
            label: t('asSizeUnder', { size: 50 }),
            short: '<50',
            value: size.under50,
            tone: 'teal',
          },
          {
            key: 'under100',
            label: t('asSizeRange', { from: 50, to: 100 }),
            short: '<100',
            value: size.under100,
            tone: 'teal',
          },
          {
            key: 'under250',
            label: t('asSizeRange', { from: 100, to: 250 }),
            short: '<250',
            value: size.under250,
            tone: 'blue',
          },
          {
            key: 'under500',
            label: t('asSizeRange', { from: 250, to: 500 }),
            short: '<500',
            value: size.under500,
            tone: 'amber',
          },
          { key: 'large', label: t('asSizeLarge'), short: '≥500', value: size.large, tone: 'red', open },
        ]}
      />
    </Distribution>
  )
}

export function AuditStatistics({ result }: { result: AuditSummary }) {
  const series = useAuditStats({ part: 'series' })
  const selected = useAuditStats({ part: 'run', auditId: result.auditId })
  if (!series.data) return series.status
  if (!selected.data) return selected.status
  const run = selected.data.run
  const runs = measuredRuns(series.data.runs.filter((r) => r.checkedAt <= run.checkedAt))
  if (run.stats && !runs.some((r) => r.auditId === run.auditId)) runs.push({ ...run, stats: run.stats })
  return (
    <div className="stack as-root">
      <div className="as-grid trio">
        {shownTrends(run.stats).map((trend, index) => (
          <TrendCard key={trend.key} trend={trend} runs={runs} run={run} period={index === 0} />
        ))}
      </div>
      <RunDistributions run={run} />
    </div>
  )
}
