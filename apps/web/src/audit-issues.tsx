import { useState, type ReactNode } from 'react'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DetailHeading } from './audit-detail-layout.tsx'
import { AuditGuide } from './audit-guide.tsx'
import { RuleVisibility, useAuditPreferences } from './audit-preferences.tsx'
import { Badge, Button, Check, DataTable, Icon, Notice, Panel, type Column } from '@crawlfoundry/ui'
import { Rule, ruleSeverity } from '@crawlfoundry/contracts/evidence'
import { contentWordMinimum, thinContentWords } from '@crawlfoundry/contracts/page-relations'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { Label } from './messages.ts'
import { usePage, type Search } from './context.ts'
import { sampleIssues, sampleRows, type SampleIssue } from './audit-sample.ts'
import { AuditUnavailable, trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { advice } from './evidence.tsx'
import { csvCell, downloadText } from './delimited.ts'
import { auditTime } from './audit-runs.tsx'

type Level = NonNullable<Search['auditSeverity']>
export type IssueRow = {
  key: string
  title: Label
  why: Label
  fix: Label
  severity: Level
  count: number
  kind: Label
  priority?: Label
  rank?: number
  delta?: number
  rule?: Rule
  hidden?: boolean
}
const why = {
  title_missing: 'auWhy_title_missing',
  title_multiple: 'auWhy_title_multiple',
  heading_missing: 'auWhy_heading_missing',
  heading_multiple: 'auWhy_heading_multiple',
  description_missing: 'auWhyMeta',
  description_multiple: 'auWhy_description_multiple',
  language_missing: 'auWhy_language_missing',
  alt_missing: 'auWhyAlt',
  noindex: 'auWhy_noindex',
  canonical_multiple: 'auWhy_canonical_multiple',
  http_error: 'auWhy_http_error',
  jsonld_malformed: 'auWhy_jsonld_malformed',
  canonical_target: 'auWhy_canonical_target',
  hreflang_target: 'auWhy_hreflang_target',
  hreflang_return: 'auWhy_hreflang_return',
  title_duplicate: 'auWhy_title_duplicate',
  description_duplicate: 'auWhy_description_duplicate',
  heading_duplicate: 'auWhy_heading_duplicate',
  content_duplicate: 'auWhy_content_duplicate',
  redirect_chain: 'auWhy_redirect_chain',
  meta_refresh: 'auWhy_meta_refresh',
  content_thin: 'auWhy_content_thin',
} as const satisfies Record<Rule, Label>
const level = { error: 'issueError', warning: 'issueWarning', info: 'auHint' } as const
const levels = { error: 'errors', warning: 'warnings', info: 'auHints' } as const
const tones = { error: 'red', warning: 'amber', info: 'blue' } as const
const kinds: Partial<Record<Rule, Label>> = {
  http_error: 'auReach',
  redirect_chain: 'auReach',
  meta_refresh: 'auReach',
  noindex: 'auIndex',
  canonical_multiple: 'auIndex',
  canonical_target: 'auIndex',
  hreflang_target: 'auIndex',
  hreflang_return: 'auIndex',
  jsonld_malformed: 'auStructured',
}
export function auditRule(rule: Rule, count: number): IssueRow {
  const kind = kinds[rule] ?? 'auContent'
  return {
    key: rule,
    title: rule,
    why: why[rule],
    fix: advice(rule),
    severity: ruleSeverity(rule),
    count,
    rule,
    kind,
  }
}
export function auditGroups(totals: Insight<'overview'>['totals']) {
  const groups = Rule.options
    .flatMap((rule) => {
      const count = totals.rules[rule]
      return count ? [auditRule(rule, count)] : []
    })
    .sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'error' ? -1 : 1))
  return groups.map((row) => ({
    ...row,
    rank: groups.findIndex((other) => row.severity === other.severity && row.count === other.count) + 1,
  }))
}
export const sampleGroups = { error: 3, warning: 11, info: 9 }
export function Delta({ value, positive = false }: { value: number; positive?: boolean }) {
  const { t, locale } = usePage()
  const formatted = value ? value.toLocaleString(locale, { signDisplay: 'always' }) : '±0'
  return (
    <span
      className={'audit-delta ' + (value === 0 ? 'neutral' : value > 0 === positive ? 'teal' : 'red')}
    >
      <span className="sr">{t('auChangeLabel', { delta: formatted })}</span>
      <span aria-hidden="true">
        {value ? (value > 0 ? '↗ ' : '↘ ') : ''}
        {formatted}
      </span>
    </span>
  )
}

export function exportAuditCsv(name: string, rows: (string | number | null)[][]) {
  downloadText(
    name + '.csv',
    '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n',
    'text/csv;charset=utf-8',
  )
}

export function IssueTable({
  rows,
  overview = false,
  report,
}: {
  rows: IssueRow[]
  overview?: boolean
  report?: AuditId | undefined
}) {
  const { site, t, openSite, locale } = usePage()
  const [picked, setPicked] = useState<string[]>([])
  const selected = rows.filter((row) => picked.includes(row.key))
  const changes = !report || rows.some((row) => row.delta !== undefined)
  const priority = (row: IssueRow) =>
    row.rank ? t('auRank', { rank: row.rank }) : row.priority ? t(row.priority) : '–'
  const choose = (row: IssueRow) =>
    openSite(site, '/audit', {
      ansicht: 'findings',
      report,
      rule: row.rule,
      auditExample: row.rule ? undefined : row.key,
    })
  const exportRows = () =>
    exportAuditCsv('audit-' + (report ?? 'alpenrad-example'), [
      [
        t('auIssue'),
        t('auSeverity'),
        t('auKind'),
        t('auPriority'),
        'URLs',
        ...(changes ? [t('auRunDelta')] : []),
      ],
      ...selected.map((row) => [
        t(row.title),
        t(level[row.severity]),
        t(row.kind),
        priority(row),
        row.count,
        ...(changes ? [row.delta ?? null] : []),
      ]),
    ])
  const columns: Column<IssueRow>[] = [
    {
      id: 'title',
      title: t('auIssue'),
      mobile: true,
      ...(overview ? {} : { sort: (row: IssueRow) => t(row.title) }),
      display: (row) => (
        <div className="audit-issue-link">
          {!overview && (
            <Check
              label={t('auSelect') + ' · ' + t(row.title)}
              checked={picked.includes(row.key)}
              hiddenLabel
              change={(on) => setPicked(on ? [...picked, row.key] : picked.filter((k) => k !== row.key))}
            />
          )}
          <span aria-hidden="true" className={'audit-dot ' + tones[row.severity]} />
          <Button variant="link" onClick={() => choose(row)}>
            <span className="sr">{t(level[row.severity])} · </span>
            {t(row.title)}
          </Button>
          {row.hidden && <Badge>{t('auLocalHidden')}</Badge>}
        </div>
      ),
    },
  ]
  if (!overview)
    columns.push({
      id: 'severity',
      title: t('auSeverity'),
      sort: (row) => ['error', 'warning', 'info'].indexOf(row.severity),
      display: (row) => t(level[row.severity]),
    })
  if (!overview || !changes)
    columns.push({
      id: 'kind',
      title: t('auKind'),
      ...(overview ? {} : { sort: (row: IssueRow) => t(row.kind) }),
      display: (row) => t(row.kind),
    })
  if (!overview)
    columns.push({
      id: 'priority',
      title: t('auPriority'),
      sort: (row) => row.rank ?? ['auHigh', 'auMedium', 'auLow'].indexOf(row.priority ?? ''),
      display: priority,
    })
  columns.push({
    id: 'count',
    title: 'URLs',
    mobile: true,
    numeric: true,
    ...(overview ? {} : { sort: (row: IssueRow) => row.count }),
    display: (row) => (
      <Button
        variant="link"
        aria-label={
          t('auAffectedUrls') + ' · ' + t(row.title) + ' · ' + row.count.toLocaleString(locale)
        }
        onClick={() =>
          openSite(site, '/audit', {
            ansicht: 'urls',
            report,
            rule: row.rule,
            filter: row.rule ? undefined : row.key,
          })
        }
      >
        {row.count.toLocaleString(locale)}
      </Button>
    ),
  })
  if (changes)
    columns.push({
      id: 'delta',
      title: t(report ? 'auDeltaShort' : 'auChange'),
      ...(overview ? {} : { sort: (row: IssueRow) => row.delta ?? 0 }),
      display: (row) => (row.delta === undefined ? '–' : <Delta value={row.delta} />),
    })
  return (
    <>
      <DataTable
        columns={columns}
        caption={t('findings')}
        identify={(row) => row.key}
        rows={rows}
        empty={<Notice title={t(overview ? 'noIssues' : 'auNoneGroup')} icon="done" tone="teal" />}
      />
      {selected.length > 0 && (
        <div className="toolbar audit-selection">
          <span role="status">{t('auSelected', { count: selected.length })}</span>
          <Button variant="ghost" onClick={() => setPicked([])}>
            {t('auClearSelection')}
          </Button>
          <Button icon="download" onClick={exportRows}>
            {t('auExportSelection')}
          </Button>
        </div>
      )}
    </>
  )
}

export function IssueIndex({ report }: { report?: AuditId }) {
  if (report) return <LiveIndex report={report} />
  return <IssueGroups rows={sampleIssues} />
}

function LiveIndex({ report }: { report: AuditId }) {
  const result = useInsights(report, { part: 'overview' })
  if (!result.data) return result.status
  const rows = auditGroups(result.data.totals)
  const prior = trendBaseline(result.data)
  return prior ? (
    <PriorGroups rows={rows} report={report} prior={prior.auditId} />
  ) : (
    <IssueGroups rows={rows} report={report} />
  )
}

export function PriorGroups({
  rows,
  report,
  prior,
  overview = false,
}: {
  rows: IssueRow[]
  report: AuditId
  prior: AuditId
  overview?: boolean
}) {
  const previous = useInsights(prior, { part: 'overview' })
  const rules = previous.data?.totals.rules
  const compared = rows.map((row) =>
    rules && row.rule ? { ...row, delta: row.count - (rules[row.rule] ?? 0) } : row,
  )
  return overview ? (
    <IssueTable rows={compared} report={report} overview />
  ) : (
    <IssueGroups rows={compared} report={report} />
  )
}

function IssueGroups({ rows, report }: { rows: IssueRow[]; report?: AuditId }) {
  const { t, site, search, openSite } = usePage()
  const selected = search.auditSeverity
  const { hidden } = useAuditPreferences()
  const [reveal, setReveal] = useState(false)
  const available = rows.filter((row) => !selected || row.severity === selected)
  const muted = available.filter((row) => row.rule && hidden.includes(row.rule))
  const shown = available.flatMap((row) =>
    !muted.includes(row) ? [row] : reveal ? [{ ...row, hidden: true }] : [],
  )
  const list: Level[] = report ? ['error', 'warning'] : ['error', 'warning', 'info']
  const count = (severity?: Level) =>
    report
      ? rows.filter((row) => !severity || row.severity === severity).length
      : severity
        ? sampleGroups[severity]
        : 23
  return (
    <Panel className="audit-table audit-groups">
      <div className="toolbar audit-chips" role="group" aria-label={t('auSeverity')}>
        {[undefined, ...list].map((severity) => (
          <Button
            variant="ghost"
            key={severity ?? 'all'}
            active={selected === severity}
            aria-pressed={selected === severity}
            onClick={() =>
              openSite(site, '/audit', { ansicht: 'findings', report, auditSeverity: severity })
            }
          >
            {severity ? t(levels[severity]) : t('auAll')} <span>{count(severity)}</span>
          </Button>
        ))}
        {report && muted.length > 0 && (
          <Button variant="link" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
            {t(reveal ? 'auHideHidden' : 'auShowHidden', { count: muted.length })}
          </Button>
        )}
      </div>
      <IssueTable key={selected ?? 'all'} rows={shown} report={report} />
      <div className="audit-foot sub">
        {report
          ? t('auRuleSummary')
          : t('auSampleCount', { shown: shown.length, total: count(selected) })}
      </div>
    </Panel>
  )
}

function PreviousOccurrence({ run, rule }: { run: Insight<'overview'>['prior'][number]; rule: Rule }) {
  const { t, site, openSite, locale } = usePage()
  const entry = useInsights(run.auditId, { part: 'overview' })
  if (!entry.data) return entry.status
  const count = entry.data.totals.rules[rule] ?? 0
  const label = t('auRulePeriod', { count, total: entry.data.totals.checked })
  if (!count) return label
  return (
    <Button
      variant="link"
      aria-label={t('auRuleHistoryOpen', { date: auditTime(run.checkedAt, locale) }) + ' · ' + label}
      onClick={() => openSite(site, '/audit', { ansicht: 'findings', report: run.auditId, rule })}
    >
      {label}
    </Button>
  )
}

export function UrlIssues({ rows, report }: { rows: IssueRow[]; report?: AuditId }) {
  const { t, openSite, site } = usePage()
  return (
    <Panel title={t('auUrlIssues') + ' · ' + rows.length} className="audit-url-issues">
      {rows.map((row) => (
        <Button
          key={row.key}
          variant="row"
          className="audit-url-issue"
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'findings',
              report,
              rule: row.rule,
              auditExample: row.rule ? undefined : row.key,
            })
          }
        >
          <span aria-hidden="true" className={'audit-dot ' + tones[row.severity]} />
          <span>
            {t(row.title)}
            <small>
              {t(level[row.severity])} · {t(row.kind)}
              {row.count > 0 && ' · ' + t('auUrlAffected', { count: row.count })}
            </small>
          </span>
          <Icon name="next" />
        </Button>
      ))}
      {!rows.length && <p className="audit-foot sub">{t(report ? 'auUrlNone' : 'auNoFindingHere')}</p>}
    </Panel>
  )
}

function PreviousDelta({ report, rule, current }: { report: AuditId; rule: Rule; current: number }) {
  const { t } = usePage()
  const data = useInsights(report, { part: 'overview' }).data
  return data ? (
    <>
      <Delta value={current - (data.totals.rules[rule] ?? 0)} />
      {t('auChange')}
    </>
  ) : null
}

function IssueHeading({
  row,
  run,
  actions,
  comparison,
}: {
  row: IssueRow
  run?: AuditSummary
  actions: ReactNode
  comparison?: ReactNode
}) {
  const { t, locale } = usePage()
  return (
    <DetailHeading
      parent={{
        name: t('findings'),
        label: t('auBackFindings'),
        to: { ansicht: 'findings', report: run?.auditId },
      }}
      title={t(row.title)}
      run={run}
      info={
        <>
          <Badge tone={tones[row.severity]}>{t(level[row.severity])}</Badge>
          {(row.rank || row.priority) && (
            <span className="audit-tag">
              {t('auPriority')}{' '}
              {row.rank ? t('auRank', { rank: row.rank }) : row.priority ? t(row.priority) : ''}
            </span>
          )}
          <span className="audit-tag">{t(row.kind)}</span>
          <span className="audit-tag">
            {row.count.toLocaleString(locale)} {row.count === 1 ? 'URL' : 'URLs'}
          </span>
          {row.delta !== undefined && (
            <>
              <Delta value={row.delta} />
              {t('auChange')}
            </>
          )}
          {comparison}
        </>
      }
      actions={actions}
    />
  )
}

export function RuleHeading({
  run,
  row,
  rule,
  actions,
}: {
  run: AuditSummary
  row: IssueRow
  rule: Rule
  actions: ReactNode
}) {
  const data = useInsights(run.auditId, { part: 'overview' }).data
  const prior = trendBaseline(data)
  const ranked = data && auditGroups(data.totals).find((group) => group.rule === rule)
  return (
    <IssueHeading
      row={ranked ?? row}
      run={run}
      actions={
        <>
          <RuleVisibility rule={rule} />
          {actions}
        </>
      }
      comparison={prior && <PreviousDelta current={row.count} rule={rule} report={prior.auditId} />}
    />
  )
}

function RuleActions({ report, rule }: { report: AuditId; rule: Rule }) {
  const { t, site, openSite, locale } = usePage()
  const data = useInsights(report, { part: 'overview' }).data
  const previous = data?.prior[0]
  return (
    <>
      {previous && (
        <div className="audit-explain-section actions">
          <Button
            variant="link"
            onClick={() =>
              openSite(site, '/audit', { ansicht: 'history', entry: previous.auditId, report, rule })
            }
          >
            {t('auCompare')}
          </Button>
        </div>
      )}
      {data && previous && trendBaseline(data) && (
        <div className="audit-explain-section">
          <h3>{t('auRuleOccurred')}</h3>
          <p className="sub">
            {t(previous.coverage === 'partial' ? 'auSelectionTrend' : 'auRuleTrendNote')}
          </p>
          <dl className="audit-rule-trend">
            {data.prior.map((run) => (
              <div key={run.auditId}>
                <dt>{auditTime(run.checkedAt, locale)}</dt>
                <dd>
                  <PreviousOccurrence run={run} rule={rule} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </>
  )
}

export function IssueExplanation({
  row,
  report,
  standalone = false,
  guide,
}: {
  guide?: ReactNode
  row: IssueRow
  report?: AuditId
  standalone?: boolean
}) {
  const { t } = usePage()
  return (
    <Panel
      className="audit-explanation"
      title={standalone ? t(row.title) : null}
      tools={standalone ? <Badge tone={tones[row.severity]}>{t(level[row.severity])}</Badge> : null}
    >
      <div className="audit-explain-section">
        <h3>{t('auWhat')}</h3>
        <p>
          {row.rule
            ? t(`auWhat_${row.rule}`, { count: thinContentWords, minimum: contentWordMinimum })
            : row.key === 'Meta'
              ? t('auExampleMetaWhat')
              : t(row.title) + ' · ' + t('auUrlAffected', { count: row.count })}
        </p>
      </div>
      <div className="audit-explain-section">
        <h3>{t('auWhy')}</h3>
        <p>{t(row.why)}</p>
      </div>
      <div className="audit-explain-section">
        <h3>{t('auFix')}</h3>
        {row.rule ? (
          <ol className="audit-repair">
            <li>{t(row.fix)}</li>
            <li>{t(row.rule === 'http_error' ? 'verifyLink' : 'auConfirmFix')}</li>
          </ol>
        ) : row.key === 'Meta' ? (
          <ol className="audit-repair">
            <li>{t('auMetaStep1')}</li>
            <li>{t('auMetaStep2')}</li>
            <li>{t('auMetaStep3')}</li>
          </ol>
        ) : (
          <p>{t(row.fix)}</p>
        )}
      </div>
      {guide}
      {row.rule && report && <RuleActions report={report} rule={row.rule} />}
    </Panel>
  )
}

export function SampleIssueDetails({
  issue,
  standalone = false,
}: {
  issue?: SampleIssue | undefined
  standalone?: boolean
}) {
  const { t, site, openSite, locale } = usePage()
  const [picked, setPicked] = useState<string[]>([])
  if (!issue) return <AuditUnavailable />
  const pages = sampleRows.filter((row) => issue.urls.includes(row.id))
  const selected = pages.filter((row) => picked.includes(row.id))
  const action = (
    <Button
      icon="download"
      onClick={() =>
        exportAuditCsv('alpenrad-example-' + issue.key, [
          [t('source'), t('auIssue'), 'URL', t('status'), t('auClicks')],
          ...(selected.length ? selected : pages).map((row) => [
            t('auSample'),
            t(issue.title),
            row.path,
            row.status,
            row.clicks,
          ]),
        ])
      }
    >
      {t(selected.length ? 'auExportSelection' : 'auExport')}
    </Button>
  )
  return (
    <>
      {!standalone && <IssueHeading row={issue} actions={action} />}
      <div className="audit-pair">
        <IssueExplanation
          row={issue}
          standalone={standalone}
          guide={
            <div className="audit-explain-section audit-example-selection sub">
              <AuditGuide
                sample
                key={locale + picked.join()}
                guide={[
                  t('auSample'),
                  t('auGuideTitle'),
                  t(issue.title),
                  t(issue.fix),
                  ...(selected.length ? selected : pages).map((row) => row.path),
                ].join('\n')}
              />
            </div>
          }
        />
        <Panel
          className="audit-table audit-example-affected"
          title={t('auAffectedUrls') + ' · ' + issue.count}
          tools={
            <Button
              variant="link"
              onClick={() => openSite(site, '/audit', { ansicht: 'urls', filter: issue.key })}
            >
              {t('auAffectedOpen')} <Icon name="next" />
            </Button>
          }
        >
          <DataTable
            caption={t('auAffectedUrls')}
            identify={(row) => row.id}
            rows={pages}
            empty={null}
            columns={[
              {
                id: 'url',
                title: 'URL',
                mobile: true,
                display: (row) => (
                  <div className="audit-issue-link">
                    <Check
                      label={t('auSelect') + ' · ' + row.path}
                      hiddenLabel
                      checked={picked.includes(row.id)}
                      change={(on) =>
                        setPicked(on ? [...picked, row.id] : picked.filter((id) => id !== row.id))
                      }
                    />
                    <Button
                      variant="link"
                      className="audit-url"
                      onClick={() =>
                        openSite(site, '/audit', {
                          ansicht: 'urls',
                          auditExample: row.id,
                          filter: issue.key,
                        })
                      }
                    >
                      <bdi>{row.path}</bdi>
                    </Button>
                  </div>
                ),
              },
              {
                id: 'status',
                title: t('status'),
                mobile: true,
                numeric: true,
                display: (row) =>
                  row.status >= 400 ? <Badge tone="red">{row.status}</Badge> : row.status,
              },
              {
                id: 'clicks',
                title: t('auClicks'),
                numeric: true,
                display: (row) => row.clicks.toLocaleString(locale),
              },
            ]}
          />
          <div className="audit-foot audit-example-selection sub">
            {selected.length ? (
              <>
                <span role="status">{t('auSelected', { count: selected.length })}</span>
                <Button variant="link" onClick={() => setPicked([])}>
                  {t('auClearSelection')}
                </Button>
              </>
            ) : (
              t('auSampleCount', { shown: pages.length, total: issue.count })
            )}
            {standalone && action}
          </div>
        </Panel>
      </div>
    </>
  )
}
