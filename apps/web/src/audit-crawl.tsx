import { PeriodPicker, useSince } from './audit-period.tsx'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AuditId, OperationId } from '@crawlfoundry/contracts/access'
import type { AuditSummary, CrawlExtent, Operation } from '@crawlfoundry/contracts/audit'
import type {
  AuditCrawlLog,
  CrawlLogQuery,
  CrawlPoint,
  CrawlTimeline,
} from '@crawlfoundry/contracts/audit-crawl-log'
import { Badge, Button, DataTable, Panel, Part, State } from '@crawlfoundry/ui'
import { elapsed, usePage } from './context.ts'
import { RequestError } from './api.ts'
import { CancelAuditAction } from './cancel-audit.tsx'
import {
  Change,
  Columns,
  Donut,
  LineSeries,
  Meter,
  RunChart,
  type Slice,
  type Tone,
} from './audit-statistics-charts.tsx'
import { duration, size } from './audit-performance-charts.tsx'
import { QueryState } from './audit-performance-lab.tsx'
import { comparison, healthNote, useAuditStats } from './audit-statistics-data.tsx'
import {
  levelCounts,
  runHealth,
  type LevelCounts,
  type RunPoint,
} from '@crawlfoundry/contracts/audit-stats'
import { queryVariantLimit } from '@crawlfoundry/contracts/fetch'
import { RenderRun } from './audit-page-render.tsx'

type Log<K extends AuditCrawlLog['part']> = Extract<AuditCrawlLog, { part: K }>

export function useCrawlLog<Q extends CrawlLogQuery>(
  query: Q,
  { enabled = true, every }: { enabled?: boolean; every?: number } = {},
) {
  const { client, site, generation } = usePage()
  return useQuery({
    queryKey: [
      'feature',
      generation,
      site.workspaceId,
      site.accessRevision,
      ...(every ? [] : [site.revision]),
      'audit-crawl-log',
      query,
    ],
    queryFn: async ({ signal }) => {
      const value = await client.crawlLog(query, signal)
      if (value.workspaceId !== site.workspaceId || value.part !== query.part)
        throw new RequestError('not_found')
      return value as Log<Q['part']>
    },
    enabled,
    gcTime: 0,
    retry: false,
    ...(every ? { refetchInterval: every } : {}),
  })
}

// Why a run ended, readable: "Seitenlimit 500 erreicht", "Vollständig · 514 Seiten".
export function runEnd(
  extent: CrawlExtent,
  t: ReturnType<typeof usePage>['t'],
  locale: string,
): { text: string; tone: Tone } {
  const { code, value } = extent.end
  const count = (
    value ?? (code === 'page_limit' ? extent.pageLimit : extent.pagesChecked)
  ).toLocaleString(locale)
  const tone: Tone =
    code === 'site_complete'
      ? 'teal'
      : code === 'page_limit' || code === 'pages_skipped'
        ? 'neutral'
        : 'amber'
  // Without a count of blocked paths a run with skipped paths reads as complete.
  if (code === 'pages_skipped' && value === undefined)
    return { text: t('crRunEnd_site_complete', { count }), tone: 'teal' }
  return { text: t(`crRunEnd_${code}`, { count }), tone }
}

// Axis marks show seconds when the whole chart spans less than ten minutes,
// so a short run does not repeat the same minute.
const shortSpan = (times: number[]) =>
  times.length > 1 && Math.max(...times) - Math.min(...times) < 600_000

// Whole run time: seconds below a minute, then minutes and seconds.
export const span = (ms: number | null | undefined, locale: string) =>
  ms == null ? '–' : elapsed(0, ms, locale)
const clock = (time: number, locale: string, seconds = true) =>
  new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
  }).format(time)

type Figure = [string, string, Tone?, string?, { value: number; total: number }?]
function Figures({ items }: { items: Figure[] }) {
  return (
    <div className="ax-figures ax-page-figures cr-figures">
      {items.map(([label, value, tone, hint, meter]) => (
        <div key={label} className={'ax-figure ' + (tone ?? 'neutral')} title={hint || undefined}>
          {/* Worded results such as the outcome wrap in a smaller size instead of being cut. */}
          <strong className={value.length > 12 ? 'cr-worded' : undefined}>{value}</strong>
          <span>{label}</span>
          {meter && <Meter value={meter.value} total={meter.total} tone={tone ?? 'blue'} />}
        </div>
      ))}
    </div>
  )
}
// Checked of chosen external link targets, the phase after the page crawl.
const externalText = (external: { checked: number; total: number }, locale: string) =>
  external.checked.toLocaleString(locale) + ' / ' + external.total.toLocaleString(locale)

// Development over all runs: pages, errors, warnings and score, oldest left.
// The stored run figures keep these cards equal to the overview and the run table.
export function CrawlTrends() {
  const { t, locale, site, openSite } = usePage()
  const since = useSince()
  const series = useAuditStats({ part: 'series' })
  if (!series.data) return series.status ?? null
  const runs = series.data.runs.toSorted((a, b) => a.checkedAt - b.checkedAt)
  const latest = runs.at(-1)
  if (!latest) return null
  const before = runs.at(-2)
  // Errors and warnings compare only rules the runs checked alike (comparison).
  const trend = comparison(
    runs.filter((run) => run.checkedAt >= since),
    latest,
  )
  const pair = before && comparison([before, latest], latest)
  const notices = latest.stats?.rules ? levelCounts(latest.stats.rules).notice : 0
  const own = {
    error: latest.findingCount - latest.warningCount,
    warning: latest.warningCount - notices,
    notice: notices,
  }
  const cards: {
    key: string
    label: string
    tone: Tone
    value: (run: RunPoint) => number | null
    level?: keyof LevelCounts
    positive?: boolean
    open?: () => void
    max?: number
  }[] = [
    {
      key: 'pages',
      label: t('crPages'),
      tone: 'teal',
      value: (r) => r.pagesChecked,
      positive: true,
      open: () => openSite(site, '/audit', { ansicht: 'urls', report: latest.auditId }),
    },
    {
      key: 'errors',
      label: t('errors'),
      tone: 'red',
      value: (r) => r.findingCount - r.warningCount,
      level: 'error',
      open: () =>
        openSite(site, '/audit', {
          ansicht: 'findings',
          report: latest.auditId,
          auditSeverity: 'error',
        }),
    },
    {
      key: 'warnings',
      label: t('warnings'),
      tone: 'amber',
      value: (r) => r.warningCount,
      level: 'warning',
      open: () =>
        openSite(site, '/audit', {
          ansicht: 'findings',
          report: latest.auditId,
          auditSeverity: 'warning',
        }),
    },
    {
      key: 'health',
      label: t('asHealth'),
      tone: 'blue',
      value: (r) => (r.stats ? runHealth(r.stats) : null),
      positive: true,
      max: 100,
    },
  ]
  return (
    <div className="as-grid two as-root cr-trends">
      {cards.map((card, index) => {
        const health = card.key === 'health'
        const note = health ? healthNote(t, before, latest) : undefined
        const level = card.level
        const current = level ? own[level] : card.value(latest)
        const change = level
          ? pair && before
            ? pair.levels(latest)[level] - pair.levels(before)[level]
            : null
          : before && current !== null
            ? (() => {
                const previous = card.value(before)
                return previous === null ? null : current - previous
              })()
            : null
        const points = runs.flatMap((run, i) => {
          const value = level ? trend.levels(run)[level] : card.value(run)
          return value === null || run.checkedAt < since
            ? []
            : [
                {
                  time: run.checkedAt,
                  value,
                  note: health ? healthNote(t, runs[i - 1], run) : undefined,
                },
              ]
        })
        const figure = current === null ? '–' : current.toLocaleString(locale)
        return (
          <Panel
            key={card.key}
            className="as-trend"
            title={card.label}
            // The first card carries the period of all four.
            tools={index === 0 && <PeriodPicker />}
          >
            <div className="as-trend-figure">
              {card.open && current ? (
                <Button variant="link" className="as-figure-link" onClick={card.open}>
                  {figure}
                </Button>
              ) : (
                <strong>{figure}</strong>
              )}
              {note ? (
                <span className="sub">{note}</span>
              ) : (
                current !== null && change !== null && <Change value={change} positive={card.positive} />
              )}
            </div>
            {points.length > 1 && (
              <RunChart
                points={points}
                tone={card.tone}
                {...(card.max && { max: card.max })}
                name={card.label}
                label={t('asTrendLabel', { metric: card.label })}
              />
            )}
          </Panel>
        )
      })}
    </div>
  )
}

const pointTime = (point: CrawlPoint, locale: string) => clock(point.at, locale, false)

// Median and P90 response time per minute as two lines.
function ResponseLines({ points, label }: { points: CrawlPoint[]; label: string }) {
  const { t, locale } = usePage()
  return (
    <LineSeries
      label={label}
      times={points.map((p) => p.at)}
      series={[
        {
          key: 'median',
          name: t('asMedian'),
          tone: 'part1',
          values: points.map((p) => p.median),
          area: true,
        },
        { key: 'p90', name: 'P90', tone: 'part2', values: points.map((p) => p.p90) },
      ]}
      format={(v) => duration(v, locale)}
      mark={(time) => clock(time, locale, shortSpan(points.map((p) => p.at)))}
    />
  )
}

function Timeline({ data, run }: { data: CrawlTimeline; run: AuditSummary }) {
  const { t, locale } = usePage()
  const points = data.points
  const total = (pick: (p: CrawlPoint) => number) => points.reduce((sum, p) => sum + pick(p), 0)
  const ok = total((p) => p.ok)
  const redirected = total((p) => p.redirected)
  const client = total((p) => p.clientError)
  const server = total((p) => p.serverError)
  const time = data.startedAt && data.endedAt ? data.endedAt - data.startedAt : null
  const perMinute = time && time > 0 ? (data.logged * 60000) / time : null
  const crawl = data.crawl
  // Cumulative flow after the run. The timeline keeps answers per slot, not the
  // planned pages or requests without an answer of the live series.
  let sum = { checked: 0, ok: 0, errors: 0 }
  const flow = points.map((p) => {
    sum = {
      checked: sum.checked + p.pages,
      ok: sum.ok + p.ok + p.redirected,
      errors: sum.errors + p.clientError + p.serverError,
    }
    return { at: p.at + data.bucket, ...sum }
  })
  const perColumn: Slice[] = points.map((p) => ({
    key: String(p.at),
    label: pointTime(p, locale),
    short: pointTime(p, locale),
    value: Math.round((p.pages * 60000) / data.bucket),
    tone: 'teal',
  }))
  return (
    <>
      <Figures
        items={[
          [
            t('crChecked'),
            data.logged.toLocaleString(locale) + ' / ' + run.pagesChecked.toLocaleString(locale),
          ],
          [
            t('started') +
              (data.startedAt
                ? ' ' +
                  new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit' }).format(
                    data.startedAt,
                  )
                : ''),
            data.startedAt ? clock(data.startedAt, locale, false) : '–',
          ],
          [
            t('crDuration'),
            span(time, locale),
            'neutral',
            data.startedAt
              ? clock(data.startedAt, locale) +
                ' – ' +
                (data.endedAt ? clock(data.endedAt, locale) : '…')
              : '',
          ],
          [t('crPerMinute'), perMinute === null ? '–' : Math.round(perMinute).toLocaleString(locale)],
          [t('crMedian'), duration(data.median, locale)],
          [
            t('crHttpErrors'),
            (client + server).toLocaleString(locale),
            client + server ? 'red' : 'teal',
          ],
          // Pages without an answer after the retries. Absent for older runs.
          ...(crawl?.failed !== undefined
            ? [
                [
                  t('crUnreachable'),
                  crawl.failed.toLocaleString(locale),
                  crawl.failed ? 'red' : 'teal',
                ] as [string, string, Tone],
              ]
            : []),
          // Query variants of one path beyond the checked ones. Only shown when some were left out.
          ...(crawl?.variantsSkipped
            ? [
                [
                  t('crVariantsSkipped'),
                  crawl.variantsSkipped.toLocaleString(locale),
                  'neutral',
                  t('crVariantsLimit', { count: queryVariantLimit }),
                ] as [string, string, Tone, string],
              ]
            : []),
          ...(crawl
            ? [
                [
                  t('crEnd'),
                  ...(run.extent
                    ? [runEnd(run.extent, t, locale).text, runEnd(run.extent, t, locale).tone]
                    : [
                        crawl.stop === 'limit'
                          ? t('crEnd_limit', { limit: run.pageLimit.toLocaleString(locale) })
                          : t(`crEnd_${crawl.stop ?? 'none'}`),
                        !crawl.stop ? 'teal' : crawl.stop === 'limit' ? 'neutral' : 'amber',
                      ]),
                  [
                    t(`crMode_${crawl.mode}`),
                    crawl.throttled > 0 ? t('crThrottled', { count: crawl.throttled }) : '',
                    crawl.paused > 0 ? t('crPaused', { time: span(crawl.paused, locale) }) : '',
                    crawl.blocked > 0
                      ? t('crBlocked', { count: crawl.blocked }) +
                        (crawl.blockedPaths.length ? ' · ' + crawl.blockedPaths.join(', ') : '')
                      : '',
                    crawl.sitemapUnchecked ? t('crSitemapOpen', { count: crawl.sitemapUnchecked }) : '',
                  ]
                    .filter(Boolean)
                    .join('\n'),
                ] as [string, string, Tone, string],
              ]
            : []),
        ]}
      />
      {points.length > 0 && (
        <div className="as-grid two as-root">
          <Panel className="as-distribution" title={t('crPagesPerMinute')}>
            <Columns rows={perColumn} total={data.logged} label={t('crPagesPerMinute')} />
          </Panel>
          <Panel
            className="as-distribution"
            title={t('crResponse')}
            tools={
              <span className="as-tools sub">
                {t('asMedian')} {duration(data.median, locale)} · P90 {duration(data.p90, locale)}
              </span>
            }
          >
            <ResponseLines points={points} label={t('crResponse')} />
          </Panel>
          <Panel className="as-distribution" title={t('crStatus')}>
            <Donut
              label={t('crStatus')}
              total={ok + redirected + client + server}
              figure={
                (ok + redirected + client + server
                  ? Math.round((100 * ok) / (ok + redirected + client + server))
                  : 0) + ' %'
              }
              caption="200"
              rows={[
                { key: 'ok', label: t('auHttpOk'), value: ok, tone: 'teal' },
                { key: 'redirect', label: t('crRedirectedOk'), value: redirected, tone: 'blue' },
                { key: 'client', label: t('auHttpClient'), value: client, tone: 'amber' },
                { key: 'server', label: t('auHttpServer'), value: server, tone: 'red' },
              ]}
            />
          </Panel>
          <Panel className="as-distribution cr-flow" title={t('crFlow')}>
            {flow.length > 1 ? (
              <LineSeries
                label={t('crFlow')}
                height={170}
                times={flow.map((x) => x.at)}
                series={[
                  {
                    key: 'checked',
                    name: t('crChecked'),
                    tone: 'blue',
                    values: flow.map((x) => x.checked),
                    area: true,
                  },
                  { key: 'ok', name: t('crOk'), tone: 'teal', values: flow.map((x) => x.ok) },
                  {
                    key: 'errors',
                    name: t('crHttpErrors'),
                    tone: 'red',
                    values: flow.map((x) => x.errors),
                  },
                ]}
                format={(v) => Math.round(v).toLocaleString(locale)}
                mark={(time) => clock(time, locale, shortSpan(flow.map((x) => x.at)))}
                title={(time) => clock(time, locale)}
              />
            ) : (
              <p className="as-empty sub">{t('crOneSlot')}</p>
            )}
            <div className="as-legend small" aria-hidden="true">
              <span>
                <span className="as-dot blue" />
                {t('crChecked')} {sum.checked.toLocaleString(locale)}
              </span>
              <span>
                <span className="as-dot teal" />
                {t('crOk')} {sum.ok.toLocaleString(locale)}
              </span>
              <span>
                <span className="as-dot red" />
                {t('crHttpErrors')} {sum.errors.toLocaleString(locale)}
              </span>
            </div>
          </Panel>
        </div>
      )}
      {crawl?.failedPages && crawl.failedPages.length > 0 && (
        <Panel
          className="audit-table cr-failed"
          title={t('crUnreachable')}
          tools={
            <span className="as-tools sub">
              {(crawl.failed ?? crawl.failedPages.length).toLocaleString(locale)}
            </span>
          }
        >
          <ul className="ax-asset-list">
            {crawl.failedPages.map((page) => (
              <li key={page.path}>
                <Badge tone="red">{t(`crFail_${page.reason}`)}</Badge>
                <div className="ax-asset-main">
                  <bdi className="ax-asset-path">{page.path}</bdi>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  )
}

function RequestTable({ auditId }: { auditId: AuditId }) {
  const { t, locale, site, openSite } = usePage()
  const [order, setOrder] = useState<'asc' | 'desc'>('asc')
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useCrawlLog({ part: 'pages', auditId, order, ...(cursor ? { cursor } : {}) })
  const data = query.data
  return (
    <Panel
      className="table-panel audit-table cr-log"
      title={t('crLog')}
      tools={
        data && <span className="sub">{t('crLogged', { logged: data.logged, total: data.total })}</span>
      }
    >
      {!data ? (
        <QueryState query={query} />
      ) : (
        <DataTable
          caption={t('crLog')}
          rows={data.rows}
          identify={(row) => row.ordinal + '/' + row.urlId}
          empty={<State title={t('noHits')} />}
          serverSort={{
            column: 'time',
            descending: order === 'desc',
            change: (_, descending) => {
              setOrder(descending ? 'desc' : 'asc')
              setCursors([])
            },
          }}
          columns={[
            {
              id: 'time',
              title: t('crTime'),
              mobile: true,
              sort: () => 0,
              display: (row) => (row.fetchedAt ? clock(row.fetchedAt, locale) : '#' + (row.ordinal + 1)),
            },
            {
              id: 'path',
              title: 'URL',
              mobile: true,
              display: (row) => (
                <Button
                  variant="link"
                  className="audit-url"
                  title={row.path}
                  onClick={() =>
                    openSite(site, '/audit', { ansicht: 'urls', report: auditId, url: row.urlId })
                  }
                >
                  <bdi>{row.path}</bdi>
                </Button>
              ),
            },
            {
              id: 'status',
              title: t('status'),
              mobile: true,
              display: (row) => (
                <Badge
                  tone={
                    row.status >= 500 ? 'red' : row.status >= 400 ? 'amber' : row.hops ? 'blue' : 'teal'
                  }
                >
                  {row.status}
                </Badge>
              ),
            },
            {
              id: 'ms',
              title: t('crMs'),
              numeric: true,
              mobile: true,
              display: (row) => duration(row.ms, locale),
            },
            {
              id: 'bytes',
              title: t('pfSize'),
              numeric: true,
              display: (row) => size(row.bytes, locale),
            },
            { id: 'depth', title: t('crDepth'), numeric: true, display: (row) => row.depth ?? '–' },
            {
              id: 'tries',
              title: t('crTries'),
              numeric: true,
              display: (row) =>
                row.tries == null
                  ? '–'
                  : row.tries + (row.hops ? ' · ' + t('crHops', { count: row.hops }) : ''),
            },
          ]}
        />
      )}
      {(cursors.length > 0 || data?.next) && (
        <div className="toolbar audit-pagination">
          <Button
            icon="left"
            disabled={!cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            {t('back')}
          </Button>
          <Button
            icon="right"
            disabled={!data?.next}
            onClick={() => data?.next && setCursors([...cursors, data.next])}
          >
            {t('next')}
          </Button>
        </div>
      )}
    </Panel>
  )
}

// A finished run: figures, charts of the crawl and every request. The page head names the run.
export function CrawlRun({ result }: { operation: Operation; result: AuditSummary }) {
  const { t } = usePage()
  const timeline = useCrawlLog({ part: 'timeline', auditId: result.auditId })
  return (
    <div className="stack cr-run">
      {!timeline.data ? (
        <QueryState query={timeline} />
      ) : timeline.data.logged === 0 ? (
        <Panel className="pf-quiet">
          <p className="sub">{t('crNoLog')}</p>
        </Panel>
      ) : (
        <>
          <Timeline data={timeline.data} run={result} />
          {result.render && <RenderRun summary={result.render} />}
          <RequestTable auditId={result.auditId} />
        </>
      )}
    </div>
  )
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

type LiveProgress = NonNullable<Log<'live'>['progress']>
// A request running this long counts as hanging and is marked.
const hanging = 10_000
// Answered below 400, HTTP errors plus requests without answer, in flight, still queued.
function liveParts(live: LiveProgress) {
  const outcomes = live.outcomes
  const failed = outcomes ? outcomes.errors + outcomes.failed : live.errors + live.failed
  const ok = outcomes ? outcomes.ok + outcomes.redirected : Math.max(0, live.checked - failed)
  const active = live.active?.length ?? 0
  return { ok, failed, active, queued: Math.max(0, live.queued - active) }
}

// The run since its start from the service, else the polls since the view opened.
type Sample = { at: number; planned: number; ok: number; failed: number }
function useSamples(live: LiveProgress | null) {
  const [samples, setSamples] = useState<Sample[]>([])
  useEffect(() => {
    if (!live || live.series) return
    const parts = liveParts(live)
    const at = live.lastAt ?? Date.now()
    setSamples((old) => {
      const start =
        old.length || !live.startedAt ? [] : [{ at: live.startedAt, planned: 0, ok: 0, failed: 0 }]
      const last = old.at(-1)
      if (last && last.at >= at) return old
      return [...start, ...old, { at, planned: live.planned, ok: parts.ok, failed: parts.failed }].slice(
        -400,
      )
    })
  }, [live])
  return live?.series ?? samples
}

// A running crawl, refreshed every two seconds until the job ends.
export function CrawlLive({ operationId, job }: { operationId: OperationId; job?: Operation }) {
  const { t, locale } = usePage()
  const query = useCrawlLog({ part: 'live', operationId }, { every: 2000 })
  const live = query.data?.progress ?? null
  const now = useNow(!!live)
  const samples = useSamples(live)
  if (query.isError) return <QueryState query={query} />
  if (!live)
    return (
      <Panel className="pf-quiet">
        <p className="sub">{t('crWaiting')}</p>
      </Panel>
    )
  const runtime = live.startedAt ? now - live.startedAt : null
  const parts = liveParts(live)
  const share = Math.round((100 * live.checked) / Math.max(1, live.planned))
  const concurrency = live.concurrency
  const outcomes = live.outcomes
  // Running time of a request: the measured time plus the time since that state.
  const running = (row: { startedAt: number; ms: number }) =>
    Math.max(row.ms, live.updatedAt ? row.ms + Math.max(0, now - live.updatedAt) : now - row.startedAt)
  const active = (live.active ?? []).toSorted((a, b) => a.startedAt - b.startedAt)
  const external = live.external
  return (
    <div className="stack cr-live">
      <Figures
        items={[
          ...(external
            ? [
                [
                  t('crExternal'),
                  externalText(external, locale),
                  'blue',
                  t('crExternalHint'),
                  { value: external.checked, total: external.total },
                ] as Figure,
              ]
            : []),
          [t('crShare'), share + ' %', 'neutral', live.checked + ' / ' + live.planned],
          [
            t('crChecked'),
            live.checked.toLocaleString(locale) + ' / ' + live.pageLimit.toLocaleString(locale),
          ],
          [t('crQueued'), live.queued.toLocaleString(locale)],
          [t('crPerMinute'), Math.round(live.perSecond * 60).toLocaleString(locale)],
          [t('crRuntime'), span(runtime, locale)],
          ...(concurrency
            ? [
                [
                  t('crConcurrency'),
                  concurrency.current + ' / ' + concurrency.maximum,
                  concurrency.limited ? 'amber' : 'neutral',
                  concurrency.limited ? t(`crLimited_${concurrency.limited}`) : '',
                ] as [string, string, Tone, string],
              ]
            : []),
          [
            t('crErrorsAll'),
            parts.failed.toLocaleString(locale),
            parts.failed ? 'red' : 'teal',
            t('crHttpErrors') +
              ' ' +
              (outcomes?.errors ?? live.errors) +
              ' · ' +
              t('crFailed') +
              ' ' +
              (outcomes?.failed ?? live.failed) +
              (outcomes ? ' · ' + t('crRedirectedOk') + ' ' + outcomes.redirected : ''),
          ],
        ]}
      />
      <div className="as-grid wide as-root">
        <Panel
          className="as-distribution cr-flow"
          title={t('crFlow')}
          tools={
            <span className="cr-flow-tools">
              <RunBar live={live} label={t('crFlow')} />
              {job && !job.cancelRequested && <CancelAuditAction key={job.operationId} job={job} />}
            </span>
          }
        >
          {samples.length > 1 ? (
            <LineSeries
              label={t('crFlow')}
              height={170}
              times={samples.map((x) => x.at)}
              series={[
                {
                  key: 'planned',
                  name: t('crPlanned'),
                  tone: 'blue',
                  values: samples.map((x) => x.planned),
                  area: true,
                },
                { key: 'ok', name: t('crOk'), tone: 'teal', values: samples.map((x) => x.ok) },
                {
                  key: 'failed',
                  name: t('crFailedAll'),
                  tone: 'red',
                  values: samples.map((x) => x.failed),
                },
              ]}
              format={(v) => Math.round(v).toLocaleString(locale)}
              mark={(time) => clock(time, locale, shortSpan(samples.map((x) => x.at)))}
              title={(time) => clock(time, locale)}
            />
          ) : (
            <p className="as-empty sub">{t('crWaiting')}</p>
          )}
          <div className="as-legend small" aria-hidden="true">
            <span>
              <span className="as-dot blue" />
              {t('crPlanned')} {live.planned.toLocaleString(locale)}
            </span>
            <span>
              <span className="as-dot teal" />
              {t('crOk')} {parts.ok.toLocaleString(locale)}
            </span>
            <span>
              <span className="as-dot red" />
              {t('crFailedAll')} {parts.failed.toLocaleString(locale)}
            </span>
          </div>
        </Panel>
        <Panel
          className="as-distribution audit-table cr-active"
          title={t('crActive')}
          tools={<span className="as-tools sub">{active.length.toLocaleString(locale)}</span>}
        >
          {live.active === null ? (
            <p className="as-empty sub">{t('crWaiting')}</p>
          ) : (
            <DataTable
              caption={t('crActive')}
              rows={active}
              identify={(row) => row.path + '/' + row.startedAt}
              empty={<p className="as-empty sub">{t('crNoActive')}</p>}
              columns={[
                {
                  id: 'path',
                  title: 'URL',
                  mobile: true,
                  display: (row) => (
                    <bdi
                      className={'audit-url' + (running(row) > hanging ? ' cr-hang' : '')}
                      title={row.path}
                    >
                      {row.path}
                    </bdi>
                  ),
                },
                {
                  id: 'ms',
                  title: t('crDurationShort'),
                  numeric: true,
                  mobile: true,
                  display: (row) =>
                    running(row) > hanging ? (
                      <Badge tone="red">{duration(running(row), locale)}</Badge>
                    ) : (
                      duration(running(row), locale)
                    ),
                },
              ]}
            />
          )}
        </Panel>
      </div>
      <Panel className="table-panel audit-table cr-log" title={t('crRecent')}>
        <DataTable
          caption={t('crRecent')}
          rows={live.recent}
          identify={(row) => row.path + '/' + (row.fetchedAt ?? '')}
          empty={<p className="as-empty sub">{t('crWaiting')}</p>}
          columns={[
            {
              id: 'time',
              title: t('crTime'),
              mobile: true,
              display: (row) => (row.fetchedAt ? clock(row.fetchedAt, locale) : '–'),
            },
            {
              id: 'path',
              title: 'URL',
              mobile: true,
              display: (row) => (
                <bdi className="audit-url" title={row.path}>
                  {row.path}
                </bdi>
              ),
            },
            {
              id: 'status',
              title: t('status'),
              mobile: true,
              display: (row) =>
                row.status === null ? (
                  <Badge tone="amber">{row.reason ?? t('crFailed')}</Badge>
                ) : (
                  <Badge
                    tone={
                      row.status >= 500
                        ? 'red'
                        : row.status >= 400
                          ? 'amber'
                          : row.hops
                            ? 'blue'
                            : 'teal'
                    }
                  >
                    {row.status}
                  </Badge>
                ),
            },
            { id: 'ms', title: t('crMs'), numeric: true, display: (row) => duration(row.ms, locale) },
            { id: 'hops', title: t('crRedirects'), numeric: true, display: (row) => row.hops ?? '–' },
          ]}
        />
      </Panel>
    </div>
  )
}

// Answered, failed, in flight and queued pages of the planned ones as one bar.
function RunBar({
  live,
  label,
  className = '',
}: {
  live: LiveProgress
  label: string
  className?: string
}) {
  const { t, locale } = usePage()
  const parts = liveParts(live)
  const items = [
    ['ok', parts.ok, t('crOk')],
    ['failed', parts.failed, t('crFailedAll')],
    ['active', parts.active, t('crInWork')],
    ['queued', parts.queued, t('crQueued')],
  ] as const
  return (
    <span
      className={'cr-bar ' + className}
      role="img"
      aria-label={label + ': ' + items.map(([, value, name]) => name + ' ' + value).join(', ')}
      title={items.map(([, value, name]) => name + ' ' + value.toLocaleString(locale)).join(' · ')}
    >
      {items.map(([key, value]) => (value ? <Part key={key} className={key} value={value} /> : null))}
    </span>
  )
}

// Live share of a running crawl in the page head: checked of planned pages,
// a click opens the live view. The stop button sits beside it.
export function RunCounter({ job }: { job: Operation }) {
  const { t, site, openSite, locale } = usePage()
  const query = useCrawlLog(
    { part: 'live', operationId: job.operationId },
    { every: 2000, enabled: job.status === 'running' },
  )
  const live = query.data?.progress ?? null
  // Same parts as the bar on the head's line, so both always agree.
  const parts = live && liveParts(live)
  const text = live?.external
    ? t('crExternalCount', { count: externalText(live.external, locale) })
    : parts
      ? (parts.ok + parts.failed).toLocaleString(locale) +
        ' / ' +
        (parts.ok + parts.failed + parts.active + parts.queued).toLocaleString(locale)
      : job.status === 'running' && job.progress
        ? job.progress.checked + ' / ' + job.progress.planned
        : t(job.status)
  return (
    <span className="audit-run-counter">
      <Button
        icon="loading"
        title={t('crOpenLive')}
        onClick={() => openSite(site, '/lauf', { job: job.operationId, from: 'history' })}
      >
        {job.cancelRequested ? t('cancellingAudit') : text}
      </Button>
      {!job.cancelRequested && <CancelAuditAction key={job.operationId} job={job} compact />}
    </span>
  )
}

// The parts of a running crawl as a thin bar on the head's bottom line.
export function LiveLine({ job }: { job: Operation }) {
  const { t } = usePage()
  const query = useCrawlLog(
    { part: 'live', operationId: job.operationId },
    { every: 2000, enabled: job.status === 'running' },
  )
  const live = query.data?.progress ?? null
  if (!live) return <span className="audit-live-line cr-bar pending" aria-hidden="true" />
  // After the page crawl the line shows the external link phase.
  if (live.external) {
    const { checked, total } = live.external
    return (
      <span
        className="audit-live-line"
        role="img"
        aria-label={t('crExternal') + ': ' + checked + ' / ' + total}
      >
        <Meter value={checked} total={total} tone="blue" />
      </span>
    )
  }
  return <RunBar live={live} label={t('crFlow')} className="audit-live-line" />
}

export function useCrawlHistory() {
  const query = useCrawlLog({ part: 'history' })
  return new Map((query.data?.runs ?? []).map((run) => [run.auditId, run]))
}
