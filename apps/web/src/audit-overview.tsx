import type { ReactNode } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { usePage, type Search } from './context.ts'
import { trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { auditGroups, Delta, IssueTable, PriorGroups, sampleGroups } from './audit-issues.tsx'
import { sampleIssues } from './audit-sample.ts'
import { auditTime } from './audit-runs.tsx'
import { Badge, Trend } from '@crawlfoundry/ui'
import {
  runHealth,
  type RunDetail,
  type RunPoint,
  type RunStats,
} from '@crawlfoundry/contracts/audit-stats'
import type { IssueRow } from './audit-issues.tsx'
import { coverageLabel } from './audit-source.ts'
import { Breakdown, Change, Meter, StackedRuns, percent } from './audit-statistics-charts.tsx'
import {
  categories,
  gradeTone,
  healthParts,
  httpErrors,
  measuredRuns,
  ruleRows,
  useAuditStats,
} from './audit-statistics-data.tsx'
import { DepthRows } from './audit-statistics.tsx'

function Ring({ value, sample }: { value: number; sample: boolean }) {
  const { t } = usePage()
  const stroke = value === 100 ? 'teal' : sample ? 'sample' : 'blue'
  return (
    <svg
      className={'audit-ring ' + stroke}
      viewBox="0 0 112 112"
      width="112"
      height="112"
      role="img"
      aria-label={sample ? t('auSampleScore') : t('auClearLabel', { count: value })}
    >
      <circle cx="56" cy="56" r="46" />
      {value > 0 && (
        <circle
          cx="56"
          cy="56"
          r="46"
          pathLength="100"
          strokeDasharray={value + ' 100'}
          transform="rotate(-90 56 56)"
        />
      )}
      <text x="56" y="66" textAnchor="middle">
        {sample ? value : value + '%'}
      </text>
    </svg>
  )
}

type Snapshot = { result: AuditSummary; summary: Insight<'overview'> }
function clearShare({ checked, errors }: Insight<'overview'>['totals']) {
  if (!checked) return null
  return Math.min(errors ? 99 : 100, Math.round((100 * (checked - errors)) / checked))
}

function ShareChange({
  snapshot,
  prior,
  share,
}: {
  snapshot: Snapshot
  prior: AuditSummary
  share: number
}) {
  const { t, locale, site, openSite } = usePage()
  const previous = useInsights(prior.auditId, { part: 'overview' })
  if (!previous.data) return null
  const was = clearShare(previous.data.totals)
  if (was === null) return null
  const label = t('auCompareShare', { was, share, date: auditTime(prior.checkedAt, locale) })
  return (
    <Button
      variant="ghost"
      title={label}
      onClick={() =>
        openSite(site, '/audit', {
          ansicht: 'history',
          entry: prior.auditId,
          report: snapshot.result.auditId,
        })
      }
    >
      <Delta value={share - was} positive />
      <span className="sr">{label}</span>
    </Button>
  )
}

// Final status per checked URL. Hidden for samples, older responses and crawls without any measurement.
function HttpMix({ snapshot }: { snapshot: Snapshot }) {
  const { t, locale, site, openSite } = usePage()
  const { http, checked } = snapshot.summary.totals
  if (!http || http.unknown >= checked) return null
  const groups = [
    ['auHttpOk', http.ok, undefined],
    ['auHttpRedirect', http.redirect, undefined],
    ['auHttpClient', http.clientError, 'http_4xx'],
    ['auHttpServer', http.serverError, 'http_5xx'],
    ['auHttpUnknown', http.unknown, undefined],
  ] as const
  return (
    <section className="audit-http">
      <h3 className="sr">{t('auHttpMix')}</h3>
      <dl className="audit-inventory-stats">
        {groups.map(([key, value, auditCriterion]) => (
          <div key={key}>
            <dt>{t(key)}</dt>
            <dd>
              {auditCriterion && value > 0 ? (
                <Button
                  variant="link"
                  aria-label={t('auFilterMetric', { label: t(key), value })}
                  onClick={() =>
                    openSite(site, '/audit', {
                      report: snapshot.result.auditId,
                      ansicht: 'urls',
                      auditLens: 'issues',
                      auditCriterion,
                    })
                  }
                >
                  {value.toLocaleString(locale)}
                </Button>
              ) : (
                value.toLocaleString(locale)
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Health({ snapshot }: { snapshot: Snapshot | undefined }) {
  const { t, site, openSite, locale } = usePage()
  const totals = snapshot?.summary.totals
  const prior = trendBaseline(snapshot?.summary)
  const next = totals ? auditGroups(totals)[0] : undefined
  const value = totals ? clearShare(totals) : 78
  const review = (patch: Search) =>
    openSite(site, '/audit', { report: snapshot?.result.auditId, ...patch })
  const jump = (title: ReactNode, patch: Search) => (
    <Button variant="link" onClick={() => review(patch)}>
      {title}
    </Button>
  )
  const pages = totals?.checked ?? 1284
  return (
    <Panel
      className="audit-health"
      title={t('auCondition')}
      tools={
        snapshot && prior && value !== null ? (
          <ShareChange snapshot={snapshot} prior={prior} share={value} />
        ) : (
          !totals && (
            <Button
              variant="ghost"
              aria-label={t('auCrawls') + ' · +3'}
              onClick={() => review({ ansicht: 'history' })}
            >
              <Delta value={3} positive />
            </Button>
          )
        )
      }
    >
      <div className="audit-verdict">
        {value !== null && <Ring value={value} sample={!totals} />}
        <div>
          {totals ? (
            <>
              <strong>{t(totals.errors ? 'auInReview' : totals.affected ? 'auClear' : 'auGood')}</strong>
              <p>
                {t('auErrorShare', { count: pages - totals.errors, total: pages })}{' '}
                {next?.rule &&
                  jump(t('auFirstCheck', { issue: t(next.title) }), {
                    ansicht: 'findings',
                    rule: next.rule,
                  })}
              </p>
            </>
          ) : (
            <>
              <strong>{t('auGood')}</strong>
              <p>
                {t('auSampleVerdict')}{' '}
                {jump(t('auSampleImpact'), { ansicht: 'findings', auditSeverity: 'error' })}.
              </p>
            </>
          )}
        </div>
      </div>
      <dl className="audit-counts">
        <div>
          <dt>{t('auditPages')}</dt>
          <dd>{jump(pages.toLocaleString(locale), { ansicht: 'urls' })}</dd>
        </div>
        <div>
          <dt>{t(totals ? 'auAffected' : 'auResolved')}</dt>
          <dd>
            {totals
              ? jump(totals.affected.toLocaleString(locale), { ansicht: 'urls', kind: 'issues' })
              : jump(4, { ansicht: 'history' })}
          </dd>
        </div>
        <div>
          <dt>{t(totals ? 'auNoFinding' : 'auNew')}</dt>
          <dd>
            {totals
              ? jump((pages - totals.affected).toLocaleString(locale), {
                  ansicht: 'urls',
                  kind: 'clean',
                })
              : jump(2, { ansicht: 'findings' })}
          </dd>
        </div>
      </dl>
      {snapshot && <HttpMix snapshot={snapshot} />}
    </Panel>
  )
}

function SeverityRows({ snapshot }: { snapshot: Snapshot | undefined }) {
  const { t, site, openSite, locale } = usePage()
  const prior = trendBaseline(snapshot?.summary)
  const beforeErrors = prior ? prior.findingCount - prior.warningCount : 0
  const errors = snapshot
    ? snapshot.result.findingCount - snapshot.result.warningCount
    : sampleGroups.error
  const warnings = snapshot?.result.warningCount ?? sampleGroups.warning
  const groups = snapshot ? auditGroups(snapshot.summary.totals) : []
  const ruleCount = (severity: 'error' | 'warning') =>
    t('auRuleCount', { count: groups.filter((g) => g.severity === severity).length })
  const row = (
    tone: string,
    value: number,
    label: string,
    info: string,
    delta: number | undefined,
    patch: Search,
  ) => (
    <Button
      variant="row"
      className="audit-severity"
      onClick={() => openSite(site, '/audit', { report: snapshot?.result.auditId, ...patch })}
    >
      <span className={'audit-dot ' + tone} aria-hidden="true" />
      <span>
        <strong>{value.toLocaleString(locale)}</strong> {label}
      </span>
      <span className="audit-severity-meta">
        {info}
        {delta !== undefined && <Delta value={delta} />}
      </span>
    </Button>
  )
  return (
    <Panel title={t('auSeverities')} className="audit-severities">
      {row(
        'red',
        errors,
        t('errors'),
        snapshot ? ruleCount('error') : '46 URLs',
        prior ? errors - beforeErrors : snapshot ? undefined : -1,
        { ansicht: 'findings', auditSeverity: 'error' },
      )}
      {row(
        'amber',
        warnings,
        t('warnings'),
        snapshot ? ruleCount('warning') : '312 URLs',
        prior ? warnings - prior.warningCount : snapshot ? undefined : 2,
        { ansicht: 'findings', auditSeverity: 'warning' },
      )}
      {snapshot
        ? row(
            'blue',
            snapshot.summary.totals.affected,
            t('auWithFindings'),
            t('auCheckedTotal', { count: snapshot.result.pagesChecked }),
            undefined,
            { ansicht: 'urls', kind: 'issues' },
          )
        : row('blue', sampleGroups.info, t('auHints'), '540 URLs', 0, {
            ansicht: 'findings',
            auditSeverity: 'info',
          })}
    </Panel>
  )
}

function AuditGrid({ snapshot }: { snapshot?: Snapshot }) {
  const { site, t, openSite } = usePage()
  const rows = snapshot ? auditGroups(snapshot.summary.totals) : sampleIssues
  const report = snapshot?.result.auditId
  const prior = trendBaseline(snapshot?.summary)
  return (
    <div className="audit-grid">
      <Health snapshot={snapshot} />
      <SeverityRows snapshot={snapshot} />
      <Panel
        className="audit-table audit-top"
        title={t(rows.length < 5 ? 'auImportant' : 'auTop')}
        tools={
          <Button
            variant="ghost"
            onClick={() => openSite(site, '/audit', { ansicht: 'findings', report })}
          >
            {t('auAllIssues', { count: snapshot ? rows.length : 23 })}
          </Button>
        }
      >
        {prior && report && rows.length ? (
          <PriorGroups rows={rows.slice(0, 5)} overview report={report} prior={prior.auditId} />
        ) : (
          <IssueTable rows={rows.slice(0, 5)} overview report={report} />
        )}
      </Panel>
    </div>
  )
}
export function AuditOverview({ result }: { result?: AuditSummary }) {
  return result ? <StoredGrid result={result} /> : <AuditGrid />
}

// Runs from before stored counts fall back to the page detail overview.
function CurrentGrid({ result }: { result: AuditSummary }) {
  const query = useInsights(result.auditId, { part: 'overview' })
  return query.data ? <AuditGrid snapshot={{ result, summary: query.data }} /> : query.status
}

function StoredGrid({ result }: { result: AuditSummary }) {
  const series = useAuditStats({ part: 'series' })
  const selected = useAuditStats({ part: 'run', auditId: result.auditId })
  if (!series.data) return series.status
  if (!selected.data) return selected.status
  const { run } = selected.data
  if (!run.stats) return <CurrentGrid result={result} />
  const earlier = series.data.runs.filter((r) => r.checkedAt < run.checkedAt)
  return (
    <LiveOverview
      result={result}
      run={{ ...run, stats: run.stats }}
      runs={series.data.runs.filter((r) => r.checkedAt <= run.checkedAt)}
      previous={earlier.find((r) => r.stats)}
    />
  )
}

type Live = RunDetail & { stats: RunStats }
function healthLevel(value: number) {
  return value >= 90 ? 'good' : value >= 70 ? 'fair' : 'weak'
}

function HealthCard({ run, runs, next }: { run: Live; runs: RunPoint[]; next: IssueRow | undefined }) {
  const { t, locale, site, openSite } = usePage()
  const health = runHealth(run.stats) ?? 0
  const level = healthLevel(health)
  const history = measuredRuns(runs).flatMap((r) => runHealth(r.stats) ?? [])
  const open = (patch: Search) => openSite(site, '/audit', { report: run.auditId, ...patch })
  const { checked } = run.stats
  return (
    <Panel
      className="as-card"
      title={t('asHealth')}
      tools={
        <Badge tone={gradeTone[level]}>
          {t(level === 'good' ? 'asGood' : level === 'fair' ? 'asFair' : 'asWeakLevel')}
        </Badge>
      }
    >
      <div className="as-health">
        <div className="as-score">
          <strong>{health}</strong>
          <small>/ 100</small>
          <Meter value={health} total={100} tone={gradeTone[level]} />
        </div>
        <dl className="as-facts">
          <div>
            <dt>{t('asCrawled')}</dt>
            <dd>{checked.toLocaleString(locale)}</dd>
          </div>
          <div>
            <dt>{t('asBroken')}</dt>
            <dd>{httpErrors(run.stats).toLocaleString(locale)}</dd>
          </div>
          <div>
            <dt>{t('asErrorPages')}</dt>
            <dd>{run.stats.errors.toLocaleString(locale)}</dd>
          </div>
        </dl>
      </div>
      <ul className="as-parts">
        {healthParts(run.stats).map((part) => (
          <li key={part.key}>
            <span>{t(part.key)}</span>
            <Meter value={part.value} total={checked} tone="teal" />
            <span className="as-share">{percent(part.value, checked, locale)}</span>
          </li>
        ))}
        <li>
          <span>{t('asHealthTrend')}</span>
          <span className="as-spark">
            <Trend label={t('asTrendLabel', { metric: t('asHealth') })} values={history} />
          </span>
          <span className="as-share">{history.length}</span>
        </li>
      </ul>
      {next?.rule && run.details && (
        <p className="as-foot">
          <Button variant="link" onClick={() => open({ ansicht: 'findings', rule: next.rule })}>
            {t('asNextStep', { issue: t(next.title) })}
          </Button>
        </p>
      )}
    </Panel>
  )
}

function PagesCard({ result, run }: { result: AuditSummary; run: Live }) {
  const { t, locale, site, openSite } = usePage()
  const { http, checked } = run.stats
  const scope = coverageLabel(result)
  const action = run.details
    ? () => openSite(site, '/audit', { report: run.auditId, ansicht: 'urls' })
    : undefined
  const crit = (auditCriterion: 'http_4xx' | 'http_5xx') =>
    run.details
      ? () =>
          openSite(site, '/audit', {
            report: run.auditId,
            ansicht: 'urls',
            auditLens: 'issues',
            auditCriterion,
          })
      : undefined
  return (
    <Panel
      className="as-card"
      title={t('asCrawled')}
      tools={<Badge tone={scope ? 'amber' : 'teal'}>{t(scope ?? 'full')}</Badge>}
    >
      <div className="as-big">
        {action ? (
          <Button variant="link" className="as-figure-link" onClick={action}>
            {checked.toLocaleString(locale)}
          </Button>
        ) : (
          <strong>{checked.toLocaleString(locale)}</strong>
        )}
        <span className="sub">{t('asOfLimit', { limit: run.pageLimit })}</span>
      </div>
      <Meter value={checked} total={run.pageLimit} tone="teal" />
      <h3 className="as-label-head">{t('auHttpMix')}</h3>
      <Breakdown
        bars={false}
        total={checked}
        rows={[
          { key: 'ok', label: t('auHttpOk'), value: http.ok, tone: 'teal' },
          { key: 'redirect', label: t('auHttpRedirect'), value: http.redirect, tone: 'blue' },
          {
            key: 'client',
            label: t('auHttpClient'),
            value: http.clientError,
            tone: 'amber',
            open: crit('http_4xx'),
          },
          {
            key: 'server',
            label: t('auHttpServer'),
            value: http.serverError,
            tone: 'red',
            open: crit('http_5xx'),
          },
          ...(http.unknown
            ? [
                {
                  key: 'unknown',
                  label: t('auHttpUnknown'),
                  value: http.unknown,
                  tone: 'neutral' as const,
                },
              ]
            : []),
        ]}
      />
      <p className="as-foot sub">{t('asLastRun', { date: auditTime(run.checkedAt, locale) })}</p>
    </Panel>
  )
}

function IssuesCard({ run, previous }: { run: Live; previous: RunPoint | undefined }) {
  const { t, locale, site, openSite } = usePage()
  const errors = run.findingCount - run.warningCount
  const open = (patch: Search) =>
    run.details ? () => openSite(site, '/audit', { report: run.auditId, ...patch }) : undefined
  const figures = [
    {
      key: 'errors',
      label: t('errors'),
      value: errors,
      before: previous && previous.findingCount - previous.warningCount,
      tone: 'red' as const,
      open: open({ ansicht: 'findings', auditSeverity: 'error' }),
    },
    {
      key: 'warnings',
      label: t('warnings'),
      value: run.warningCount,
      before: previous?.warningCount,
      tone: 'amber' as const,
      open: open({ ansicht: 'findings', auditSeverity: 'warning' }),
    },
    {
      key: 'affected',
      label: t('auWithFindings'),
      value: run.stats.affected,
      before: previous?.stats?.affected,
      tone: 'blue' as const,
      open: open({ ansicht: 'urls', kind: 'issues' }),
    },
  ]
  return (
    <Panel className="as-card" title={t('asOpenIssues')}>
      <div className="as-figures">
        {figures.map((f) => (
          <div key={f.key}>
            {f.open ? (
              <Button variant="link" className="as-figure-link" onClick={f.open}>
                {f.value.toLocaleString(locale)}
              </Button>
            ) : (
              <strong>{f.value.toLocaleString(locale)}</strong>
            )}
            <span className="sub">{f.label}</span>
            {f.before !== undefined && <Change value={f.value - f.before} />}
          </div>
        ))}
      </div>
      <Breakdown
        total={run.stats.checked}
        rows={[
          {
            key: 'errors',
            label: t('asErrorPages'),
            value: run.stats.errors,
            tone: 'red',
            open: open({ ansicht: 'urls', kind: 'errors' }),
          },
          {
            key: 'affected',
            label: t('auWithFindings'),
            value: run.stats.affected,
            tone: 'amber',
            open: open({ ansicht: 'urls', kind: 'issues' }),
          },
          {
            key: 'clean',
            label: t('auNoFinding'),
            value: run.stats.checked - run.stats.affected,
            tone: 'teal',
            open: open({ ansicht: 'urls', kind: 'clean' }),
          },
        ]}
      />
    </Panel>
  )
}

function DepthCard({ run, previous }: { run: Live; previous: RunPoint | undefined }) {
  const { t, locale } = usePage()
  const depth = run.stats.depth
  const before = previous?.stats?.depth
  const tiles = depth
    ? ([
        ['asMedian', depth.median, before?.median],
        ['asP90', depth.p90, before?.p90],
        ['asMax', depth.max, before?.max],
      ] as const)
    : []
  return (
    <Panel className="as-card" title={t('asDepth')}>
      {depth ? (
        <>
          <div className="as-tiles">
            {tiles.map(([key, value, was]) => (
              <div key={key}>
                <span className="sub">{t(key)}</span>
                <strong>{value.toLocaleString(locale)}</strong>
                {was !== undefined && <Change value={value - was} />}
              </div>
            ))}
          </div>
          <DepthRows run={run} />
        </>
      ) : (
        <p className="as-empty sub">{t('asNoGraph')}</p>
      )}
    </Panel>
  )
}

function RunsCard({ run, runs }: { run: Live; runs: RunPoint[] }) {
  const { t, locale, site, openSite } = usePage()
  const shown = [...runs].sort((a, b) => a.checkedAt - b.checkedAt).slice(-12)
  const errors = run.findingCount - run.warningCount
  return (
    <Panel className="as-card" title={t('asErrorsWarnings')}>
      <div className="as-legend">
        <span>
          <span className="as-dot red" aria-hidden="true" />
          <strong>{errors.toLocaleString(locale)}</strong> {t('errors')}
        </span>
        <span>
          <span className="as-dot amber" aria-hidden="true" />
          <strong>{run.warningCount.toLocaleString(locale)}</strong> {t('warnings')}
        </span>
      </div>
      <StackedRuns
        label={t('asErrorsWarnings')}
        runs={shown.map((r) => ({
          id: r.auditId,
          time: r.checkedAt,
          first: r.findingCount - r.warningCount,
          second: r.warningCount,
        }))}
        open={(id) => openSite(site, '/audit', { report: id })}
      />
    </Panel>
  )
}

function FixFirst({
  run,
  rows,
  previous,
}: {
  run: Live
  rows: IssueRow[]
  previous: RunPoint | undefined
}) {
  const { t, locale, site, openSite } = usePage()
  const earlier = useAuditStats({ part: 'run', auditId: previous?.auditId ?? run.auditId }, !!previous)
  const before = previous && earlier.data?.run.stats?.rules
  return (
    <Panel
      className="as-card as-fix"
      title={t('asFixFirst')}
      tools={
        <Button
          variant="ghost"
          onClick={() => openSite(site, '/audit', { ansicht: 'findings', report: run.auditId })}
        >
          {t('auAllIssues', { count: rows.length })}
        </Button>
      }
    >
      {rows.length ? (
        <ul className="as-fix-list">
          {rows.slice(0, 6).map((row) => (
            <li key={row.key}>
              <Button
                variant="row"
                disabled={!run.details}
                onClick={() =>
                  openSite(site, '/audit', { ansicht: 'findings', report: run.auditId, rule: row.rule })
                }
              >
                <span
                  className={'as-dot ' + (row.severity === 'error' ? 'red' : 'amber')}
                  aria-hidden="true"
                />
                <span className="as-severity">
                  {t(row.severity === 'error' ? 'issueError' : 'issueWarning')}
                </span>
                <span className="as-label">{t(row.title)}</span>
                <span className="as-count">
                  {t('asAffected', { count: row.count.toLocaleString(locale) })}
                </span>
                {before && row.rule && <Change value={row.count - (before[row.rule] ?? 0)} />}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="as-empty sub">{t('asNoIssues')}</p>
      )}
    </Panel>
  )
}

function CategoryGrid({ run, rows }: { run: Live; rows: IssueRow[] }) {
  const { t, locale, site, openSite } = usePage()
  const groups = categories(rows)
  if (!groups.length) return null
  return (
    <Panel className="as-card" title={t('asCategories')}>
      <ul className="as-categories">
        {groups.map((group) => (
          <li key={group.kind}>
            <Button
              variant="row"
              disabled={!run.details}
              onClick={() =>
                openSite(site, '/audit', {
                  ansicht: 'findings',
                  report: run.auditId,
                  rule: group.rules[0]?.rule,
                })
              }
            >
              <strong>{percent(group.top, run.stats.checked, locale)}</strong>
              <span className="as-label">
                {t(group.kind)}
                <small className="sub">
                  {t('asCategoryMeta', { findings: group.findings, types: group.rules.length })}
                </small>
              </span>
              <Meter
                value={group.top}
                total={run.stats.checked}
                tone={group.rules.some((r) => r.severity === 'error') ? 'red' : 'amber'}
              />
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function LiveOverview({
  result,
  run,
  runs,
  previous,
}: {
  result: AuditSummary
  run: Live
  runs: RunPoint[]
  previous: RunPoint | undefined
}) {
  const rows = ruleRows(run.stats)
  return (
    <div className="stack as-root">
      <div className="as-grid four">
        <HealthCard run={run} runs={runs} next={rows[0]} />
        <PagesCard result={result} run={run} />
        <IssuesCard run={run} previous={previous} />
        <DepthCard run={run} previous={previous} />
      </div>
      <div className="as-grid split">
        <RunsCard run={run} runs={runs} />
        <FixFirst run={run} rows={rows} previous={previous} />
      </div>
      <CategoryGrid run={run} rows={rows} />
    </div>
  )
}
