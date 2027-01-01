import './bulk-checks.css'
import { useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  EmptyState,
  Field,
  GhostTable,
  Icon,
  Loading,
  Pager,
  Segments,
  SelectionBar,
  SiteMark,
  TableFilters,
  type Column,
  type FilterField,
  type FilterValues,
  type SelectionAction,
} from '@crawlfoundry/ui'
import type {
  CheckedFilter,
  CheckPage,
  CheckQuery,
  CheckTarget,
} from '@crawlfoundry/contracts/evaluations'
import { CheckQuery as Query } from '@crawlfoundry/contracts/evaluations'
import { errorLabel } from './api.ts'
import { managesSite } from './automation-api.ts'
import { CheckCloud } from './bulk-checks-cloud.tsx'
import {
  asOfText,
  authorityTone,
  commonMarket,
  dayOf,
  domainsOf,
  listName,
  placeText,
  savedName,
  selectedList,
  shownLists,
  spamTone,
} from './bulk-checks-data.ts'
import { CheckWindow, type Wanted } from './bulk-checks-new.tsx'
import { usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { OrderLines, useEvaluationOrders, useEvaluationTrash, type Watch } from './evaluation-orders.tsx'
import { useEvaluations, useReload } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { checkArea } from './export-checks.ts'
import { ExportDialog } from './export-dialog.tsx'
import { useCommand, useSiteQuery } from './feature-state.tsx'
import { filterText, pagerText } from './keyword-discovery-table.tsx'
import { filterPages } from './paged.tsx'

const kinds = ['domains.check'] as const
const usual = '-traffic' as const
const marksAtOnce = 100

function filterOf(search: Search): CheckedFilter {
  return {
    ...(search.dcList && { list: search.dcList }),
    ...(search.dcText && { q: search.dcText }),
    ...(search.dcKind && { kind: search.dcKind }),
    ...(search.dcAuthority !== undefined && { minAuthority: search.dcAuthority }),
    ...(search.dcTraffic !== undefined && { minTraffic: search.dcTraffic }),
    ...(search.dcSpam !== undefined && { maxSpam: search.dcSpam }),
  }
}

// A few figures for many domains and pages: every checked one once, with its lists and the day
// of its check, as a table or between authority and visitors.
export function BulkChecks() {
  const { t, site, search, go, path } = usePage()
  const api = useEvaluations()
  const query: CheckQuery = {
    ...filterOf(search),
    page: Math.max(1, search.page ?? 1),
    pageSize: search.kwSize ?? 25,
    sort: search.dcSort ?? usual,
  }
  const result = useSiteQuery(['bulk-checks', { part: 'list', ...query }], (signal) =>
    api.checks(query, signal),
  )
  const reload = useReload()
  const watch = useEvaluationOrders(kinds, reload)
  const trash = useEvaluationTrash(reload)
  const [wanted, want] = useState<Wanted>()
  const load = useCommand('bulk-check-targets')
  const { data } = result
  const none = !!data && data.all === 0
  const list = data && selectedList(data.lists, search.dcList)
  // The same figures for the same country, so the numbers stay comparable.
  const like = list ?? data?.lists[0]
  const again = (targets: string[], from = list) =>
    want({
      targets,
      ...(like && { figures: like.figures, market: like.market, language: like.language }),
      name: from ? savedName(from.name) : t('dcAgainName'),
    })
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch })
  const start = (
    <Button variant="primary" icon="plus" onClick={() => want({ targets: [] })}>
      {t('dcNew')}
    </Button>
  )
  return (
    <div className="stack kd-area dc">
      {load.problem}
      {result.isError ? (
        <>
          <LoadProblem query={result} />
          {errorLabel(result.error) === 'dcChooseList' && (
            <Button onClick={() => change({ dcList: undefined })}>{t('dcAllLists')}</Button>
          )}
        </>
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : none ? (
        <Nothing running={watch.running.length > 0} start={start} />
      ) : (
        <Checks {...{ data, query, change, trash, watch }} again={site.canStart ? again : undefined}>
          {site.canStart && (
            <>
              <Button
                icon={load.pending ? 'loading' : 'refresh'}
                className="icon-only"
                disabled={load.pending || !data.total}
                aria-label={t('dcAgainAll')}
                title={list ? t('dcAgainList', { list: listName(list.name, t) }) : t('dcAgainAll')}
                onClick={() =>
                  load.run(
                    () => api.checkTargets(filterOf(search)),
                    ({ targets }) => again(targets),
                  )
                }
              />
              {start}
            </>
          )}
        </Checks>
      )}
      {(!data || none) && <OrderLines watch={watch}>{trash.line}</OrderLines>}
      {wanted && (
        <CheckWindow
          wanted={wanted}
          hasChecks={!none}
          close={() => want(undefined)}
          bought={(id) => {
            watch.bought(id)
            reload()
          }}
          saved={() => {
            want(undefined)
            reload()
          }}
        />
      )}
    </div>
  )
}

function Nothing({ running, start }: { running: boolean; start: ReactNode }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart && !running)
  const backdrop = (
    <GhostTable
      label={t('dcTitle')}
      columns={[t('dcTarget'), t('dcVisitors'), t('dcAuthority'), t('dcDomains'), t('dcChecked')]}
      rows={8}
    />
  )
  if (running)
    return (
      <EmptyState state="running" backdrop={backdrop} title={t('dcFirstRun')} note={t('evRunsHint')} />
    )
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={backdrop}
      title={t('dcEmpty')}
      ask={lock.ask}
      action={site.canStart ? start : undefined}
    />
  )
}

// Marks of the link gaps and the link profile, set from here.
function useMarks(done: () => void) {
  const { t, site } = usePage()
  const api = useEvaluations()
  const reload = useReload()
  const command = useCommand('bulk-check-marks')
  const [last, setLast] = useState<{ count: number; marked: boolean }>()
  useEffect(() => {
    if (!last) return
    const timer = window.setTimeout(() => setLast(undefined), 6000)
    return () => window.clearTimeout(timer)
  }, [last])
  const line = (last || command.problem) && (
    <div className="kd-toast">
      {command.problem ?? (
        <>
          <Icon name="done" />
          <span>
            {last && t(last.marked ? 'dcMarkedDone' : 'dcUnmarkedDone', { count: last.count })}
          </span>
          <Button
            variant="ghost"
            icon="close"
            className="icon-only"
            aria-label={t('close')}
            onClick={() => setLast(undefined)}
          />
        </>
      )}
    </div>
  )
  const allowed = site.canStart && site.modules?.includes('backlinks') === true
  return {
    line,
    act: allowed
      ? {
          pending: command.pending,
          run: (targets: string[], marked: boolean) =>
            command.run(
              async () => {
                const domains = domainsOf(targets)
                for (let i = 0; i < domains.length; i += marksAtOnce)
                  await api.mark({ domains: domains.slice(i, i + marksAtOnce), marked })
                return domains.length
              },
              (count) => {
                setLast({ count, marked })
                done()
                reload()
              },
            ),
        }
      : undefined,
  }
}

function Checks({
  data,
  query,
  change,
  again,
  trash,
  watch,
  children,
}: {
  data: CheckPage
  query: CheckQuery
  change: (patch: Partial<Search>) => void
  again: ((targets: string[]) => void) | undefined
  trash: ReturnType<typeof useEvaluationTrash>
  watch: Watch
  // The start of a further check, last in the tools of the table.
  children: ReactNode
}) {
  const { t, locale, search, site, openSite, href, data: account } = usePage()
  const api = useEvaluations()
  const cloud = search.dcLayout === 'cloud'
  // Stays when the page, the filter or the view changes.
  const [chosen, setChosen] = useState<string[]>([])
  const [exporting, setExporting] = useState<'all' | 'picked'>()
  const [text, setText] = useState(search.dcText ?? '')
  const marks = useMarks(() => undefined)
  const everyone = useCommand('bulk-check-all')
  useEffect(() => setText(search.dcText ?? ''), [search.dcText])
  useEffect(() => {
    if (text === (search.dcText ?? '')) return
    const timer = window.setTimeout(() => change({ dcText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  const { rows, lists } = data
  const market = cloud ? undefined : commonMarket(rows)
  const picked = new Set(chosen)
  const onPage = rows.filter(({ target }) => picked.has(target))
  const marked = onPage.length > 0 && onPage.every((row) => row.marked)
  const n = (value: number) => value.toLocaleString(locale)
  const list = selectedList(lists, query.list)
  const manages = managesSite(account, site)

  const sortable = (column: string, hint?: string) => ({
    title: column,
    sort: () => 0,
    sortLabel: hint ? t('dcSortBy', { column }) + '. ' + hint : t('dcSortBy', { column }),
  })
  const value = (row: CheckTarget, amount: number | null, tone?: string) =>
    amount !== null ? (
      <span className={tone && 'dc-value ' + tone}>{n(Math.round(amount))}</span>
    ) : (
      <span className="sub" title={t(row.waiting ? 'dcOpenHint' : 'dcNoValue')}>
        {row.waiting ? t('dcOpen') : '–'}
      </span>
    )
  const columns: Column<CheckTarget>[] = [
    {
      ...{ id: 'select', title: t('dcSelectAll'), mobile: true },
      header: (
        <Check
          hiddenLabel
          label={t('dcSelectAll')}
          checked={rows.length > 0 && onPage.length === rows.length}
          change={(on) => {
            const here = new Set(rows.map(({ target }) => target))
            const others = chosen.filter((target) => !here.has(target))
            setChosen(on ? [...others, ...here] : others)
          }}
        />
      ),
      display: ({ target }) => (
        <Check
          hiddenLabel
          label={t('dcSelect', { target })}
          checked={picked.has(target)}
          change={(on) =>
            setChosen(on ? [...chosen, target] : chosen.filter((other) => other !== target))
          }
        />
      ),
    },
    {
      ...{ id: 'target', ...sortable(t('dcTarget')), sort: () => '', mobile: true },
      display: ({ target, marked: remembered }) => {
        const goal = { term: target }
        return (
          <span className="dc-target">
            <SiteMark domain={target.replace(/^https?:\/\/(www\.)?/, '')} />
            <Button
              variant="link"
              title={target}
              href={href('/domain', { site: site.workspaceId, ...goal })}
              onClick={() => openSite(site, '/domain', goal)}
            >
              <bdi>{target.replace(/^https?:\/\//, '')}</bdi>
            </Button>
            {remembered && (
              <span className="dc-mark" role="img" aria-label={t('dcMarked')} title={t('dcMarked')}>
                <Icon name="bookmark" />
              </span>
            )}
          </span>
        )
      },
    },
    {
      ...{ id: 'traffic', numeric: true, mobile: true },
      ...sortable(t('dcVisitors'), t('dcVisitorsHint')),
      display: (row) => (
        <>
          {value(row, row.traffic)}
          {!market && row.traffic !== null && (
            <small className="sub"> · {placeText(row, t, locale)}</small>
          )}
        </>
      ),
    },
    {
      ...{ id: 'authority', numeric: true, mobile: true },
      ...sortable(t('dcAuthority'), t('dcAuthorityHint')),
      display: (row) => value(row, row.authority, authorityTone(row.authority ?? 0)),
    },
    {
      ...{ id: 'referringDomains', numeric: true },
      ...sortable(t('dcDomains'), t('dcDomainsHint')),
      display: (row) => value(row, row.referringDomains),
    },
    {
      ...{ id: 'spamScore', numeric: true, ...sortable(t('dcSpam'), t('dcSpamHint')) },
      display: (row) => value(row, row.spamScore, spamTone(row.spamScore ?? 0)),
    },
    {
      ...{ id: 'list', ...sortable(t('dcList')), sort: () => '' },
      display: ({ lists: own }) => {
        const all = own.map((name) => listName(name, t))
        return (
          <span className="dc-lists" title={all.join(', ')}>
            <bdi>{all[0]}</bdi>
            {all.length > 1 && <span className="sub">{t('dcMore', { count: n(all.length - 1) })}</span>}
          </span>
        )
      },
    },
    {
      ...{ id: 'measuredAt', numeric: true, ...sortable(t('dcChecked'), t('dcCheckedHint')) },
      display: ({ at, waiting }) =>
        at !== null ? (
          <span title={new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(at)}>
            {dayOf(at, t, locale)}
          </span>
        ) : (
          <span className="sub">{waiting ? t('dcOpen') : '–'}</span>
        ),
    },
  ]
  const sort = query.sort ?? usual
  const descending = sort.startsWith('-')
  const quick = [
    { id: 'all', label: t('dcAll'), count: data.all },
    ...shownLists(lists, query.list).map(({ name, targets }) => ({
      ...{ id: 'list:' + name, label: listName(name, t), count: targets },
    })),
  ]
  const fields: FilterField[] = [
    ...(lists.length > 4
      ? [
          {
            ...{ id: 'list', label: t('dcList'), kind: 'choice' as const, find: t('dcList') },
            options: lists.map(({ name, targets }) => ({
              ...{ value: name, label: listName(name, t), count: targets },
            })),
          },
        ]
      : []),
    {
      ...{ id: 'kind', label: t('dcKind'), kind: 'choice', chips: true },
      options: [
        { value: 'domain', label: t('dcKindDomain') },
        { value: 'page', label: t('dcKindPage') },
      ],
    },
    {
      ...{ id: 'authority', label: t('dcAuthority'), kind: 'range', only: 'from' },
      min: 0,
      max: 100,
      step: 1,
    },
    { id: 'traffic', label: t('dcVisitors'), kind: 'range', only: 'from', min: 0, step: 1 },
    { id: 'spam', label: t('dcSpam'), kind: 'range', only: 'to', min: 0, max: 100, step: 1 },
  ]
  const values: FilterValues = {
    ...(query.kind && { kind: { kind: 'choice', values: [query.kind] } }),
    ...(query.minAuthority !== undefined && {
      authority: { kind: 'range', from: query.minAuthority, to: null },
    }),
    ...(query.minTraffic !== undefined && {
      traffic: { kind: 'range', from: query.minTraffic, to: null },
    }),
    ...(query.maxSpam !== undefined && { spam: { kind: 'range', from: null, to: query.maxSpam } }),
  }
  const apply = (next: FilterValues) => {
    const edge = (id: string, side: 'from' | 'to') => {
      const field = next[id]
      return (field?.kind === 'range' ? field[side] : null) ?? undefined
    }
    const one = (id: string) => {
      const field = next[id]
      return field?.kind === 'choice' && field.values.length === 1 ? field.values[0] : undefined
    }
    const kind = one('kind')
    change({
      ...(one('list') !== undefined && { dcList: one('list') }),
      dcKind: kind === 'domain' || kind === 'page' ? kind : undefined,
      dcAuthority: edge('authority', 'from'),
      dcTraffic: edge('traffic', 'from'),
      dcSpam: edge('spam', 'to'),
    })
  }
  const own = async (signal: AbortSignal) => (await api.checks({ ...query, file: true }, signal)).rows
  const everything = async (signal: AbortSignal, progress: (done: number) => void) => {
    const all: CheckTarget[] = []
    for (let number = 1; ; number++) {
      const part = await api.checks({ ...query, file: true, page: number, pageSize: 200 }, signal)
      all.push(...part.rows)
      progress(all.length)
      if (!part.rows.length || all.length >= part.total) return all
    }
  }
  const pager = pagerText(t, locale)
  const asOf = asOfText(data, market, t, locale)
  const filter = filterOf(search)
  const actions: SelectionAction[] = [
    ...(again
      ? [
          {
            ...{ id: 'again', label: t('dcAgainPicked'), short: t('dcAgainShort') },
            ...{ icon: 'refresh' as const, priority: 0 },
            run: () => again(chosen),
          },
        ]
      : []),
    ...(marks.act
      ? [
          {
            ...{ id: 'mark', icon: 'link' as const, priority: 1, disabled: marks.act.pending },
            label: t(marked ? 'dcUnmark' : 'dcMark'),
            short: t(marked ? 'dcUnmark' : 'dcMark'),
            run: () => marks.act?.run(chosen, !marked),
          },
        ]
      : []),
    {
      ...{ id: 'export', label: t('klExportSelected'), short: t('klExport') },
      ...{ icon: 'download' as const, priority: 2, iconOnly: true },
      run: () => setExporting('picked'),
    },
  ]
  return (
    <section className="panel bl2-table kl-table dc-table" aria-label={t('dcTitle')}>
      <TableFilters
        pages={filterPages}
        compact
        inlineTags={1}
        lead={
          (data.all > 25 || query.q) && (
            <Field type="search" label={t('dcFind')} maxLength={64} value={text} change={setText} />
          )
        }
        quick={quick}
        quickValue={query.list === undefined ? 'all' : 'list:' + (list?.name ?? query.list)}
        quickChange={(id) => change({ dcList: id === 'all' ? undefined : id.slice(5) })}
        fields={fields}
        values={values}
        change={apply}
        text={filterText(t, n)}
        end={
          <>
            <Segments
              label={t('dcView')}
              value={cloud ? 'cloud' : 'table'}
              options={[
                { value: 'table', label: t('dcAsTable') },
                { value: 'cloud', label: t('dcAsCloud') },
              ]}
              change={(next) =>
                change({ dcLayout: next === 'cloud' ? next : undefined, page: search.page })
              }
            />
            {manages && (
              <Button
                icon="trash"
                className="icon-only"
                disabled={!list || trash.pending}
                aria-label={t('dcTrashList')}
                title={t(list ? 'dcTrashList' : 'dcTrashFirst')}
                onClick={() =>
                  list &&
                  trash.remove({ kind: 'domains.check', list: list.name }, () =>
                    change({ dcList: undefined }),
                  )
                }
              />
            )}
            <Button
              icon="download"
              className="icon-only"
              aria-label={t('klExport')}
              title={t('klExport')}
              onClick={() => setExporting('all')}
            />
            {children}
          </>
        }
      />
      {cloud ? (
        <CheckCloud
          filter={filter}
          total={data.total}
          chosen={chosen}
          setChosen={setChosen}
          mark={marks.act}
          again={again}
        />
      ) : (
        <DataTable<CheckTarget>
          caption={t('dcTitle')}
          rows={rows}
          columns={columns}
          identify={({ target }) => target}
          empty={
            <p className="sub bl2-empty-list">
              {t('dcNone')}{' '}
              <Button
                variant="link"
                onClick={() =>
                  change({
                    ...{ dcList: undefined, dcText: undefined, dcKind: undefined },
                    ...{ dcAuthority: undefined, dcTraffic: undefined, dcSpam: undefined },
                  })
                }
              >
                {t('dcReset')}
              </Button>
            </p>
          }
          serverSort={{
            column: descending ? sort.slice(1) : sort,
            descending,
            change: (column, down) =>
              change({ dcSort: Query.shape.sort.safeParse((down ? '-' : '') + column).data }),
          }}
        />
      )}
      {cloud ? (
        <p className="sub dc-as-of">{asOf}</p>
      ) : (
        data.total > 0 && (
          <Pager
            page={query.page}
            pageSize={query.pageSize}
            total={data.total}
            change={({ page: next, pageSize }) =>
              change({
                page: next > 1 ? next : undefined,
                kwSize: pageSize === 50 || pageSize === 100 ? pageSize : undefined,
              })
            }
            text={{
              ...pager,
              range: (from, to, total) => pager.range(from, to, total) + (asOf && ' · ' + asOf),
            }}
          />
        )
      )}
      {!cloud && chosen.length > 0 && (
        <SelectionBar
          label={t('evSelection')}
          count={t('evSelected', { count: n(chosen.length) })}
          extra={
            data.total > rows.length &&
            data.total <= 1000 &&
            chosen.length < data.total && (
              <Button
                variant="link"
                disabled={everyone.pending}
                onClick={() =>
                  everyone.run(
                    () => api.checkTargets(filter),
                    ({ targets }) => setChosen(targets),
                  )
                }
              >
                {t('dcPickAll', { count: n(data.total) })}
              </Button>
            )
          }
          measureExtra={<span>{t('dcPickAll', { count: n(data.total) })}</span>}
          actions={actions}
          close={() => setChosen([])}
          closeLabel={t('klSelectionClear')}
          moreLabel={t('klMore')}
        />
      )}
      <OrderLines watch={watch}>
        {(trash.line || marks.line || everyone.problem) && (
          <>
            {trash.line}
            {marks.line}
            {everyone.problem}
          </>
        )}
      </OrderLines>
      {exporting && (
        <ExportDialog
          area={checkArea({ t, locale })}
          initial={exporting}
          filtered={Object.keys(filter).length > 0}
          close={() => setExporting(undefined)}
          scopes={{
            picked: {
              count: chosen.length,
              load: async (signal) =>
                (await everything(signal, () => undefined)).filter(({ target }) => picked.has(target)),
            },
            page: { count: rows.length, load: own },
            all: { count: data.total, load: everything },
          }}
        />
      )}
    </section>
  )
}
