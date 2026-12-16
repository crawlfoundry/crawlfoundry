import { useState } from 'react'
import { AuditSelection } from './audit-selection.tsx'
import { ComparisonMode, LinkChanges } from './audit-link-changes.tsx'
import { Badge, Button, DataTable, Loading, Notice, Panel, Select } from '@crawlfoundry/ui'
import { AuditId } from '@crawlfoundry/contracts/access'
import { Cursor } from '@crawlfoundry/contracts/reader'
import type { RunInfo } from '@crawlfoundry/contracts/reader'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { usePage } from './context.ts'
import { useJobList, JobNavigation } from './job-list.tsx'
import { AuditRuns, auditTime } from './audit-runs.tsx'
import { AuditUnavailable, useAuditSearch, useInsights } from './audit-state.tsx'
import type { AuditInsights, StructureFilter } from '@crawlfoundry/contracts/audit-insights'
import type { Translate } from './messages.ts'
import { useSiteQuery } from './feature-state.tsx'
import { LoadProblem, useExpired } from './evidence.tsx'
import { RequestError } from './api.ts'

function SampleHistory() {
  const { t, site, openSite } = usePage()
  return (
    <Panel className="audit-table" title={t('auSampleHistory')}>
      <DataTable
        rows={[{ when: t('auSampleDateLong'), pages: 1284, findings: 23 }]}
        identify={(row) => row.when}
        caption={t('auCrawls')}
        empty={null}
        columns={[
          {
            id: 'date',
            title: t('checkedAt'),
            mobile: true,
            display: (r) => (
              <Button variant="link" onClick={() => openSite(site, '/audit')}>
                {r.when}
              </Button>
            ),
          },
          { id: 'state', title: t('status'), display: () => <Badge tone="teal">{t('full')}</Badge> },
          {
            id: 'pages',
            title: t('auditPages'),
            numeric: true,
            mobile: true,
            display: (r) => (
              <Button variant="link" onClick={() => openSite(site, '/audit', { ansicht: 'urls' })}>
                {r.pages}
              </Button>
            ),
          },
          {
            id: 'issues',
            title: t('findings'),
            numeric: true,
            mobile: true,
            display: (r) => (
              <Button variant="link" onClick={() => openSite(site, '/audit', { ansicht: 'findings' })}>
                {r.findings}
              </Button>
            ),
          },
        ]}
      />
      <div className="toolbar">
        <Badge tone="amber">{t('auSampleAborted')}</Badge>
        <p>{t('auSamplePartial')}</p>
      </div>
    </Panel>
  )
}

type Crawl = { id: AuditId; time: number }
function ChooseRuns({ runs }: { runs: Crawl[] }) {
  const { t, locale, site, openSite, search } = usePage()
  const options = runs.map((r, i) => ({
    value: r.id,
    label: auditTime(r.time, locale) + ' · ' + (runs.length - i),
  }))
  const [before, setBefore] = useState(options[1]?.value)
  const [after, setAfter] = useState(options[0]?.value)
  const start = runs.find((r) => r.id === before)
  const end = runs.find((r) => r.id === after)
  const canCompare = start && end && start.time < end.time
  if (!start || !end) return null
  return (
    <Panel title={t('auCompare')}>
      <div className="toolbar">
        <span>{t('auBefore')}</span>
        <Select label={t('auBefore')} value={start.id} options={options} change={setBefore} />
        <span>{t('auAfter')}</span>
        <Select label={t('auAfter')} value={end.id} options={options} change={setAfter} />
        <Button
          icon="history"
          disabled={!canCompare}
          onClick={() =>
            openSite(site, '/audit', {
              ansicht: 'history',
              entry: start.id,
              report: end.id,
              position: search.position,
            })
          }
        >
          {t('auCompare')}
        </Button>
      </div>
      <div className="audit-foot sub">{t(canCompare ? 'auCompareHint' : 'auRunOrder')}</div>
    </Panel>
  )
}

type Totals = Extract<AuditInsights, { part: 'overview' }>['totals']
type Metric = {
  key: Exclude<(typeof StructureFilter)['options'][number], 'all'>
  label: Parameters<Translate>[0]
  value: (x: Totals) => number | undefined
  total?: (x: Totals) => number | undefined
}
// Without measured pages there is no basis for markup counts. Unchecked pages stay visible.
const measured = (value: (x: Totals) => number | undefined) => (x: Totals) =>
  x.measured > 0 ? value(x) : undefined
const metrics: Metric[] = [
  { key: 'with', label: 'auWith', value: measured((x) => x.withMarkup), total: (x) => x.measured },
  { key: 'without', label: 'auWithout', value: measured((x) => x.measured - x.withMarkup) },
  { key: 'attention', label: 'auAttention', value: measured((x) => x.attention) },
  {
    key: 'fields',
    label: 'auFieldFilter',
    value: measured((x) => (x.fieldCoverage ? (x.fieldNotices ?? 0) : undefined)),
    total: (x) => x.fieldCoverage || undefined,
  },
  {
    key: 'unmeasured',
    label: 'auNotChecked',
    value: (x) => x.checked - x.measured,
    total: (x) => x.checked,
  },
]
// Mirrors the conservative reader comparison: prefix lists are stored only as counts,
// so any crawl limit and any import without a provable shared selection blocks deltas.
const sameScope = (a: RunInfo, b: RunInfo) =>
  a.ruleVersion !== null &&
  a.normalization !== null &&
  a.ruleVersion === b.ruleVersion &&
  a.normalization === b.normalization &&
  a.summary.domain === b.summary.domain &&
  a.summary.publicHttps === b.summary.publicHttps &&
  a.summary.source === b.summary.source &&
  a.summary.source !== 'export' &&
  a.summary.pageLimit === b.summary.pageLimit &&
  a.summary.coverage === 'complete' &&
  b.summary.coverage === 'complete' &&
  !a.summary.crawlLimits &&
  !b.summary.crawlLimits &&
  !a.summary.renderFallback &&
  !b.summary.renderFallback
const markupShare = (x: Totals) => (x.measured > 0 ? x.withMarkup / x.measured : null)

function MarkupTrend({ before, after }: { before: RunInfo; after: RunInfo }) {
  const { t } = usePage()
  const [open, setOpen] = useState(false)
  return (
    <details className="audit-foot audit-markup-trend" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('auMarkupTrend')}</summary>
      {open && <MarkupTable before={before} after={after} />}
    </details>
  )
}

function MarkupTable({ before, after }: { before: RunInfo; after: RunInfo }) {
  const { t, locale, site, openSite } = usePage()
  const earlier = useInsights(before.summary.auditId, { part: 'overview' })
  const later = useInsights(after.summary.auditId, { part: 'overview' })
  if (!earlier.data) return earlier.status
  if (!later.data) return later.status
  const runs = [
    { summary: before.summary, totals: earlier.data.totals, run: t('auRunA') },
    { summary: after.summary, totals: later.data.totals, run: t('auRunB') },
  ] as const
  type Run = (typeof runs)[number]
  const scoped = sameScope(before, after)
  const based = runs.every((r) => r.totals.measured > 0)
  const signed = (value: number) =>
    value.toLocaleString(locale, { signDisplay: 'exceptZero', maximumFractionDigits: 1 })
  const label = (r: Run) =>
    t('auMarkupRun', { run: r.run, date: auditTime(r.summary.checkedAt, locale) })
  const text = (metric: Metric, totals: Totals, value: number) => {
    const total = metric.total?.(totals)
    if (total === undefined) return value.toLocaleString(locale)
    const part = metric.key === 'with' ? markupShare(totals) : null
    return part === null
      ? t('auFieldShare', { count: value, total })
      : t('auMarkupShare', {
          count: value,
          total,
          share: part.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }),
        })
  }
  const cell = (metric: Metric, r: Run) => {
    const value = metric.value(r.totals)
    if (value === undefined) return <span className="sub">{t('auMarkupMissing')}</span>
    const shown = text(metric, r.totals, value)
    return (
      <Button
        variant="link"
        aria-label={t('auMarkupOpen', { metric: t(metric.label), run: label(r), value: shown })}
        onClick={() =>
          openSite(site, '/audit', { ansicht: 'daten', report: r.summary.auditId, filter: metric.key })
        }
      >
        {shown}
      </Button>
    )
  }
  const change = (metric: Metric) => {
    const [a, b] = [runs[0].totals, runs[1].totals]
    if (!scoped || !based) return '–'
    if (metric.key === 'with') {
      const from = markupShare(a),
        to = markupShare(b)
      if (from === null || to === null) return '–'
      return t('auMarkupPoints', { value: signed(Math.round((to - from) * 1000) / 10) })
    }
    if (metric.key === 'fields' && (a.fieldLimited || b.fieldLimited)) return '–'
    const from = metric.value(a),
      to = metric.value(b)
    return from === undefined || to === undefined ? '–' : signed(to - from)
  }
  return (
    <div className="stack compact">
      <p className="sub">{t('auMarkupIntro')}</p>
      <DataTable
        caption={t('auMarkupTrend')}
        rows={metrics}
        identify={(metric) => metric.key}
        empty={null}
        columns={[
          { id: 'metric', title: t('auMarkupMetric'), mobile: true, display: (m) => t(m.label) },
          { id: 'before', title: label(runs[0]), mobile: true, display: (m) => cell(m, runs[0]) },
          { id: 'after', title: label(runs[1]), mobile: true, display: (m) => cell(m, runs[1]) },
          { id: 'change', title: t('auMarkupChange'), numeric: true, display: change },
        ]}
      />
      <ul className="sub">
        <li>{t('auMarkupBasis')}</li>
        {!scoped && <li>{t('auMarkupScope')}</li>}
        {!based && <li>{t('auMarkupNoBase')}</li>}
        {runs.map((r) =>
          r.totals.fieldLimited ? (
            <li key={r.summary.auditId}>
              {t('auMarkupFieldLimited', { run: label(r), count: r.totals.fieldLimited })}
            </li>
          ) : null,
        )}
      </ul>
    </div>
  )
}

function Comparison({ before, after }: { before: AuditId; after: AuditId }) {
  const { t, locale, client, site, openSite, search } = usePage()
  const update = useAuditSearch()
  const filter = Rule.optional().safeParse(search.rule)
  const valid = filter.success && Cursor.optional().safeParse(search.cursor).success
  const query = useSiteQuery(
    ['audit-compare', before, after, search.cursor, search.rule],
    (signal) =>
      client.compareAudits(before, after, { rule: filter.data, cursor: search.cursor }, signal),
    valid,
  )
  const data = query.data
  const expired = useExpired(
    Math.min(data?.before.expiresAt ?? Infinity, data?.after.expiresAt ?? Infinity),
  )
  const reset = () => openSite(site, '/audit', { ansicht: 'history', position: search.position })
  if (!valid) return <AuditUnavailable />
  return (
    <Panel
      title={t('auComparison')}
      tools={
        <Button variant="link" icon="left" onClick={reset}>
          {t('auComparisonSwap')}
        </Button>
      }
      className="audit-table audit-comparison"
    >
      <div className="toolbar">
        <Select
          label={t('selectRule')}
          value={search.rule ?? ''}
          options={[
            { value: '', label: t('allRules') },
            ...Rule.options.map((value) => ({ value, label: t(value) })),
          ]}
          change={(rule) => update({ rule: rule || undefined })}
        />
        {search.cursor && (
          <Button onClick={() => update({ cursor: undefined })}>{t('firstPage')}</Button>
        )}
      </div>
      {expired || query.isError ? (
        <LoadProblem
          error={expired ? new RequestError('detail_expired') : query.error}
          retry={() => {
            query.refetch().catch(() => undefined)
          }}
        />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : (
        <>
          <AuditSelection before={data.before.summary} after={data.after.summary} />
          <MarkupTrend key={before + '/' + after} before={data.before} after={data.after} />
          <div className="audit-foot sub">
            {auditTime(data.before.summary.checkedAt, locale)} →{' '}
            {auditTime(data.after.summary.checkedAt, locale)} ·{' '}
            {t('auFindingCount', { count: data.total })}
          </div>
          <DataTable
            caption={t('auComparison')}
            rows={data.changes}
            empty={<Notice title={t('auNoChanges')} />}
            identify={(row) =>
              [row.before?.urlId, row.after?.urlId, row.before?.rule, row.after?.rule].join('/')
            }
            columns={[
              {
                id: 'path',
                title: 'URL',
                mobile: true,
                display: (row) => <bdi>{row.after?.path ?? row.before?.path}</bdi>,
              },
              {
                id: 'rule',
                title: t('auIssue'),
                mobile: true,
                display: (row) =>
                  row.after ? t(row.after.rule) : row.before ? t(row.before.rule) : '–',
              },
              {
                id: 'previous',
                title: t('auRunA'),
                display: (row) =>
                  row.before ? (
                    <Button
                      variant="link"
                      onClick={() =>
                        openSite(site, '/audit', {
                          ansicht: 'urls',
                          report: before,
                          url: row.before?.urlId,
                        })
                      }
                    >
                      {t('auTarget')}
                    </Button>
                  ) : (
                    '–'
                  ),
              },
              {
                id: 'after',
                title: t('auRunB'),
                display: (row) =>
                  row.after ? (
                    <Button
                      variant="link"
                      onClick={() =>
                        openSite(site, '/audit', {
                          ansicht: 'urls',
                          report: after,
                          url: row.after?.urlId,
                        })
                      }
                    >
                      {t('auTarget')}
                    </Button>
                  ) : (
                    '–'
                  ),
              },
              {
                id: 'state',
                title: t('status'),
                mobile: true,
                display: (row) => (
                  <Badge
                    tone={
                      row.state === 'fixed'
                        ? 'teal'
                        : row.state === 'new'
                          ? 'red'
                          : row.state === 'changed'
                            ? 'amber'
                            : 'neutral'
                    }
                  >
                    {t(
                      row.state === 'new'
                        ? 'auChangeNew'
                        : row.state === 'changed'
                          ? 'auChangeChanged'
                          : row.state,
                    )}
                  </Badge>
                ),
              },
            ]}
          />
          <div className="toolbar">
            <span className="sub">{t('auComparedDetail')}</span>
            {data.nextCursor && (
              <Button onClick={() => update({ cursor: data.nextCursor ?? undefined })}>
                {t('next')}
              </Button>
            )}
          </div>
        </>
      )}
    </Panel>
  )
}

export function AuditHistory({ sample }: { sample: boolean }) {
  const { site, t, search } = usePage()
  const jobs = useJobList(!sample)
  if (sample) return <SampleHistory />
  const selected = search.entry !== undefined
  const before = AuditId.safeParse(search.entry),
    after = AuditId.safeParse(search.report)
  const runs = new Map<AuditId, number>()
  for (const job of [...site.operations, ...jobs.rows])
    if (job.status === 'completed' && job.auditId) runs.set(job.auditId, job.createdAt)
  const choices = [...runs].map(([id, time]) => ({ id, time })).sort((a, b) => b.time - a.time)
  return (
    <>
      {selected ? (
        before.success && after.success ? (
          <>
            <ComparisonMode />
            {search.auditLens === 'links' ? (
              <LinkChanges before={before.data} after={after.data} />
            ) : (
              <Comparison before={before.data} after={after.data} />
            )}
          </>
        ) : (
          <AuditUnavailable />
        )
      ) : choices.length >= 2 ? (
        <ChooseRuns key={choices.map((c) => c.id).join('/')} runs={choices} />
      ) : null}
      <Panel className="table-panel audit-table audit-runs" title={t('auAuditHistory')}>
        {jobs.status ?? (
          <>
            <AuditRuns rows={jobs.rows} paged={jobs.paged} />
            <JobNavigation list={jobs} />
          </>
        )}
        {!selected && choices.length < 2 && <p className="audit-foot sub">{t('auRunHint')}</p>}
      </Panel>
    </>
  )
}
