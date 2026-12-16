import type { ReactNode } from 'react'
import { Button, Panel } from '@crawlfoundry/ui'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { usePage, type Search } from './context.ts'
import { trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { auditGroups, Delta, IssueTable, PriorGroups, sampleGroups } from './audit-issues.tsx'
import { sampleIssues } from './audit-sample.ts'
import { auditTime } from './audit-runs.tsx'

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
  return result ? <CurrentGrid result={result} /> : <AuditGrid />
}

function CurrentGrid({ result }: { result: AuditSummary }) {
  const query = useInsights(result.auditId, { part: 'overview' })
  return query.data ? <AuditGrid snapshot={{ result, summary: query.data }} /> : query.status
}
