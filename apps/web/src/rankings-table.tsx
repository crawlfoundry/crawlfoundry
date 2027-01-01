import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Check,
  DataTable,
  Dialog,
  Field,
  Icon,
  Pager,
  TableFilters,
  SelectionBar,
  Segments,
  Select,
  Trend,
  UrlLink,
  type Column,
  type FilterField,
  type FilterValue,
  type FilterValues,
  type QuickFilter,
  type SavedFilterView,
  type SymbolName,
} from '@crawlfoundry/ui'
import {
  RankFlag,
  RankingSort,
  RankMeasurement,
  type RankingRow,
  type RankingTable,
} from '@crawlfoundry/contracts/rankings'
import { usePage, type Search } from './context.ts'
import { CutAddress } from './cut-address.tsx'
import { RowChange, VisiblePlace } from './rankings-cards.tsx'
import { DoubtNote, useDoubtText } from './rank-doubt.tsx'
import {
  deltaAddress,
  flagLabels,
  flagTone,
  joinMany,
  manyValue,
  narrowed,
  pageSizes,
  readDelta,
  readMany,
  resetFilters,
  sizeAddress,
} from './rankings-data.ts'
import { rangeAddress, readRange } from './keyword-discovery-view.ts'
import type { Label } from './messages.ts'
import { placeAddress } from './rankings-losses-data.ts'
import { priceText, type Price } from './rankings-measure.tsx'
import { serpLabel } from './rankings-serp-types.ts'
import { subjectSearch } from './result-pages-data.ts'
import { OriginFigure } from './supplier-value.tsx'
import { filterPages } from './paged.tsx'

const features: [keyof RankingRow['features'], SymbolName, Label][] = [
  ['ai', 'bot', 'rkFeatureAi'],
  ['snippet', 'document', 'rkFeatureSnippet'],
  ['local', 'place', 'rkFeatureLocal'],
]
// The features a result page shows, whoever appears in them.
const shownFeatures = (row: Pick<RankingRow, 'features'>) =>
  features.filter(([key]) => ['own', 'other', 'present'].includes(row.features[key]))
export function Features({ row }: { row: Pick<RankingRow, 'features'> }) {
  const { t } = usePage()
  const shown = shownFeatures(row)
  if (!shown.length) return <span className="rk-nil">–</span>
  return (
    <span className="rk-features">
      {shown.map(([key, icon, label]) => {
        const own = row.features[key] === 'own'
        const text = t(label) + (own ? ' · ' + t('rkFeatureOwn') : '')
        return (
          <span key={key} className={'rk-feature' + (own ? ' own' : '')} title={text}>
            <Icon name={icon} />
            <span className="sr">{text}</span>
          </span>
        )
      })}
    </span>
  )
}

// Every element type of the result page: the three owned features first,
// then the others as a short count. Null = not stored for older measurements.
function SerpTypes({ row }: { row: RankingRow }) {
  const { t } = usePage()
  const others = (row.serp ?? []).filter(
    (type) => type !== 'ai_overview' && type !== 'featured_snippet' && type !== 'local_pack',
  )
  // The dash stands for a page without any stored element, never beside a count.
  return (
    <span className="rk-features">
      {(shownFeatures(row).length > 0 || !others.length) && <Features row={row} />}
      {others.length > 0 && (
        <span className="rk-more-types" title={others.map((type) => serpLabel(type, t)).join(' · ')}>
          +{others.length}
        </span>
      )}
    </span>
  )
}

// Cost per click in minor units of its currency.
export const money = (minor: number, currency: string, locale: string) =>
  new Intl.NumberFormat(locale, { style: 'currency', currency }).format(minor / 100)

export function Place({ row }: { row: Pick<RankingRow, 'device' | 'location' | 'market'> }) {
  const { t } = usePage()
  const device = t(row.device === 'mobile' ? 'rkMobile' : 'rkDesktop')
  const place = row.location ?? row.market
  return (
    <span className="rk-place" title={device + ' · ' + place}>
      <Icon name={row.device === 'mobile' ? 'phone' : 'monitor'} />
      <span className="sr">{device} · </span>
      <bdi>{place}</bdi>
    </span>
  )
}

export type Selection = Set<string>
export type Layout = 'table' | 'heatmap' | 'scatter'

// The keyword table: quick and column filters, saved views, selection with an
// action bar, sorting in the head and real pages. Everything that changes the
// rows lives in the address and is applied by the server.
export function RankingsTable({
  table,
  counts,
  lists,
  manualLists,
  selection,
  select,
  open,
  measureSelection,
  measurePrice,
  canEdit,
  stamp,
  exportSelection,
  bulk,
  courses,
  views,
  full = false,
  layout,
  body,
  fit,
}: {
  table: RankingTable
  counts: Partial<Record<'top10' | 'up' | 'down' | 'new' | 'lost', number>>
  lists: string[]
  // Lists a selection can join: rule lists fill themselves.
  manualLists: string[]
  selection: Selection
  select: (next: Selection) => void
  open: (index: number) => void
  measureSelection: (() => void) | undefined
  measurePrice: Price | undefined
  canEdit: boolean
  stamp: string | undefined
  exportSelection: () => void
  bulk: (change: { type: 'tag'; list: string } | { type: 'untrack' }) => void
  // Opens where every website stood for the ticked keywords.
  courses: () => void
  views: {
    items: SavedFilterView[]
    apply: (id: string) => void
    save: (name: string) => void
    remove: (id: string) => void
  }
  // Keywords tab: the full data depth (CPC, clicks, all result features).
  full?: boolean
  // View switch of the same rows: table, heatmap, scatter.
  layout?: { value: Layout; change: (next: Layout) => void } | undefined
  // Replaces the table rows (heatmap, scatter). Null hides the pager too.
  body?: { content: ReactNode; paged: boolean } | undefined
  // The card that fills the window with its rows.
  fit?: ((node: HTMLElement | null) => void) | undefined
}) {
  const { t, locale, search, go, path, href, site } = usePage()
  const rows = table.items
  const [tagging, setTagging] = useState(false)
  const n = (v: number) => v.toLocaleString(locale)
  const set = (patch: Partial<Search>, replace = false) =>
    go(path, { ...search, ...patch, page: undefined }, replace)
  const chosen = (row: RankingRow) => selection.has(row.id)
  const pageChosen = rows.length > 0 && rows.every(chosen)
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(selection)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    select(next)
  }
  const sortable = () => 0
  const doubtText = useDoubtText()
  const measuredFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const sortLabel = (column: string) => t('kdSortBy', { column })
  // A history needs two measurements and at least one position: a line of
  // misses alone says nothing.
  const charted = (row: RankingRow) =>
    row.sparkline.length > 1 && row.sparkline.some((p) => p.position !== null)
  // Columns without a single value on this page keep a short head, so the
  // keyword gets their room.
  const filled: Record<string, (row: RankingRow) => boolean> = {
    history: charted,
    url: (row) => row.url !== null || row.position !== null,
    volume: (row) => row.volume !== null,
    visible: (row) => row.absolute != null,
    cpc: (row) => row.cpc !== null,
    traffic: (row) => row.traffic !== null,
    serp: (row) => shownFeatures(row).length > 0 || (full && (row.serp ?? []).length > 0),
    tags: (row) => row.lists.length > 0 || row.topic !== null,
  }
  const slim = (column: Column<RankingRow>): Column<RankingRow> =>
    !rows.length || rows.some(filled[column.id] ?? (() => true))
      ? column
      : {
          ...column,
          header: (
            <span className="rk-col-empty" title={t('rkColumnEmpty', { column: column.title })}>
              {column.title}
            </span>
          ),
        }
  // On a phone the visible place takes the room of the change, once one is stored.
  const placed = full && rows.some((row) => row.absolute != null)
  const all: Column<RankingRow>[] = [
    {
      id: 'select',
      title: t('rkSelectPage'),
      mobile: true,
      header: (
        <Check
          hiddenLabel
          label={t('rkSelectPage')}
          checked={pageChosen}
          change={(on) =>
            toggle(
              rows.map((r) => r.id),
              on,
            )
          }
        />
      ),
      display: (row) => (
        <Check
          hiddenLabel
          label={t('rkSelectRow', { keyword: row.phrase })}
          checked={chosen(row)}
          change={(on) => toggle([row.id], on)}
        />
      ),
    },
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkKeyword')),
      display: (row) => {
        const flag = row.flags[0]
        const reasons = row.flags.map((f) => t(flagLabels[f])).join(' · ')
        return (
          <span className="rk-keyword">
            {flag && (
              <i className={'rk-flag ' + flagTone(flag)} title={reasons}>
                <span className="sr">{reasons}</span>
              </i>
            )}
            <Button variant="link" className="rk-phrase" onClick={() => open(rows.indexOf(row))}>
              <bdi>{row.phrase}</bdi>
            </Button>
          </span>
        )
      },
    },
    {
      id: 'position',
      title: t('rkPositionShort'),
      numeric: true,
      mobile: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkPositionShort')),
      // The measurement date stands as the title of the position.
      display: (row) => {
        const when =
          row.measuredAt === null
            ? t(row.measurement === 'measuring' ? 'rkMeasuring' : 'rkNeverMeasured')
            : t('rkMeasuredAt', { date: measuredFormat.format(row.measuredAt) })
        return row.position === null ? (
          <span
            className="rk-nil"
            title={row.depth === null ? when : t('rkNotFound', { depth: row.depth }) + ' · ' + when}
          >
            –
          </span>
        ) : (
          <span title={doubtText(row) ?? when}>
            <b className="rk-num">{row.position}</b>
            <DoubtNote doubt={row.doubt} />
          </span>
        )
      },
    },
    ...(full
      ? ([
          {
            id: 'visible',
            title: t('rkVisible'),
            numeric: true,
            mobile: placed,
            display: (row) => <VisiblePlace row={row} />,
          },
        ] satisfies Column<RankingRow>[])
      : []),
    {
      id: 'change',
      title: t('rkChange'),
      mobile: !placed,
      sort: sortable,
      sortLabel: sortLabel(t('rkChange')),
      // A loss opens what may be behind it.
      display: (row) => {
        if (row.doubt || (row.status !== 'down' && row.status !== 'lost')) return <RowChange row={row} />
        const next: Search = {
          ...resetFilters(search),
          ...{
            ansicht: 'rueckgaenge',
            rkLoss: row.phrase,
            rkLossAt: placeAddress(row),
            rkSize: undefined,
          },
        }
        return (
          <Button
            variant="link"
            href={href(path, next)}
            title={t('rlOpen', { keyword: row.phrase })}
            onClick={() => go(path, next)}
          >
            <RowChange row={row} />
          </Button>
        )
      },
    },
    {
      id: 'history',
      title: t('rkHistory'),
      display: (row) => {
        const target = { site: site.workspaceId, ...subjectSearch(row, 'history') }
        return (
          <span className="rk-course">
            {charted(row) ? (
              <span
                className={
                  'rk-spark' +
                  (row.change === null ? '' : row.change > 0 ? ' up' : row.change < 0 ? ' down' : '')
                }
              >
                <Trend
                  label={t('rkHistoryOf', { keyword: row.phrase })}
                  values={row.sparkline.map((p) => p.position ?? p.depth + 1)}
                  reverse
                />
              </span>
            ) : (
              <span className="rk-nil">–</span>
            )}
            <Button
              variant="link"
              aria-label={t('srpCourseOf', { phrase: row.phrase })}
              title={t('rkCourseHint')}
              href={href('/ergebnisse', target)}
              onClick={() => go('/ergebnisse', target)}
            >
              {t('srpCourse')}
            </Button>
          </span>
        )
      },
    },
    {
      id: 'url',
      title: t('rkUrl'),
      sort: sortable,
      sortLabel: sortLabel(t('rkUrl')),
      display: (row) =>
        row.url ? (
          <span className="rk-url">
            {row.baseline?.url && row.baseline.url !== row.url && (
              <span className="rk-switch" title={t('rkUrlChanged', { before: row.baseline.url })}>
                <Icon name="compare" />
                <span className="sr">{t('rkUrlChanged', { before: row.baseline.url })}</span>
              </span>
            )}
            <UrlLink url={row.url} />
          </span>
        ) : row.position !== null ? (
          <CutAddress />
        ) : (
          <span className="rk-nil">–</span>
        ),
    },
    {
      id: 'volume',
      title: t('rkVolume'),
      numeric: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkVolume')),
      display: (row) =>
        row.volume === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <OriginFigure field="volume" source={row.volumeSource}>
            {n(row.volume)}
          </OriginFigure>
        ),
    },
    ...(full
      ? ([
          {
            id: 'cpc',
            title: t('rkCpc'),
            numeric: true,
            sort: sortable,
            sortLabel: sortLabel(t('rkCpc')),
            display: (row) =>
              row.cpc === null ? (
                <span className="rk-nil">–</span>
              ) : (
                <OriginFigure field="cpc" source={row.cpcSource}>
                  {money(row.cpc.minor, row.cpc.currency, locale)}
                </OriginFigure>
              ),
          },
          {
            id: 'traffic',
            title: t('rkTraffic'),
            numeric: true,
            sort: sortable,
            sortLabel: sortLabel(t('rkTraffic')),
            display: (row) =>
              row.traffic === null ? (
                <span className="rk-nil">–</span>
              ) : (
                <span title={t('rkTrafficHint')}>{n(Math.round(row.traffic))}</span>
              ),
          },
        ] satisfies Column<RankingRow>[])
      : []),
    {
      id: 'serp',
      title: t('rkSerp'),
      display: (row) => (full ? <SerpTypes row={row} /> : <Features row={row} />),
    },
    ...(full
      ? []
      : ([
          { id: 'place', title: t('rkPlace'), display: (row) => <Place row={row} /> },
          {
            id: 'tags',
            title: t('rkTags'),
            display: (row) =>
              row.lists.length || row.topic ? (
                <span className="sub rk-tags">
                  {[...row.lists, ...(row.topic ? [row.topic] : [])].join(' · ')}
                </span>
              ) : (
                <span className="rk-nil">–</span>
              ),
          },
        ] satisfies Column<RankingRow>[])),
  ]
  const columns = all.map(slim)
  const sort = search.rkSort ?? 'position'
  const quick: QuickFilter[] = [
    { id: 'all', label: t('rkAll') },
    { id: 'top10', label: t('rkTop10'), count: counts.top10 },
    { id: 'up', label: t('rkWinners'), count: counts.up, tone: 'teal' },
    { id: 'down', label: t('rkLosers'), count: counts.down, tone: 'red' },
  ]
  const { fields, values, change } = filterSetup(table, lists, search, t, (patch) => set(patch), counts)
  const filtered = narrowed(search)
  const selected = selection.size
  return (
    <section className="panel rk-table-panel" ref={fit}>
      <TableFilters
        pages={filterPages}
        lead={<KeywordSearch />}
        end={
          layout && (
            <Segments
              label={t('rkLayout')}
              value={layout.value}
              change={layout.change}
              options={[
                { value: 'table', label: t('rkLayoutTable'), icon: 'rows' },
                { value: 'heatmap', label: t('rkLayoutHeatmap'), icon: 'grid' },
                { value: 'scatter', label: t('rkLayoutScatter'), icon: 'chart' },
              ]}
            />
          )
        }
        quick={quick}
        quickValue={search.rkShow ?? 'all'}
        quickChange={(id) =>
          set({ rkShow: id === 'top10' || id === 'up' || id === 'down' ? id : undefined })
        }
        compact
        fields={fields}
        values={values}
        change={change}
        total={filtered ? table.total : undefined}
        views={views}
        text={filterText(t, n)}
      />
      {body ? (
        body.content
      ) : (
        <div className="rk-table">
          <DataTable
            caption={t('rkCaption', { domain: site.domain })}
            rows={rows}
            columns={columns}
            identify={(row) => row.id}
            marked={chosen}
            empty={
              <div className="state empty rk-no-rows" role="status">
                <strong>{t('rkNoRows')}</strong>
                <Button onClick={() => go(path, resetFilters(search))}>{t('kdReset')}</Button>
              </div>
            }
            serverSort={{
              column: sort,
              descending: search.direction === 'desc',
              change: (column, descending) => {
                const parsed = RankingSort.safeParse(column)
                if (!parsed.success) return
                // A new column starts with its natural direction: best position, most volume first.
                const fresh = parsed.data !== sort
                const desc = fresh
                  ? ['volume', 'change', 'measured', 'traffic', 'cpc'].includes(parsed.data)
                  : descending
                set({ rkSort: parsed.data, direction: desc ? 'desc' : undefined }, true)
              },
            }}
          />
        </div>
      )}
      {(!body || body.paged) && (
        <div className="rk-table-foot">
          {stamp && <span className="sub rk-stamp">{stamp}</span>}
          <RankPager page={table.page} pageSize={table.pageSize} total={table.total} />
        </div>
      )}
      {selected > 0 && (
        <SelectionBar
          label={t('rkSelection')}
          count={t('rkSelected', { count: selected })}
          actions={[
            ...(measureSelection
              ? [
                  {
                    id: 'measure',
                    label: t('rkMeasureNow'),
                    short: t('rkMeasureShort'),
                    icon: 'refresh' as const,
                    price: measurePrice && priceText(measurePrice, locale, t),
                    priority: 0,
                    run: measureSelection,
                  },
                ]
              : []),
            ...(canEdit
              ? [
                  {
                    id: 'list',
                    label: t('rkListAction'),
                    short: t('rkListShort'),
                    icon: 'list' as const,
                    priority: 2,
                    run: () => setTagging(true),
                  },
                ]
              : []),
            {
              id: 'course',
              label: t('rkCourseHint'),
              short: t('srpCourse'),
              icon: 'trend' as const,
              priority: 1,
              run: courses,
            },
            {
              id: 'export',
              label: t('klExportSelected'),
              short: t('klExport'),
              icon: 'download' as const,
              priority: 3,
              run: exportSelection,
            },
            ...(canEdit
              ? [
                  {
                    id: 'untrack',
                    label: t('rkUntrack'),
                    short: t('rkUntrackShort'),
                    icon: 'unwatch' as const,
                    priority: 4,
                    run: () => bulk({ type: 'untrack' }),
                  },
                ]
              : []),
          ]}
          close={() => select(new Set())}
          closeLabel={t('rkClear')}
          moreLabel={t('rkMore')}
        />
      )}
      {tagging && (
        <ListDialog
          lists={manualLists}
          count={selected}
          close={() => setTagging(false)}
          save={(list) => {
            setTagging(false)
            bulk({ type: 'tag', list })
          }}
        />
      )}
    </section>
  )
}

// Keyword search above the table: typing waits for a pause, then the address changes.
export function KeywordSearch() {
  const { t, search, go, path } = usePage()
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
      go(path, { ...search, kwText: text.trim() || undefined, page: undefined }, true)
    }, 350)
    return () => clearTimeout(timer)
  }, [text])
  return <Field label={t('rkSearch')} placeholder={t('rkSearchHint')} value={text} change={setText} />
}

// Saves the selection as a manual list of the keyword database: a new name
// or one of the existing manual lists. The keywords stay tracked.
function ListDialog({
  lists,
  count,
  close,
  save,
}: {
  lists: string[]
  count: number
  close: () => void
  save: (list: string) => void
}) {
  const { t } = usePage()
  const [target, setTarget] = useState<'new' | 'existing'>('new')
  const [name, setName] = useState('')
  const [known, setKnown] = useState(lists[0] ?? '')
  const list = target === 'new' ? name.trim() : known
  return (
    <Dialog title={t('rkListAction')} close={close} closeLabel={t('close')} dismissible>
      <form
        className="stack rk-list-save"
        onSubmit={(e) => {
          e.preventDefault()
          if (list) save(list)
        }}
      >
        {lists.length > 0 && (
          <Segments
            label={t('rkListTarget')}
            value={target}
            change={setTarget}
            options={[
              { value: 'new', label: t('rkListNew') },
              { value: 'existing', label: t('rkListExisting') },
            ]}
          />
        )}
        {target === 'new' ? (
          <Field
            type="text"
            label={t('rkListName')}
            placeholder={t('rkTagHint')}
            value={name}
            change={setName}
            maxLength={80}
          />
        ) : (
          <Select
            label={t('rkListExisting')}
            value={known}
            change={setKnown}
            options={lists.map((value) => ({ value, label: value }))}
          />
        )}
        <div className="actions end">
          <Button onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" icon="list" disabled={!list}>
            {t('rkListSave', { count })}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

// The column conditions of the filter dialog, each one to and from the address.
// Choices list the server facets with their counts under the other filters, a
// chosen value stays visible even when nothing matches it any more.
function filterSetup(
  table: RankingTable,
  lists: string[],
  search: Search,
  t: ReturnType<typeof usePage>['t'],
  set: (patch: Partial<Search>) => void,
  counts: { new?: number | undefined; lost?: number | undefined },
) {
  const facets = table.facets
  // States beside the quick filters (rkShow), one at a time.
  const states = {
    new: t('rkNewPlural'),
    lost: t('rkLostPlural'),
    flagged: t('rkFlagged'),
    notFound: t('rkNotFoundTitle'),
  } as const
  const stateOf = (v: string | undefined) =>
    v === 'new' || v === 'lost' || v === 'flagged' || v === 'notFound' ? v : undefined
  const state = stateOf(search.rkShow)
  const choices = (
    facet: { value: string | null; count: number }[] | undefined,
    chosen: (string | null)[],
    label: (value: string | null) => string,
    fallback: string[] = [],
  ) => {
    const seen = new Map<string | null, number | undefined>(
      (facet ?? fallback.map((value) => ({ value, count: undefined }))).map((f) => [f.value, f.count]),
    )
    for (const value of chosen) if (!seen.has(value)) seen.set(value, 0)
    return [...seen].map(([value, count]) => ({
      value: manyValue(value),
      label: label(value),
      ...(count === undefined ? {} : { count }),
    }))
  }
  const places = readMany(search.rkPlace)
  const topics = readMany(search.rkTopic)
  const tags = readMany(search.rkTag)
  const flag = search.rkFlag
  const measured = search.rkMeasured
  const measurementLabels = {
    measured: t('rkMeasured'),
    unconfirmed: t('rkLossOpen'),
    measuring: t('rkMeasuring'),
    never: t('rkNeverMeasured'),
  } as const
  const all: FilterField[] = [
    { id: 'phrase', label: t('rkKeyword'), kind: 'text' },
    { id: 'url', label: t('rkUrl'), kind: 'text' },
    { id: 'position', label: t('rkPositionShort'), kind: 'range', min: 1, max: 100 },
    { id: 'volume', label: t('rkVolume'), kind: 'range', min: 0, max: 2_000_000_000 },
    { id: 'change', label: t('rkChange'), kind: 'range', min: -99, max: 99 },
    {
      id: 'state',
      label: t('rkState'),
      kind: 'choice',
      multiple: false,
      options: (Object.keys(states) as (keyof typeof states)[]).map((value) => ({
        value,
        label: states[value],
        ...(value === 'flagged'
          ? { count: table.flaggedCount }
          : value === 'new' || value === 'lost'
            ? counts[value] === undefined
              ? {}
              : { count: counts[value] }
            : {}),
      })),
    },
    {
      id: 'flag',
      label: t('rkFlagged'),
      kind: 'choice',
      multiple: false,
      options: choices(
        facets?.flags,
        flag ? [flag] : [],
        (v) => t(flagLabels[RankFlag.safeParse(v).data ?? 'drop']),
        [...RankFlag.options],
      ),
    },
    {
      id: 'measurement',
      label: t('rkMeasurement'),
      kind: 'choice',
      multiple: false,
      options: choices(
        facets?.measurements,
        measured ? [measured] : [],
        (v) => measurementLabels[RankMeasurement.safeParse(v).data ?? 'measured'],
        [...RankMeasurement.options],
      ),
    },
    {
      id: 'place',
      label: t('rkPlace'),
      kind: 'choice',
      options: choices(facets?.locations, places, (v) => v ?? t('rkNational')),
    },
    {
      id: 'tag',
      label: t('rkTags'),
      kind: 'choice',
      options: choices(facets?.lists, tags, (v) => v ?? '', lists),
    },
    {
      id: 'topic',
      label: t('rkTopic'),
      kind: 'choice',
      options: choices(facets?.topics, topics, (v) => v ?? t('rkNoTopic')),
    },
  ]
  const fields = all.filter((f) => f.kind !== 'choice' || f.options.length > 0)
  const range = (value: string | undefined): FilterValue | undefined => {
    const r = readRange(value)
    return r ? { kind: 'range', from: r.min ?? null, to: r.max ?? null } : undefined
  }
  const delta = readDelta(search.rkDelta)
  const many = (list: (string | null)[]): FilterValue | undefined =>
    list.length ? { kind: 'choice', values: list.map(manyValue) } : undefined
  const entries: [string, FilterValue | undefined][] = [
    ['phrase', search.kwOut ? { kind: 'text', op: 'excludes', text: search.kwOut } : undefined],
    [
      'url',
      search.rkNoUrl
        ? { kind: 'text', op: 'excludes', text: search.rkNoUrl }
        : search.rkUrl
          ? { kind: 'text', op: 'contains', text: search.rkUrl }
          : undefined,
    ],
    ['position', range(search.rkPos)],
    ['volume', range(search.kwVolume)],
    ['change', delta ? { kind: 'range', from: delta.min ?? null, to: delta.max ?? null } : undefined],
    ['state', state ? { kind: 'choice', values: [state] } : undefined],
    ['flag', flag ? { kind: 'choice', values: [flag] } : undefined],
    ['measurement', measured ? { kind: 'choice', values: [measured] } : undefined],
    ['place', many(places)],
    ['tag', many(tags)],
    ['topic', many(topics)],
  ]
  const values: FilterValues = Object.fromEntries(
    entries.filter((e): e is [string, FilterValue] => e[1] !== undefined),
  )
  const text = (v: FilterValue | undefined, op: 'contains' | 'excludes') =>
    v?.kind === 'text' && v.op === op ? v.text.trim().slice(0, 180) || undefined : undefined
  const ranged = (v: FilterValue | undefined) =>
    v?.kind === 'range' ? rangeAddress(v.from, v.to) : undefined
  const listed = (v: FilterValue | undefined) => (v?.kind === 'choice' ? joinMany(v.values) : undefined)
  const change = (next: FilterValues) => {
    const picked = next.flag?.kind === 'choice' ? next.flag.values[0] : undefined
    const contains = text(next.phrase, 'contains')
    const chosen = stateOf(next.state?.kind === 'choice' ? next.state.values[0] : undefined)
    set({
      ...(chosen ? { rkShow: chosen } : state ? { rkShow: undefined } : {}),
      kwOut: text(next.phrase, 'excludes'),
      ...(contains ? { kwText: contains } : {}),
      rkUrl: text(next.url, 'contains')?.slice(0, 200),
      rkNoUrl: text(next.url, 'excludes')?.slice(0, 200),
      rkPos: ranged(next.position),
      kwVolume: ranged(next.volume),
      rkDelta:
        next.change?.kind === 'range' ? deltaAddress(next.change.from, next.change.to) : undefined,
      rkFlag: RankFlag.safeParse(picked).data,
      rkMeasured: RankMeasurement.safeParse(
        next.measurement?.kind === 'choice' ? next.measurement.values[0] : undefined,
      ).data,
      rkPlace: listed(next.place),
      rkTag: listed(next.tag),
      rkTopic: listed(next.topic),
    })
  }
  return { fields, values, change }
}

// The texts of every ranking filter row.
export const filterText = (t: ReturnType<typeof usePage>['t'], n: (v: number) => string) => ({
  label: t('kdFilters'),
  quick: t('rkQuick'),
  filter: t('rkFilter'),
  apply: t('rkApply'),
  reset: t('kdReset'),
  removeAll: t('rkRemoveAll'),
  remove: (tag: string) => t('rkRemoveTag', { tag }),
  matches: (count: number) => t('rkMatches', { count }),
  contains: t('rkContains'),
  excludes: t('rkExcludes'),
  from: t('rkFrom'),
  to: t('rkTo'),
  views: t('rkViews'),
  viewName: t('rkViewName'),
  saveView: t('rkSaveView'),
  deleteView: (name: string) => t('rkDeleteView', { name }),
  noViews: t('rkNoViews'),
  close: t('close'),
  cancel: t('cancel'),
  format: n,
})

// The pager of every ranking table, with the same texts.
export function RankPager({
  page,
  pageSize,
  total,
  replace,
}: {
  page: number
  pageSize: number
  total: number
  replace?: boolean
}) {
  const { t, locale, search, go, path } = usePage()
  const n = (v: number) => v.toLocaleString(locale)
  return (
    <Pager
      page={page}
      pageSize={pageSize}
      total={total}
      sizes={[...pageSizes]}
      auto={{ label: t('rkAutoSize'), on: search.rkSize === undefined }}
      change={(next) =>
        go(
          path,
          { ...search, page: next.page > 1 ? next.page : undefined, rkSize: sizeAddress(next) },
          replace,
        )
      }
      text={{
        label: t('rkPages'),
        range: (from, to, all) => t('rkRange', { from: n(from), to: n(to), total: n(all) }),
        perPage: t('rkPerPage'),
        previous: t('pagerPrevious'),
        next: t('pagerNext'),
        page: (p) => t('rkPage', { page: p }),
        format: n,
      }}
    />
  )
}
