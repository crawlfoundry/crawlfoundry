import { useState, type ReactNode } from 'react'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DetailHeading } from './audit-detail-layout.tsx'
import { RuleVisibility, useAuditPreferences } from './audit-preferences.tsx'
import {
  Badge,
  Button,
  Check,
  DataTable,
  Field,
  Icon,
  Panel,
  Segments,
  Select,
  type Column,
  State,
} from '@crawlfoundry/ui'
import {
  Rule,
  descriptionRange,
  largeHtmlBytes,
  deepClicks,
  largeDomElements,
  ruleCategory,
  ruleLevel,
  shortContentWords,
  slowResponseMs,
  titleRange,
} from '@crawlfoundry/contracts/evidence'
import { contentWordMinimum, thinContentWords } from '@crawlfoundry/contracts/page-relations'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { Label } from './messages.ts'
import { usePage, type Search } from './context.ts'
import { trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { advice } from './evidence.tsx'
import { csvCell, downloadText } from './delimited.ts'
import { auditTime } from './audit-runs.tsx'
import { RepeatedNote, useRepeatedLinks } from './audit-repeated-links.tsx'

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
  hsts_missing: 'auWhy_hsts_missing',
  security_headers: 'auWhy_security_headers',
  response_slow: 'auWhy_response_slow',
  response_very_slow: 'auWhy_response_very_slow',
  viewport_missing: 'auWhy_viewport_missing',
  sitemap_missing: 'auWhy_sitemap_missing',
  links_dead_end: 'auWhy_links_dead_end',
  content_short: 'auWhy_content_short',
  content_script_only: 'auWhy_content_script_only',
  external_link_broken: 'auWhy_external_link_broken',
  external_link_redirect: 'auWhy_external_link_redirect',
  external_link_insecure: 'auWhy_external_link_insecure',
  external_anchor_empty: 'auWhy_external_anchor_empty',
  link_environment: 'auWhy_link_environment',
  link_redirect_broken: 'auWhy_link_redirect_broken',
  link_self: 'auWhy_link_self',
  links_navigation_only: 'auWhy_links_navigation_only',
  depth_high: 'auWhy_depth_high',
  sitemap_redirect: 'auWhy_sitemap_redirect',
  sitemap_error: 'auWhy_sitemap_error',
  sitemap_blocked: 'auWhy_sitemap_blocked',
  sitemap_unreadable: 'auWhy_sitemap_unreadable',
  hreflang_duplicate: 'auWhy_hreflang_duplicate',
  hreflang_default: 'auWhy_hreflang_default',
  hreflang_canonical: 'auWhy_hreflang_canonical',
  dom_large: 'auWhy_dom_large',
  rendered_content_delta: 'auWhy_rendered_content_delta',
  rendered_metadata_delta: 'auWhy_rendered_metadata_delta',
  rendered_links_delta: 'auWhy_rendered_links_delta',
  render_script_error: 'auWhy_render_script_error',
  render_resource_blocked: 'auWhy_render_resource_blocked',
  http_redirect_missing: 'auWhy_http_redirect_missing',
  http_redirect_temporary: 'auWhy_http_redirect_temporary',
  link_http_internal: 'auWhy_link_http_internal',
  device_content_delta: 'auWhy_device_content_delta',
  device_metadata_delta: 'auWhy_device_metadata_delta',
  device_structured_missing: 'auWhy_device_structured_missing',
  device_links_missing: 'auWhy_device_links_missing',
  mobile_alternate_invalid: 'auWhy_mobile_alternate_invalid',
  viewport_fixed: 'auWhy_viewport_fixed',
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
  const repeated = useRepeatedLinks(report)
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
          <RepeatedNote links={repeated} rule={row.rule} />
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
        empty={<State kind="success" title={t(overview ? 'noIssues' : 'auNoneGroup')} />}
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

export function IssueIndex({ report }: { report: AuditId }) {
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

function IssueGroups({ rows, report }: { rows: IssueRow[]; report: AuditId }) {
  const { t, site, search, openSite, locale } = usePage()
  const selected = search.auditSeverity
  const { hidden } = useAuditPreferences()
  const [reveal, setReveal] = useState(false)
  const [term, setTerm] = useState('')
  // The category lives in the address, so statistics can link straight to it.
  const kind = search.filter ? 'auCat_' + search.filter : ''
  const setKind = (value: string) =>
    openSite(site, '/audit', {
      ansicht: 'findings',
      report,
      auditSeverity: selected,
      filter: value ? value.replace(/^auCat_/, '') : undefined,
    })
  const repeated = useRepeatedLinks(report)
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
  const count = (severity?: Level) => open.filter((row) => !severity || row.severity === severity).length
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
      <RepeatedNote links={repeated} rule={row.rule} />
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
    <Panel className="audit-table audit-groups audit-url-issues">
      <div className="toolbar audit-controls audit-filterbar">
        <Select
          label={t('selectRule')}
          value=""
          options={[
            { value: '', label: t('allRules') },
            ...Rule.options.map((value) => ({ value, label: t(value) })),
          ]}
          change={(rule) => rule && openSite(site, '/audit', { ansicht: 'findings', report, rule })}
        />
        <div className="audit-search">
          <Field label={t('auIssueSearch')} value={term} change={setTerm} />
        </div>
        <Select
          label={t('auSeverity')}
          value={selected ?? ''}
          options={[
            { value: '', label: t('auIssueLevels') },
            ...order.map((severity) => ({
              value: severity,
              label: t(levels[severity]) + ' · ' + count(severity),
            })),
          ]}
          change={(value) =>
            openSite(site, '/audit', {
              ansicht: 'findings',
              report,
              auditSeverity: value || undefined,
              filter: search.filter,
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
        <div className="toolbar audit-filterbar-end">
          <Segments
            label={t('auIssueView')}
            value={view}
            options={[
              { value: 'grouped', label: t('auIssueGrouped') },
              { value: 'table', label: t('auIssueTable') },
            ]}
            change={setView}
          />
          <Button icon="copy" title={t('auAgentCopy')} onClick={copy} disabled={!shown.length}>
            {t(copied ? 'auAgentCopied' : 'auCopy')}
          </Button>
        </div>
      </div>
      {muted.length > 0 && (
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
          {order.map((severity) => {
            const group = shown.filter((row) => row.severity === severity)
            return group.length ? (
              <section
                key={severity}
                aria-label={t(levels[severity])}
                className={'audit-sev ' + tones[severity]}
              >
                <h3 className="toolbar audit-chips">
                  <span aria-hidden="true" className={'audit-dot ' + tones[severity]} />
                  {t(levels[severity])} <span>{group.length}</span>
                </h3>
                {group.map(line)}
              </section>
            ) : null
          })}
          {!shown.length && !resolved.length && (
            <State kind="success" title={t(rows.length ? 'auIssueEmpty' : 'noIssues')} />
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
        {t('auIssueShown', { shown: shown.length, total: open.length })}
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

function IssueHeading({ row, run, actions }: { row: IssueRow; run?: AuditSummary; actions: ReactNode }) {
  const { t } = usePage()
  return (
    <DetailHeading
      parent={{
        name: t('findings'),
        label: t('auBackFindings'),
        to: { ansicht: 'findings', report: run?.auditId },
      }}
      title={t(row.title)}
      run={run}
      actions={actions}
    />
  )
}

// Level, priority, type, extent and change of one rule, as the first row of its explanation.
export function IssueFacts({ row, comparison }: { row: IssueRow; comparison?: ReactNode }) {
  const { t, locale } = usePage()
  return (
    <dl className="audit-rule-facts">
      <div>
        <dt>{t('auSeverity')}</dt>
        <dd>
          <Badge tone={tones[row.severity]}>{t(level[row.severity])}</Badge>
        </dd>
      </div>
      {(row.rank || row.priority) && (
        <div>
          <dt>{t('auPriority')}</dt>
          <dd>{row.rank ? t('auRank', { rank: row.rank }) : row.priority ? t(row.priority) : ''}</dd>
        </div>
      )}
      <div>
        <dt>{t('auKind')}</dt>
        <dd>{t(row.kind)}</dd>
      </div>
      <div>
        <dt>{t('auAffectedUrls')}</dt>
        <dd>{row.count.toLocaleString(locale)}</dd>
      </div>
      {(row.delta !== undefined || comparison) && (
        <div>
          <dt>{t('auChange')}</dt>
          <dd>{row.delta !== undefined ? <Delta value={row.delta} /> : comparison}</dd>
        </div>
      )}
    </dl>
  )
}

export function RuleHeading({
  run,
  row,
  rule,
  actions,
  facts,
}: {
  run: AuditSummary
  row: IssueRow
  rule: Rule
  actions: ReactNode
  // Hands the ranked row and the change since the last run to the page body.
  facts?: (row: IssueRow, comparison: ReactNode) => ReactNode
}) {
  const data = useInsights(run.auditId, { part: 'overview' }).data
  const prior = trendBaseline(data)
  const ranked = data && auditGroups(data.totals).find((group) => group.rule === rule)
  return (
    <>
      <IssueHeading
        row={ranked ?? row}
        run={run}
        actions={
          <>
            <RuleVisibility rule={rule} />
            {actions}
          </>
        }
      />
      {facts?.(
        ranked ?? row,
        prior && <PreviousDelta current={row.count} rule={rule} report={prior.auditId} />,
      )}
    </>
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
  facts,
}: {
  guide?: ReactNode
  facts?: ReactNode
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
      {facts}
      <div className="audit-explain-section audit-explain-core">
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
                slowMs: slowResponseMs.warning,
                verySlowMs: slowResponseMs.error,
                shortWords: shortContentWords,
                clicks: deepClicks,
                elements: largeDomElements,
              })
            : row.key === 'Meta'
              ? t('auExampleMetaWhat')
              : t(row.title) + ' · ' + t('auUrlAffected', { count: row.count })}
        </p>
      </div>
      <div className="audit-explain-section audit-explain-core">
        <h3>{t('auWhy')}</h3>
        <p>{t(row.why)}</p>
      </div>
      <div className="audit-explain-section audit-explain-core">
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
