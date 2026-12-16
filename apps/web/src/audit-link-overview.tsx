import { useState } from 'react'
import { Badge, Button, Panel, Trend, type Tone } from '@crawlfoundry/ui'
import type { AuditId } from '@crawlfoundry/contracts/access'
import type { AuditSummary } from '@crawlfoundry/contracts/audit'
import type { PageInsight } from '@crawlfoundry/contracts/audit-insights'
import { displayDate, usePage, type Search } from './context.ts'
import type { Label } from './messages.ts'
import { useInsights, type Insight } from './audit-state.tsx'
import { AuditAnchors } from './audit-anchors.tsx'
import { StatusBadge } from './audit-page-explorer.tsx'

type Run = {
  summary: Pick<AuditSummary, 'auditId' | 'checkedAt' | 'pagesChecked'>
  links?: Insight<'links'> | undefined
  depth?: Insight<'depth'> | undefined
}
type Measure = {
  key: string
  label: Label
  tone: Tone
  value: (run: Run) => number | null
  to: Search
  // A rising value is good for internal links only.
  better?: 'up' | 'down'
}

function linkCount(run: Run, key: 'all' | 'redirect' | 'broken' | 'nofollow') {
  return run.links?.distribution?.[key] ?? null
}
// Average stored link occurrences per checked page of the run.
function perPage(run: Run) {
  const all = linkCount(run, 'all')
  return all === null || !run.summary.pagesChecked
    ? null
    : Math.round((10 * all) / run.summary.pagesChecked) / 10
}

// Area chart of one measure across the retained comparable runs, oldest first.
function RunChart({ runs, measure }: { runs: Run[]; measure: Measure }) {
  const { t, locale } = usePage()
  const points = runs.map((run) => ({ run, value: measure.value(run) }))
  const known = points.filter((p): p is { run: Run; value: number } => p.value !== null)
  if (known.length < 2) return null
  const max = Math.max(...known.map((p) => p.value), 1)
  const x = (i: number) => 4 + (192 * i) / Math.max(1, points.length - 1)
  const y = (value: number) => 70 - (62 * value) / max
  const line = known.map((p) => [x(points.indexOf(p)), y(p.value)].join(',')).join(' ')
  const first = known[0],
    last = known.at(-1)
  const area =
    first && last ? `${x(points.indexOf(first))},70 ${line} ${x(points.indexOf(last))},70` : ''
  return (
    <figure className={'ax-chart ' + measure.tone}>
      <figcaption>
        <span>{t(measure.label)}</span>
        <strong>{last?.value.toLocaleString(locale)}</strong>
      </figcaption>
      <svg viewBox="0 0 200 74" role="img" aria-label={t(measure.label)} preserveAspectRatio="none">
        <title>
          {known
            .map(
              (p) =>
                displayDate(p.run.summary.checkedAt, locale) + ': ' + p.value.toLocaleString(locale),
            )
            .join(', ')}
        </title>
        <line x1="0" x2="200" y1="70" y2="70" className="ax-axis" />
        <polygon points={area} className="ax-area" />
        <polyline points={line} className="ax-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="ax-chart-axis sub">
        {points.map((p) => (
          <span key={p.run.summary.auditId}>
            {displayDate(p.run.summary.checkedAt, locale).split(',')[0]}
          </span>
        ))}
      </div>
    </figure>
  )
}

function Figure({ runs, measure }: { runs: Run[]; measure: Measure }) {
  const { t, locale, site, openSite } = usePage()
  const current = runs.at(-1)
  const previous = runs.at(-2)
  const value = current ? measure.value(current) : null
  const before = previous ? measure.value(previous) : null
  const delta = value !== null && before !== null ? Math.round((value - before) * 10) / 10 : null
  const series = runs.map(measure.value).filter((v): v is number => v !== null)
  const good = delta === null || delta === 0 ? null : delta > 0 === (measure.better === 'up')
  return (
    <Button
      variant="ghost"
      className={'ax-figure ax-kpi ' + measure.tone}
      disabled={value === null}
      onClick={() => openSite(site, '/audit', measure.to)}
    >
      <span>{t(measure.label)}</span>
      <strong>{value?.toLocaleString(locale) ?? '–'}</strong>
      <span className="ax-kpi-foot">
        {delta !== null && delta !== 0 && (
          <Badge tone={good ? 'teal' : 'red'}>
            {(delta > 0 ? '+' : '') + delta.toLocaleString(locale)}
          </Badge>
        )}
        {series.length > 1 && <Trend label={t(measure.label)} values={series} />}
      </span>
    </Button>
  )
}

function PageList({
  title,
  rows,
  total,
  value,
  empty,
  more,
  open,
}: {
  title: string
  rows: PageInsight[] | undefined
  total: number | undefined
  value?: (row: PageInsight) => number
  empty: string
  more?: () => void
  open: (row: PageInsight) => void
}) {
  const { t, locale } = usePage()
  const max = Math.max(1, ...(rows ?? []).map((row) => value?.(row) ?? 0))
  return (
    <Panel
      className="ax-list"
      title={title}
      tools={
        total !== undefined && total > 0 ? (
          <Badge tone={value ? 'teal' : 'amber'}>{total.toLocaleString(locale)}</Badge>
        ) : null
      }
    >
      {!rows ? null : rows.length ? (
        <ol>
          {rows.map((row) => (
            <li key={row.urlId}>
              <div className="ax-page">
                <Button variant="link" className="audit-url" onClick={() => open(row)}>
                  <bdi>{row.path}</bdi>
                </Button>
                {row.facts?.title && <bdi className="sub">{row.facts.title}</bdi>}
              </div>
              {value ? (
                <span className="ax-list-value">
                  <svg
                    className="ax-bar teal"
                    viewBox="0 0 100 6"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <rect width="100" height="6" rx="3" className="ax-share-track" />
                    <rect width={(100 * value(row)) / max} height="6" rx="3" />
                  </svg>
                  <strong>{value(row).toLocaleString(locale)}</strong>
                </span>
              ) : (
                <StatusBadge status={row.status} />
              )}
            </li>
          ))}
        </ol>
      ) : (
        <p className="ax-empty">
          <Badge tone="teal">{t('axCheckOk')}</Badge> {empty}
        </p>
      )}
      {more && total !== undefined && rows && total > rows.length && (
        <Button variant="link" onClick={more}>
          {t('axShowAll', { count: total })}
        </Button>
      )}
    </Panel>
  )
}

// Up to four comparable runs, the current one last.
function useRuns(auditId: AuditId, current: Run['summary'], prior: AuditSummary[]) {
  const ordered = [...prior.slice(0, 3).reverse(), current]
  // A fixed number of slots keeps the hook order stable across renders.
  const slots = [0, 1, 2, 3].map((i) => ordered[i])
  const links = slots.map((run) =>
    useInsights(run?.auditId ?? auditId, { part: 'links', page: '1' }, Boolean(run)),
  )
  const depth = slots.map((run) => useInsights(run?.auditId ?? auditId, { part: 'depth' }, Boolean(run)))
  return ordered.map((summary, i) => ({ summary, links: links[i]?.data, depth: depth[i]?.data }))
}

export function LinkOverview({ auditId, run }: { auditId: AuditId; run: Run['summary'] }) {
  const { t, site, openSite } = usePage()
  const overview = useInsights(auditId, { part: 'overview' })
  const runs = useRuns(auditId, run, overview.data?.prior ?? [])
  const current = runs.at(-1)
  const [anchorsOpen, setAnchorsOpen] = useState(true)
  const orphans = useInsights(auditId, { part: 'inventory', page: '1', criterion: 'no_sources' })
  const popular = useInsights(auditId, {
    part: 'inventory',
    page: '1',
    order: 'incoming',
    direction: 'desc',
  })
  const all = { ansicht: 'links' as const, report: auditId, auditMap: 'graph' as const }
  const measures: Measure[] = [
    {
      key: 'all',
      label: 'axInternalLinks',
      tone: 'teal',
      value: (r) => linkCount(r, 'all'),
      to: all,
      better: 'up',
    },
    {
      key: 'avg',
      label: 'axPerPage',
      tone: 'teal',
      value: perPage,
      to: { ansicht: 'urls', report: auditId, auditLens: 'links', order: 'outgoing', direction: 'desc' },
      better: 'up',
    },
    {
      key: 'noSources',
      label: 'axNoIncomingPages',
      tone: 'amber',
      value: (r) => r.depth?.distribution?.noSources ?? null,
      to: { ansicht: 'urls', report: auditId, auditCriterion: 'no_sources' },
      better: 'down',
    },
    {
      key: 'orphans',
      label: 'axOrphans',
      tone: 'amber',
      value: (r) => r.depth?.distribution?.orphanCandidates ?? null,
      to: { ansicht: 'links', report: auditId, auditMap: 'depth', filter: 'orphans' },
      better: 'down',
    },
    {
      key: 'redirect',
      label: 'axRedirectLinks',
      tone: 'amber',
      value: (r) => linkCount(r, 'redirect'),
      to: { ...all, filter: 'redirect' },
      better: 'down',
    },
    {
      key: 'broken',
      label: 'axBrokenLinks',
      tone: 'red',
      value: (r) => linkCount(r, 'broken'),
      to: { ...all, filter: 'broken' },
      better: 'down',
    },
    {
      key: 'nofollow',
      label: 'axNofollowLinks',
      tone: 'blue',
      value: (r) => linkCount(r, 'nofollow'),
      to: { ...all, filter: 'nofollow' },
      better: 'down',
    },
  ]
  const explore = (row: PageInsight, side: 'in' | 'out') =>
    openSite(site, '/audit', { ansicht: 'links', report: auditId, url: row.urlId, auditSide: side })
  const charted = runs.filter((r) => r.links?.distribution).length > 1
  return (
    <div className="stack">
      <div className="ax-figures ax-kpis">
        {measures.map((measure) => (
          <Figure key={measure.key} runs={runs} measure={measure} />
        ))}
      </div>
      {charted && (
        <Panel className="ax-trends" title={t('axTrend')}>
          <div className="ax-chart-grid">
            {measures.map((measure) => (
              <RunChart key={measure.key} runs={runs} measure={measure} />
            ))}
          </div>
        </Panel>
      )}
      <div className="ax-pair">
        <PageList
          title={t('axNoIncomingPages')}
          rows={orphans.data?.rows.slice(0, 10)}
          total={orphans.data?.total}
          empty={t('axAllLinked')}
          more={() =>
            openSite(site, '/audit', { ansicht: 'urls', report: auditId, auditCriterion: 'no_sources' })
          }
          open={(row) => explore(row, 'out')}
        />
        <PageList
          title={t('axMostLinked')}
          rows={popular.data?.rows.slice(0, 10)}
          total={undefined}
          value={(row) => row.incoming}
          empty={t('auNoLinks')}
          open={(row) => explore(row, 'in')}
        />
      </div>
      {orphans.status ?? popular.status ?? overview.status}
      <AuditAnchors anchors={current?.links?.anchors} open={anchorsOpen} toggle={setAnchorsOpen} />
    </div>
  )
}
