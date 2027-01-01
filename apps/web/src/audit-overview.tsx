import { assetRequestLimit } from '@crawlfoundry/contracts/fetch'
import { PeriodPicker, useSince } from './audit-period.tsx'
import type { ReactNode } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { usePage, type Search } from './context.ts'
import { trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { auditGroups, Delta, IssueTable, PriorGroups } from './audit-issues.tsx'
import { auditTime } from './audit-time.ts'
import { samePages, sharedBasis, whyApart } from './audit-compare.tsx'
import {
  completeComparison,
  healthLevel,
  healthHistory,
  levelCounts,
  runHealth,
  type LevelCounts,
  type RunDetail,
  type RunPoint,
  type RunStats,
} from '@crawlfoundry/contracts/audit-stats'
import { ruleLevel } from '@crawlfoundry/contracts/evidence'
import type { IssueRow } from './audit-rule.ts'
import { coverageLabel } from './audit-source.ts'
import { Breakdown, Change, Donut, RunAreas, percent } from './audit-statistics-charts.tsx'
import {
  categories,
  comparison,
  gradeTone,
  httpErrors,
  ruleRows,
  useAuditStats,
} from './audit-statistics-data.tsx'
import { DepthRows } from './audit-statistics.tsx'
import { HealthCard } from './audit-health-card.tsx'
import { AuditPriorities } from './audit-priorities.tsx'
import { useDevice } from './audit-devices.tsx'
import type { DeviceSummary } from '@crawlfoundry/contracts/devices'

type DeviceShift = NonNullable<DeviceSummary['desktop']>

function Ring({ value }: { value: number }) {
  const { t } = usePage()
  const stroke = value === 100 ? 'teal' : 'blue'
  return (
    <svg
      className={'audit-ring ' + stroke}
      viewBox="0 0 112 112"
      width="112"
      height="112"
      role="img"
      aria-label={t('auClearLabel', { count: value })}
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
        {value + '%'}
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
  const pair = useAuditStats({ part: 'compare', before: prior.auditId, after: snapshot.result.auditId })
  if (!previous.data || !completeComparison(pair.data)) return null
  const was = clearShare(previous.data.totals)
  if (was === null) return null
  const label = t('auCompareShare', { was, share, date: auditTime(prior.checkedAt, locale) })
  return (
    <Button
      variant="ghost"
      title={label}
      onClick={() =>
        openSite(site, '/audit', {
          ansicht: 'vergleich',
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

function Health({ snapshot }: { snapshot: Snapshot }) {
  const { t, site, openSite, locale } = usePage()
  const totals = snapshot.summary.totals
  const prior = trendBaseline(snapshot.summary)
  const next = auditGroups(totals)[0]
  const value = clearShare(totals)
  const review = (patch: Search) =>
    openSite(site, '/audit', { report: snapshot.result.auditId, ...patch })
  const jump = (title: ReactNode, patch: Search) => (
    <Button variant="link" onClick={() => review(patch)}>
      {title}
    </Button>
  )
  const pages = totals.checked
  return (
    <Panel
      className="audit-health"
      title={t('auCondition')}
      tools={
        prior && value !== null ? <ShareChange snapshot={snapshot} prior={prior} share={value} /> : null
      }
    >
      <div className="audit-verdict">
        {value !== null && <Ring value={value} />}
        <div>
          <strong>{t(totals.errors ? 'auInReview' : totals.affected ? 'auClear' : 'auGood')}</strong>
          <p>
            {t('auErrorShare', { count: pages - totals.errors, total: pages })}{' '}
            {next?.rule &&
              jump(t('auFirstCheck', { issue: t(next.title) }), {
                ansicht: 'findings',
                rule: next.rule,
              })}
          </p>
        </div>
      </div>
      <dl className="audit-counts">
        <div>
          <dt>{t('auditPages')}</dt>
          <dd>{jump(pages.toLocaleString(locale), { ansicht: 'urls' })}</dd>
        </div>
        <div>
          <dt>{t('auAffected')}</dt>
          <dd>{jump(totals.affected.toLocaleString(locale), { ansicht: 'urls', kind: 'issues' })}</dd>
        </div>
        <div>
          <dt>{t('auNoFinding')}</dt>
          <dd>
            {jump((pages - totals.affected).toLocaleString(locale), {
              ansicht: 'urls',
              kind: 'clean',
            })}
          </dd>
        </div>
      </dl>
      <HttpMix snapshot={snapshot} />
    </Panel>
  )
}

// Compare totals only when every finding has a matching check.
function SeverityRows({ snapshot }: { snapshot: Snapshot }) {
  const { t, site, openSite, locale } = usePage()
  const prior = trendBaseline(snapshot.summary)
  const previous = useInsights(
    prior?.auditId ?? snapshot.result.auditId,
    { part: 'overview' },
    prior !== undefined,
  )
  const after = snapshot.result.auditId
  const pair = useAuditStats({ part: 'compare', before: prior?.auditId ?? after, after }, !!prior)
  const before =
    previous.data && completeComparison(pair.data) ? levelCounts(previous.data.totals.rules) : undefined
  const counts = levelCounts(snapshot.summary.totals.rules)
  const errors = snapshot.result.findingCount - snapshot.result.warningCount
  const warnings = snapshot.result.warningCount - counts.notice
  const change = (level: keyof LevelCounts, value: number) =>
    before ? value - before[level] : undefined
  const groups = auditGroups(snapshot.summary.totals)
  const ruleCount = (severity: IssueRow['severity']) =>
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
      onClick={() => openSite(site, '/audit', { report: snapshot.result.auditId, ...patch })}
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
      {row('red', errors, t('errors'), ruleCount('error'), change('error', errors), {
        ansicht: 'findings',
        auditSeverity: 'error',
      })}
      {row('amber', warnings, t('warnings'), ruleCount('warning'), change('warning', warnings), {
        ansicht: 'findings',
        auditSeverity: 'warning',
      })}
      {row('blue', counts.notice, t('auHints'), ruleCount('info'), change('notice', counts.notice), {
        ansicht: 'findings',
        auditSeverity: 'info',
      })}
      {row(
        'neutral',
        snapshot.summary.totals.affected,
        t('auWithFindings'),
        t('auCheckedTotal', { count: snapshot.result.pagesChecked }),
        undefined,
        { ansicht: 'urls', kind: 'issues' },
      )}
    </Panel>
  )
}

function AuditGrid({ snapshot }: { snapshot: Snapshot }) {
  const { site, t, openSite } = usePage()
  const rows = auditGroups(snapshot.summary.totals)
  const report = snapshot.result.auditId
  const prior = trendBaseline(snapshot.summary)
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
            {t('auAllIssues', { count: rows.length })}
          </Button>
        }
      >
        {prior && rows.length ? (
          <PriorGroups rows={rows.slice(0, 5)} overview report={report} prior={prior.auditId} />
        ) : (
          <IssueTable rows={rows.slice(0, 5)} overview report={report} />
        )}
      </Panel>
    </div>
  )
}
export function AuditOverview({ result }: { result: AuditSummary }) {
  return <StoredGrid result={result} />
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
// The stored counts of the run in the selected device view. Desktop adds the page
// counts that change on desktop (rule set 13), otherwise both views show the same.
function deviceStats(stats: RunStats, shift: DeviceShift | undefined): RunStats {
  if (!shift) return stats
  const clamp = (value: number) => Math.min(Math.max(value, 0), stats.checked)
  const noindex = clamp(stats.noindex + shift.noindex)
  return {
    ...stats,
    errors: clamp(stats.errors + shift.errors),
    affected: clamp(stats.affected + shift.affected),
    noindex,
    indexable: clamp(stats.indexable - (noindex - stats.noindex) - shift.broken),
    http: { ...stats.http, clientError: clamp(stats.http.clientError + shift.broken) },
  }
}

// The run before when both can be compared. Otherwise the reason, once it is known.
type Baseline = {
  run: RunPoint | undefined
  reason: string | undefined
  pending: boolean
  // The change of the health score over what both runs checked, when nothing else compares.
  health?: number | undefined
}
function useBaseline(previous: RunPoint | undefined, run: Live): Baseline {
  const { t } = usePage()
  const readable = !!previous?.details && run.details
  const pair = useAuditStats(
    { part: 'compare', before: previous?.auditId ?? run.auditId, after: run.auditId },
    readable,
  )
  if (!previous) return { run: undefined, reason: undefined, pending: false }
  if (pair.data && completeComparison(pair.data))
    return { run: previous, reason: undefined, pending: false }
  if (readable && pair.loading) return { run: undefined, reason: undefined, pending: true }
  const reason = pair.data ? whyApart(pair.data) : readable ? 'fdWhyFailed' : 'fdWhyDetails'
  // With other pages the score moves without any change to the website.
  const shared = pair.data && samePages(pair.data) ? sharedBasis(pair.data) : null
  const [then, now] = [shared?.before.health ?? null, shared?.after.health ?? null]
  const health = then === null || now === null ? undefined : now - then
  return { run: undefined, reason: t(reason), pending: false, health }
}

// A change since the last run. Its place stays while the runs are compared, and a dash
// names the reason when they cannot be.
function RunChange({
  base,
  value,
  hint,
}: {
  base: Baseline
  value: number | undefined
  hint?: string | undefined
}) {
  const { t } = usePage()
  if (base.run && value !== undefined)
    return (
      <span title={hint}>
        <Change value={value} />
      </span>
    )
  if (base.pending) return <span className="as-change neutral">{'\u00a0'}</span>
  if (!base.reason) return null
  return (
    <span className="as-change neutral" title={base.reason}>
      <span className="sr">{t('axNotComparable')}</span>
      <span aria-hidden="true">–</span>
    </span>
  )
}

function HealthOverview({
  run,
  runs,
  base,
  shift,
  imported,
}: {
  run: Live
  runs: RunPoint[]
  base: Baseline
  shift: DeviceShift | undefined
  // An imported folder has no server and so no answers.
  imported: boolean
}) {
  const { t, locale } = usePage()
  const stats = deviceStats(run.stats, shift)
  const score = runHealth(stats) ?? 0
  const level = healthLevel(score)
  const { checked } = stats
  const broken = httpErrors(stats)
  const share = (value: number) => (checked > 0 ? Math.round((100 * value) / checked) : 0)
  const n = (value: number) => value.toLocaleString(locale)
  const desktop = useDevice() === 'desktop'
  const reason = desktop ? undefined : base.reason
  const prior = !desktop && base.run?.stats ? runHealth(base.run.stats) : null
  const history = healthHistory(runs).map(({ fresh, ...point }) => ({
    ...point,
    note: fresh === undefined ? undefined : fresh ? t('asFreshRules', { count: fresh }) : t('asFresh'),
  }))
  return (
    <HealthCard
      score={score}
      statusLabel={t(level === 'good' ? 'asGood' : level === 'fair' ? 'asFair' : 'asWeakLevel')}
      statusTone={gradeTone[level]}
      previousScore={prior}
      delta={desktop ? undefined : base.health}
      deltaHint={t('fdSharedHealth')}
      note={reason && base.health === undefined ? t('axNotComparable') : undefined}
      noteHint={reason}
      locale={locale}
      facts={{ crawled: checked, httpErrors: imported ? null : broken, errorPages: stats.errors }}
      unmeasured={t('fdImportNoAnswers')}
      breakdown={[
        {
          key: 'reachable',
          label: t('asPartReachable'),
          ...(imported
            ? { percent: null }
            : {
                percent: share(checked - broken),
                count: broken,
                countLabel: `${n(broken)} ${t('auFailedRequests')}`,
              }),
        },
        {
          key: 'indexable',
          label: t('asPartIndexable'),
          percent: share(stats.indexable),
          count: stats.noindex,
          countLabel: `${n(stats.noindex)} ${t('axNoindex')}`,
        },
        {
          key: 'errors',
          label: t('asPartNoErrors'),
          percent: share(checked - stats.errors),
          count: stats.errors,
          countLabel: `${n(stats.errors)} ${t('asErrorPagesShort')}`,
        },
        {
          key: 'clean',
          label: t('asPartClean'),
          percent: share(checked - stats.affected),
          count: stats.affected,
          countLabel: `${n(stats.affected)} ${t('asWithFindingsShort')}`,
        },
      ]}
      history={history}
      labels={{
        title: t('asHealth'),
        scoreScale: '/ 100',
        vsPrevious: t('asVsPrevious'),
        tooltipDelta: t('auDeltaShort'),
        baseline: t('asBaseline'),
        goalBefore: t('asGoalBefore'),
        goalPoints: (count) => t('asGoalPoints', { count }),
        goalAfter: t('asGoalAfter'),
        goalReached: t('asGoalReached'),
        zones: { weak: t('asWeakLevel'), fair: t('asFair'), good: t('asGood') },
        trendHeading: (count) => t('asTrendHeading', { count }) + (desktop ? ' · ' + t('dvMobile') : ''),
        trendDelta: (delta, first) => t('asTrendSinceRun', { delta, run: first }),
        trendEmpty: t('asOneRun'),
        trendAriaLabel: (count) =>
          t('asHealthTrendAria', { count }) + (desktop ? ' · ' + t('dvMobile') : ''),
        tooltipScore: t('asHealth'),
        tooltipAffected: t('auWithFindings'),
        runLabel: (count) => t('asRunNumber', { count }),
        pagesCount: (count) => t('asPagesCount', { count }),
        kpis: {
          crawled: t('asCrawled'),
          httpErrors: t('auFailedRequests'),
          errorPages: t('asErrorPagesShort'),
        },
      }}
    />
  )
}

// Up to one second is good, above two seconds the server keeps Google and people waiting.
function answerTimes(
  { bounds, counts }: { bounds: number[]; counts: number[] },
  t: ReturnType<typeof usePage>['t'],
  locale: string,
) {
  const limits = [500, 1000, 2000]
  const tones = ['teal', 'teal', 'amber', 'red'] as const
  const name = (ms: number) => (ms / 1000).toLocaleString(locale) + ' s'
  const values = tones.map(() => 0)
  counts.forEach((count, i) => {
    const end = bounds[i] ?? Infinity
    const at = limits.findIndex((limit) => end <= limit)
    values[at < 0 ? limits.length : at]! += count
  })
  return tones.map((tone, i) => ({
    key: String(i),
    label:
      i === 0
        ? t('fdUpTo', { time: name(limits[0]!) })
        : i === limits.length
          ? t('fdOver', { time: name(limits.at(-1)!) })
          : t('fdBetween', { from: name(limits[i - 1]!), to: name(limits[i]!) }),
    value: values[i]!,
    tone,
  }))
}

function PagesCard({ result, run }: { result: AuditSummary; run: Live }) {
  const { t, locale, site, openSite } = usePage()
  const { http, checked } = run.stats
  const scope = coverageLabel(result)
  const action = run.details
    ? () => openSite(site, '/audit', { report: run.auditId, ansicht: 'urls' })
    : undefined
  const files = run.stats.assets
  const filesNote =
    files && t('auFileCoverage', { ...files }) + ' ' + t('auFileLimit', { limit: assetRequestLimit })
  const elapsed = run.stats.charts?.elapsed
  const timed = elapsed?.counts.reduce((sum, count) => sum + count, 0) ?? 0
  // An imported folder has no server. The rows stay and say that nothing was measured.
  const unmeasured = result.source === 'export' ? t('fdImportNoAnswers') : undefined
  const times = unmeasured
    ? answerTimes({ bounds: [], counts: [] }, t, locale)
    : elapsed && timed > 0
      ? answerTimes(elapsed, t, locale)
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
    <Panel className="as-card" title={t('asCrawled')}>
      <div className="as-big">
        {action ? (
          <Button variant="link" className="as-figure-link" onClick={action}>
            {checked.toLocaleString(locale)}
          </Button>
        ) : (
          <strong>{checked.toLocaleString(locale)}</strong>
        )}
        <span className="sub" title={files && filesNote}>
          {t(scope ?? 'full')}, {t('asOfLimit', { limit: run.pageLimit })}
        </span>
      </div>
      <h3 className="as-label-head">{t('auHttpMix')}</h3>
      {unmeasured && <p className="sub">{unmeasured}</p>}
      <Breakdown
        total={checked}
        unmeasured={unmeasured}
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
          ...(http.unknown && !unmeasured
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
      {times && (
        <>
          <h3 className="as-label-head">{t('fdAnswerTime')}</h3>
          <Breakdown total={timed} rows={times} unmeasured={unmeasured} />
        </>
      )}
      {files && files.checked + files.unchecked > 0 && (
        <>
          <h3 className="as-label-head" title={filesNote}>
            {t('fdFiles')}
          </h3>
          <Breakdown
            total={files.checked + files.unchecked}
            rows={[
              { key: 'checked', label: t('fdFilesChecked'), value: files.checked, tone: 'teal' },
              {
                key: 'unchecked',
                label: t('fdFilesUnchecked'),
                value: files.unchecked,
                tone: 'neutral',
              },
            ]}
          />
        </>
      )}
    </Panel>
  )
}

// Errors, warnings and notices of the run. Changes count only rules the previous
// run checked alike. Pages with findings stay in the donut without a change,
// because their count mixes rules a new rule set added.
function IssuesCard({ run, base }: { run: Live; base: Baseline }) {
  const previous = base.run
  const { t, locale, site, openSite } = usePage()
  const counts = levelCounts(run.stats.rules)
  const errors = run.findingCount - run.warningCount
  const compared = previous && comparison([previous, run], run)
  const before = previous && compared?.levels(previous)
  const after = compared?.levels(run)
  const open = (patch: Search) =>
    run.details ? () => openSite(site, '/audit', { report: run.auditId, ...patch }) : undefined
  const figures = (
    [
      ['error', errors, t('errors')],
      ['warning', run.warningCount - counts.notice, t('warnings')],
      ['notice', counts.notice, t('auHints')],
    ] as const
  ).map(([level, value, label]) => ({
    level,
    value,
    label,
    change: before && after ? after[level] - before[level] : undefined,
    // Rules of this level the previous run did not check, left out of the change.
    fresh: (compared?.fresh ?? []).filter(
      (rule) => (ruleLevel(rule) === 'info' ? 'notice' : ruleLevel(rule)) === level,
    ).length,
    open: open({ ansicht: 'findings', auditSeverity: level === 'notice' ? 'info' : level }),
  }))
  return (
    <Panel className="as-card" title={t('asOpenIssues')}>
      <div className="as-figures">
        {figures.map((f) => (
          <div key={f.level}>
            {f.open ? (
              <Button variant="link" className="as-figure-link" onClick={f.open}>
                {f.value.toLocaleString(locale)}
              </Button>
            ) : (
              <strong>{f.value.toLocaleString(locale)}</strong>
            )}
            <span className="sub">{f.label}</span>
            <RunChange
              base={base}
              value={f.change}
              hint={f.fresh ? t('asFreshLeftOut', { count: f.fresh }) : undefined}
            />
          </div>
        ))}
      </div>
      <Donut
        label={t('asOpenIssues')}
        figure={percent(run.stats.checked - run.stats.affected, run.stats.checked, locale)}
        caption={t('auNoFinding')}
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

function DepthCard({ run, base }: { run: Live; base: Baseline }) {
  const { t, locale } = usePage()
  const depth = run.stats.depth
  const before = base.run?.stats?.depth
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
                <RunChange base={base} value={was === undefined ? undefined : value - was} />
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

// Errors and warnings per run over the rules every shown run checked alike, so a
// new rule set does not look like growth. The legend keeps the run's own counts.
function RunsCard({ run, runs }: { run: Live; runs: RunPoint[] }) {
  const { t, locale, site, openSite } = usePage()
  const shown = runs
    .filter((r) => r.ruleVersion === run.ruleVersion)
    .sort((a, b) => a.checkedAt - b.checkedAt)
    .slice(-12)
  const { levels, fresh } = comparison(shown, run)
  const errors = run.findingCount - run.warningCount
  const warnings = run.warningCount - levelCounts(run.stats.rules).notice
  return (
    <Panel className="as-card as-runs" title={t('asErrorsWarnings')} tools={<PeriodPicker />}>
      <div className="as-legend">
        <span>
          <span className="as-dot red" aria-hidden="true" />
          <strong>{errors.toLocaleString(locale)}</strong> {t('errors')}
        </span>
        <span>
          <span className="as-dot amber" aria-hidden="true" />
          <strong>{warnings.toLocaleString(locale)}</strong> {t('warnings')}
        </span>
        {shown.length > 1 && fresh.length > 0 && (
          <span className="as-fresh" title={t('asFreshHint')}>
            {t('asFreshRules', { count: fresh.length })}
          </span>
        )}
      </div>
      {shown.length < 2 ? (
        <p className="as-empty sub">{t('asOneRun')}</p>
      ) : (
        <RunAreas
          label={t('asErrorsWarnings')}
          names={[t('errors'), t('warnings')]}
          runs={shown.map((r) => ({
            id: r.auditId,
            time: r.checkedAt,
            first: levels(r).error,
            second: levels(r).warning,
          }))}
          open={(id) => openSite(site, '/audit', { report: id })}
        />
      )}
    </Panel>
  )
}

const categoryTones = ['amber', 'red', 'blue', 'purple', 'teal', 'neutral'] as const

// Findings per category as a donut. Each slice opens the findings of its category.
function CategoryGrid({ run, rows }: { run: Live; rows: IssueRow[] }) {
  const { t, locale, site, openSite } = usePage()
  const groups = categories(rows)
  const total = groups.reduce((sum, group) => sum + group.findings, 0)
  return (
    <Panel className="as-card" title={t('asCategories')}>
      {groups.length ? (
        <Donut
          label={t('asCategories')}
          figure={total.toLocaleString(locale)}
          caption={t('findings')}
          total={total}
          links
          rows={groups.map((group, i) => ({
            key: group.kind,
            label: t(group.kind),
            value: group.findings,
            tone: categoryTones[i % categoryTones.length] ?? 'neutral',
            open: run.details
              ? () =>
                  openSite(site, '/audit', {
                    ansicht: 'findings',
                    report: run.auditId,
                    filter: group.kind.replace(/^auCat_/, ''),
                  })
              : undefined,
          }))}
        />
      ) : (
        <p className="as-empty sub">{t('asNoIssues')}</p>
      )}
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
  const base = useBaseline(previous, run)
  const rows = ruleRows(run.stats)
  const since = useSince()
  const charted = runs.filter((r) => r.checkedAt >= since)
  const shift = useDevice() === 'desktop' ? result.device?.desktop : undefined
  return (
    <div className="stack as-root">
      <AuditPriorities result={result} details={run.details} stats={run.stats} rows={rows} />
      <div className="as-grid mosaic">
        <HealthOverview
          run={run}
          runs={charted}
          base={base}
          shift={shift}
          imported={result.source === 'export'}
        />
        <PagesCard result={result} run={run} />
        <IssuesCard run={run} base={base} />
        <DepthCard run={run} base={base} />
        <CategoryGrid run={run} rows={rows} />
        <RunsCard run={run} runs={charted} />
      </div>
    </div>
  )
}
