import { useState, type ReactNode } from 'react'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DetailHeading } from './audit-detail-layout.tsx'
import { AuditGuide } from './audit-guide.tsx'
import { RuleVisibility, useAuditPreferences } from './audit-preferences.tsx'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Field,
  Icon,
  Notice,
  Panel,
  Segments,
  Select,
  type Column,
} from '@crawlfoundry/ui'
import {
  Rule,
  descriptionRange,
  largeHtmlBytes,
  ruleCategory,
  ruleLevel,
  titleRange,
} from '@crawlfoundry/contracts/evidence'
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
  title_long: 'auWhy_title_long',
  title_short: 'auWhy_title_short',
  description_long: 'auWhy_description_long',
  description_short: 'auWhy_description_short',
  title_heading_same: 'auWhy_title_heading_same',
  text_encoding: 'auWhy_text_encoding',
  robots_nofollow: 'auWhy_robots_nofollow',
  canonical_missing: 'auWhy_canonical_missing',
  hreflang_invalid: 'auWhy_hreflang_invalid',
  hreflang_self: 'auWhy_hreflang_self',
  sitemap_noindex: 'auWhy_sitemap_noindex',
  sitemap_canonical: 'auWhy_sitemap_canonical',
  html_large: 'auWhy_html_large',
  link_broken: 'auWhy_link_broken',
  link_redirect: 'auWhy_link_redirect',
  link_noindex: 'auWhy_link_noindex',
  link_canonical: 'auWhy_link_canonical',
  link_nofollow: 'auWhy_link_nofollow',
  anchor_empty: 'auWhy_anchor_empty',
  anchor_generic: 'auWhy_anchor_generic',
  anchor_conflict: 'auWhy_anchor_conflict',
  link_body_missing: 'auWhy_link_body_missing',
  links_orphan: 'auWhy_links_orphan',
  links_weak: 'auWhy_links_weak',
  image_unsized: 'auWhy_image_unsized',
  mixed_content: 'auWhy_mixed_content',
  form_insecure: 'auWhy_form_insecure',
  link_script: 'auWhy_link_script',
  structured_fields: 'auWhy_structured_fields',
  structured_untyped: 'auWhy_structured_untyped',
} as const satisfies Record<Rule, Label>
const level = { error: 'issueError', warning: 'issueWarning', info: 'auHint' } as const
const levels = { error: 'errors', warning: 'warnings', info: 'auHints' } as const
const tones = { error: 'red', warning: 'amber', info: 'blue' } as const
const order: Level[] = ['error', 'warning', 'info']
export function auditRule(rule: Rule, count: number): IssueRow {
  return {
    key: rule,
    title: rule,
    why: why[rule],
    fix: advice(rule),
    // Notices are stored as warnings. The list groups them as review hints.
    severity: ruleLevel(rule),
    count,
    rule,
    kind: `auCat_${ruleCategory(rule)}`,
  }
}
export function auditGroups(totals: Insight<'overview'>['totals']) {
  const groups = Rule.options
    .flatMap((rule) => {
      const count = totals.rules[rule]
      return count ? [auditRule(rule, count)] : []
    })
    .sort((a, b) =>
      a.severity === b.severity
        ? b.count - a.count
        : order.indexOf(a.severity) - order.indexOf(b.severity),
    )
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
  // Rules of the previous run without a current finding.
  const gone = overview
    ? []
    : Rule.options.flatMap((rule) => {
        const before = rules?.[rule]
        return before && !rows.some((row) => row.rule === rule)
          ? [{ ...auditRule(rule, 0), delta: -before }]
          : []
      })
  return overview ? (
    <IssueTable rows={compared} report={report} overview />
  ) : (
    <IssueGroups rows={[...compared, ...gone]} report={report} />
  )
}

type Move = 'new' | 'up' | 'down' | 'same' | 'gone'
const moves: Move[] = ['new', 'up', 'down', 'same', 'gone']
function movement(row: IssueRow): Move | undefined {
  if (row.delta === undefined) return undefined
  if (!row.count) return 'gone'
  if (row.delta === row.count) return 'new'
  return row.delta > 0 ? 'up' : row.delta < 0 ? 'down' : 'same'
}

function IssueGroups({ rows, report }: { rows: IssueRow[]; report?: AuditId }) {
  const { t, site, search, openSite, locale } = usePage()
  const selected = search.auditSeverity
  const { hidden } = useAuditPreferences()
  const [reveal, setReveal] = useState(false)
  const [term, setTerm] = useState('')
  const [kind, setKind] = useState('')
  const [change, setChange] = useState<Move | ''>('')
  const [view, setView] = useState<'grouped' | 'table'>('grouped')
  const [copied, setCopied] = useState(false)
  const needle = term.trim().toLowerCase()
  const open = rows.filter((row) => row.count > 0)
  const gone = rows.filter((row) => !row.count)
  const matches = (row: IssueRow) =>
    (!selected || row.severity === selected) &&
    (!kind || row.kind === kind) &&
    (!change || movement(row) === change) &&
    (!needle ||
      [t(row.title), t(row.kind), t(row.fix), row.rule ?? row.key].some((text) =>
        text.toLowerCase().includes(needle),
      ))
  const available = open.filter(matches)
  const muted = available.filter((row) => row.rule && hidden.includes(row.rule))
  const shown = available.flatMap((row) =>
    !muted.includes(row) ? [row] : reveal ? [{ ...row, hidden: true }] : [],
  )
  const resolved = gone.filter(matches)
  const list: Level[] = report ? order : ['error', 'warning', 'info']
  const count = (severity?: Level) =>
    report
      ? open.filter((row) => !severity || row.severity === severity).length
      : severity
        ? sampleGroups[severity]
        : 23
  const categories = [...new Set(rows.map((row) => row.kind))]
  const compared = rows.some((row) => row.delta !== undefined)
  const urls = (row: IssueRow) =>
    openSite(site, '/audit', {
      ansicht: 'urls',
      report,
      rule: row.rule,
      filter: row.rule ? undefined : row.key,
    })
  const detail = (row: IssueRow) =>
    openSite(site, '/audit', {
      ansicht: 'findings',
      report,
      rule: row.rule,
      auditExample: row.rule ? undefined : row.key,
    })
  const brief = () =>
    [
      t('auAgentPrompt', { domain: site.domain }),
      ...shown.map(
        (row) =>
          [
            '- ' + t(row.title),
            t(level[row.severity]),
            t(row.kind),
            row.rule ?? row.key,
            t('auIssueUrls', { count: row.count }),
            ...(row.delta ? [row.delta.toLocaleString(locale, { signDisplay: 'always' })] : []),
          ].join(' · ') +
          '\n  ' +
          t(row.fix),
      ),
    ].join('\n')
  const copy = () => {
    if (!navigator.clipboard) return
    navigator.clipboard.writeText(brief()).then(
      () => setCopied(true),
      () => setCopied(false),
    )
  }
  const line = (row: IssueRow) => (
    <div key={row.key} className="toolbar audit-url-issue">
      <span aria-hidden="true" className={'audit-dot ' + tones[row.severity]} />
      <Button variant="link" className="audit-issue-title" onClick={() => detail(row)}>
        <span className="sr">{t(level[row.severity])} · </span>
        {t(row.title)}
        <small>{t(row.fix)}</small>
      </Button>
      {row.hidden && <Badge>{t('auLocalHidden')}</Badge>}
      {row.delta !== undefined && <Delta value={row.delta} />}
      <Button
        variant="link"
        aria-label={
          t('auAffectedUrls') + ' · ' + t(row.title) + ' · ' + row.count.toLocaleString(locale)
        }
        onClick={() => urls(row)}
      >
        {t('auIssueUrls', { count: row.count })}
      </Button>
      <span className="audit-tag">{t(row.kind)}</span>
      <Icon name="next" />
    </div>
  )
  return (
    <Panel
      className="audit-table audit-groups audit-url-issues"
      title={t('findings')}
      tools={
        <div className="toolbar">
          <Button icon="copy" onClick={copy} disabled={!shown.length}>
            {t(copied ? 'auAgentCopied' : 'auAgentCopy')}
          </Button>
          <Segments
            label={t('auIssueView')}
            value={view}
            options={[
              { value: 'grouped', label: t('auIssueGrouped') },
              { value: 'table', label: t('auIssueTable') },
            ]}
            change={setView}
          />
        </div>
      }
    >
      <div className="toolbar audit-controls">
        <div className="audit-search">
          <Field label={t('auIssueSearch')} value={term} change={setTerm} />
        </div>
        <Select
          label={t('auSeverity')}
          value={selected ?? ''}
          options={[
            { value: '', label: t('auIssueLevels') },
            ...list.map((severity) => ({
              value: severity,
              label: t(levels[severity]) + ' · ' + count(severity),
            })),
          ]}
          change={(value) =>
            openSite(site, '/audit', {
              ansicht: 'findings',
              report,
              auditSeverity: value || undefined,
            })
          }
        />
        {compared && (
          <Select
            label={t('auRunDelta')}
            value={change}
            options={[
              { value: '', label: t('auIssueMoves') },
              ...moves.map((value) => ({ value, label: t(`auIssueMove_${value}`) })),
            ]}
            change={setChange}
          />
        )}
        <Select
          label={t('auKind')}
          value={kind}
          options={[
            { value: '', label: t('auIssueCategories') },
            ...categories.map((value) => ({ value, label: t(value) })),
          ]}
          change={setKind}
        />
      </div>
      {report && muted.length > 0 && (
        <div className="toolbar audit-chips">
          <Button variant="link" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
            {t(reveal ? 'auHideHidden' : 'auShowHidden', { count: muted.length })}
          </Button>
        </div>
      )}
      {view === 'table' ? (
        <IssueTable
          key={selected ?? 'all'}
          rows={change === 'gone' ? resolved : shown}
          report={report}
        />
      ) : (
        <>
          {list.map((severity) => {
            const group = shown.filter((row) => row.severity === severity)
            return group.length ? (
              <section key={severity} aria-label={t(levels[severity])}>
                <h3 className="toolbar audit-chips">
                  <span aria-hidden="true" className={'audit-dot ' + tones[severity]} />
                  {t(levels[severity])} <span>{group.length}</span>
                </h3>
                {group.map(line)}
              </section>
            ) : null
          })}
          {!shown.length && !resolved.length && (
            <Notice title={t(rows.length ? 'auIssueEmpty' : 'noIssues')} icon="done" tone="teal" />
          )}
          {resolved.length > 0 && (
            <details open={change === 'gone'}>
              <summary className="toolbar audit-chips">
                {t('auIssueGone')} <span>{resolved.length}</span>
              </summary>
              {resolved.map(line)}
            </details>
          )}
        </>
      )}
      <div className="audit-foot sub">
        {report
          ? t('auIssueShown', { shown: shown.length, total: open.length }) + ' · ' + t('auRuleSummary')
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
            ? t(`auWhat_${row.rule}`, {
                count: thinContentWords,
                minimum: contentWordMinimum,
                titleMin: titleRange.min,
                titleMax: titleRange.max,
                descriptionMin: descriptionRange.min,
                descriptionMax: descriptionRange.max,
                bytes: largeHtmlBytes,
              })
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
