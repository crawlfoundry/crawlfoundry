import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  Field,
  Icon,
  Pager,
  SourcedValue,
  TableFilters,
  UrlLink,
  type Column,
  type FilterField,
  type FilterValue,
  type FilterValues,
  type PagerText,
  type QuickFilter,
  type TableFilterText,
} from '@crawlfoundry/ui'
import {
  CandidateSort,
  DiscoverySource,
  runLimits,
  type CandidatePage,
} from '@crawlfoundry/contracts/keyword-discovery'
import { supplierNames } from '@crawlfoundry/contracts/data-suppliers'
import { Intent } from '@crawlfoundry/contracts/keywords'
import {
  aiModels,
  difficultyBand,
  trendChange,
  trendStart,
  type AiModel,
} from '@crawlfoundry/contracts/research'
import { usePage, type Search } from './context.ts'
import { dayText } from './evaluations-api.ts'
import { Meter } from './audit-statistics-charts.tsx'
import { LocalSource, LocalValue, shortTown, type ShownTown } from './local-volume-cells.tsx'
import {
  candidateQuery,
  filtered,
  listOf,
  noTopic,
  pageSizes,
  ownSearch,
  quickFilters,
  quickOf,
  rangeAddress,
  readRange,
  sourceIcon,
  topicsOf,
  type Row,
} from './keyword-discovery-view.ts'
import { currency } from './keyword-library-data.ts'
import type { Label, Locale } from './messages.ts'
import { useIdeaSource, type IdeaFigure } from './keyword-discovery-source.tsx'
import { MonthSpark } from './month-spark.tsx'
import { displayDay, useCompared } from './supplied-figures.ts'
import { filterPages } from './paged.tsx'

// all: every match of the filters across pages, except the unticked rows.
export type Selection = { all: boolean; keys: string[]; except: string[] }
export const noSelection: Selection = { all: false, keys: [], except: [] }
export const isChosen = ({ all, keys, except }: Selection, key: string) =>
  all ? !except.includes(key) : keys.includes(key)
export const chosenCount = ({ all, keys, except }: Selection, total: number) =>
  all ? Math.max(0, total - except.length) : keys.length
// Ticks rows on or off, as exceptions while every match is chosen.
function ticked(selection: Selection, keys: string[], on: boolean): Selection {
  const { all, except } = selection
  const without = (list: string[]) => list.filter((key) => !keys.includes(key))
  if (!all)
    return {
      ...noSelection,
      keys: on ? [...new Set([...selection.keys, ...keys])] : without(selection.keys),
    }
  const left = on ? without(except) : [...new Set([...except, ...keys])]
  return left.length > runLimits.saved ? selection : { ...selection, except: left }
}
export const sourceLabels: Record<DiscoverySource, Label> = {
  seed: 'kdSrcSeed',
  autocomplete: 'kdSrcAutocomplete',
  questions: 'kdSrcQuestions',
  search_console: 'kdSrcSearchConsole',
  saved: 'kdSrcSaved',
  audit: 'kdSrcAudit',
  serp_related: 'kdSrcSerp',
  related: 'kdSrcRelated',
  competitor: 'kdSrcCompetitor',
  fanout: 'kdSrcFanout',
  ai_answers: 'kdSrcAiAnswers',
  fanout_stated: 'kdSrcFanoutStated',
}
const orderKindLabels = {
  related: 'kdSrcRelated',
  competitor: 'kdSrcCompetitor',
  fanout: 'kdSrcFanout',
} as const
export const intentLabels: Record<Intent, Label> = {
  informational: 'kdIntentInfo',
  navigational: 'kdIntentNav',
  commercial: 'kdIntentCommercial',
  transactional: 'kdIntentTransactional',
}
const bandTone = { easy: 'teal', medium: 'amber', hard: 'red' } as const
export const bandLabels = { easy: 'kdBandEasy', medium: 'kdBandMedium', hard: 'kdBandHard' } as const

// Origins of a row as icons. AI searches name the models that ran or named them.
export function SourceMarks({
  sources,
  models = [],
  origins,
  labels = sourceLabels,
}: {
  sources: DiscoverySource[]
  origins?: Row['origins']
  models?: AiModel[]
  labels?: typeof sourceLabels
}) {
  const { t, locale } = usePage()
  const names = [
    sources.map((s) => t(labels[s])).join(', '),
    ...models.map(
      (m) => m.model + ' · ' + t(m.origin === 'observed' ? 'kdMarkObserved' : 'kdMarkStated'),
    ),
  ].join('\n')
  const marks = (
    <span className="kd-sources" title={origins?.length ? undefined : names}>
      <span className="sr">{names}</span>
      {sources
        .filter((s, i) => sources.findIndex((o) => sourceIcon[o] === sourceIcon[s]) === i)
        .slice(0, 4)
        .map((s) => (
          <span key={s} className={'kd-source ' + s} aria-hidden="true">
            <Icon name={sourceIcon[s]} />
          </span>
        ))}
      {models.length > 0 && (
        <small className="kd-source-models" aria-hidden="true">
          {models.length}
        </small>
      )}
    </span>
  )
  if (!origins?.length) return marks
  return (
    <SourcedValue
      mark
      tip={{
        title: names,
        rows: origins.map(({ supplier, at }) => ({
          name: supplierNames[supplier],
          value: displayDay(at, locale),
        })),
      }}
    >
      {marks}
    </SourcedValue>
  )
}

export function Difficulty({ value }: { value: number }) {
  const band = difficultyBand(value)
  return (
    <span className="kd-difficulty">
      <Meter value={value} total={100} tone={bandTone[band]} />
      <b className={bandTone[band]}>{value}</b>
    </span>
  )
}

export function trendPeriod(trend: { month: string; volume: number }[], locale: string) {
  const format = (iso: string) =>
    new Date(iso).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const first = trendStart(trend)
  return first ? format(first.month) + ' – ' + format(trend.at(-1)!.month) : undefined
}

export function TrendCell({
  trend,
  from,
}: {
  trend: { month: string; volume: number }[]
  from?: string | undefined
}) {
  const { t, locale } = usePage()
  const change = trendChange(trend)
  if (trend.length < 2) return <span className="sub">–</span>
  return (
    <span className="kd-trend">
      <MonthSpark label={t('kdTrendLabel')} trend={trend} from={from} />
      {change !== null && (
        <small
          title={trendPeriod(trend, locale)}
          className={change > 0 ? 'up' : change < 0 ? 'down' : ''}
        >
          {change.toLocaleString(locale, { signDisplay: 'exceptZero' })} %
        </small>
      )}
    </span>
  )
}

export const cpcText = currency

// Clicks over how often the website was seen. Many views with few clicks stand out.
function OwnClicks({ row }: { row: Row }) {
  const { t, locale } = usePage()
  const own = ownSearch(row)
  if (!own)
    return (
      <span className="sub" title={t('kdOwnNone')}>
        –
      </span>
    )
  const { clicks, impressions } = own
  const n = (value: number) => value.toLocaleString(locale)
  const rate = impressions ? clicks / impressions : null
  const weak = impressions !== null && impressions >= 300 && clicks / impressions < 0.04
  return (
    <SourcedValue
      tip={{
        title: 'Google Search Console',
        rows: [
          { name: t('kdOwnClicks'), value: n(clicks) },
          ...(impressions === null ? [] : [{ name: t('kdOwnViews'), value: n(impressions) }]),
          ...(rate === null
            ? []
            : [
                {
                  name: t('kdOwnRate'),
                  value: rate.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }),
                },
              ]),
        ],
        note: t('kdOwnAt', { date: dayText(row.createdAt, locale) }),
      }}
      className="kd-own"
    >
      <b className={weak ? 'weak' : undefined}>{n(clicks)}</b>
      {impressions !== null && <small>{t('kdOwnSeen', { count: n(impressions) })}</small>}
    </SourcedValue>
  )
}
// The candidate table: selection, sorting in the head, one click opens the detail.
export function CandidateTable({
  page,
  console,
  town,
  topics,
  selection,
  select,
  open,
  save,
}: {
  page: CandidatePage
  // The run found keywords in the Search Console. Without it nobody clicked anything we know of.
  console: boolean
  town: ShownTown | undefined
  // Topic names of the run by id.
  topics: Map<string, string>
  selection: Selection
  select: (next: Selection) => void
  open: (index: number) => void
  save: (key: string) => void
}) {
  const { t, locale, search, go, path, site } = usePage()
  const shift = useRef(false)
  const anchor = useRef<number | null>(null)
  const rows = page.rows
  const chosen = (row: Row) => isChosen(selection, row.key)
  const pageChosen = rows.length > 0 && rows.every(chosen)
  function toggle(index: number, on: boolean) {
    const row = rows[index]
    if (!row) return
    const range =
      shift.current && anchor.current !== null
        ? rows
            .slice(Math.min(anchor.current, index), Math.max(anchor.current, index) + 1)
            .map((r) => r.key)
        : [row.key]
    anchor.current = index
    select(ticked(selection, range, on))
  }
  const source = useIdeaSource()
  const { from } = useCompared()
  const measured = (
    row: Row,
    value: (m: NonNullable<Row['metrics']>) => ReactNode,
    field?: IdeaFigure,
  ) =>
    row.metrics ? (
      field ? (
        source.figure(row.metrics, field, value(row.metrics), row.origins)
      ) : (
        value(row.metrics)
      )
    ) : (
      <span className="kd-open" title={t('kdNotLoaded')}>
        <span className="sr">{t('kdNotLoaded')}</span>
      </span>
    )
  const sortable = () => 0
  // With a town the head says which place a column belongs to.
  const place = (column: Label, name: string | undefined) => {
    if (!name) return { title: t(column), sortLabel: t('kdSortBy', { column: t(column) }) }
    const title = t(column) + ', ' + name
    return {
      title,
      sortLabel: t('kdSortBy', { column: title }),
      header: (
        <span className="kt-place" title={title}>
          {t(column)}
          <span className="sub">{shortTown(name)}</span>
        </span>
      ),
    }
  }
  const dash = <span className="sub">–</span>
  const localPrice = (cpc: Parameters<typeof cpcText>[0], at: number | null) => (
    <LocalSource title={t('dvsPrice')} value={cpcText(cpc, locale)} at={at}>
      {cpcText(cpc, locale, site.eurPerUsd)}
    </LocalSource>
  )
  const columns: Column<Row>[] = [
    {
      id: 'select',
      title: t('kdSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('kdSelectPage')}
          checked={pageChosen}
          change={(on) =>
            select(
              ticked(
                selection,
                rows.map((r) => r.key),
                on,
              ),
            )
          }
        />
      ),
      display: (row) => (
        <span
          className="kd-pick"
          onClickCapture={(event) => {
            shift.current = event.shiftKey
          }}
        >
          <Check
            hiddenLabel
            label={t('kdSelectRow', { keyword: row.phrase })}
            checked={chosen(row)}
            change={(on) => toggle(rows.indexOf(row), on)}
          />
        </span>
      ),
    },
    {
      id: 'phrase',
      title: t('kdKeyword'),
      mobile: true,
      sort: sortable,
      sortLabel: t('kdSortBy', { column: t('kdKeyword') }),
      display: (row) => (
        <>
          <Button variant="link" className="kd-phrase" onClick={() => open(rows.indexOf(row))}>
            <bdi>{row.phrase}</bdi>
          </Button>
          {row.sharedSearch && (
            <div className="sub">
              {t('kdSharedBy', { count: row.sharedSearch.models })} ·{' '}
              <bdi>{row.sharedSearch.prompt}</bdi>
            </div>
          )}
        </>
      ),
    },
    {
      id: 'sources',
      title: t('kdSource'),
      display: (row) => (
        <SourceMarks sources={row.sources} origins={row.origins} models={aiModels(row.provenance)} />
      ),
    },
    {
      id: 'topic',
      title: t('kdTopic'),
      display: (row) => {
        const name = row.topic ? topics.get(row.topic) : undefined
        return row.topic && name ? (
          <Button
            variant="link"
            className="kd-topic"
            title={t('kdTopicOnly', { topic: name })}
            onClick={() => go(path, { ...search, kwTopic: row.topic ?? undefined, page: undefined })}
          >
            <bdi>{name}</bdi>
          </Button>
        ) : (
          <span className="sub">–</span>
        )
      },
    },
    ...(town
      ? [
          {
            id: 'local',
            ...place('kdVolume', town.name),
            numeric: true,
            mobile: true,
            sort: sortable,
            display: (row: Row) => <LocalValue row={row} town={town} />,
          },
        ]
      : []),
    {
      id: 'volume',
      ...place('kdVolume', town?.country),
      numeric: true,
      mobile: true,
      sort: sortable,
      display: (row) =>
        measured(row, (m) => (m.volume === null ? '–' : m.volume.toLocaleString(locale)), 'volume'),
    },
    {
      id: 'trend',
      sort: sortable,
      ...place('kdTrend', town?.name),
      display: (row) =>
        town ? (
          <TrendCell
            trend={row.local?.trend ?? []}
            from={row.local?.observedAt ? from('dataforseo', row.local.observedAt) : undefined}
          />
        ) : (
          measured(row, (m) => <TrendCell trend={m.trend} from={source.from(m)} />)
        ),
    },
    {
      id: 'difficulty',
      ...place('kdDifficulty', town?.country),
      sort: sortable,
      display: (row) =>
        measured(
          row,
          (m) => (m.difficulty === null ? '–' : <Difficulty value={m.difficulty} />),
          'difficulty',
        ),
    },
    {
      id: 'intent',
      ...place('kdIntent', town?.country),
      display: (row) =>
        measured(row, (m) =>
          m.intent
            ? source.named(
                m,
                'kdIntent',
                t(intentLabels[m.intent]),
                <span className={'kd-intent ' + m.intent}>{t(intentLabels[m.intent])}</span>,
                row.origins,
              )
            : '–',
        ),
    },
    {
      id: town ? 'localCpc' : 'cpc',
      ...place('kdCpc', town?.name),
      numeric: true,
      sort: sortable,
      display: (row) =>
        town
          ? row.local?.cpc
            ? localPrice(row.local.cpc, row.local.observedAt)
            : dash
          : measured(row, (m) => cpcText(m.cpc, locale, site.eurPerUsd), 'cpc'),
    },
    ...(console
      ? [
          {
            id: 'clicks',
            title: t('kdOwnClicks'),
            numeric: true,
            mobile: true,
            sort: sortable,
            sortLabel: t('kdSortBy', { column: t('kdOwnClicks') }),
            display: (row: Row) => <OwnClicks row={row} />,
          },
        ]
      : []),
    {
      id: 'position',
      title: t('kdPosition'),
      sort: sortable,
      sortLabel: t('kdSortBy', { column: t('kdPosition') }),
      display: (row) =>
        row.position ? (
          <span className="kd-position">
            <b title={t(row.position.source === 'ranking' ? 'kdPositionRanking' : 'kdPositionConsole')}>
              {Math.round(row.position.position)}
            </b>
            {row.position.url && <UrlLink url={row.position.url} />}
          </span>
        ) : (
          <span className="sub">–</span>
        ),
    },
    {
      id: 'save',
      title: t('kdSaved'),
      mobile: true,
      header: <span className="sr">{t('kdSaved')}</span>,
      display: (row) => (
        <Button
          variant="ghost"
          icon={row.saved ? 'checked' : 'bookmark'}
          className={'kd-save' + (row.saved ? ' done' : '')}
          disabled={row.saved || !site.canStart}
          aria-label={t(row.saved ? 'kdIsSaved' : 'kdSaveOne', { keyword: row.phrase })}
          title={t(row.saved ? 'kdIsSaved' : 'kdSaveOne', { keyword: row.phrase })}
          onClick={() => save(row.key)}
        />
      ),
    },
  ]
  const sort = candidateQuery(search).sort ?? 'volume'
  return (
    <div className="kd-table">
      <DataTable
        caption={t('kdTableCaption')}
        rows={rows}
        columns={columns}
        identify={(row) => row.key}
        marked={chosen}
        empty={null}
        serverSort={{
          column: sort,
          descending: search.kwAsc !== '1',
          change: (column, descending) => {
            const parsed = CandidateSort.safeParse(column)
            if (!parsed.success) return
            // A new column starts with its natural direction: A–Z, big volume first.
            const fresh = parsed.data !== sort
            const desc = fresh ? parsed.data !== 'phrase' && parsed.data !== 'position' : descending
            go(
              path,
              { ...search, kwSort: parsed.data, kwAsc: desc ? undefined : '1', page: undefined },
              true,
            )
          },
        }}
      />
    </div>
  )
}
// Real pages with the shared pager: range, page numbers and 25, 50 or 100 rows.
export function TablePager({ total, page, size }: { total: number; page: number; size: number }) {
  const { t, locale, search, go, path } = usePage()
  return (
    <Pager
      page={page}
      pageSize={size}
      total={total}
      sizes={[...pageSizes]}
      change={(next) =>
        go(path, {
          ...search,
          page: next.page > 1 ? next.page : undefined,
          kwSize:
            next.pageSize === 50
              ? undefined
              : next.pageSize === 25 || next.pageSize === 100
                ? next.pageSize
                : undefined,
        })
      }
      text={pagerText(t, locale)}
    />
  )
}
export function pagerText(t: ReturnType<typeof usePage>['t'], locale: Locale): PagerText {
  const n = (value: number) => value.toLocaleString(locale)
  return {
    label: t('kdPages'),
    range: (from, to, all) => t('kdRange', { from: n(from), to: n(to), total: n(all) }),
    perPage: t('kdPerPageShort'),
    previous: t('pagerPrevious'),
    next: t('pagerNext'),
    page: (number) => t('kdPageNumber', { page: number }),
    format: n,
  }
}

export function filterText(
  t: ReturnType<typeof usePage>['t'],
  format: (n: number) => string,
): TableFilterText {
  return {
    label: t('kdFilters'),
    quick: t('kdQuick'),
    filter: t('kdFilterButton'),
    apply: t('kdApply'),
    reset: t('kdReset'),
    removeAll: t('kdRemoveAll'),
    remove: (tag) => t('kdRemoveTag', { tag }),
    matches: (count) => t('kdMatches', { count }),
    contains: t('kdContains'),
    excludes: t('kdExcludes'),
    starts: t('kdStartsWith'),
    exact: t('kdExact'),
    more: (count) => t('kdMoreFilters', { count }),
    from: t('kdRangeFrom'),
    to: t('kdRangeTo'),
    views: t('kdSavedViews'),
    viewName: t('kdViewName'),
    saveView: t('kdSaveView'),
    deleteView: (name) => t('kdDeleteView', { name }),
    noViews: t('kdNoViews'),
    close: t('close'),
    cancel: t('cancel'),
    format,
  }
}

export const rangeValue = (value: string | undefined): FilterValue | undefined => {
  const range = readRange(value)
  return range ? { kind: 'range', from: range.min ?? null, to: range.max ?? null } : undefined
}
export const rangeOf = (value: FilterValue | undefined) =>
  value?.kind === 'range' ? rangeAddress(value.from, value.to) : undefined
export const choiceOf = (value: FilterValue | undefined) =>
  value?.kind === 'choice' && value.values.length ? value.values.join(',') : undefined

// CPC lives in the address in cents and reads in euros in the filter.
const euros = (value: FilterValue | undefined): FilterValue | undefined =>
  value?.kind === 'range'
    ? {
        kind: 'range',
        from: value.from === null ? null : value.from / 100,
        to: value.to === null ? null : value.to / 100,
      }
    : undefined
const cents = (value: FilterValue | undefined) =>
  value?.kind === 'range'
    ? rangeAddress(
        value.from === null ? null : value.from * 100,
        value.to === null ? null : value.to * 100,
      )
    : undefined

// The one tool row of the table: keyword search, quick filters with counts, the
// active conditions as tags, the filter dialog and the export. Every filter sits
// in the address, runs on the server and starts on page one.
export function FilterBar({
  total,
  counts,
  hidden,
  topics,
  unassigned,
  look,
  place,
  exportCsv,
  exporting,
}: {
  total: number | undefined
  // Rows per quick filter, origin, intent and purchase under the other filters.
  counts: CandidatePage['counts'] | undefined
  // Hidden rows of the run. Without any, nothing mentions them.
  hidden: number
  topics: { id: string; name: string; count: number }[]
  // Keywords without a topic.
  unassigned: number
  // The switch between topics and keywords.
  look: ReactNode
  // The choice of the town.
  place: ReactNode
  exportCsv: () => void
  exporting: boolean
}) {
  const { t, locale, search, go, path } = usePage()
  const format = (n: number) => n.toLocaleString(locale)
  const [text, setText] = useState(search.kwText ?? '')
  const typed = useRef(search.kwText ?? '')
  useEffect(() => {
    if ((search.kwText ?? '') !== typed.current) {
      typed.current = search.kwText ?? ''
      setText(typed.current)
    }
  }, [search.kwText])
  useEffect(() => {
    if (text === typed.current) return
    const timer = setTimeout(() => {
      typed.current = text
      go(
        path,
        {
          ...{ ...search, tcLook: 'keywords' as const, kwText: text.trim() || undefined },
          ...{ kwMatch: undefined, page: undefined },
        },
        true,
      )
    }, 350)
    return () => clearTimeout(timer)
  }, [text])
  // Discrete filter choices add a history entry, so Back undoes them one by one.
  const set = (patch: Partial<Search>) =>
    go(path, { ...search, tcLook: 'keywords', kwList: undefined, ...patch, page: undefined })
  const shown = quickOf(search)
  // Among the hidden rows the other filters would count only those.
  const tabs = shown === 'hidden' || shown === 'shared' ? undefined : counts?.tabs
  const quick: QuickFilter[] = [
    { id: 'all', label: t('kdQuickAll'), count: tabs?.all },
    { id: 'chances', label: t('kdQuickChances'), count: tabs?.chances },
    { id: 'new', label: t('kdOnlyNew'), count: tabs?.new },
    { id: 'questions', label: t('kdTabQuestions'), count: tabs?.questions },
    { id: 'ai', label: t('kdAiShort'), count: tabs?.fanout },
    { id: 'easy', label: t('kdQuickEasy'), count: tabs?.easy },
    { id: 'volume', label: t('kdQuickVolume'), count: tabs?.volume },
    ...(hidden || shown === 'hidden'
      ? [{ id: 'hidden', label: t('kdQuickHidden'), count: hidden }]
      : []),
  ]
  const chosenSources = listOf(search.kwFrom, DiscoverySource.options)
  const chosenTopics = topicsOf(search)
  const orders = counts?.orders ?? []
  const fields: FilterField[] = [
    {
      id: 'phrase',
      label: t('kdKeyword'),
      kind: 'text',
      ops: ['contains', 'excludes', 'starts', 'exact'],
    },
    { id: 'volume', label: t('kdVolume'), kind: 'range', min: 0, max: 10_000_000_000 },
    { id: 'difficulty', label: t('kdDifficulty'), kind: 'range', min: 0, max: 100 },
    { id: 'cpc', label: t('kdCpc'), kind: 'range', min: 0, step: 0.01, unit: '€' },
    { id: 'trend', label: t('kdTrendYear'), kind: 'range', min: -100, unit: '%' },
    { id: 'words', label: t('kdWords'), kind: 'range', min: 1, max: 40 },
    {
      id: 'intent',
      label: t('kdIntent'),
      kind: 'choice',
      chips: true,
      options: Intent.options.map((v) => {
        const count = counts?.intents[v]
        return { value: v, label: t(intentLabels[v]), ...(count !== undefined ? { count } : {}) }
      }),
    },
    {
      id: 'source',
      label: t('kdSource'),
      kind: 'choice',
      chips: true,
      // Only origins this run has rows from, most first, and the chosen ones.
      options: DiscoverySource.options
        .map((v) => ({ value: v, label: t(sourceLabels[v]), count: counts?.sources[v] ?? 0 }))
        .filter((o) => o.count > 0 || chosenSources.includes(o.value))
        .sort((a, b) => b.count - a.count),
    },
    ...(topics.length
      ? [
          {
            id: 'topic',
            label: t('kdTopic'),
            kind: 'choice' as const,
            chips: true,
            options: [
              ...topics.map((topic) => ({ value: topic.id, label: topic.name, count: topic.count })),
              ...(unassigned || chosenTopics.includes(noTopic)
                ? [{ value: noTopic, label: t('kwtNoTopic'), count: unassigned }]
                : []),
            ],
          },
        ]
      : []),
    ...(orders.length || search.kwOrder
      ? [
          {
            id: 'order',
            label: t('kdPurchase'),
            kind: 'choice' as const,
            chips: true,
            multiple: false,
            options: orders.map((o, i, all) => ({
              value: o.id,
              label: t(orderKindLabels[o.kind]) + ' · ' + t('kdPurchaseNumber', { n: all.length - i }),
              count: o.count,
            })),
          },
        ]
      : []),
  ]
  const values: FilterValues = {}
  if (search.kwOrder) values.order = { kind: 'choice', values: [search.kwOrder] }
  if (search.kwMatch && search.kwText)
    values.phrase = { kind: 'text', op: search.kwMatch, text: search.kwText }
  else if (search.kwOut) values.phrase = { kind: 'text', op: 'excludes', text: search.kwOut }
  const ranges = {
    volume: rangeValue(search.kwVolume),
    trend: rangeValue(search.kwTrend),
    difficulty: rangeValue(search.kwDifficulty),
    cpc: euros(rangeValue(search.kwCpc)),
    words: rangeValue(search.kwWords),
  }
  for (const [id, range] of Object.entries(ranges)) if (range) values[id] = range
  const intents = listOf(search.kwIntent, Intent.options)
  if (intents.length) values.intent = { kind: 'choice', values: intents }
  if (chosenSources.length) values.source = { kind: 'choice', values: chosenSources }
  if (chosenTopics.length) values.topic = { kind: 'choice', values: chosenTopics }
  return (
    <TableFilters
      pages={filterPages}
      compact
      inlineTags={1}
      wide
      lead={
        <>
          {look}
          <Field
            type="search"
            label={t('kdFindKeyword')}
            placeholder={t('kdFindKeyword')}
            value={text}
            change={setText}
          />
        </>
      }
      end={
        <>
          {!!counts?.excluded && <small>{t('kdExcluded', { n: format(counts.excluded) })}</small>}
          {place}
          <Button
            icon={exporting ? 'loading' : 'download'}
            className="icon-only"
            aria-label={t('kdCsv')}
            title={t('kdCsv')}
            disabled={exporting}
            onClick={exportCsv}
          />
        </>
      }
      quick={quick}
      quickValue={shown === 'shared' ? 'ai' : shown}
      quickChange={(id) =>
        set({
          kwShow: quickFilters.find((x) => x === id),
        })
      }
      fields={fields}
      values={values}
      change={(next) => {
        const phrase = next.phrase?.kind === 'text' ? next.phrase : undefined
        const term = phrase?.text.trim() || undefined
        // "Contains" is the search field. The other comparisons own their text.
        const compared =
          phrase && phrase.op !== 'excludes'
            ? { kwText: term, kwMatch: phrase.op === 'contains' ? undefined : phrase.op }
            : search.kwMatch
              ? { kwText: undefined, kwMatch: undefined }
              : {}
        set({
          kwOut: phrase?.op === 'excludes' ? term : undefined,
          ...compared,
          kwVolume: rangeOf(next.volume),
          kwTrend:
            next.trend?.kind === 'range' ? [next.trend.from, next.trend.to].join('..') : undefined,
          kwDifficulty: rangeOf(next.difficulty),
          kwCpc: cents(next.cpc),
          kwWords: rangeOf(next.words),
          kwIntent: choiceOf(next.intent),
          kwFrom: choiceOf(next.source),
          kwTopic: choiceOf(next.topic),
          kwOrder: next.order?.kind === 'choice' ? next.order.values[0] : undefined,
        })
      }}
      total={filtered(search) ? total : undefined}
      text={filterText(t, format)}
    />
  )
}
