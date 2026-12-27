import { useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RankingsEmpty } from './rankings-empty.tsx'
import { useProviderBlock } from './empty-state-owner.tsx'
import { Button, Loading, Notice, PageHeader, PeriodPicker, usePageFit } from '@crawlfoundry/ui'
import type { KeywordId } from '@crawlfoundry/contracts/keywords'
import type { RankingRow, RankingSummary } from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { AutomationHeadControl, AutomationToolView } from './automation-tool.tsx'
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
  type Fit,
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
function useDevices(r: Model) {
  const { search, go, path } = usePage()
  const summary = useSummary(r)
  const ready = !!summary.data
  const empty = summary.data?.keywords === 0
  const alternate = r.device === 'desktop' ? 'mobile' : 'desktop'
  const other = useSummary(r, alternate, empty)
  const switchable = empty && !!other.data?.keywords
  const auto = switchable && !search.device
  useEffect(() => {
    if (auto) go(path, { ...search, device: alternate, page: undefined }, true)
  }, [auto, alternate, go, path, search])
  const tools = summary.isError || (ready && !empty)
  const next = alternate === 'desktop' && other.data?.keywords ? undefined : alternate
  return {
    summary,
    compareDisabled: summary.data?.previous.measured === 0,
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

export function Rankings() {
  const { t, search, go, path, site, locale, data } = usePage()
  const r = useRankings()
  const { summary, compareDisabled, total, empty, tools, alternate, next, switchable, failed, loading } =
    useDevices(r)
  const measure = useMeasure(r)
  // Without market data the area shows its empty state: the operator sets the
  // provider up in a modal, everyone else reads who can.
  const provider = useProviderBlock(
    measure.known && !measure.enabled
      ? { reason: 'provider', canSetUp: !!data.directory?.operator, contact: null }
      : null,
    () => measure.refresh(),
  )
  const tab: Tab = tabOf(search.ansicht)
  // The other tabs show their table with the rows that fill the window.
  const fit = usePageFit({
    enabled: search.rkSize === undefined && !unfitted.includes(tab),
  })
  const query = tableQuery(r, search, tab === 'keywords' ? fit.rows : undefined)
  const table = useTable(r, query)
  const filtered = narrowed(search)
  const matches = filtered ? (table.isPlaceholderData ? undefined : table.data?.total) : total
  const [adding, setAdding] = useState(false)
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
          // In a tight head only the chosen device shows and switches to the other.
          onClick={() => set({ device: next })}
        />
      ))}
    </span>
  )
  const price = useMeasurePrice(
    r,
    matches ? { selection: { query: exportQuery(query) } } : undefined,
    measure.allowed,
  )
  function measureButton() {
    if (measure.orderError) return <LoadProblem error={measure.orderError} retry={measure.refresh} />
    if (!measure.known) return null
    if (!measure.enabled)
      return (
        <Button icon="plug" onClick={() => measure.start.query(exportQuery(query))}>
          {t('rkSetup')}
        </Button>
      )
    if (measure.progress) {
      const { done, total } = measure.progress
      const label = done ? t('rkRunningDone', { done, total }) : t('rkRunning', { count: total })
      return (
        <Button
          icon="loading"
          className="rk-price-button"
          aria-haspopup="dialog"
          aria-label={label}
          title={label}
          onClick={() => setRuns(true)}
        >
          <span className="rk-head-label">{t('rkRunningShort')}</span>
          {done > 0 && (
            <b>
              {done.toLocaleString(locale)} / {total.toLocaleString(locale)}
            </b>
          )}
        </Button>
      )
    }
    if (measure.missing > 0)
      return (
        <Button
          icon="refresh"
          disabled={!measure.allowed || measure.busy}
          onClick={() => measure.start.retry()}
        >
          {t('rkRetry', { count: measure.missing })}
        </Button>
      )
    if (filtered && table.isError) return <LoadProblem query={table} />
    if (matches === undefined)
      return (
        <Button icon="loading" disabled>
          {t('rkMeasure')}
        </Button>
      )
    return (
      <Button
        icon={measure.busy ? 'loading' : 'refresh'}
        className="rk-price-button"
        disabled={!measure.allowed || measure.busy || !matches}
        // A tight head hides name and price, the hint keeps both.
        title={[
          filtered ? t('rkMeasureMatchesHint', { count: matches }) : t('rkMeasure'),
          price !== undefined && priceText(price, locale, t),
        ]
          .filter(Boolean)
          .join(' · ')}
        onClick={() => measure.start.query(exportQuery(query), measure.approve(price))}
      >
        <span className="rk-head-label">
          {filtered ? t('rkMeasureMatches', { count: matches }) : t('rkMeasure')}
        </span>
        {price !== undefined && <b className="rk-head-label">{priceText(price, locale, t)}</b>}
      </Button>
    )
  }
  return (
    <div className="stack rk">
      <PageHeader<Tab>
        title={t('rankings')}
        tabs={
          !tools
            ? undefined
            : {
                label: t('rkTabs'),
                selected: tab,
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
        context={
          !tools ? (
            switchable ? (
              device
            ) : undefined
          ) : (
            <>
              {device}
              <PeriodPicker
                label={t('prLabel')}
                value={r.range}
                options={rankingOptions(t)}
                shortFold
                change={(range) => set({ range: range === '3m' ? undefined : range })}
                compare={{
                  label: t('prCompare'),
                  on: r.compare,
                  disabled: compareDisabled,
                  disabledLabel: t('prCompareNone'),
                  change: (on) => set({ compare: on ? '1' : undefined }),
                }}
              />
              <AutomationHeadControl tool="tracking" compactOnly />
              <RunsButton measure={measure} show={() => setRuns(true)} />
              {measureButton()}
            </>
          )
        }
        actions={
          tools && (
            <>
              {output.button}
              {site.canStart && (
                <Button
                  // The next step of the open loss is the main action there.
                  variant={tab === 'losses' ? 'plain' : 'primary'}
                  icon="plus"
                  title={t('rkAddTitle')}
                  onClick={() => setAdding(true)}
                >
                  <span className="rk-head-label">{t('rkKeywords')}</span>
                </Button>
              )}
            </>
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
            <Button onClick={() => set({ device: alternate })}>
              {t(alternate === 'mobile' ? 'rkToMobile' : 'rkToDesktop')}
            </Button>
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
              measureAll={measureButton()}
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
      {adding && <AddDialog r={r} measure={measure} close={() => setAdding(false)} />}
      {output.dialog}
      {runs && <RunsDialog r={r} measure={measure} close={() => setRuns(false)} />}
      {measure.elements}
    </div>
  )
}

// The page keeps the ticked rows, because its export dialog needs them too.
type Picked = ReturnType<typeof useRankingExport>['picked']

// Everything the keyword table needs on any tab: selection with prices,
// bulk changes, saved views, the detail and their messages.
function useKeywordWork(r: Model, measure: Measure, table: ReturnType<typeof useTable>, picked: Picked) {
  const { t, locale, search, go, path, site, client, generation } = usePage()
  const queries = useQueryClient()
  const [detail, setDetail] = useState<{ rows: RankingRow[]; index: number }>()
  const { selection, select } = picked
  const courses = useCourses()
  // The preview and the binding request use the same known row revisions.
  const versions = new Map(
    [...(table.data?.items ?? []), ...(detail?.rows ?? [])].map((row) => [row.id, row.version]),
  )
  const selectionPrice = useMeasurePrice(
    r,
    selection.size ? { selection: { ids: [...selection] as KeywordId[] } } : undefined,
    measure.allowed,
    versions,
  )
  const shownRow = detail?.rows[detail.index]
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
  const open = (rows: RankingRow[], index: number) => setDetail({ rows, index })
  // Charts and saved loss addresses can name rows outside the current filters.
  const openKeyword = (keyword: { id: string; phrase: string }) => {
    const rows = table.isPlaceholderData ? [] : (table.data?.items ?? [])
    const index = rows.findIndex((row) => row.id === keyword.id)
    if (index >= 0) return open(rows, index)
    r.api
      .keywords({
        ...tableQuery(r, {}),
        filter: { ids: [keyword.id as KeywordId] },
        pageSize: 1,
        facets: false,
      })
      .then((found) => {
        const at = found.items.findIndex((row) => row.id === keyword.id)
        if (at >= 0) open(found.items, at)
        else setToast({ text: t('rkKeywordMissing') })
      })
      .catch(setProblem)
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
      {detail && (
        <RankingDetail
          r={r}
          rows={detail.rows}
          index={detail.index}
          move={(index) => setDetail({ ...detail, index })}
          close={() => setDetail(undefined)}
          measure={
            measure.allowed
              ? (id) => measure.start.ids([id], versions, 100, measure.approve(detailPrice))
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
