import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Notice,
  Panel,
  Segments,
  Select,
  State,
} from '@crawlfoundry/ui'
import { LoadProblem } from './evidence.tsx'
import { RequestError } from './api.ts'
import { AuditId } from '@crawlfoundry/contracts/access'
import {
  ChangeState,
  comparedFindings,
  runHealth,
  ruleChangeLimit,
  type RunDetail,
  type RunPoint,
  type RunStats,
} from '@crawlfoundry/contracts/audit-stats'
import { Rule } from '@crawlfoundry/contracts/evidence'
import { usePage, type Search } from './context.ts'
import { runEnd } from './audit-crawl.tsx'
import type { Label } from './messages.ts'
import { auditTime } from './audit-time.ts'
import { auditRule } from './audit-rule.ts'
import { useAuditSearch } from './audit-state.tsx'
import { httpErrors, useAuditStats, type Stat } from './audit-statistics-data.tsx'

type Compared = Stat<'compare'>
type Row = {
  key: string
  label: string
  before: number | null
  after: number | null
  // Higher is better, so a decrease counts against the site.
  positive?: boolean | undefined
  fresh?: boolean
  rule?: Rule
  fewer?: number
  more?: number
}
type Metric = {
  key: Label
  value: (run: RunDetail, stats: RunStats | null) => number | null
  positive?: boolean
}
const metrics: Metric[] = [
  { key: 'asCrawled', value: (r) => r.pagesChecked, positive: true },
  { key: 'asHealth', value: (_, s) => runHealth(s), positive: true },
  { key: 'asFindings', value: (r) => r.findingCount },
  { key: 'errors', value: (r) => r.findingCount - r.warningCount },
  { key: 'warnings', value: (r) => r.warningCount },
  { key: 'auWithFindings', value: (_, s) => s?.affected ?? null },
  { key: 'asBroken', value: (_, s) => (s ? httpErrors(s) : null) },
  { key: 'asNoindex', value: (_, s) => s?.noindex ?? null },
  { key: 'asNoCanonical', value: (_, s) => s?.canonical.none ?? null },
  { key: 'asHreflangProblems', value: (_, s) => s?.hreflang.problems ?? null },
  { key: 'asOutsideSitemap', value: (_, s) => s?.sitemap?.outside ?? null },
  { key: 'asWeak', value: (_, s) => s?.links?.weak ?? null },
  { key: 'asMedian', value: (_, s) => s?.depth?.median ?? null },
  { key: 'asWithMarkup', value: (_, s) => s?.markup.with ?? null, positive: true },
]

function split(row: Row): Row {
  if (row.fresh || row.fewer !== undefined || row.before === null || row.after === null) return row
  const delta = row.after - row.before
  return { ...row, fewer: delta < 0 ? -delta : 0, more: delta > 0 ? delta : 0 }
}

function rows(data: Compared, t: ReturnType<typeof usePage>['t']) {
  const totals = comparedFindings(data.before, data.after)
  const general = metrics.map((m) => {
    const key = m.key
    const sum = key === 'asFindings' || key === 'errors' || key === 'warnings'
    return split({
      key,
      fresh:
        (key === 'asHealth' || key === 'auWithFindings') &&
        data.before.ruleVersion !== data.after.ruleVersion,
      label: t(m.key),
      before: sum ? totals.before[key] : m.value(data.before, data.before.stats),
      after: sum ? totals.after[key] : m.value(data.after, data.after.stats),
      positive: m.positive,
    })
  })
  const keys = new Set([
    ...Object.keys(data.before.stats?.rules ?? {}),
    ...Object.keys(data.after.stats?.rules ?? {}),
    ...Object.keys(data.pages ?? {}),
  ])
  const issues = [...keys].flatMap((key) => {
    const rule = Rule.safeParse(key)
    if (!rule.success) return []
    const fresh = !totals.keep(rule.data)
    const pages = fresh ? undefined : data.pages?.[key]
    const row: Row = {
      key,
      label: t(rule.data),
      rule: rule.data,
      fresh,
      before: !fresh && data.before.stats ? (data.before.stats.rules[key] ?? 0) : null,
      after: data.after.stats ? (data.after.stats.rules[key] ?? 0) : null,
      ...(pages ? { fewer: pages.fixed, more: pages.new } : {}),
    }
    return [{ row: split(row), severity: auditRule(rule.data, 1).severity }]
  })
  const order = (a: Row, b: Row) => (b.after ?? 0) - (a.after ?? 0) || a.label.localeCompare(b.label)
  return {
    keep: totals.keep,
    general,
    errors: issues
      .filter((i) => i.severity === 'error')
      .map((i) => i.row)
      .sort(order),
    warnings: issues
      .filter((i) => i.severity !== 'error')
      .map((i) => i.row)
      .sort(order),
  }
}

// A row changed when its count moved or pages came and went at an equal count.
const changed = (row: Row) =>
  !row.fresh && (row.before !== row.after || (row.more ?? 0) > 0 || (row.fewer ?? 0) > 0)

function Section({
  title,
  tone,
  items: all,
  data,
  only,
}: {
  title: string
  tone: 'neutral' | 'red' | 'amber'
  items: Row[]
  data: Compared
  only: boolean
}) {
  const items = only ? all.filter(changed) : all
  const { t, locale } = usePage()
  const update = useAuditSearch()
  const number = (value: number | null) => (value === null ? '–' : value.toLocaleString(locale))
  // One signed change per row. Green when it helps the site, red when it hurts.
  const change = (row: Row) => (row.more ?? 0) - (row.fewer ?? 0)
  const difference = (row: Row) => {
    if (row.fresh) return t('asFresh')
    if (row.fewer === undefined || row.more === undefined) return '–'
    const value = change(row)
    const detail =
      row.rule && row.fewer && row.more
        ? t('asDifferenceDetail', {
            more: row.more.toLocaleString(locale),
            fewer: row.fewer.toLocaleString(locale),
          })
        : undefined
    if (!value) return <span title={detail}>{detail ? '±0' : '0'}</span>
    const good = row.positive ? value > 0 : value < 0
    return (
      <span className={'as-delta ' + (good ? 'teal' : 'red')} title={detail}>
        {(value > 0 ? '+' : '−') + Math.abs(value).toLocaleString(locale)}
      </span>
    )
  }
  const detailed = data.pages !== null
  if (!items.length) return null
  return (
    <section className={'as-compare-section ' + tone}>
      <h3>
        <span className={'as-dot ' + (tone === 'neutral' ? 'blue' : tone)} aria-hidden="true" />
        {title} <small className="sub">{items.length}</small>
      </h3>
      <DataTable
        caption={title}
        rows={items}
        identify={(row) => row.key}
        marked={changed}
        empty={null}
        columns={[
          {
            id: 'metric',
            title: t('asMetric'),
            mobile: true,
            sort: (row) => row.label,
            display: (row) =>
              row.rule && !row.fresh && detailed ? (
                <Button variant="link" onClick={() => update({ rule: row.rule, filter: 'new' })}>
                  {row.label}
                </Button>
              ) : (
                row.label
              ),
          },
          {
            id: 'before',
            title: auditTime(data.before.checkedAt, locale),
            numeric: true,
            sort: (row) => row.before ?? -1,
            display: (row) => number(row.before),
          },
          {
            id: 'after',
            title: auditTime(data.after.checkedAt, locale),
            numeric: true,
            mobile: true,
            sort: (row) => row.after ?? -1,
            display: (row) => number(row.after),
          },
          {
            id: 'difference',
            title: t('asDifference'),
            numeric: true,
            mobile: true,
            sort: change,
            display: difference,
          },
        ]}
      />
    </section>
  )
}

const stateLabels = { new: 'asStateNew', fixed: 'asStateFixed', unchanged: 'asStateUnchanged' } as const

function RulePages({ data, rule }: { data: Compared; rule: Rule }) {
  const { t, locale, search, site, openSite } = usePage()
  const update = useAuditSearch()
  const state = ChangeState.catch('new').parse(search.filter)
  const page = search.page ?? 1
  const counts = data.pages?.[rule] ?? { new: 0, fixed: 0, unchanged: 0 }
  const listing = useAuditStats({
    part: 'changes',
    before: data.before.auditId,
    after: data.after.auditId,
    rule,
    state,
    page: String(page),
  })
  const pages = Math.max(1, Math.ceil((listing.data?.total ?? 0) / ruleChangeLimit))
  return (
    <Dialog
      title={t(rule)}
      dismissible
      closeLabel={t('close')}
      close={() => update({ rule: undefined, filter: undefined })}
    >
      <div className="stack compact">
        <Segments
          label={t('status')}
          value={state}
          options={ChangeState.options.map((value) => ({
            value,
            label: t(stateLabels[value]) + ' · ' + counts[value].toLocaleString(locale),
          }))}
          change={(filter) => update({ rule, filter })}
        />
        {listing.data ? (
          <>
            <DataTable
              caption={t(stateLabels[state])}
              rows={listing.data.rows}
              identify={(row) => row.urlId}
              empty={<State title={t('asNoPages')} />}
              columns={[
                {
                  id: 'path',
                  title: 'URL',
                  mobile: true,
                  display: (row) => (
                    <Button
                      variant="link"
                      onClick={() =>
                        openSite(site, '/audit', {
                          ansicht: 'urls',
                          report: data.after.auditId,
                          url: row.urlId,
                        })
                      }
                    >
                      <bdi>{row.path}</bdi>
                    </Button>
                  ),
                },
                {
                  id: 'state',
                  title: t('status'),
                  display: () => (
                    <Badge tone={state === 'new' ? 'red' : state === 'fixed' ? 'teal' : 'neutral'}>
                      {t(stateLabels[state])}
                    </Badge>
                  ),
                },
              ]}
            />
            {pages > 1 && (
              <div className="toolbar">
                <span className="sub" role="status">
                  {t('auPagePosition', { page, pages, total: listing.data.total })}
                </span>
                <Button
                  disabled={page <= 1}
                  onClick={() => update({ rule, filter: state, page: page - 1 })}
                >
                  {t('back')}
                </Button>
                <Button
                  disabled={page >= pages}
                  onClick={() => update({ rule, filter: state, page: page + 1 })}
                >
                  {t('next')}
                </Button>
              </div>
            )}
          </>
        ) : (
          listing.status
        )}
      </div>
    </Dialog>
  )
}

function Table({ before, after, only }: { before: AuditId; after: AuditId; only: boolean }) {
  const { t, search, locale } = usePage()
  const query = useAuditStats({ part: 'compare', before, after })
  if (!query.data) return query.status
  const data = query.data
  const sections = rows(data, t)
  // Runs of different size compare fairly only over the pages both checked.
  const differs =
    data.before.pageLimit !== data.after.pageLimit ||
    data.before.extent?.end.code !== data.after.extent?.end.code
  const shared = differs ? data.common : null
  const size = (run: RunDetail) =>
    run.extent
      ? runEnd(run.extent, t, locale).text
      : t('asPageLimit', { limit: run.pageLimit.toLocaleString(locale) })
  const common = shared && {
    pages: shared.pages,
    rows: (
      [
        ['asHealth', 'health', true],
        ['asFindings', 'findings', false],
        ['warnings', 'warnings', false],
        ['asErrorPages', 'errorPages', false],
        ['auWithFindings', 'affected', false],
      ] as const
    ).map(([key, field, positive]) =>
      split({
        key: 'common-' + field,
        label: t(key),
        before: shared.before[field],
        after: shared.after[field],
        positive,
      }),
    ),
  }
  const rule = Rule.safeParse(search.rule)
  return (
    <>
      {data.pages === null && <Notice tone="amber" icon="warning" title={t('asCompareCounts')} />}
      {differs && (
        <Notice
          tone="blue"
          icon="warning"
          title={t('asCompareScope', { before: size(data.before), after: size(data.after) })}
        />
      )}
      {common && (
        <Section
          title={t('asCommon', { count: common.pages.toLocaleString(locale) })}
          tone="neutral"
          items={common.rows}
          data={data}
          only={only}
        />
      )}
      <Section title={t('asGeneral')} tone="neutral" items={sections.general} data={data} only={only} />
      <Section title={t('errors')} tone="red" items={sections.errors} data={data} only={only} />
      <Section title={t('warnings')} tone="amber" items={sections.warnings} data={data} only={only} />
      {only &&
        ![...sections.general, ...sections.errors, ...sections.warnings, ...(common?.rows ?? [])].some(
          changed,
        ) && <State icon="history" title={t('asNoChanges')} />}
      {rule.success && sections.keep(rule.data) && data.pages && (
        <RulePages key={rule.data} data={data} rule={rule.data} />
      )}
    </>
  )
}

function useSelectedRun(value: string | undefined, runs: RunPoint[]) {
  const id = AuditId.safeParse(value).data
  const known = runs.find((r) => r.auditId === id)
  const query = useAuditStats({ part: 'run', auditId: id as AuditId }, !!id && !known)
  if (value === undefined || known) return { run: known }
  if (!id) return { status: <LoadProblem error={new RequestError('not_found')} /> }
  if (query.data && query.data.run.auditId !== id)
    return { status: <LoadProblem error={new RequestError('not_found')} /> }
  return { run: query.data?.run, status: query.status }
}

export function AuditCompare() {
  const series = useAuditStats({ part: 'series' })
  return series.data ? <RunPair recent={series.data.runs} /> : series.status
}

function RunPair({ recent }: { recent: RunPoint[] }) {
  const { t, locale, search, site, openSite } = usePage()
  const [only, setOnly] = useState(false)
  const left = useSelectedRun(search.entry, recent)
  const right = useSelectedRun(search.report, recent)
  if (search.entry && !left.run) return left.status
  if (search.report && !right.run) return right.status
  const runs = [...recent]
  for (const run of [left.run, right.run])
    if (run && !runs.some((r) => r.auditId === run.auditId)) runs.push(run)
  if (runs.length < 2)
    return (
      <Panel>
        <State icon="history" title={t('asCompareNeedsTwo')} />
      </Panel>
    )
  const after = right.run?.auditId ?? runs.find((r) => r.auditId !== left.run?.auditId)!.auditId
  const before = left.run?.auditId ?? runs.find((r) => r.auditId !== after)!.auditId
  const ordered = [before, after].sort(
    (a, b) =>
      (runs.find((r) => r.auditId === a)?.checkedAt ?? 0) -
      (runs.find((r) => r.auditId === b)?.checkedAt ?? 0),
  ) as [AuditId, AuditId]
  const options = runs.map((r) => ({
    value: r.auditId,
    label:
      auditTime(r.checkedAt, locale) + (r.number ? ' · ' + t('asRunNumber', { count: r.number }) : ''),
  }))
  const choose = (patch: Search) =>
    openSite(site, '/audit', { ansicht: 'vergleich', entry: before, report: after, ...patch })
  return (
    <Panel className="as-compare ax-fit" title={t('asCompareTitle')}>
      <div className="toolbar as-compare-pick">
        <span className="as-label-head">{t('asCompareLabel')}</span>
        <Select
          label={t('auBefore')}
          value={before}
          options={options.filter((o) => o.value !== after)}
          change={(entry) => choose({ entry })}
        />
        <span aria-hidden="true">→</span>
        <Select
          label={t('auAfter')}
          value={after}
          options={options.filter((o) => o.value !== before)}
          change={(report) => choose({ report })}
        />
        {before === ordered[1] && <Badge tone="neutral">{t('asSwapped')}</Badge>}
        <span className="page-tools-end">
          <Segments<'all' | 'changed'>
            label={t('asOnlyChanges')}
            value={only ? 'changed' : 'all'}
            options={[
              { value: 'all', label: t('asAllRows') },
              { value: 'changed', label: t('asOnlyChanges') },
            ]}
            change={(next) => setOnly(next === 'changed')}
          />
        </span>
      </div>
      <Table key={ordered.join('/')} before={ordered[0]} after={ordered[1]} only={only} />
    </Panel>
  )
}
