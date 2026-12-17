import { useState } from 'react'
import { Badge, Button, PageHeader, Icon, Notice, Panel } from '@crawlfoundry/ui'
import {
  Intent as IntentSchema,
  PositionBand,
  bulkLimit,
  pageSize,
  type Filter,
  type Library,
  type MatrixAxis,
  type ModifyKeywords,
  type SavedView,
  type SavedViewState,
  type ViewMode,
} from '@crawlfoundry/contracts/keywords'
import { usePage, type Search } from './context.ts'
import { useLibrary } from './keyword-library-query.ts'
import { ResultPanel, useCommand } from './feature-state.tsx'
import { AddKeywords } from './keyword-dialogs.tsx'
import { BulkActions } from './keyword-library-actions.tsx'
import { KeywordOrderHistory, useKeywordOrders } from './keyword-orders.tsx'
import { ExportKeywords } from './keyword-library-export.tsx'
import { aggregateDemand, libraryDefaults, toEntry, type Entry } from './keyword-library-data.ts'
import {
  exampleEntries,
  exampleLists,
  exampleSummary,
  filterExamples,
  type ExampleState,
} from './keyword-library-examples.ts'
import { FilterBar, focusFor } from './keyword-library-filters.tsx'
import { LibrarySummary, LibraryTable } from './keyword-library-view.tsx'
import { SavedViewsControl, useKeywordViews } from './keyword-library-views.tsx'
import { ListManagerDialog, useKeywordLists, type ListChangeEvent } from './keyword-lists-dialogs.tsx'
import { MatrixView, toBulkFilter } from './keyword-library-matrix.tsx'
import { AutomationHeadControl, AutomationToolView } from './automation-tool.tsx'
import { RankingOverview } from './ranking.tsx'
import { rankingFilter } from './ranking-data.ts'
import { RankCampaigns } from './rank-campaigns.tsx'

export { Intent, MarketInfo, positionText } from './keyword-library-view.tsx'

export function KeywordLibrary({ tracking = false }: { tracking?: boolean }) {
  const { site, search, sample: demo } = usePage()
  const defaults = tracking ? rankingFilter(search) : libraryDefaults
  const base = useLibrary(defaults)
  const checkOther = tracking && base.data?.total === 0
  const database = useLibrary(libraryDefaults, checkOther)
  const [preview, showPreview] = useState<boolean>()
  const [notice, inform] = useState('')
  function render(data: Library, empty: boolean) {
    // Keep an outstanding charge visible even after the last keyword was removed.
    const sample = empty && (preview ?? ((!tracking || demo) && !data.hasOrders))
    return (
      <Contents
        key={String(site.accessRevision) + '/' + String(sample)}
        data={data}
        defaults={defaults}
        tracking={tracking}
        example={sample}
        toggle={empty ? () => showPreview(!sample) : undefined}
        notice={notice}
        inform={inform}
      />
    )
  }
  return (
    <ResultPanel query={base}>
      {(data) =>
        checkOther ? (
          <ResultPanel query={database}>{(all) => render(data, all.total === 0)}</ResultPanel>
        ) : (
          render(data, data.total === 0)
        )
      }
    </ResultPanel>
  )
}
type Props = {
  data: Library
  defaults: Filter
  tracking: boolean
  example: boolean
  toggle: (() => void) | undefined
  notice: string
  inform: (message: string) => void
}
function Contents({ data, defaults, tracking, example, toggle, notice, inform }: Props) {
  const orders = useKeywordOrders(!example && (tracking || data.total > 0 || data.hasOrders === true))
  const { t, site, locale, search, openSite, path, go, filterText, setFilterText, client } = usePage()
  const [filters, set] = useState<Filter>(() =>
    example
      ? defaults
      : {
          ...defaults,
          ...(filterText && { text: filterText }),
          market: search.kwMarket,
          language: search.kwLanguage,
          device: search.kwDevice,
        },
  )
  const [status, state] = useState<ExampleState>()
  const [adding, add] = useState(false)
  const [manageLists, setManageLists] = useState(false)
  const [mode, setMode] = useState<ViewMode>('table')
  const [matrixAxis, setMatrixAxis] = useState<MatrixAxis>('intent')
  const [activeViewId, setActiveViewId] = useState('')
  const [picked, select] = useState<Entry[]>([])
  const [allMatching, setAllMatching] = useState(false)
  const inlineCmd = useCommand('kw-inline')
  const preset = search.kwPreset ?? 'standard'
  const focus = focusFor(search.kwFilter, tracking, example)
  const sampleList =
    example && filters.list ? exampleLists.find((label) => label === filters.list) : undefined
  const q: Filter = {
    ...filters,
    since: defaults.since,
    rankDepth: defaults.rankDepth,
    list: sampleList ? t(sampleList) : filters.list,
    page: example ? 1 : (search.page ?? 1),
    focus,
  }
  const filtered = !!(
    q.text ||
    q.list ||
    q.listId ||
    q.topic ||
    q.topicState ||
    q.intent ||
    q.priority ||
    q.positionBand ||
    q.market ||
    q.device ||
    q.language ||
    q.origin ||
    q.url ||
    q.focus ||
    status
  )
  const active = filtered || q.page > 1 || q.order !== defaults.order || q.desc !== defaults.desc
  const result = useLibrary(q, !example && active)
  const listsQuery = useKeywordLists(!example)
  const viewsQuery = useKeywordViews(!example && !tracking)
  const listFilter = { ...libraryDefaults, list: q.list }
  const listTotal = useLibrary(listFilter, !!q.list && !example && !tracking)
  const source = active ? result.data : data
  const examples = example ? exampleEntries(t, tracking) : []
  const sampleGroup = q.list ? examples.filter((r) => r.lists.includes(q.list ?? '')) : examples
  const base = example ? exampleSummary(examples) : data
  const allListNames = example
    ? base.lists
    : [...new Set([...base.lists, ...(listsQuery.data?.lists.map((l) => l.name) ?? [])])].sort()
  const smartListNames = new Set(
    (listsQuery.data?.lists ?? []).filter((l) => l.mode === 'smart').map((l) => l.name),
  )
  const manualLists = allListNames.filter((name) => !smartListNames.has(name))
  const filterSummary = { ...base, lists: allListNames, topics: data.topics ?? [] }
  const measured = q.list ? listTotal.data : data
  const group = example ? exampleSummary(sampleGroup) : measured
  const demand =
    group && !tracking
      ? aggregateDemand(example ? sampleGroup : (measured?.items.map(toEntry) ?? []), group.total)
      : []
  const rows = example
    ? filterExamples(examples, q, status).filter((r) => {
        if (q.topic && !r.lists.includes(q.topic)) return false
        if (q.topicState === 'unassigned' && r.lists.length > 0) return false
        if (q.intent === 'unknown' && r.metrics?.intent != null) return false
        if (q.intent && q.intent !== 'unknown' && r.metrics?.intent !== q.intent) return false
        if (q.positionBand === 'top3' && !(r.position !== null && r.position <= 3)) return false
        if (
          q.positionBand === 'pos4_10' &&
          !(r.position !== null && r.position >= 4 && r.position <= 10)
        )
          return false
        if (
          q.positionBand === 'pos11_20' &&
          !(r.position !== null && r.position >= 11 && r.position <= 20)
        )
          return false
        if (q.positionBand === 'pos21_plus' && !(r.position !== null && r.position > 20)) return false
        if (q.positionBand === 'unranked' && r.position !== null) return false
        return true
      })
    : (source?.items.map(toEntry) ?? [])
  const total = example ? rows.length : (source?.total ?? 0)
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const selected = picked.map((p) => byId.get(p.id) ?? p)
  const canEdit = site.canStart
  const ready = example || !active || (!result.isError && !!result.data)
  const query: Search = {
    ...(tracking && { rnDepth: search.rnDepth, rnView: search.rnView, rnGroup: search.rnGroup }),
    zeit: tracking ? search.zeit : undefined,
    page: q.page > 1 ? q.page : undefined,
    kwPreset: !tracking && preset !== 'standard' ? preset : undefined,
    kwFilter: focus,
  }
  const currentViewState: SavedViewState = {
    ...toBulkFilter(q),
    order: q.order,
    desc: q.desc,
    columns: preset,
    mode,
    axis: matrixAxis,
  }
  function navigate(changes: Search) {
    go(path, { site: site.workspaceId, ...query, ...changes }, true)
  }
  function clearSelection() {
    select([])
    setAllMatching(false)
  }
  function updateSelection(next: Entry[]) {
    select(next)
    if (allMatching) setAllMatching(false)
  }
  function update(patch: Partial<Filter>, next?: ExampleState) {
    if (!example && 'text' in patch) setFilterText(patch.text ?? '')
    const filterKeysChanged = Object.keys(patch).some(
      (key) => key !== 'page' && key !== 'order' && key !== 'desc',
    )
    if (filterKeysChanged) setAllMatching(false)
    set({
      ...filters,
      ...patch,
      ...(example && patch.list ? { list: exampleLists.find((label) => t(label) === patch.list) } : {}),
    })
    state(next)
    inform('')
    const page = patch.page ?? 1
    const nextFocus = 'focus' in patch ? patch.focus : q.focus
    if (page !== q.page || nextFocus !== q.focus)
      navigate({ page: page === 1 ? undefined : page, kwFilter: nextFocus })
  }
  function reset() {
    setFilterText('')
    set(defaults)
    state(undefined)
    setActiveViewId('')
    clearSelection()
    inform('')
    navigate({ page: undefined, kwFilter: undefined })
  }
  function handleListChanged(event: ListChangeEvent) {
    if (event.kind === 'updated') {
      if (filters.list === event.previousName) {
        set({ ...filters, list: event.list.name })
        setAllMatching(false)
      }
      inform(t('klListSaved'))
      return
    }
    if (event.kind === 'deleted') {
      if (filters.list === event.name) {
        set({ ...filters, list: undefined })
        clearSelection()
      }
      inform(t('klListDeleted'))
      return
    }
    inform(t('klListSaved'))
  }
  function applySavedView(view: SavedView | null) {
    if (!view) {
      reset()
      setMode('table')
      setMatrixAxis('intent')
      navigate({ kwPreset: undefined, page: undefined, kwFilter: undefined })
      return
    }
    setActiveViewId(view.id)
    setFilterText(view.state.text ?? '')
    clearSelection()
    setMode(view.state.mode ?? 'table')
    setMatrixAxis(view.state.axis ?? 'intent')
    set({
      ...defaults,
      ...(view.state.focus && { focus: view.state.focus }),
      ...(view.state.url && { url: view.state.url }),
      ...(view.state.text && { text: view.state.text }),
      ...(view.state.origin && { origin: view.state.origin }),
      ...(view.state.list && { list: view.state.list }),
      ...(view.state.topic && { topic: view.state.topic }),
      ...(view.state.topicState && { topicState: view.state.topicState }),
      ...(view.state.intent && { intent: view.state.intent }),
      ...(view.state.priority && { priority: view.state.priority }),
      ...(view.state.positionBand && { positionBand: view.state.positionBand }),
      ...(view.state.market && { market: view.state.market }),
      ...(view.state.device && { device: view.state.device }),
      ...(view.state.language && { language: view.state.language }),
      ...(view.state.tracked !== undefined && { tracked: view.state.tracked }),
      order: view.state.order,
      desc: view.state.desc,
      page: 1,
    })
    navigate({
      page: undefined,
      kwFilter: view.state.focus,
      kwPreset: view.state.columns === 'standard' ? undefined : view.state.columns,
    })
  }
  function handleDrillDown(topic: string | null, axis: MatrixAxis, column?: string) {
    const patch: Partial<Filter> = {
      page: 1,
      topic: topic ?? undefined,
      topicState: topic ? undefined : 'unassigned',
    }
    if (axis === 'intent' && column) {
      patch.intent = column === 'unknown' ? 'unknown' : IntentSchema.parse(column)
      patch.positionBand = undefined
    } else if (axis === 'position' && column) {
      patch.positionBand = PositionBand.parse(column)
      patch.intent = undefined
    }
    setMode('table')
    update(patch, status)
  }
  function handleInlineChange(row: Entry, change: ModifyKeywords['change']): Promise<boolean> {
    const saved = row.saved
    if (!saved || !canEdit || inlineCmd.pending) return Promise.resolve(false)
    return new Promise((resolve) => {
      inlineCmd.run(
        () =>
          client
            .modifyKeywords({ targets: [{ id: saved.id, version: saved.version }], change })
            .catch((error: unknown) => {
              resolve(false)
              throw error
            }),
        () => {
          inform(t('kwUpdated'))
          resolve(true)
        },
      )
    })
  }
  const browse = (r: Entry) =>
    openSite(site, '/keyword', { ...query, term: r.id, origin: tracking ? 'tracking' : 'database' })
  const trackingSummary = base.withSerp
    ? [
        t('klRanks', {
          top: base.topTen.toLocaleString(locale),
          total: base.withSerp.toLocaleString(locale),
        }),
        base.withSerp < base.total
          ? t('klMeasured', {
              measured: base.withSerp.toLocaleString(locale),
              total: base.total.toLocaleString(locale),
            })
          : null,
      ]
        .filter(Boolean)
        .join(' ')
    : t('klTracked', { count: base.total }) + ' ' + t('klNoRank')
  const emptyNotice = (
    <div className="feature-pad">
      <Notice
        icon="bookmark"
        title={t(filtered || q.page > 1 ? 'kwNoResults' : tracking ? 'kwTrackEmpty' : 'kwNoData')}
        action={
          filtered || q.page > 1 ? (
            <Button onClick={reset}>{t('kwReset')}</Button>
          ) : (
            <div className="actions">
              <Button onClick={() => openSite(site, tracking ? '/datenbank' : '/keywords')}>
                {t(tracking ? 'kwView' : 'keywordResearch')}
              </Button>
              {toggle && <Button onClick={toggle}>{t('klShowExamples')}</Button>}
            </div>
          )
        }
      />
    </div>
  )
  const table = (
    <>
      <LibraryTable
        rows={rows}
        filter={q}
        preset={preset}
        selected={selected}
        select={updateSelection}
        open={browse}
        sort={(order, desc) => update({ order, desc }, status)}
        editable={canEdit && !example}
        inlineBusy={inlineCmd.pending}
        onInlineChange={handleInlineChange}
        empty={emptyNotice}
      />
      {!!rows.length && (
        <div className="kl-footer feature-row split">
          <span className="sub">
            {t('klTotal', { number: rows.length, total: total.toLocaleString(locale) })}
          </span>
          {pages > 1 && (
            <div className="feature-row">
              <span className="sub">{t('kwPageNumber', { page: q.page, pages })}</span>
              <Button
                icon="left"
                aria-label={t('kwEarlier')}
                disabled={q.page <= 1}
                onClick={() => update({ page: q.page - 1 }, status)}
              />
              <Button
                icon="right"
                aria-label={t('kwMore')}
                disabled={q.page >= pages}
                onClick={() => update({ page: q.page + 1 }, status)}
              />
            </div>
          )}
        </div>
      )}
    </>
  )
  const matrixNode = (
    <MatrixView
      axis={matrixAxis}
      changeAxis={setMatrixAxis}
      filter={q}
      example={example}
      exampleRows={examples}
      onDrillDown={handleDrillDown}
      empty={emptyNotice}
    />
  )
  const pageAllChecked = rows.length > 0 && rows.every((r) => selected.some((s) => s.id === r.id))
  const canSelectAllMatching =
    !example && canEdit && pageAllChecked && total > selected.length && total <= bulkLimit
  return (
    <div className={'stack kl' + (tracking ? ' kl-ranked' : ' kl-db kl-' + preset)}>
      <PageHeader
        title={t(tracking ? 'rankings' : 'keywordLibrary')}
        context={
          tracking &&
          base.total > 0 && (
            <span className="sub">
              {!example && search.zeit && search.zeit !== 'all'
                ? t('klTracked', { count: base.total })
                : trackingSummary}
            </span>
          )
        }
        actions={
          <>
            {example && toggle && (
              <Button
                className="kl-sample"
                variant="ghost"
                aria-label={t('krExample') + ' · ' + t('klShowOwn')}
                title={t('klShowOwn')}
                onClick={() => {
                  reset()
                  toggle()
                }}
              >
                <Badge tone="amber">{t('krExample')}</Badge>
                <Icon name="close" />
              </Button>
            )}
            {tracking && !example && <AutomationHeadControl tool="tracking" />}
            {!example && <KeywordOrderHistory status={orders} />}
            {(!tracking || !example) &&
              ready &&
              rows.length > 0 &&
              !selected.length &&
              mode === 'table' && (
                <ExportKeywords
                  rows={rows}
                  tracking={tracking}
                  scope={pages > 1 && source && !example ? { data: source, filter: q } : undefined}
                />
              )}
            {canEdit && !example && !tracking && base.total === 0 && (
              <Button variant="ghost" icon="folder" onClick={() => setManageLists(true)}>
                {t('klManageLists')}
              </Button>
            )}
            {canEdit && (
              <Button
                variant={adding || selected.length > 0 ? 'plain' : 'primary'}
                icon="plus"
                onClick={() => add(true)}
              >
                {t('kwAdd')}
              </Button>
            )}
          </>
        }
      />
      {notice && (
        <Notice
          tone="teal"
          icon="done"
          title={notice}
          action={
            <Button variant="ghost" icon="close" aria-label={t('close')} onClick={() => inform('')} />
          }
        />
      )}
      {inlineCmd.problem}
      {tracking && !example && search.ansicht === 'automation' ? (
        <>
          <div>
            <Button
              variant="link"
              icon="left"
              onClick={() => navigate({ ansicht: undefined })}
            >
              {t('back')} · {t('rankings')}
            </Button>
          </div>
          <AutomationToolView tool="tracking" />
        </>
      ) : (
        <>
          {!tracking &&
            (!example && q.list ? (
              <ResultPanel query={listTotal}>
                {(value) => <LibrarySummary data={value} demand={demand} />}
              </ResultPanel>
            ) : (
              group && <LibrarySummary data={group} demand={demand} />
            ))}
          {tracking && !example && data.total > 0 && <RankingOverview data={data} filter={defaults} />}
          {tracking && !example && site.canStart && orders.data?.canOrder && (
            <RankCampaigns enabled={orders.allowed} />
          )}
          <Panel
            className="kl-table"
            title={tracking && !example && data.total > 0 ? t('rnManagement') : undefined}
          >
            {tracking && !example && data.total > 0 && (
              <div className="feature-pad sub">
                {t('rnLatest')}{' '}
                {t(
                  orders.allowed
                    ? 'rcAvailable'
                    : orders.data?.canOrder
                      ? 'rcDisabled'
                      : canEdit
                        ? 'rnManual'
                        : 'rnReadOnly',
                )}
              </div>
            )}
            {base.total > 0 && (
              <FilterBar
                filter={q}
                state={status}
                preset={preset}
                mode={mode}
                changeMode={(nextMode) => {
                  setMode(nextMode)
                  clearSelection()
                }}
                data={filterSummary}
                example={example}
                canEdit={canEdit}
                onManageLists={() => setManageLists(true)}
                viewsControl={
                  viewsQuery.data ? (
                    <SavedViewsControl
                      views={viewsQuery.data.views}
                      activeId={activeViewId}
                      currentState={currentViewState}
                      canEdit={canEdit}
                      onApply={applySavedView}
                      onSaved={(view) => {
                        setActiveViewId(view.id)
                        inform(t('klViewSaved'))
                      }}
                      onDeleted={(id) => {
                        if (activeViewId === id) setActiveViewId('')
                        inform(t('klViewDeleted'))
                      }}
                    />
                  ) : undefined
                }
                update={update}
                reset={reset}
                changePreset={(value) => {
                  if (value === 'ranking' && q.order === 'difficulty')
                    set({ ...filters, order: defaults.order, desc: defaults.desc })
                  navigate({ kwPreset: value === 'standard' ? undefined : value })
                }}
              />
            )}
            {mode === 'matrix' && !tracking ? (
              matrixNode
            ) : example || !active ? (
              table
            ) : (
              <ResultPanel query={result}>{() => table}</ResultPanel>
            )}
          </Panel>
          {selected.length > 0 && ready && mode === 'table' && (
            <BulkActions
              orders={orders}
              rows={selected}
              list={q.list}
              lists={allListNames}
              manualLists={manualLists}
              topics={data.topics ?? []}
              allMatching={allMatching}
              totalMatching={total}
              canSelectAllMatching={canSelectAllMatching}
              onSelectAllMatching={() => setAllMatching(true)}
              filter={toBulkFilter(q)}
              tracking={tracking}
              clear={clearSelection}
              done={(message) => {
                clearSelection()
                if (q.page > 1) navigate({ page: undefined })
                inform(message)
              }}
            />
          )}
          {tracking && !example && data.total > 0 && <div className="sub">{t('klRankNote')}</div>}
          {!tracking && preset === 'potenzial' && <div className="sub">{t('klScenario')}</div>}
        </>
      )}
      {adding && (
        <AddKeywords
          tracked={tracking}
          close={() => add(false)}
          done={(_, result) => {
            add(false)
            reset()
            inform(t('kwSaved', { count: result.changed }))
          }}
        />
      )}
      {manageLists && !example && canEdit && (
        <ListManagerDialog
          close={() => setManageLists(false)}
          onSelectList={(name) => update({ list: name, page: 1 }, status)}
          onChanged={handleListChanged}
        />
      )}
    </div>
  )
}
