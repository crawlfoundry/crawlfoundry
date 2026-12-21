import { useCallback, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  Button,
  EmptyState,
  Field,
  GhostTable,
  PageHeader,
  Pager,
  Segments,
  Select,
  TableFilters,
  usePageFit,
  type FilterValues,
  type HeaderTabs,
} from '@crawlfoundry/ui'
import {
  Intent as IntentSchema,
  type Filter,
  type KeywordId,
  type KeywordList,
  type KeywordRow,
  type KeywordStatus,
  type Library,
  type SavedView,
} from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { useLibrary } from './keyword-library-query.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { SelectionActions } from './keyword-library-actions.tsx'
import { useKeywordOrders } from './keyword-orders.tsx'
import { PricedOrder } from './keyword-library-price.tsx'
import { OrderStatus } from './keyword-library-orders.tsx'
import { ExportKeywords } from './keyword-library-export.tsx'
import { toEntry } from './keyword-library-data.ts'
import { useKeywordViews } from './keyword-library-views.tsx'
import {
  ListDialog,
  useKeywordLists,
  type ListChangeEvent,
  type ListStart,
} from './keyword-lists-dialogs.tsx'
import { MatrixView } from './keyword-library-matrix.tsx'
import { ColumnsDialog } from './keyword-library-columns.tsx'
import { KeywordBoard } from './keyword-library-board.tsx'
import { ListRail } from './keyword-library-rail.tsx'
import { KeywordTable, intentKey } from './keyword-library-table.tsx'
import {
  OpportunityMatrix,
  quadrantRange,
  useScatter,
  type CellRange,
  type Quadrant,
} from './keyword-library-scatter.tsx'
import { TagsDialog, useKeywordTags } from './keyword-library-tags.tsx'
import {
  cleared,
  filterKeys,
  fromView,
  libraryKeys,
  pageSizes,
  readRange,
  readState,
  selection as toSelection,
  sortSearch,
  toView,
  writeColumns,
  writeRange,
} from './keyword-library-state.ts'

export { Intent, MarketInfo, positionText } from './keyword-library-view.tsx'

// The whole set without filters: its size, lists, topics, tags and status.
const overview: Filter = { page: 1, order: 'volume', desc: true, size: 10 }

export function KeywordLibrary() {
  const { site, t } = usePage()
  const base = useLibrary(overview)
  const tabs = useModeTabs()
  return (
    <ResultPanel query={base} head={<PageHeader title={t('keywordLibrary')} tabs={tabs} />}>
      {(data) => <Contents key={String(site.accessRevision)} base={data} />}
    </ResultPanel>
  )
}

// all: every match of the view across pages, except the unticked keywords.
type Selected = { scope: string; rows: KeywordRow[]; all: boolean; except: KeywordId[] }
type Dialogs =
  | { kind: 'add' }
  | { kind: 'columns' }
  | { kind: 'tags' }
  | { kind: 'list'; list?: KeywordList; start?: ListStart }

function useLibraryNavigate() {
  const { search, path, go, site } = usePage()
  return useCallback(
    (changes: Search) => {
      const keepsView = Object.keys(changes).every(
        (key) => key === 'page' || key === 'kbView' || key === 'kbSize',
      )
      go(
        path,
        { ...search, site: site.workspaceId, ...(keepsView ? {} : { kbView: undefined }), ...changes },
        true,
      )
    },
    [go, path, search, site.workspaceId],
  )
}
// The view modes need no data, so they stand in the head while the set loads.
function useModeTabs(): HeaderTabs<'table' | 'board' | 'matrix'> {
  const { t, search } = usePage()
  const navigate = useLibraryNavigate()
  const mode = search.kbMode ?? 'table'
  return {
    label: t('klModes'),
    selected: mode === 'topics' ? 'matrix' : mode,
    items: [
      { id: 'table' as const, label: t('klModeTable'), icon: 'rows' as const },
      { id: 'board' as const, label: t('klModeKanban'), icon: 'grid' as const },
      { id: 'matrix' as const, label: t('klModeMatrix'), icon: 'chart' as const },
    ],
    change: (id: 'table' | 'board' | 'matrix') =>
      navigate({ kbMode: id === 'table' ? undefined : id, page: undefined }),
  }
}

function Contents({ base }: { base: Library }) {
  const { t, locale, site, search, path, go, openSite, filterText, setFilterText, client } = usePage()
  const n = (value: number) => value.toLocaleString(locale)
  const fit = usePageFit({
    enabled: search.kbSize === undefined && (search.kbMode ?? 'table') === 'table',
    min: 5,
    max: 100,
    stretched: true,
  })
  const fill = useFillWindow()
  const state = readState(search, filterText, fit.rows ?? 25)
  const { filter, mode, columns } = state
  const canEdit = site.canStart
  const orders = useKeywordOrders(base.total > 0 || base.hasOrders === true)
  const scope = toSelection(filter)
  const tableFilter: Filter = mode === 'matrix' ? { ...filter, size: 10 } : filter
  const result = useLibrary(tableFilter, mode === 'table' || mode === 'matrix')
  const scatter = useScatter(scope, mode === 'matrix')
  // The matrix offers figures for keywords without them, one order of 100 at most.
  const unmeasured = useLibrary(
    { ...scope, focus: 'missing', order: 'phrase', desc: false, page: 1, size: 100 },
    mode === 'matrix' && canEdit,
  )
  const [lit, light] = useState<CellRange>()
  const listsQuery = useKeywordLists()
  const tagsQuery = useKeywordTags()
  const viewsQuery = useKeywordViews(true)
  const inline = useCommand('kw-inline')
  const views = useCommand('kw-views')
  const [toast, inform] = useState('')
  const [dialog, open] = useState<Dialogs>()
  const [picked, select] = useState<Selected>({ scope: '', rows: [], all: false, except: [] })
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => inform(''), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])
  const navigate = useLibraryNavigate()
  const key = JSON.stringify(scope) + mode
  const chosen = picked.scope === key ? picked : { scope: key, rows: [], all: false, except: [] }
  const none = { scope: key, rows: [], all: false, except: [] }
  // Ticks a set of rows on or off, as exceptions while all matches are chosen.
  function tick(rowsTicked: KeywordRow[], on: boolean) {
    const ids = new Set(rowsTicked.map((r) => r.id))
    if (chosen.all) {
      const except = chosen.except.filter((id) => !ids.has(id))
      select({ ...chosen, except: on ? except : [...except, ...ids] })
    } else {
      const rest = chosen.rows.filter((r) => !ids.has(r.id))
      select({ ...chosen, rows: on ? [...rest, ...rowsTicked] : rest })
    }
  }
  const lists = listsQuery.data?.lists ?? []
  const tags = tagsQuery.data?.tags ?? []
  const manualLists = lists.filter((l) => l.mode === 'manual').map((l) => l.name)
  const savedViews = viewsQuery.data?.views ?? []
  const data = result.data
  const rows = data?.items ?? []
  const total = data?.total ?? 0
  const selectedCount = chosen.all ? Math.max(0, total - chosen.except.length) : chosen.rows.length
  const withoutData = data ? data.total - data.withMetrics : 0
  const missingOnPage = rows.filter((r) => !r.metrics)
  const filtered = !!(filterText.trim() || filterKeys.some((k) => search[k] !== undefined))

  function reset() {
    setFilterText('')
    navigate({ ...cleared(filterKeys), page: undefined })
  }
  function setStage(row: KeywordRow, status: KeywordStatus) {
    if (!canEdit || inline.pending) return
    inline.run(
      () =>
        client.modifyKeywords({
          targets: [{ id: row.id, version: row.version }],
          change: { type: 'status', status },
        }),
      () => inform(t('kwUpdated', { count: 1 })),
    )
  }
  function applyView(view: SavedView | undefined) {
    if (!view) {
      setFilterText('')
      go(path, { ...search, site: site.workspaceId, ...cleared(libraryKeys) }, true)
      return
    }
    setFilterText(view.state.text ?? '')
    go(path, { ...search, site: site.workspaceId, ...fromView(view.name, view.state) }, true)
  }
  function listChanged(event: ListChangeEvent) {
    open(undefined)
    if (event.kind === 'created') navigate({ kbList: event.list.name, page: undefined })
    if (event.kind === 'updated' && filter.list === event.previousName)
      navigate({ kbList: event.list.name })
    if (event.kind === 'deleted' && filter.list === event.name) navigate({ kbList: undefined })
    inform(t(event.kind === 'deleted' ? 'klListDeleted' : 'klListSaved'))
  }
  const browse = (row: KeywordRow) => openSite(site, '/keyword', { term: row.id, origin: 'database' })
  const quadrant: Quadrant | undefined = (() => {
    const median = scatter.data?.median
    if (!median) return undefined
    return (['quick', 'big', 'niche', 'hold'] as const).find((q) => {
      const r = quadrantRange(q, median)
      return (
        search.kbVolume === writeRange(r.volume[0], r.volume[1]) &&
        search.kbDifficulty === writeRange(r.difficulty[0], r.difficulty[1])
      )
    })
  })()
  const empty =
    filtered || filter.list ? (
      <div className="kl-empty state empty" role="status">
        <strong>{t('kwNoResults')}</strong>
        <div className="actions">{filtered && <Button onClick={reset}>{t('kwReset')}</Button>}</div>
      </div>
    ) : (
      <EmptyState
        state="empty"
        height={420}
        backdrop={
          <GhostTable
            label={t('klEmptyTitle')}
            columns={[
              t('esColKeyword'),
              t('esColVolume'),
              t('esColDifficulty'),
              t('esColPosition'),
              t('esColUpdated'),
            ]}
            rows={9}
          />
        }
        title={t('klEmptyTitle')}
        note={t('klEmptyHint')}
        action={
          canEdit ? (
            <Button variant="primary" icon="plus" onClick={() => open({ kind: 'add' })}>
              {t('klAddKeywords')}
            </Button>
          ) : (
            <Button variant="primary" icon="search" onClick={() => openSite(site, '/keywords')}>
              {t('keywordResearch')}
            </Button>
          )
        }
      />
    )
  const table = (rowsShown: KeywordRow[], lib: Library | undefined) => (
    <KeywordTable
      rows={rowsShown}
      columns={columns}
      library={lib}
      tags={tags}
      order={filter.order}
      desc={filter.desc}
      checked={(row) =>
        chosen.all ? !chosen.except.includes(row.id) : chosen.rows.some((r) => r.id === row.id)
      }
      tick={tick}
      lit={
        lit &&
        ((row) => {
          const v = row.metrics?.value.volume
          const d = row.metrics?.value.difficulty ?? null
          if (v == null || v < lit.volume[0] || v > lit.volume[1]) return false
          return lit.difficulty === null
            ? d === null
            : d !== null && d >= lit.difficulty[0] && d <= lit.difficulty[1]
        })
      }
      everything={chosen.all && !chosen.except.length}
      chooseEverything={(on) => select(on ? { ...none, all: true } : none)}
      sort={(order, desc) => navigate(sortSearch(order, desc))}
      open={browse}
      setStage={setStage}
      busy={inline.pending}
      editable={canEdit}
      empty={empty}
    />
  )
  const pager = (size: number) => (
    <Pager
      page={filter.page}
      pageSize={size}
      total={total}
      sizes={[...pageSizes]}
      auto={mode === 'table' ? { label: t('klAutoSize'), on: search.kbSize === undefined } : undefined}
      change={(next) =>
        navigate({
          page: next.page > 1 ? next.page : undefined,
          ...(mode === 'table' && { kbSize: next.auto ? undefined : next.pageSize }),
        })
      }
      text={{
        label: t('klPages'),
        range: (from, to, all) => t('klRange', { from: n(from), to: n(to), total: n(all) }),
        perPage: t('klPerPage'),
        previous: t('pagerPrevious'),
        next: t('pagerNext'),
        page: (number) => t('klPageNumber', { page: number }),
        format: n,
      }}
    />
  )
  function renderContent(): ReactNode {
    if (base.total === 0) return empty
    if (mode === 'board')
      return (
        <KeywordBoard
          filter={{ ...filter, page: 1 }}
          tags={tags}
          editable={canEdit}
          busy={inline.pending}
          open={browse}
          move={setStage}
        />
      )
    if (mode === 'topics')
      return (
        <MatrixView
          axis="status"
          changeAxis={() => undefined}
          filter={scope}
          onDrillDown={(topic, _axis, column) =>
            navigate({
              kbMode: undefined,
              page: undefined,
              kbTopic: topic ?? '~',
              kbStatus: column ?? undefined,
            })
          }
          empty={empty}
        />
      )
    if (mode === 'matrix')
      return (
        <ResultPanel query={scatter}>
          {(plot) => (
            <OpportunityMatrix
              data={plot}
              active={quadrant}
              pick={(q) => {
                if (!q || !plot.median)
                  return navigate({ kbVolume: undefined, kbDifficulty: undefined, page: undefined })
                const r = quadrantRange(q, plot.median)
                navigate({
                  kbVolume: writeRange(r.volume[0], r.volume[1]),
                  kbDifficulty: writeRange(r.difficulty[0], r.difficulty[1]),
                  page: undefined,
                })
              }}
              light={light}
              enrich={
                canEdit &&
                unmeasured.data &&
                unmeasured.data.items.length > 0 && (
                  <PricedOrder
                    status={orders}
                    rows={unmeasured.data.items}
                    disabled={inline.pending}
                    label={t('klEnrichCount', { count: n(unmeasured.data.items.length) })}
                  />
                )
              }
              table={
                <div className="km-table">
                  <ResultPanel query={result}>{(lib) => table(lib.items, lib)}</ResultPanel>
                  {total > 10 && <div className="kl-foot">{pager(10)}</div>}
                </div>
              }
            />
          )}
        </ResultPanel>
      )
    return (
      <>
        <ResultPanel query={result}>{(lib) => table(lib.items, lib)}</ResultPanel>
        {total > 0 && <div className="kl-foot">{pager(filter.size ?? fit.rows ?? 25)}</div>}
      </>
    )
  }
  const activeList = lists.find((l) => l.name === filter.list)
  const tabs = useModeTabs()
  function renderHeader() {
    // One primary action at a time: buying figures wins while the page lacks them.
    const enrich = canEdit && missingOnPage.length > 0 && !selectedCount && mode === 'table'
    return (
      <PageHeader
        title={t('keywordLibrary')}
        tabs={tabs}
        actions={
          <>
            <OrderStatus status={orders} />
            {enrich && (
              <span className="kl-enrich" title={t('klEnrichHint', { count: n(missingOnPage.length) })}>
                <PricedOrder status={orders} rows={missingOnPage} disabled={inline.pending} />
              </span>
            )}
            <Button
              variant="ghost"
              icon="tag"
              className="icon-only"
              aria-label={t('klTagsManage')}
              title={t('klTagsManage')}
              onClick={() => open({ kind: 'tags' })}
            />
            {total > 0 && (
              <ExportKeywords
                rows={rows.map(toEntry)}
                tracking={false}
                scope={
                  data && total > rows.length
                    ? { data, filter: { ...scope, order: filter.order, desc: filter.desc, page: 1 } }
                    : undefined
                }
              />
            )}
            {canEdit && (
              <Button
                {...(enrich || selectedCount || (base.total === 0 && !filtered && !filter.list)
                  ? {}
                  : { variant: 'primary' as const })}
                icon="plus"
                onClick={() => open({ kind: 'add' })}
              >
                {t('klAddKeywords')}
              </Button>
            )}
          </>
        }
      />
    )
  }

  function renderLayout() {
    const volume = readRange(search.kbVolume)
    const difficulty = readRange(search.kbDifficulty)
    const values: FilterValues = {
      ...(search.kbIntent && { intent: { kind: 'choice', values: [search.kbIntent] } }),
      ...(search.kbTopic && { topic: { kind: 'choice', values: [search.kbTopic] } }),
      ...(search.kbVolume && {
        volume: { kind: 'range', from: volume.min ?? null, to: volume.max ?? null },
      }),
      ...(search.kbDifficulty && {
        difficulty: { kind: 'range', from: difficulty.min ?? null, to: difficulty.max ?? null },
      }),
    }
    return (
      <div className="kl-layout" ref={fill}>
        <ListRail
          total={base.total}
          lists={lists}
          tags={tags}
          stages={base.stages}
          figures={{ library: data ?? base, scope: data?.total ?? base.total }}
          list={filter.list}
          tag={filter.tag}
          stage={filter.status}
          canEdit={canEdit}
          choose={(next) =>
            navigate({ kbList: next.list, kbTag: next.tag, kbStatus: next.stage, page: undefined })
          }
          create={(kind) => open({ kind: 'list', start: { mode: kind } })}
          suggest={(s) =>
            inline.run(
              () =>
                client.createKeywordList({
                  mode: 'smart',
                  name: t(s.name),
                  rules: s.rules,
                  color: s.color,
                  icon: s.icon,
                }),
              (res) => {
                navigate({ kbList: res.list.name, page: undefined })
                inform(t('klListSaved'))
              },
            )
          }
          editTags={() => open({ kind: 'tags' })}
          editStages={
            canEdit && mode !== 'board'
              ? () => navigate({ kbMode: 'board', page: undefined })
              : undefined
          }
          editList={(list) => open({ kind: 'list', list })}
        />
        <section
          className="panel kl-main"
          aria-label={activeList?.name ?? t('klAllKeywords')}
          ref={mode === 'table' ? fit.ref : undefined}
        >
          {base.total > 0 && (mode === 'table' || mode === 'matrix') ? (
            <TableFilters
              compact
              lead={
                <span className="kl-search">
                  <Field
                    type="search"
                    label={t('klSearch')}
                    placeholder={t('klSearchPlaceholder')}
                    value={filterText}
                    change={(text) => {
                      setFilterText(text)
                      if (filter.page > 1) navigate({ page: undefined })
                    }}
                  />
                </span>
              }
              quick={[
                { id: 'all', label: t('klQuickAll') },
                {
                  id: 'missing',
                  label: t('klQuickMissing'),
                  count: search.kbData ? undefined : withoutData,
                },
              ]}
              quickValue={search.kbData ? 'missing' : 'all'}
              quickChange={(id) =>
                navigate({ kbData: id === 'missing' ? 'missing' : undefined, page: undefined })
              }
              fields={[
                {
                  id: 'intent',
                  label: t('klIntent'),
                  kind: 'choice',
                  options: [
                    ...IntentSchema.options.map((i) => ({
                      value: i,
                      label: t(intentKey[i]),
                      ...(data?.intents && { count: data.intents[i] }),
                    })),
                    {
                      value: 'unknown',
                      label: t('klIntentUnknown'),
                      ...(data?.intents && { count: data.intents.unknown }),
                    },
                  ],
                },
                { id: 'volume', label: t('klVolume'), kind: 'range', min: 0 },
                { id: 'difficulty', label: t('kwDifficulty'), kind: 'range', min: 0, max: 100 },
                {
                  id: 'topic',
                  label: t('klTopic'),
                  kind: 'choice',
                  options: [
                    { value: '~', label: t('klNoTopic') },
                    ...(base.topics ?? []).map((topic) => ({ value: topic, label: topic })),
                  ],
                },
              ]}
              values={values}
              change={(next) => {
                const intent = next.intent?.kind === 'choice' ? next.intent.values.at(-1) : undefined
                const topic = next.topic?.kind === 'choice' ? next.topic.values.at(-1) : undefined
                const range = (v: FilterValues[string] | undefined) =>
                  v?.kind === 'range' ? writeRange(v.from, v.to) : undefined
                navigate({
                  kbIntent: intent === 'unknown' ? 'unknown' : IntentSchema.safeParse(intent).data,
                  kbTopic: topic,
                  kbVolume: range(next.volume),
                  kbDifficulty: range(next.difficulty),
                  page: undefined,
                })
              }}
              total={filtered ? total : undefined}
              end={
                <>
                  <Select
                    label={t('klView')}
                    value={search.kbView ?? ''}
                    options={[
                      { value: '', label: t('klViewStandard') },
                      ...savedViews.map((v) => ({ value: v.name, label: v.name })),
                    ]}
                    change={(name) => applyView(savedViews.find((v) => v.name === name))}
                  />
                  {mode === 'table' && (
                    <Button icon="sliders" onClick={() => open({ kind: 'columns' })}>
                      <span className="kl-label">{t('klColumns')}</span>{' '}
                      <b className="kr-count">{columns.length + 1}</b>
                    </Button>
                  )}
                </>
              }
              text={{
                label: t('klToolbar'),
                quick: t('klQuick'),
                filter: t('klFilterButton'),
                apply: t('klApply'),
                reset: t('kwReset'),
                removeAll: t('klRemoveAll'),
                remove: (tag) => t('klRemoveTag', { tag }),
                matches: (count) => t('klMatches', { count }),
                contains: t('klContains'),
                excludes: t('klExcludes'),
                from: t('klFrom'),
                to: t('klTo'),
                views: t('klViews'),
                viewName: t('klViewName'),
                saveView: t('klSaveView'),
                deleteView: (name) => t('klDeleteView', { name }),
                noViews: t('klNoViews'),
                close: t('close'),
                cancel: t('cancel'),
                format: n,
              }}
            />
          ) : null}
          {(mode === 'matrix' || mode === 'topics') && base.total > 0 && (
            <div className="kl-matrix-switch">
              <Segments
                label={t('klMatrixKind')}
                value={mode}
                change={(next) => navigate({ kbMode: next, page: undefined })}
                options={[
                  { value: 'matrix', label: t('klMatrixChances'), icon: 'chart' },
                  { value: 'topics', label: t('klMatrixByStage'), icon: 'grid' },
                ]}
              />
            </div>
          )}
          {renderContent()}
        </section>
      </div>
    )
  }

  function renderSelection() {
    return (
      selectedCount > 0 &&
      (mode === 'table' || mode === 'matrix') && (
        <SelectionActions
          rows={chosen.rows}
          all={chosen.all}
          except={chosen.except}
          total={total}
          exportScope={
            data
              ? { data, filter: { ...scope, order: filter.order, desc: filter.desc, page: 1 } }
              : undefined
          }
          filter={scope}
          list={filter.list}
          manualLists={manualLists}
          tags={tags.map((g) => g.name)}
          topics={base.topics ?? []}
          orders={orders}
          selectAll={() => select({ ...none, all: true })}
          clear={() => select(none)}
          done={(message) => {
            select(none)
            inform(message)
          }}
        />
      )
    )
  }

  return (
    <div className="kl">
      {renderHeader()}
      {inline.problem}
      {views.problem}
      {renderLayout()}
      {renderSelection()}
      {toast && (
        <div className="kl-toast" role="status">
          {toast}
        </div>
      )}
      {dialog?.kind === 'columns' && (
        <ColumnsDialog
          columns={columns}
          views={savedViews}
          active={search.kbView}
          canEdit={canEdit}
          close={() => open(undefined)}
          apply={(next) => {
            open(undefined)
            navigate({ kbCols: writeColumns(next) })
          }}
          save={(target, next, keep) => {
            const viewState = toView({ ...state, columns: next }, keep ? filterText : '')
            const stored = keep
              ? viewState
              : {
                  order: viewState.order,
                  desc: viewState.desc,
                  columns: viewState.columns,
                  visible: next,
                  ...(viewState.mode && { mode: viewState.mode }),
                }
            views.run(
              () =>
                typeof target === 'string'
                  ? client.createKeywordView({ name: target, state: stored })
                  : client.updateKeywordView(target.id, { name: target.name, state: stored }),
              (saved) => {
                open(undefined)
                go(
                  path,
                  {
                    ...search,
                    site: site.workspaceId,
                    kbCols: writeColumns(next),
                    kbView: saved.view.name,
                  },
                  true,
                )
                inform(t('klViewSaved'))
              },
            )
          }}
        />
      )}
      {dialog?.kind === 'tags' && (
        <TagsDialog tags={tags} canEdit={canEdit} close={() => open(undefined)} done={inform} />
      )}
      {dialog?.kind === 'list' && (
        <ListDialog
          list={dialog.list}
          start={dialog.start}
          tags={tags.map((g) => g.name)}
          close={() => open(undefined)}
          changed={listChanged}
        />
      )}
      {dialog?.kind === 'add' && (
        <AddKeywords
          list={filter.list && manualLists.includes(filter.list) ? filter.list : undefined}
          close={() => open(undefined)}
          done={(_, done) => {
            open(undefined)
            inform(t('kwSaved', { count: done.changed }))
          }}
        />
      )}
    </div>
  )
}

// Rail and card reach the bottom of the window side by side, so the pager and
// the rail figures sit at its edge. One column on narrow screens grows freely.
function useFillWindow() {
  const [node, ref] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!node) return
    const measure = () => {
      node.style.minHeight = ''
      if (getComputedStyle(node).gridTemplateColumns.split(' ').length < 2) return
      const box = node.getBoundingClientRect()
      // The bottom padding of the containers below the layout.
      let below = 0
      for (let up = node.parentElement; up && up !== document.body; up = up.parentElement) {
        const style = getComputedStyle(up)
        below += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0)
      }
      below = Math.min(64, below)
      node.style.minHeight =
        Math.max(360, window.innerHeight - (box.top + window.scrollY) - below) + 'px'
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('resize', measure)
      node.style.minHeight = ''
    }
  }, [node])
  return ref
}
