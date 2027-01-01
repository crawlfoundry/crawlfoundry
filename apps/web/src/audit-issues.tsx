import { useState, type ReactNode } from 'react'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import { DetailHeading } from './audit-detail-layout.tsx'
import { RuleExceptions, useExceptions } from './audit-exceptions.tsx'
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
import { Rule } from '@crawlfoundry/contracts/evidence'
import { ruleLimits } from '@crawlfoundry/contracts/audit-export'
import type { AuditId } from '@crawlfoundry/contracts/access'
import {
  fileRule,
  findingDelta,
  findingMove,
  FindingMove,
  goneRules,
  rankRules,
  unpairedFindings,
} from '@crawlfoundry/contracts/audit-stats'
import { useAuditStats } from './audit-statistics-data.tsx'
import { usePage } from './context.ts'
import { trendBaseline, useInsights, type Insight } from './audit-state.tsx'
import { csvCell, downloadText } from './delimited.ts'
import { auditTime } from './audit-time.ts'
import { RepeatedNote, useRepeatedLinks } from './audit-repeated-links.tsx'
import { type Level, type IssueRow, auditRule } from './audit-rule.ts'

const level = { error: 'issueError', warning: 'issueWarning', info: 'auHint' } as const
const levels = { error: 'errors', warning: 'warnings', info: 'auHints' } as const
const tones = { error: 'red', warning: 'amber', info: 'blue' } as const
const order: Level[] = ['error', 'warning', 'info']
export const auditGroups = (totals: Insight<'overview'>['totals']) =>
  rankRules(totals.rules).map(({ rule, count, rank }) => ({ ...auditRule(rule, count), rank }))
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

export function auditCsv(rows: (string | number | null)[][]) {
  return '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

export function exportAuditCsv(name: string, rows: (string | number | null)[][]) {
  downloadText(name + '.csv', auditCsv(rows), 'text/csv;charset=utf-8')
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
    })
  const exportRows = () =>
    exportAuditCsv('audit-' + (report ?? 'latest'), [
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
  const { t } = usePage()
  const pair = useAuditStats({ part: 'compare', before: prior, after: report }).data
  const rules = pair?.before.stats?.rules
  const changes = pair?.pages
  const gap = pair && changes && unpairedFindings(pair)
  const difference = (row: IssueRow) => {
    const delta = rules && findingDelta(row.rule, rules[row.rule] ?? 0, row.count, changes)
    return delta === undefined ? row : { ...row, delta }
  }
  const compared = rows.map(difference)
  const gone =
    overview || !rules
      ? []
      : goneRules(Object.fromEntries(rows.map((row) => [row.rule, row.count])), rules)
          .map(({ rule }) => difference(auditRule(rule, 0)))
          .filter((row) => row.delta !== undefined)
  if (gap?.before && !compared.length && !gone.length)
    return <p className="audit-foot sub">{t('axUnpaired', gap)}</p>
  return overview ? (
    <IssueTable rows={compared} report={report} overview />
  ) : (
    <>
      {gap && (gap.before > 0 || gap.after > 0) && (
        <p className="audit-foot sub">{t('axUnpaired', gap)}</p>
      )}
      <IssueGroups rows={[...compared, ...gone]} report={report} />
    </>
  )
}

const movement = (row: IssueRow) =>
  row.delta === undefined ? undefined : findingMove(row.count, row.delta)

function IssueGroups({ rows, report }: { rows: IssueRow[]; report: AuditId }) {
  const { t, site, search, openSite, locale } = usePage()
  const selected = search.auditSeverity
  const { accepted } = useExceptions()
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
  const [change, setChange] = useState<FindingMove | ''>('')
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
      [t(row.title), t(row.kind), t(row.fix), row.rule].some((text) =>
        text.toLowerCase().includes(needle),
      ))
  const available = open.filter(matches)
  const muted = available.filter((row) => accepted.includes(row.rule))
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
    })
  const detail = (row: IssueRow) =>
    openSite(site, '/audit', {
      ansicht: 'findings',
      report,
      rule: row.rule,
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
            row.rule,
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
              ...FindingMove.options.map((value) => ({ value, label: t(`auIssueMove_${value}`) })),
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
  const entry = useAuditStats({ part: 'run', auditId: run.auditId })
  if (!entry.data) return entry.status
  const { stats } = entry.data.run
  if (!stats || (fileRule(rule) && !stats.assets?.checked)) return '–'
  const count = stats.rules[rule] ?? 0
  const label = t('auRulePeriod', { count, total: stats.checked })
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

function PreviousDelta({ before, after, row }: { before: AuditId; after: AuditId; row: IssueRow }) {
  const pair = useAuditStats({ part: 'compare', before, after }).data
  const rules = pair?.before.stats?.rules
  const delta = rules && findingDelta(row.rule, rules[row.rule] ?? 0, row.count, pair?.pages)
  return delta === undefined ? '–' : <Delta value={delta} />
}

function IssueHeading({
  row,
  run,
  actions,
  main,
}: {
  row: IssueRow
  run?: AuditSummary
  actions: ReactNode
  main?: ReactNode
}) {
  const { t } = usePage()
  return (
    <DetailHeading
      parent={{
        name: t('findings'),
        to: { ansicht: 'findings', report: run?.auditId },
      }}
      title={t(row.title)}
      run={run}
      actions={actions}
      main={main}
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
  main,
  facts,
}: {
  run: AuditSummary
  row: IssueRow
  rule: Rule
  actions: ReactNode
  main?: ReactNode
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
        main={main}
        actions={
          <>
            <RuleExceptions rule={rule} />
            {actions}
          </>
        }
      />
      {facts?.(
        ranked ?? row,
        prior && <PreviousDelta before={prior.auditId} after={run.auditId} row={ranked ?? row} />,
      )}
    </>
  )
}

// The same rule in the earlier runs, below its pages.
export function RuleHistory({ report, rule }: { report: AuditId; rule: Rule }) {
  const { t, site, openSite, locale } = usePage()
  const data = useInsights(report, { part: 'overview' }).data
  const previous = data?.prior[0]
  if (!data || !previous) return null
  const comparable = !!trendBaseline(data)
  return (
    <Panel
      className="af-board"
      title={t('auRuleOccurred')}
      tools={
        <Button
          icon="compare"
          onClick={() =>
            openSite(site, '/audit', { ansicht: 'vergleich', entry: previous.auditId, report, rule })
          }
        >
          {t('auCompare')}
        </Button>
      }
    >
      {comparable ? (
        <dl
          className="audit-rule-trend"
          title={t(previous.coverage === 'partial' ? 'auSelectionTrend' : 'auRuleTrendNote')}
        >
          {data.prior.map((run) => (
            <div key={run.auditId}>
              <dt>{auditTime(run.checkedAt, locale)}</dt>
              <dd>
                <PreviousOccurrence run={run} rule={rule} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="audit-rule-trend sub">{t('fdWhyPages')}</p>
      )}
    </Panel>
  )
}

export function IssueExplanation({
  row,
  standalone = false,
  guide,
  facts,
}: {
  guide?: ReactNode
  facts?: ReactNode
  row: IssueRow
  standalone?: boolean
}) {
  const { t } = usePage()
  return (
    <Panel
      className={'audit-explanation' + (standalone ? '' : ' af-board')}
      title={t(standalone ? row.title : 'fdNext')}
      tools={standalone ? <Badge tone={tones[row.severity]}>{t(level[row.severity])}</Badge> : null}
    >
      <div className="audit-explain-section audit-explain-core">
        <h3>{t('auFix')}</h3>
        {row.rule ? (
          <ol>
            <li>
              <b>1</b>
              <span>{t(row.fix)}</span>
            </li>
            <li>
              <b>2</b>
              <span>{t(row.rule === 'http_error' ? 'verifyLink' : 'fdCheckAgain')}</span>
            </li>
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
      <div className="audit-explain-section audit-explain-core">
        <h3>{t('auWhat')}</h3>
        <p>
          {row.rule
            ? t(`auWhat_${row.rule}`, ruleLimits)
            : t(row.title) + ' · ' + t('auUrlAffected', { count: row.count })}
        </p>
      </div>
      <div className="audit-explain-section audit-explain-core">
        <h3>{t('auWhy')}</h3>
        <p>{t(row.why)}</p>
      </div>
      {facts}
      {guide}
    </Panel>
  )
}
