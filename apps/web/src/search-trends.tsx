import './search-trends.css'
import { useLayoutEffect, useEffect, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  EmptyState,
  Field,
  GhostTable,
  ListField,
  Loading,
  PageHeader,
  Pager,
  Segments,
  TableFilters,
  YearHead,
  YearHeat,
  YearPlan,
  type Column,
} from '@crawlfoundry/ui'
import type { Trend, TrendPage, TrendQuery } from '@crawlfoundry/contracts/evaluations'
import { readPhrases, TrendsInput } from '@crawlfoundry/contracts/agent/search-trends'
import { Market } from '@crawlfoundry/contracts/keywords'
import { collectPages } from './collect-pages.ts'
import { managesSite } from './automation-api.ts'
import { usePage, type Search } from './context.ts'
import { useLocked } from './empty-state-owner.tsx'
import { OrderLines, useEvaluationOrders, useEvaluationTrash, type Watch } from './evaluation-orders.tsx'
import { useEvaluations, useReload } from './evaluations-api.ts'
import { LoadProblem } from './evidence.tsx'
import { ExportDialog } from './export-dialog.tsx'
import { trendArea } from './export-trends.ts'
import { useSiteQuery } from './feature-state.tsx'
import { lastPage } from './keyword-library-state.ts'
import { KeywordDatabaseLink } from './keyword-database-link.tsx'
import { AdoptionNote, useAdoption } from './keyword-window.tsx'
import { KeywordBar } from './keyword-window-bar.tsx'
import { filterText, pagerText } from './keyword-discovery-table.tsx'
import { Delta } from './overview-ai-parts.tsx'
import { useResearchTabs } from './research-tabs.ts'
import { TrendPurchase, type Asked } from './search-trends-buy.tsx'
import {
  adviceOf,
  asOfText,
  trendAverage,
  barsOf,
  headMonths,
  heatOf,
  passed,
  placeText,
} from './search-trends-data.ts'
import { TrendWindow } from './search-trends-window.tsx'
import { filterPages } from './paged.tsx'

const kinds = ['research.trends'] as const
const usual = 'urgency' as const
// Where a phrase is saved as a keyword: the country and language its trend was bought for.
const marketOf = (row: Trend | undefined) =>
  Market.parse({
    ...{ market: row?.market ?? 'DE', language: row?.language ?? 'de' },
    ...{ device: 'desktop', engine: 'google', location: null },
  })

// When people search for a phrase: its usual year as a table, or the next twelve months as a
// schedule. Both show the same phrases in the same order.
export function SearchTrends() {
  const { t, site, search, go, path } = usePage()
  const api = useEvaluations()
  const tabs = useResearchTabs('trends')
  const query: TrendQuery = {
    page: Math.max(1, search.page ?? 1),
    pageSize: search.kwSize ?? 25,
    sort: search.trSort ?? usual,
    ...(search.trShow && { show: search.trShow }),
    ...(search.trText && { text: search.trText }),
  }
  const result = useSiteQuery(['search-trends', { ...query, part: 'list' }], (signal) =>
    api.trends(query, signal),
  )
  const reload = useReload()
  const watch = useEvaluationOrders(kinds, reload)
  const trash = useEvaluationTrash(reload)
  const [asked, ask] = useState<Asked>()
  const [text, setText] = useState('')
  const change = (patch: Partial<Search>) => go(path, { ...search, page: undefined, ...patch })
  const { data } = result
  const page = lastPage(query.page, query.pageSize, result.isPlaceholderData ? undefined : data?.total)
  useLayoutEffect(() => {
    if (page !== query.page) go(path, { ...search, page: page > 1 ? page : undefined }, true)
  }, [page, query.page, go, path, search])
  const nothing = !!data && data.counts.all === 0 && !query.text
  const form = (
    <form
      className="tr-ask"
      onSubmit={(event) => {
        event.preventDefault()
        const phrases = readPhrases(text)
        if (phrases.length) ask({ phrases })
      }}
    >
      <ListField
        label={t('trPhrases')}
        placeholder={t(nothing ? 'trExample' : 'trPhrases')}
        value={text}
        change={setText}
      />
      <Button type="submit" variant="primary" disabled={!readPhrases(text).length}>
        {t('evLoad')}
      </Button>
    </form>
  )
  return (
    <div className="stack kd-area tr">
      <PageHeader
        title={t('keywordResearch')}
        tabs={tabs}
        status={
          watch.running.length > 0 ? (
            <span className="audit-live-line cr-bar pending" role="img" aria-label={t('evRuns')} />
          ) : undefined
        }
        actions={<KeywordDatabaseLink />}
      />
      {result.isError ? (
        <LoadProblem query={result} />
      ) : !data || (data.total > 0 && !data.rows.length) ? (
        <Loading label={t('loading')} />
      ) : nothing ? (
        <Nothing running={watch.running.length > 0} form={form} />
      ) : (
        <section className="panel bl2-table kl-table tr-table" aria-label={t('trTitle')}>
          {site.canStart && form}
          <Trends {...{ data, change, ask, trash, watch }} query={{ ...query, page }} />
        </section>
      )}
      {(!data || nothing) && <OrderLines watch={watch}>{trash.line}</OrderLines>}
      {asked && (
        <TrendPurchase
          asked={asked}
          close={() => ask(undefined)}
          bought={(id) => {
            setText('')
            watch.bought(id)
          }}
        />
      )}
    </div>
  )
}

function Nothing({ running, form }: { running: boolean; form: ReactNode }) {
  const { t, site } = usePage()
  const lock = useLocked(!site.canStart && !running)
  const backdrop = (
    <GhostTable
      label={t('trTitle')}
      columns={[t('trPhrase'), t('trSearches'), t('trSeason'), t('trWhen')]}
      rows={8}
    />
  )
  if (running)
    return (
      <EmptyState state="running" backdrop={backdrop} title={t('trFirstRun')} note={t('evRunsHint')} />
    )
  return (
    <EmptyState
      state={site.canStart ? 'start' : 'locked'}
      backdrop={backdrop}
      title={t('trEmpty')}
      ask={lock.ask}
      action={site.canStart ? form : undefined}
    />
  )
}

function Trends({
  data,
  query,
  change,
  ask,
  trash,
  watch,
}: {
  data: TrendPage
  query: TrendQuery
  change: (patch: Partial<Search>) => void
  ask: (asked: Asked) => void
  trash: ReturnType<typeof useEvaluationTrash>
  watch: Watch
}) {
  const { t, locale, search, site, openSite, href, data: account } = usePage()
  const api = useEvaluations()
  const schedule = search.trLayout === 'schedule'
  const [chosen, setChosen] = useState<string[]>([])
  const [open, setOpen] = useState<Trend>()
  const [exporting, setExporting] = useState<'all' | 'picked'>()
  const [text, setText] = useState(search.trText ?? '')
  const { rows, places } = data
  const shown = rows.map(({ id }) => id).join()
  useEffect(() => setChosen([]), [shown])
  useEffect(() => setText(search.trText ?? ''), [search.trText])
  useEffect(() => {
    if (text === (search.trText ?? '')) return
    const timer = window.setTimeout(() => change({ trText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  const picked = rows.filter(({ id }) => chosen.includes(id))
  const first = picked[0]
  // Keywords belong to one country and language.
  const together = picked.every((r) => r.market === first?.market && r.language === first.language)
  const adoption = useAdoption(marketOf(first))
  const n = (value: number) => value.toLocaleString(locale)
  const several = places.length > 1
  const today = passed(data.month, new Date())

  const sortable = (title: string, hint?: string) => ({
    title,
    sort: () => 0,
    sortLabel: hint ?? t('trSortBy', { column: title }),
  })
  const select: Column<Trend> = {
    id: 'select',
    title: t('trSelectAll'),
    mobile: true,
    header: (
      <Check
        hiddenLabel
        label={t('trSelectAll')}
        checked={rows.length > 0 && picked.length === rows.length}
        change={(on) => setChosen(on ? rows.map(({ id }) => id) : [])}
      />
    ),
    display: ({ id, phrase }) => (
      <Check
        hiddenLabel
        label={t('trSelect', { phrase })}
        checked={chosen.includes(id)}
        change={(on) => setChosen(on ? [...chosen, id] : chosen.filter((other) => other !== id))}
      />
    ),
  }
  // A saved keyword opens its details, another phrase its course.
  const phrase: Column<Trend> = {
    ...{ id: 'phrase', ...sortable(t('trPhrase')), sort: () => '', mobile: true },
    display: (row) => {
      const target = row.keywordId && { term: row.keywordId, origin: 'database' as const }
      return (
        <span className="tr-phrase">
          <Button
            variant="link"
            {...(target && { href: href('/keyword', { site: site.workspaceId, ...target }) })}
            onClick={() => (target ? openSite(site, '/keyword', target) : setOpen(row))}
          >
            <bdi>{row.phrase}</bdi>
          </Button>
          {several && <span className="sub">{placeText(row, t, locale)}</span>}
        </span>
      )
    },
  }
  const head = <YearHead months={headMonths(data.month, schedule, locale)} />
  const table: Column<Trend>[] = [
    {
      ...{ id: 'average', numeric: true, ...sortable(t('trSearches'), t('trSearchesHint')) },
      display: (row) => trendAverage(row, t, locale),
    },
    {
      ...{ id: 'yearChange', numeric: true, ...sortable(t('trYear'), t('trYearHint')) },
      display: ({ yearChange }) =>
        yearChange === null ? (
          '–'
        ) : (
          <Delta value={Math.round(yearChange)} unit=" %" title={t('trYearHint')} />
        ),
    },
    {
      ...{ id: 'season', title: t('trSeason'), header: head },
      display: (row) => <YearHeat {...heatOf(row, t, locale)} />,
    },
    {
      ...{ id: 'urgency', mobile: true, ...sortable(t('trWhen')), sort: () => '' },
      display: (row) => {
        const { title, note, tone } = adviceOf(row, t, locale)
        return (
          <span className={'tr-when ' + tone}>
            <strong>{title}</strong>
            <span className="sub">{note}</span>
          </span>
        )
      },
    },
  ]
  const plan: Column<Trend> = {
    ...{ id: 'plan', title: t('trAsSchedule'), header: head, mobile: true },
    display: (row) => {
      const { title, note } = adviceOf(row, t, locale)
      return (
        <YearPlan label={title + ', ' + note} bars={barsOf(row, data.month, t, locale)} today={today} />
      )
    },
  }
  const sort = query.sort ?? usual
  const descending = sort.startsWith('-')
  const quick = [
    { id: 'all', label: t('trAll'), count: data.counts.all },
    { id: 'soon', label: t('trSoon'), count: data.counts.soon },
    { id: 'growing', label: t('trGrowing'), count: data.counts.growing },
  ]
  const file = async (load: (query: TrendQuery) => Promise<Trend[]>) => load({ ...query, file: true })
  const everything = async (signal: AbortSignal, progress: (done: number) => void) =>
    file((base) =>
      collectPages<Trend>(
        async (page) => {
          const part = await api.trends({ ...base, page, pageSize: 200 }, signal)
          const stamp = [
            part.month,
            part.measuredAt,
            part.oldestAt,
            part.through,
            part.oldestThrough,
          ].join('/')
          return { ...part, stamp }
        },
        (row) => row.id,
        progress,
      ),
    )
  const own = (signal: AbortSignal) => file(async (base) => (await api.trends(base, signal)).rows)
  const pager = pagerText(t, locale)
  const asOf = asOfText(data, t, locale)
  const narrowed = !!(query.show || query.text)
  return (
    <>
      <TableFilters
        pages={filterPages}
        compact
        lead={
          (data.counts.all > 25 || query.text) && (
            <Field type="search" label={t('trFind')} maxLength={200} value={text} change={setText} />
          )
        }
        quick={quick}
        quickValue={query.show ?? 'all'}
        quickChange={(id) => change({ trShow: id === 'soon' || id === 'growing' ? id : undefined })}
        fields={[]}
        values={{}}
        change={() => undefined}
        text={filterText(t, n)}
        end={
          <>
            <Legend schedule={schedule} />
            <Segments
              label={t('trView')}
              value={schedule ? 'schedule' : 'table'}
              options={[
                { value: 'table', label: t('trAsTable') },
                { value: 'schedule', label: t('trAsSchedule') },
              ]}
              change={(value) =>
                change({
                  trLayout: value === 'schedule' ? value : undefined,
                  // The same phrases stay on the page.
                  page: search.page,
                })
              }
            />
            <Button
              icon="download"
              className="icon-only"
              aria-label={t('klExport')}
              title={t('klExport')}
              onClick={() => setExporting('all')}
            />
          </>
        }
      />
      <DataTable<Trend>
        caption={t('trTitle')}
        rows={rows}
        columns={schedule ? [select, phrase, plan] : [select, phrase, ...table]}
        identify={({ id }) => id}
        empty={
          <p className="sub bl2-empty-list">
            {t('trNone')}{' '}
            <Button variant="link" onClick={() => change({ trShow: undefined, trText: undefined })}>
              {t('trReset')}
            </Button>
          </p>
        }
        serverSort={{
          column: descending ? sort.slice(1) : sort,
          descending,
          change: (column, down) =>
            change({ trSort: TrendsInput.shape.sort.safeParse((down ? '-' : '') + column).data }),
        }}
      />
      {data.total > 0 && (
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
      )}
      {picked.length > 0 && first && (
        <KeywordBar
          count={t('evSelected', { count: n(picked.length) })}
          close={() => setChosen([])}
          heading={t('trAdoptHeading', { count: picked.length })}
          name={t('trAdopt')}
          withoutList
          disabled={!together || !adoption.allowed || adoption.pending}
          addTo={(list) =>
            adoption.add(
              picked.map((row) => row.phrase),
              list === null ? { type: 'save' } : { type: 'list', list },
              { clear: () => setChosen([]), restore: () => setChosen(chosen) },
            )
          }
          actions={[
            ...(site.canStart && together
              ? [
                  {
                    ...{ id: 'refresh', label: t('trRefresh'), short: t('trRefresh') },
                    ...{ icon: 'refresh' as const, priority: 2 },
                    run: () =>
                      ask({
                        phrases: picked.map((row) => row.phrase),
                        ...{ market: first.market, language: first.language },
                      }),
                  },
                ]
              : []),
            {
              ...{ id: 'export', label: t('klExportSelected'), short: t('klExport') },
              ...{ icon: 'download' as const, priority: 1, iconOnly: true },
              run: () => setExporting('picked'),
            },
            ...(managesSite(account, site)
              ? [
                  {
                    ...{ id: 'trash', label: t('evTrash'), short: t('evTrash') },
                    ...{ icon: 'trash' as const, priority: 3, iconOnly: true },
                    disabled: trash.pending,
                    run: () =>
                      trash.remove({ kind: 'research.trend', items: chosen }, () => setChosen([])),
                  },
                ]
              : []),
          ]}
        />
      )}
      <OrderLines watch={watch}>
        {(trash.line || adoption.note || adoption.problem) && (
          <>
            {trash.line}
            <AdoptionNote state={adoption} floating />
          </>
        )}
      </OrderLines>
      {open && <TrendWindow row={open} close={() => setOpen(undefined)} />}
      {exporting && (
        <ExportDialog
          area={trendArea({ t, locale })}
          initial={exporting}
          filtered={narrowed}
          close={() => setExporting(undefined)}
          scopes={{
            picked: {
              count: picked.length,
              load: async (signal) => (await own(signal)).filter(({ id }) => chosen.includes(id)),
            },
            page: { count: rows.length, load: own },
            all: { count: data.total, load: everything },
          }}
        />
      )}
    </>
  )
}

function Legend({ schedule }: { schedule: boolean }) {
  const { t } = usePage()
  const names = schedule
    ? ([
        ['prepare', 'trPrepareKey'],
        ['season', 'trSeason'],
        ['this-month', 'trToday'],
      ] as const)
    : ([
        ['less', 'trLess'],
        ['more', 'trMore'],
      ] as const)
  return (
    <span className="tr-legend">
      {names.map(([key, label]) => (
        <span key={key} className={key}>
          {t(label)}
        </span>
      ))}
    </span>
  )
}
