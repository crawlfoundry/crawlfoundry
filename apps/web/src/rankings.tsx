import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Loading, Notice, PageHeader, PeriodPicker, State } from '@crawlfoundry/ui'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { RankingRow, RankingSummary } from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { AutomationHeadControl, AutomationToolView } from './automation-tool.tsx'
import { ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import { rangeOptions } from './period-range.ts'
import { CompetitorCard, MoversCard, StandCard, type Metric } from './rankings-cards.tsx'
import {
  exportQuery,
  narrowed,
  tableQuery,
  useCompetitorTimeline,
  useMovers,
  useRankings,
  useSavedViews,
  useSummary,
  useTable,
  useTimeline,
  type Rankings as Model,
} from './rankings-data.ts'
import { RankingDetail } from './rankings-detail.tsx'
import { RankingsTable, type Layout } from './rankings-table.tsx'
import { Heatmap, Scatter } from './rankings-heatmap.tsx'
import { useHeatmap, useScatter } from './rankings-depth.ts'
import { RankingPages } from './rankings-pages.tsx'
import { RankingSerp } from './rankings-serp.tsx'
import { AddDialog } from './rankings-add.tsx'
import { priceText, useMeasure, useMeasurePrice, type Measure } from './rankings-measure.tsx'
import { RankingRivals } from './rankings-rivals.tsx'
import { RankingRuns } from './rankings-runs.tsx'

type Tab = 'overview' | 'keywords' | 'pages' | 'rivals' | 'serp' | 'runs'
// Tab and its address value (ansicht).
const tabViews = {
  overview: undefined,
  keywords: 'keywords',
  pages: 'seiten',
  rivals: 'wettbewerber',
  serp: 'suchergebnisse',
  runs: 'messungen',
} as const
const tabOf = (view: string | undefined): Tab =>
  (Object.entries(tabViews).find(([, v]) => v === view)?.[0] as Tab | undefined) ?? 'overview'

// Rankings: one head with device, period and comparison for the whole page, three
// cards (state, movers, competitors), the paged keyword table and the detail.
// Competitors and measurements have their own tabs. Target pages follow once
// the server lists ranking pages.
export function Rankings() {
  const { t, search, go, path, site, locale } = usePage()
  const r = useRankings()
  const summary = useSummary(r)
  const total = summary.data?.keywords ?? 0
  const measure = useMeasure(r)
  const query = tableQuery(r, search)
  const table = useTable(r, query)
  const filtered = narrowed(search)
  const matches = filtered ? table.data?.total : total
  const tab: Tab = tabOf(search.ansicht)
  const [adding, setAdding] = useState(false)
  const set = (patch: Partial<typeof search>) => go(path, { ...search, ...patch, page: undefined })
  const ready = !!summary.data
  const empty = ready && total === 0
  const progress = measure.progress
  const device = (
    <span className="segment rk-device" role="group" aria-label={t('rkDevice')}>
      {(['desktop', 'mobile'] as const).map((d) => (
        <Button
          key={d}
          variant="ghost"
          className="icon-only"
          icon={d === 'mobile' ? 'phone' : 'monitor'}
          active={r.device === d}
          aria-pressed={r.device === d}
          aria-label={t(d === 'mobile' ? 'rkMobile' : 'rkDesktop')}
          title={t(d === 'mobile' ? 'rkMobile' : 'rkDesktop')}
          onClick={() => set({ device: d === 'mobile' ? 'mobile' : undefined })}
        />
      ))}
    </span>
  )
  const compareAvailable = !!summary.data && summary.data.previous.measured > 0
  const price = useMeasurePrice(
    r,
    matches ? { selection: { query: exportQuery(query) } } : undefined,
    measure.allowed,
  )
  const measureButton = !measure.known ? null : !measure.enabled ? (
    <Button icon="plug" onClick={() => measure.start.query(exportQuery(query))}>
      {t('rkSetup')}
    </Button>
  ) : progress ? (
    <Button
      icon="loading"
      disabled
      aria-label={t('rkRunning', { done: progress.done, total: progress.total })}
    >
      <span className="rk-num">
        {progress.done.toLocaleString(locale)} / {progress.total.toLocaleString(locale)}
      </span>
    </Button>
  ) : measure.missing > 0 ? (
    <Button
      icon="refresh"
      disabled={!measure.allowed || measure.busy}
      onClick={() => measure.start.retry()}
    >
      {t('rkRetry', { count: measure.missing })}
    </Button>
  ) : (
    <Button
      icon={measure.busy ? 'loading' : 'refresh'}
      className="rk-price-button"
      disabled={!measure.allowed || measure.busy || !matches}
      title={filtered ? t('rkMeasureMatchesHint', { count: matches ?? 0 }) : undefined}
      onClick={() => measure.start.query(exportQuery(query))}
    >
      {filtered ? t('rkMeasureMatches', { count: matches ?? 0 }) : t('rkMeasure')}
      {price !== undefined && <b>{priceText(price, locale, t)}</b>}
    </Button>
  )
  return (
    <div className="stack rk">
      <PageHeader<Tab>
        title={t('rankings')}
        tabs={
          empty
            ? undefined
            : {
                label: t('rkTabs'),
                selected: tab,
                items: [
                  { id: 'overview', label: t('rkTabOverview') },
                  { id: 'keywords', label: t('rkTabKeywords') },
                  { id: 'pages', label: t('rkTabPages') },
                  { id: 'rivals', label: t('rkCompetitors') },
                  { id: 'serp', label: t('rkTabSerp') },
                  { id: 'runs', label: t('rkTabRuns') },
                ],
                change: (id) =>
                  go(path, {
                    ...search,
                    ansicht: tabViews[id],
                    // Paging belongs to one tab.
                    page: undefined,
                    rkCPage: undefined,
                  }),
              }
        }
        context={
          empty ? undefined : (
            <>
              {device}
              <PeriodPicker
                label={t('prLabel')}
                value={r.range}
                options={rangeOptions(t)}
                change={(range) => set({ range: range === '12w' ? undefined : range })}
                compare={{
                  label: t('prCompare'),
                  on: r.compare,
                  disabled: ready && !compareAvailable,
                  disabledLabel: t('prCompareNone'),
                  change: (on) => set({ compare: on ? '1' : undefined }),
                }}
              />
              <AutomationHeadControl tool="tracking" compactOnly />
              {measureButton}
            </>
          )
        }
        actions={
          site.canStart &&
          !empty && (
            <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
              {t('rkKeywords')}
            </Button>
          )
        }
        status={
          progress && (
            <div
              className="rk-progress"
              role="progressbar"
              aria-label={t('rkRunning', { done: progress.done, total: progress.total })}
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <svg viewBox="0 0 100 2" preserveAspectRatio="none" aria-hidden="true">
                <rect width={(100 * progress.done) / Math.max(1, progress.total)} height={2} />
              </svg>
            </div>
          )
        }
      />
      {search.ansicht === 'automation' ? (
        <>
          <div>
            <Button
              variant="link"
              icon="left"
              onClick={() => go(path, { ...search, ansicht: undefined })}
            >
              {t('back')} · {t('rankings')}
            </Button>
          </div>
          <AutomationToolView tool="tracking" />
        </>
      ) : summary.isError ? (
        <LoadProblem
          error={summary.error}
          retry={() => {
            summary.refetch().catch(() => undefined)
          }}
        />
      ) : !summary.data ? (
        <Loading label={t('loading')} />
      ) : empty ? (
        <State
          icon="trend"
          title={t('rkEmptyTitle')}
          description={t('rkEmptyText', { domain: site.domain })}
          action={
            site.canStart && (
              <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
                {t('rkAddTitle')}
              </Button>
            )
          }
        />
      ) : (
        <>
          {!measure.enabled && measure.known && (
            <State
              icon="plug"
              title={t('rkNoMarket')}
              description={t('rkNoMarketText', { count: total })}
            />
          )}
          {tab === 'keywords' ? (
            <KeywordsTab r={r} summary={summary.data} measure={measure} table={table} />
          ) : tab === 'pages' ? (
            <RankingPages r={r} />
          ) : tab === 'serp' ? (
            <RankingSerp r={r} />
          ) : tab === 'rivals' ? (
            <RankingRivals r={r} />
          ) : tab === 'runs' ? (
            <RankingRuns measure={measure} />
          ) : (
            <Overview r={r} summary={summary.data} measure={measure} table={table} />
          )}
        </>
      )}
      {adding && <AddDialog r={r} measure={measure} close={() => setAdding(false)} />}
      {measure.elements}
    </div>
  )
}

// Everything the keyword table needs on any tab: selection with prices,
// bulk changes, export, saved views, the detail and their messages.
function useKeywordWork(r: Model, measure: Measure, table: ReturnType<typeof useTable>) {
  const { t, locale, search, go, path, site, client, generation } = usePage()
  const queries = useQueryClient()
  const [detail, setDetail] = useState<{ rows: RankingRow[]; index: number }>()
  const [selection, select] = useState<Set<string>>(new Set())
  const selectionPrice = useMeasurePrice(
    r,
    selection.size ? { selection: { ids: [...selection] as KeywordId[] } } : undefined,
    measure.allowed,
  )
  const shownRow = detail?.rows[detail.index]
  const detailPrice = useMeasurePrice(
    r,
    shownRow ? { selection: { ids: [shownRow.id] } } : undefined,
    measure.allowed,
  )
  const [toast, setToast] = useState<Toast>()
  const [problem, setProblem] = useState<unknown>()
  const views = useSavedViews(r)
  const query = tableQuery(r, search)
  // Versions the table already holds, so measuring them needs no lookup.
  const versions = new Map(
    [...(table.data?.items ?? []), ...(detail?.rows ?? [])].map((row) => [row.id, row.version]),
  )
  const lists = useQuery({
    queryKey: ['rankings', generation, site.workspaceId, site.accessRevision, 'lists'],
    queryFn: ({ signal }) => client.keywordLists(signal),
    retry: false,
  })
  useEffect(() => select(new Set()), [r.device, r.range])
  const canEdit = site.canStart
  async function bulk(change: { type: 'tag'; list: string } | { type: 'untrack' }, ids: string[]) {
    setProblem(undefined)
    try {
      const result = await client.bulkKeywords({
        selection: { kind: 'ids', ids: ids as KeywordId[] },
        change:
          change.type === 'tag' ? { type: 'add', list: change.list } : { type: 'track', enabled: false },
      })
      select(new Set())
      setDetail(undefined)
      await queries.invalidateQueries({ queryKey: r.scope })
      setToast({
        text: t(change.type === 'tag' ? 'rkTagged' : 'rkUntracked', { count: result.changed }),
      })
    } catch (error) {
      setProblem(error)
    }
  }
  async function exportCsv() {
    const text = await r.api.exportCsv(exportQuery(query)).catch((error: unknown) => {
      setProblem(error)
      return ''
    })
    if (!text) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
    link.download = 'rankings.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }
  const open = (rows: RankingRow[], index: number) => setDetail({ rows, index })
  const tableProps = {
    lists: lists.data?.lists.map((l) => l.name) ?? [],
    selection,
    select,
    measureSelection: measure.allowed ? () => measure.start.ids([...selection], versions) : undefined,
    measurePrice: selectionPrice,
    canEdit,
    exportCsv: () => {
      exportCsv().catch(() => undefined)
    },
    bulk: (change: { type: 'tag'; list: string } | { type: 'untrack' }) => {
      bulk(change, [...selection]).catch(() => undefined)
    },
    views: {
      items: views.items,
      apply: (id: string) => {
        const next = views.apply(id, search)
        if (next) go(path, next)
      },
      save: (name: string) => {
        views.save(name, search).catch(setProblem)
      },
      remove: (id: string) => {
        views.remove(id).catch(setProblem)
      },
    },
  }
  const notice = problem !== undefined && (
    <Notice
      alert
      tone="red"
      title={t(errorLabel(problem))}
      action={<Button onClick={() => setProblem(undefined)}>{t('close')}</Button>}
    />
  )
  const elements = (
    <>
      {detail && (
        <RankingDetail
          r={r}
          rows={detail.rows}
          index={detail.index}
          move={(index) => setDetail({ ...detail, index })}
          close={() => setDetail(undefined)}
          measure={measure.allowed ? (id) => measure.start.ids([id], versions) : undefined}
          price={detailPrice}
          untrack={
            canEdit
              ? (id) => {
                  bulk({ type: 'untrack' }, [id]).catch(() => undefined)
                }
              : undefined
          }
        />
      )}
      {toast && <ToastLine toast={toast} close={() => setToast(undefined)} />}
    </>
  )
  const stamp = (summary: RankingSummary) =>
    summary.lastMeasuredAt === null
      ? undefined
      : t('rkMeasuredAt', {
          date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
            summary.lastMeasuredAt,
          ),
        })
  return { tableProps, open, notice, elements, stamp }
}

function useCounts(r: Model, summary: RankingSummary) {
  const movers = useMovers(r)
  const counts = movers.data
    ? r.baseline === 'previous'
      ? movers.data.sinceLast
      : movers.data.sinceStart
    : undefined
  return { movers, counts: { top10: summary.current.top10, ...counts } }
}

function TableState({
  table,
  children,
}: {
  table: ReturnType<typeof useTable>
  children: (data: NonNullable<ReturnType<typeof useTable>['data']>) => ReactNode
}) {
  const { t } = usePage()
  if (table.isError)
    return (
      <LoadProblem
        error={table.error}
        retry={() => {
          table.refetch().catch(() => undefined)
        }}
      />
    )
  if (!table.data) return <Loading label={t('loading')} />
  return <>{children(table.data)}</>
}

function Overview({
  r,
  summary,
  measure,
  table,
}: {
  r: Model
  summary: RankingSummary
  measure: Measure
  table: ReturnType<typeof useTable>
}) {
  const { search, go, path } = usePage()
  const [metric, setMetric] = useState<Metric>('visibility')
  const work = useKeywordWork(r, measure, table)
  const timeline = useTimeline(r)
  const previous = useTimeline(r, true)
  const { movers, counts } = useCounts(r, summary)
  const rivals = useCompetitorTimeline(r, 4)
  const showKind = (kind: 'up' | 'down' | 'new' | 'lost') =>
    go(path, { ...search, rkShow: search.rkShow === kind ? undefined : kind, page: undefined })
  return (
    <>
      <div className="rk-cards">
        <StandCard
          r={r}
          summary={summary}
          timeline={timeline.data}
          previous={previous.data}
          metric={metric}
          pick={setMetric}
          showNear={() =>
            go(path, {
              ...search,
              rkPos: '11-20',
              rkShow: undefined,
              rkSort: 'position',
              direction: undefined,
              page: undefined,
            })
          }
        />
        <MoversCard
          r={r}
          movers={movers.data}
          active={search.rkShow}
          filter={showKind}
          open={work.open}
        />
        <CompetitorCard r={r} metric={metric} data={rivals.data} />
      </div>
      {work.notice}
      <TableState table={table}>
        {(data) => (
          <RankingsTable
            {...work.tableProps}
            table={data}
            counts={counts}
            open={(index) => work.open(data.items, index)}
            stamp={work.stamp(summary)}
          />
        )}
      </TableState>
      {work.elements}
    </>
  )
}

// Keywords: every tracked keyword with the full data depth, as table,
// heatmap or scatter over the same selection, filters, sort and pages.
function KeywordsTab({
  r,
  summary,
  measure,
  table,
}: {
  r: Model
  summary: RankingSummary
  measure: Measure
  table: ReturnType<typeof useTable>
}) {
  const { search, go, path } = usePage()
  const work = useKeywordWork(r, measure, table)
  const { counts } = useCounts(r, summary)
  const layout: Layout =
    search.rkLayout === 'heatmap' ? 'heatmap' : search.rkLayout === 'streuung' ? 'scatter' : 'table'
  const query = tableQuery(r, search)
  const heat = useHeatmap(r, query, layout === 'heatmap')
  const scatter = useScatter(r, query, layout === 'scatter')
  return (
    <>
      {work.notice}
      <TableState table={table}>
        {(data) => (
          <RankingsTable
            {...work.tableProps}
            full
            table={data}
            counts={counts}
            open={(index) => work.open(data.items, index)}
            stamp={work.stamp(summary)}
            layout={{
              value: layout,
              change: (next) =>
                go(
                  path,
                  {
                    ...search,
                    rkLayout:
                      next === 'heatmap' ? 'heatmap' : next === 'scatter' ? 'streuung' : undefined,
                  },
                  true,
                ),
            }}
            body={
              layout === 'heatmap'
                ? {
                    content: (
                      <Heatmap
                        data={heat.data}
                        error={heat.error}
                        open={(id) => {
                          const index = data.items.findIndex((row) => row.id === id)
                          if (index >= 0) work.open(data.items, index)
                        }}
                      />
                    ),
                    paged: true,
                  }
                : layout === 'scatter'
                  ? {
                      content: <Scatter data={scatter.data} error={scatter.error} />,
                      paged: false,
                    }
                  : undefined
            }
          />
        )}
      </TableState>
      {work.elements}
    </>
  )
}
