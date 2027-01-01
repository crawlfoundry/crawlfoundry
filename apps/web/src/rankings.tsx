import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RankingsEmpty } from './rankings-empty.tsx'
import { useProviderBlock } from './empty-state-owner.tsx'
import {
  Button,
  Dialog,
  HeadNote,
  Loading,
  Notice,
  PageHeader,
  PeriodPicker,
  Segments,
  usePageFit,
} from '@crawlfoundry/ui'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { RankingRow, RankingSummary } from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { previousYear } from '@crawlfoundry/contracts/monitoring'
import { compareAddress, compareChoice } from './comparison.ts'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { AutomationHeadControl, AutomationToolView, useSchedulePlace } from './automation-tool.tsx'
import { ToastLine, type Toast } from './keyword-discovery-buy.tsx'
import { rankingOptions } from './period-range.ts'
import { useRankingExport } from './rankings-export.tsx'
import { Overview } from './rankings-overview.tsx'
import {
  exportQuery,
  narrowed,
  tableQuery,
  useMovers,
  useRankings,
  useSavedViews,
  useSummary,
  useTable,
  useTimeline,
  type Fit,
  type Rankings as Model,
} from './rankings-data.ts'
import { RankingDetail } from './rankings-detail.tsx'
import { WatchButton, WatchOnDevice } from './rankings-device.tsx'
import { RankingsTable, type Layout } from './rankings-table.tsx'
import { Heatmap, Scatter } from './rankings-heatmap.tsx'
import { useHeatmap, useScatter } from './rankings-depth.ts'
import { RankingPages } from './rankings-pages.tsx'
import { RankingSerp } from './rankings-serp.tsx'
import { TrackKeywords } from './rankings-add.tsx'
import { versionsFor } from './rankings-price.ts'
import { MeasureButton } from './rankings-measure-button.tsx'
import { useMeasure, useMeasurePrice, useMeasureQuery, type Measure } from './rankings-measure.tsx'
import { Losses } from './rankings-losses.tsx'
import { RankingRivals } from './rankings-rivals.tsx'
import { RunsButton, RunsDialog } from './rankings-runs.tsx'
import { useCourses } from './result-pages-data.ts'

type Tab = 'overview' | 'keywords' | 'losses' | 'pages' | 'rivals' | 'serp'
// Tab and its address value (ansicht).
const tabViews = {
  overview: undefined,
  keywords: 'keywords',
  losses: 'rueckgaenge',
  pages: 'seiten',
  rivals: 'wettbewerber',
  serp: 'suchergebnisse',
} as const
const tabOf = (view: string | undefined): Tab =>
  (Object.entries(tabViews).find(([, v]) => v === view)?.[0] as Tab | undefined) ?? 'overview'

// Rankings: one head with device, period and comparison for the whole page, three
// cards (state, movers, competitors), the paged keyword table and the detail.
// Keywords, pages, competitors and search results have their own tabs. The
// clock of the head opens the schedule, the history button beside it the
// measurements, whose jobs live under "All jobs".
// The overview has no table, and the losses keep one height for list and detail.
const unfitted: readonly Tab[] = ['overview', 'losses']
// Whether a year ago was measured is only asked once someone wants to compare.
function useCompare(r: Model, noneBefore: boolean) {
  const { t, search, go, path } = usePage()
  const [asked, ask] = useState(false)
  const year = useTimeline(
    { ...r, previous: previousYear(r.period) },
    true,
    asked || r.against === 'year',
  )
  return compareChoice(t, {
    value: r.against,
    change: (value) => go(path, { ...search, compare: compareAddress(value, 'none') }),
    blocked: {
      ...(noneBefore && { previous: t('prBeforeMissing') }),
      ...(year.data &&
        !year.isPlaceholderData &&
        !year.data.points.length && { year: t('prYearMissing') }),
    },
    opened: () => ask(true),
  })
}
function useDevices(r: Model) {
  const { search, go, path } = usePage()
  const summary = useSummary(r)
  const empty = summary.data?.keywords === 0
  const alternate = r.device === 'desktop' ? 'mobile' : 'desktop'
  const other = useSummary(r, alternate, empty)
  const switchable = empty && !!other.data?.keywords
  const auto = switchable && !search.device
  useEffect(() => {
    if (auto) go(path, { ...search, device: alternate, page: undefined }, true)
  }, [auto, alternate, go, path, search])
  // The head stands from the first moment on. It only gives way once no device has a keyword.
  const tools = !empty || other.data?.keywords !== 0
  const next = alternate === 'desktop' && other.data?.keywords ? undefined : alternate
  return {
    summary,
    compare: useCompare(r, summary.data?.previous.measured === 0),
    total: summary.data?.keywords,
    empty,
    tools,
    alternate,
    next,
    switchable: switchable && !auto,
    failed: empty && other.isError ? other : undefined,
    loading: auto || (empty && !other.data),
  } as const
}

function useRankingTable(r: Model, search: Search, tab: Tab, total: number | undefined) {
  // The other tabs show their table with the rows that fill the window.
  const fit = usePageFit({
    enabled: search.rkSize === undefined && !unfitted.includes(tab),
  })
  const query = tableQuery(r, search, tab === 'keywords' ? fit.rows : undefined)
  const table = useTable(r, query)
  const filtered = narrowed(search)
  const matches = filtered ? (table.isPlaceholderData ? undefined : table.data?.total) : total
  return { fit, query, table, filtered, matches }
}

export function Rankings() {
  const { t, search, go, path, site, data } = usePage()
  const r = useRankings()
  const { summary, compare, total, empty, tools, alternate, next, switchable, failed, loading } =
    useDevices(r)
  const planning = search.ansicht === 'automation'
  const place = useSchedulePlace(t('rankings'))
  const measure = useMeasure(r)
  // Without market data the area shows its empty state: the operator sets the
  // provider up in settings, everyone else reads who can.
  const provider = useProviderBlock(
    measure.known && !measure.enabled
      ? { reason: 'provider', canSetUp: !!data.directory?.operator, contact: null }
      : null,
  )
  const tab: Tab = tabOf(search.ansicht)
  const { fit, query, table, filtered, matches } = useRankingTable(r, search, tab, total)
  const [adding, setAdding] = useState(false)
  const [watching, setWatching] = useState(false)
  const [runs, setRuns] = useState(false)
  // The address of the former measurements tab opens the overview with the
  // dialog.
  useEffect(() => {
    if (search.ansicht !== 'messungen') return
    setRuns(true)
    go(path, { ...search, ansicht: undefined, page: undefined, rkSize: undefined }, true)
  }, [search.ansicht])
  const set = (patch: Partial<typeof search>) => go(path, { ...search, ...patch, page: undefined })

  const output = useRankingExport(r, {
    query,
    filtered,
    total: total ?? 0,
    table: tab === 'keywords' ? table.data : undefined,
    // Without market data the page shows its empty state.
    blocked: !!provider && !summary.data?.current.measured,
  })
  const device = (
    <Segments
      label={t('rkDevice')}
      value={r.device}
      options={[
        { value: 'desktop', label: t('rkDesktop'), icon: 'monitor' },
        { value: 'mobile', label: t('rkMobile'), icon: 'phone' },
      ]}
      change={(value) => value !== r.device && set({ device: next })}
    />
  )
  const priced = useMeasureQuery(
    r,
    matches ? { selection: { query: exportQuery(query) } } : undefined,
    measure.allowed,
  )
  const measuring = (
    <MeasureButton
      measure={measure}
      matches={priced.price?.data.unsuited ? priced.price.data.keywords : matches}
      filtered={filtered}
      price={priced.shown}
      listFailed={table.isError}
      priceFailed={!!priced.error}
      buy={() => measure.start.query(exportQuery(query), measure.approve(priced.price))}
      watch={() => setRuns(true)}
    />
  )
  return (
    <div className="stack rk">
      {!!priced.price?.data.unsuited && (
        <span role="status">{t('koSkipOperator', { count: priced.price.data.unsuited })}</span>
      )}
      <PageHeader<Tab>
        {...place}
        tabs={
          !tools
            ? undefined
            : {
                label: t('rkTabs'),
                // The schedule is no tab, so none of them is the open one there.
                selected: planning ? ('' as Tab) : tab,
                items: [
                  { id: 'overview', label: t('rkTabOverview') },
                  { id: 'keywords', label: t('rkTabKeywords') },
                  { id: 'losses', label: t('rlTab') },
                  { id: 'pages', label: t('rkTabPages') },
                  { id: 'rivals', label: t('rkCompetitors') },
                  { id: 'serp', label: t('rkTabSerp') },
                ],
                change: (id) =>
                  go(path, {
                    ...search,
                    ansicht: tabViews[id],
                    // Paging belongs to one tab.
                    page: undefined,
                    rkCPage: undefined,
                    rkSize: undefined,
                    rkLoss: undefined,
                    rkLossAt: undefined,
                  }),
              }
        }
        period={
          tools && (
            <PeriodPicker
              label={t('prLabel')}
              value={r.range}
              options={rankingOptions(t)}
              shortFold
              change={(range) => set({ range: range === '3m' ? undefined : range })}
              compare={compare}
            />
          )
        }
        context={tools && device}
        actions={
          tools && (
            <>
              {output.button}
              <AutomationHeadControl tool="tracking" />
              <RunsButton measure={measure} show={() => setRuns(true)} />
              {measuring}
              <MeasureProblem {...{ measure, filtered, table }} />
            </>
          )
        }
        main={
          tools &&
          site.canStart && (
            <Button
              // The next step of the open loss or of an empty device is the main action there.
              variant={tab === 'losses' || switchable ? 'plain' : 'primary'}
              icon="plus"
              title={t('rkAddTitle')}
              onClick={() => setAdding(true)}
            >
              {t('rkKeywords')}
            </Button>
          )
        }
      />
      {planning ? (
        <AutomationToolView tool="tracking" />
      ) : summary.isError ? (
        <LoadProblem query={summary} />
      ) : failed ? (
        <LoadProblem query={failed} />
      ) : !summary.data || loading ? (
        <Loading label={t('loading')} />
      ) : switchable ? (
        <RankingsEmpty
          tab={tab}
          title={t('rkDeviceEmpty')}
          action={
            <WatchButton
              device={r.device}
              watch={() => setWatching(true)}
              leave={() => set({ device: alternate })}
            />
          }
        />
      ) : empty ? (
        <RankingsEmpty
          tab={tab}
          action={
            <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
              {t('rkAddTitle')}
            </Button>
          }
        />
      ) : (
        <>
          {provider && !summary.data.current.measured ? (
            <RankingsEmpty
              tab={tab}
              title={provider.title}
              note={t('rkNoMarketText', { count: summary.data.keywords })}
              action={provider.action}
              ask={provider.ask}
            />
          ) : tab === 'keywords' ? (
            <KeywordsTab
              r={r}
              summary={summary.data}
              measure={measure}
              table={table}
              picked={output.picked}
              fit={fit}
            />
          ) : tab === 'losses' ? (
            <LossesTab
              r={r}
              measure={measure}
              table={table}
              picked={output.picked}
              measureAll={measuring}
            />
          ) : tab === 'pages' ? (
            <RankingPages r={r} fit={fit} />
          ) : tab === 'serp' ? (
            <RankingSerp r={r} measure={measure} fit={fit} />
          ) : tab === 'rivals' ? (
            <RankingRivals r={r} fit={fit} />
          ) : (
            <OverviewTab
              r={r}
              summary={summary.data}
              measure={measure}
              table={table}
              picked={output.picked}
            />
          )}
        </>
      )}
      {adding && <TrackKeywords r={r} measure={measure} close={() => setAdding(false)} />}
      {watching && <WatchOnDevice r={r} measure={measure} close={() => setWatching(false)} />}
      {output.dialog}
      {runs ? <RunsDialog r={r} measure={measure} close={() => setRuns(false)} /> : measure.elements}
    </div>
  )
}

// Why measuring has no price or no state, under the row of the head.
function MeasureProblem({
  measure,
  filtered,
  table,
}: {
  measure: Measure
  filtered: boolean
  table: ReturnType<typeof useTable>
}) {
  if (!measure.orderError && !(filtered && table.isError)) return null
  return (
    <HeadNote>
      {measure.orderError ? (
        <LoadProblem error={measure.orderError} retry={measure.refresh} />
      ) : (
        <LoadProblem query={table} />
      )}
    </HeadNote>
  )
}

// The page keeps the ticked rows, because its export dialog needs them too.
type Picked = ReturnType<typeof useRankingExport>['picked']

// Everything the keyword table needs on any tab: selection with prices,
// bulk changes, saved views, the detail and their messages.
function useKeywordWork(r: Model, measure: Measure, table: ReturnType<typeof useTable>, picked: Picked) {
  const { t, locale, search, go, path, site, client, generation } = usePage()
  const queries = useQueryClient()
  // Keep the order for the arrow keys. A new measurement can move a row to another page.
  const [detail, setDetail] = useState<{ ids: KeywordId[]; index: number }>()
  const keywordId = detail?.ids[detail.index]
  const current = table.isPlaceholderData ? [] : (table.data?.items ?? [])
  const listed = current.find((row) => row.id === keywordId)
  const outside = useQuery({
    queryKey: [...r.scope, 'detail-row', r.period, r.baseline, keywordId],
    enabled: !!keywordId && !listed,
    queryFn: async ({ signal }) => {
      if (!keywordId) return null
      const found = await r.api.keywords(
        { ...tableQuery(r, {}), filter: { ids: [keywordId] }, pageSize: 1, facets: false },
        signal,
      )
      return found.items.find((row) => row.id === keywordId) ?? null
    },
    gcTime: 0,
    retry: false,
  })
  const shownRow = listed ?? (outside.isError ? null : outside.data)
  const { selection, select } = picked
  const courses = useCourses()
  // The preview and the binding request use the same known row revisions.
  const versions = versionsFor(shownRow ? [...current, shownRow] : current)
  const selectionPrice = useMeasurePrice(
    r,
    selection.size ? { selection: { ids: [...selection] as KeywordId[] } } : undefined,
    measure.allowed,
    versions,
  )
  const detailPrice = useMeasurePrice(
    r,
    shownRow ? { selection: { ids: [shownRow.id] } } : undefined,
    measure.allowed,
    versions,
  )
  const [toast, setToast] = useState<Toast>()
  const [problem, setProblem] = useState<unknown>()
  const views = useSavedViews(r)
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
        text:
          change.type === 'tag'
            ? t('rkListSaved', { count: ids.length, list: change.list })
            : t('rkUntracked', { count: result.changed }),
      })
    } catch (error) {
      setProblem(error)
    }
  }
  const open = (rows: RankingRow[], index: number) =>
    setDetail({ ids: rows.map((row) => row.id), index })
  // Charts and saved loss addresses can name rows outside the current filters.
  const openKeyword = (keyword: { id: string; phrase: string }) => {
    const index = current.findIndex((row) => row.id === keyword.id)
    if (index >= 0) open(current, index)
    else setDetail({ ids: [keyword.id as KeywordId], index: 0 })
  }
  const tableProps = {
    lists: lists.data?.lists.map((l) => l.name) ?? [],
    manualLists: lists.data?.lists.filter((l) => l.mode === 'manual').map((l) => l.name) ?? [],
    selection,
    select,
    measureSelection: measure.allowed
      ? () => measure.start.ids([...selection], versions, 100, measure.approve(selectionPrice))
      : undefined,
    measurePrice: selectionPrice,
    canEdit,
    exportSelection: picked.export,
    courses: () => courses.open(picked.rows()),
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
      {detail && !shownRow && (
        <Dialog title={t('rkKeyword')} close={() => setDetail(undefined)} closeLabel={t('close')}>
          {outside.isError ? (
            <LoadProblem query={outside} />
          ) : outside.isPending ? (
            <Loading label={t('loading')} />
          ) : (
            <p>{t('rkKeywordMissing')}</p>
          )}
        </Dialog>
      )}
      {detail && shownRow && (
        <RankingDetail
          r={r}
          row={shownRow}
          count={detail.ids.length}
          index={detail.index}
          move={(index) => setDetail({ ...detail, index })}
          close={() => setDetail(undefined)}
          measure={
            measure.allowed
              ? (id) => {
                  setDetail(undefined)
                  measure.start.ids([id], versions, 100, measure.approve(detailPrice))
                }
              : undefined
          }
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
  return { tableProps, open, openKeyword, notice, elements, stamp }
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
  if (table.isError) return <LoadProblem query={table} />
  if (!table.data) return <Loading label={t('loading')} />
  return <>{children(table.data)}</>
}

function OverviewTab({
  r,
  summary,
  measure,
  table,
  picked,
}: {
  r: Model
  summary: RankingSummary
  measure: Measure
  table: ReturnType<typeof useTable>
  picked: Picked
}) {
  const work = useKeywordWork(r, measure, table, picked)
  return (
    <>
      {work.notice}
      <Overview r={r} summary={summary} open={work.open} openKeyword={work.openKeyword} />
      {work.elements}
    </>
  )
}

function LossesTab({
  r,
  measure,
  table,
  picked,
  measureAll,
}: {
  r: Model
  measure: Measure
  table: ReturnType<typeof useTable>
  picked: Picked
  measureAll: ReactNode
}) {
  const work = useKeywordWork(r, measure, table, picked)
  return (
    <>
      {work.notice}
      <Losses r={r} measure={measure} history={work.openKeyword} measureAll={measureAll} />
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
  picked,
  fit,
}: {
  r: Model
  summary: RankingSummary
  measure: Measure
  table: ReturnType<typeof useTable>
  picked: Picked
  fit: Fit
}) {
  const { search, go, path } = usePage()
  const work = useKeywordWork(r, measure, table, picked)
  const { counts } = useCounts(r, summary)
  const layout: Layout =
    search.rkLayout === 'heatmap' ? 'heatmap' : search.rkLayout === 'streuung' ? 'scatter' : 'table'
  const query = tableQuery(r, search, fit.rows)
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
            fit={fit.ref}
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
                      content: (
                        <Scatter data={scatter.data} error={scatter.error} open={work.openKeyword} />
                      ),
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
