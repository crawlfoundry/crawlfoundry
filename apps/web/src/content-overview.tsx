import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Opportunities,
  Opportunity,
  OpportunityInput,
  OpportunityReason,
} from '@crawlfoundry/contracts/agent/content'
import {
  ActionMenu,
  BandBars,
  Button,
  Check,
  type Column,
  DataTable,
  Field,
  Icon,
  type MenuAction,
  Pager,
  ReasonTile,
  Segments,
  SelectionBar,
  SourcedValue,
  Tap,
  urlPath,
  usePageFit,
  pageScroller,
} from '@crawlfoundry/ui'
import {
  plannable,
  useContentActions,
  useContentRights,
  type ContentActions,
} from './content-actions.ts'
import { useOpportunities, useSettled } from './content-api.ts'
import { RowDetail } from './content-detail.tsx'
import { ContentMap } from './content-map.tsx'
import {
  Change,
  ClicksDelta,
  clicksChange,
  Missing,
  missingText,
  nextText,
  PositionDelta,
  ReasonIcon,
  reasonOrder,
  reasons,
  rowName,
  ScoreCell,
  unseen,
  useFigures,
} from './content-parts.tsx'
import {
  SearchHint,
  SearchProblem,
  useSearchSource,
  type SearchSource,
} from './content-search-source.tsx'
import { AgentStart, useAgentStart } from './content-start.tsx'
import { usePage, type Search } from './context.ts'
import { Spark } from './dashboard-metrics.tsx'
import { ResultPanel } from './feature-state.tsx'
import { pagerText } from './overview-pager.ts'

export type SortKey = 'potential' | 'score' | 'clicks' | 'position' | 'title'
export const rowId = (row: Opportunity) => row.pageId ?? row.url ?? 'keyword ' + row.keyword

// What the address and the typed text say about the list, as the question for the server.
// The text itself stays out of the address: it can be somebody's search.
export function listInput(search: Search, text: string, early: boolean): OpportunityInput {
  const map = !early && search.coLook === 'map'
  const sort = map ? '-potential' : (search.coSort ?? '-potential')
  const descending = sort.startsWith('-')
  const reason = early ? undefined : search.coWhy
  return {
    ...(reason && { reason }),
    ...((!reason || map) && { scope: early || map || search.coAll ? 'all' : 'worth' }),
    ...(text.trim() && { search: text.trim() }),
    sort: (descending ? sort.slice(1) : sort) as SortKey,
    direction: descending ? 'desc' : 'asc',
  }
}

// Restore only on return to a list or on a change between list and map.
function useViewPosition(view: 'list' | 'map' | undefined) {
  const top = useRef<number | undefined>(undefined)
  useLayoutEffect(() => {
    if (!view || top.current === undefined) return
    pageScroller().scrollTo({ top: top.current, behavior: 'instant' })
    top.current = undefined
  }, [view])
  return () => {
    top.current = pageScroller().scrollTop
  }
}

export function Overview({
  open,
  early,
}: {
  open: (row: Opportunity) => void
  // Before the first audit: the pages Google names, below the way to that audit.
  early?: ReactNode
}) {
  const { search, go, path, filterText } = usePage()
  const text = useSettled(filterText)
  const map = search.coLook === 'map' && !early
  const source = useSearchSource()
  const fit = usePageFit({ enabled: !map && !search.coSize, min: 8, max: 25, stretched: true })
  const size = search.coSize ?? fit.rows ?? 25
  const page = search.page ?? 1
  // The rows that fit are known after the first drawing, so the read has a fixed size.
  const wanted = listInput(search, text, !!early)
  const input: OpportunityInput = map
    ? { ...wanted, limit: 500 }
    : { ...wanted, offset: (page - 1) * size, limit: size }
  const query = useOpportunities(input)
  const remember = useViewPosition(!query.data ? undefined : map ? 'map' : 'list')
  const change = (next: Search) => {
    if ('coLook' in next) remember()
    go(path, { ...search, page: undefined, ...next })
  }
  return (
    <ResultPanel query={query}>
      {(data) => (
        <>
          <SearchProblem search={source} />
          {early || (
            <>
              <Kpis data={data} source={source} />
              <Reasons data={data} change={change} />
            </>
          )}
          {map ? (
            <ContentMap
              data={data}
              tools={<Tools map change={change} />}
              open={open}
              hint={<SearchHint search={source} />}
            />
          ) : (
            <List
              data={data}
              fit={fit.ref}
              page={page}
              size={size}
              change={change}
              open={open}
              source={source}
              early={!!early}
            />
          )}
          <Stand data={data} />
        </>
      )}
    </ResultPanel>
  )
}

// A figure with its explanation at the name, so that the number stays plain.
function Figure({
  name,
  note,
  aside,
  children,
}: {
  name: string
  note: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <div>
      <span className="cl">
        <SourcedValue className="under" tip={{ title: name, rows: [], note }}>
          {name}
        </SourcedValue>
      </span>
      <span className="kv">{children}</span>
      {aside}
    </div>
  )
}

// The clicks of the website in twelve steps, only from the very report the sum comes from.
function useClickLine(period: Opportunities['period']) {
  const search = usePage().site.indicators?.search?.current
  if (!search || search.period.from !== period?.from || search.period.to !== period.to) return []
  const { availableTo } = search
  const days = search.days.filter(({ date }) => !availableTo || date <= availableTo)
  const step = Math.floor(days.length / 12)
  if (!step) return []
  const from = days.length - 12 * step
  return Array.from({ length: 12 }, (_, i) =>
    days
      .slice(from + i * step, from + (i + 1) * step)
      .reduce((sum, { clicks }) => sum + (clicks ?? 0), 0),
  )
}

function Kpis({ data, source }: { data: Opportunities; source: SearchSource }) {
  const { t } = usePage()
  const { number, signed, day } = useFigures()
  const { summary, period, previousPeriod } = data
  const { score, good, fair, weak, clicks, firstPage, previousFirstPage, potential } = summary
  const why = missingText(t, source.missing ? 'not_connected' : 'not_measured')
  const bands = [
    { key: 'coWeak', count: weak, band: 'bad' },
    { key: 'coFair', count: fair, band: 'warn' },
    { key: 'coGood', count: good, band: 'good' },
  ] as const
  const clicksPercent = clicksChange(clicks, summary.previousClicks)
  const span = period && t('coSpan', { from: day(period.from), to: day(period.to) })
  const before = previousPeriod
    ? t('coSpan', { from: day(previousPeriod.from), to: day(previousPeriod.to) })
    : ''
  const line = useClickLine(period)
  const firstChange =
    firstPage !== null && previousFirstPage !== null ? firstPage - previousFirstPage : 0
  return (
    <section className="panel cx-kpi" aria-label={t('coFigures')}>
      <Figure
        name={t('coKpiClicks')}
        note={span ?? why}
        aside={
          line.length > 0 && (
            <span className="cx-line">
              <Spark values={line} />
            </span>
          )
        }
      >
        <strong>{clicks === null ? <Missing why={why} /> : number(clicks)}</strong>
        {clicksPercent !== null && clicksPercent !== 0 && (
          <span title={t('coAgainst', { period: before })}>
            <Change value={clicksPercent} text={number(Math.abs(clicksPercent)) + ' %'} />
          </span>
        )}
      </Figure>
      <Figure
        name={t('coKpiScore')}
        note={t('coBands')}
        aside={
          score !== null && (
            <SourcedValue
              className="cx-dist"
              tip={{
                title: t('coSpread', { count: summary.scored }),
                rows: bands.map(({ key, count, band }) => ({
                  name: t(key),
                  value: number(count),
                  look: 'cx-look ' + band,
                })),
                note: t('coBands'),
              }}
            >
              <BandBars bands={bands} />
            </SourcedValue>
          )
        }
      >
        <strong
          className={score === null ? '' : 'c-' + (score >= 75 ? 'good' : score >= 50 ? 'warn' : 'bad')}
        >
          {score === null ? <Missing why={t('coNoScores')} /> : number(score)}
        </strong>
        {summary.change !== null && summary.change !== 0 && (
          <span title={t('coSinceAudit')}>
            <Change value={summary.change} text={number(Math.abs(summary.change))} />
          </span>
        )}
      </Figure>
      <Figure name={t('coKpiFirst')} note={t('coFirstText')}>
        <strong>{firstPage === null ? <Missing why={why} /> : number(firstPage)}</strong>
        {firstPage !== null && (
          <span className="sub">{t('coOf', { count: number(summary.pages) })}</span>
        )}
        {firstChange !== 0 && (
          <span title={t('coFirstBefore', { count: number(previousFirstPage ?? 0) })}>
            <Change value={firstChange} text={number(Math.abs(firstChange))} />
          </span>
        )}
      </Figure>
      <Figure name={t('coKpiPossible')} note={t('coPossibleText')}>
        <strong>
          {potential === null ? (
            <Missing why={clicks === null ? why : t('coNoComparison')} />
          ) : (
            signed(potential)
          )}
        </strong>
        {potential !== null && <span className="sub">{t('coMonthly')}</span>}
      </Figure>
    </section>
  )
}

// The reasons as filters: how many pages, and what they could bring.
function Reasons({ data, change }: { data: Opportunities; change: (next: Search) => void }) {
  const { t, search } = usePage()
  const { number, signed } = useFigures()
  const { counts, countReasons, potentials } = data
  const known = reasonOrder.some((id) => potentials[id] !== null)
  const share = (id: OpportunityReason) => {
    const values = known ? potentials : counts
    const most = Math.max(1, ...reasonOrder.map((key) => values[key] ?? 0))
    return counts[id] ? Math.max(12, ((values[id] ?? 0) / most) * 100) : 0
  }
  return (
    <section className="panel cx-why" role="group" aria-label={t('coReason')}>
      {reasonOrder.map((id) => {
        const count = counts[id]
        const why = count === null ? missingText(t, countReasons[id]) : undefined
        return (
          <ReasonTile
            key={id}
            tone={id}
            icon={reasons[id].icon}
            name={t(`coReason_${id}`)}
            on={search.coWhy === id}
            disabled={count === null}
            title={t(`coReason_${id}`) + '. ' + (why ?? t(`coReasonText_${id}`))}
            share={count ? share(id) : 0}
            onClick={() => change({ coWhy: search.coWhy === id ? undefined : id, coAll: undefined })}
            value={
              <>
                {count === null ? '–' : number(count)}{' '}
                {count !== null && (
                  <small>{t(id === 'missing' ? 'coTopicsCount' : 'coPagesCount', { count })}</small>
                )}
              </>
            }
            gain={
              potentials[id] ? (
                t('coGain', { count: signed(potentials[id]) })
              ) : (
                <span className="c-none">–</span>
              )
            }
          />
        )
      })}
    </section>
  )
}

function Tools({
  map = false,
  early = false,
  change,
}: {
  map?: boolean
  // Without an audit there is neither a map nor a worthwhile page to choose.
  early?: boolean
  change: (next: Search) => void
}) {
  const { t, search, filterText, setFilterText } = usePage()
  const reason = search.coWhy
  return (
    <div className="cx-tools">
      {!early && (
        <Segments
          label={t('coShownAs')}
          value={map ? 'map' : 'list'}
          options={[
            { value: 'list', label: t('coList') },
            { value: 'map', label: t('coMap') },
          ]}
          change={(look) => change({ coLook: look === 'map' ? 'map' : undefined })}
        />
      )}
      {!map && !early && (
        <Segments
          label={t('coScope')}
          value={search.coAll && !reason ? 'all' : 'worth'}
          options={[
            { value: 'worth', label: t('coWorth') },
            { value: 'all', label: t('coAllPages') },
          ]}
          change={(scope) => change({ coAll: scope === 'all' ? '1' : undefined, coWhy: undefined })}
        />
      )}
      {reason && (
        <Button
          variant="ghost"
          icon="close"
          title={t('coClearReason')}
          onClick={() => change({ coWhy: undefined })}
        >
          {t(`coReason_${reason}`)}
        </Button>
      )}
      <Field
        label={t('coSearchLabel')}
        placeholder={t('coSearch')}
        value={filterText}
        change={(text) => {
          setFilterText(text)
          if (search.page) change({})
        }}
        maxLength={200}
      />
    </div>
  )
}

function useColumns(
  actions: ContentActions,
  open: (row: Opportunity) => void,
  look: (row: Opportunity) => void,
  selected: ReadonlyMap<string, Opportunity>,
  select: (rows: Opportunity[], on: boolean) => void,
  rows: Opportunity[],
): Column<Opportunity>[] {
  const { t, site, openSite } = usePage()
  const { number, signed } = useFigures()
  const { writes, tasks } = useContentRights()
  const pages = rows.filter((row) => row.pageId)
  const every = pages.length > 0 && pages.every((row) => selected.has(rowId(row)))
  const none = <Missing why={t('coNoPageYet')} />
  const name = (row: Opportunity) => rowName(t, row)
  const menu = (row: Opportunity): MenuAction[] => [
    {
      id: 'open',
      label: t(unseen(row) ? 'coOpenGoogle' : row.pageId ? 'coOpenPage' : 'coOpenBrief'),
      icon: row.url ? 'eye' : 'pages',
      act: () => open(row),
    },
    ...(writes && row.pageId && !unseen(row)
      ? [
          {
            id: 'compare',
            label: t('cmOpen'),
            icon: 'checked' as const,
            act: () => row.pageId && openSite(site, '/content', { coView: 'compare', url: row.pageId }),
          },
        ]
      : []),
    ...(tasks && plannable(row) && row.pageId && !row.left
      ? [
          {
            id: 'plan',
            label: t('coPlan'),
            icon: 'plus' as const,
            act: () => row.pageId && actions.plan(row.pageId, row.careAction),
          },
        ]
      : []),
    ...(writes && row.pageId && (row.primary ?? row.left)
      ? [
          {
            id: 'leave',
            label: t(row.left ? 'coTakeUp' : 'coLeave'),
            icon: 'done' as const,
            act: () => row.pageId && actions.decide([row.pageId], row.left ? 'open' : 'leave'),
          },
        ]
      : []),
  ]
  return [
    ...(writes && pages.length > 0
      ? [
          {
            id: 'mark',
            title: t('coMark'),
            header: (
              <Check
                hiddenLabel
                label={t('coMarkAll')}
                checked={every}
                mixed={pages.some((row) => selected.has(rowId(row)))}
                disabled={!pages.length}
                change={(on) => select(pages, on)}
              />
            ),
            mobile: true,
            display: (row: Opportunity) =>
              row.pageId && (
                <Check
                  hiddenLabel
                  label={t('coMarkRow', { name: name(row) })}
                  checked={selected.has(rowId(row))}
                  change={(on) => select([row], on)}
                />
              ),
          },
        ]
      : []),
    {
      id: 'title',
      title: t('coPage'),
      sort: () => '',
      mobile: true,
      display: (row) => (
        <Tap className="cx-name" onClick={() => look(row)}>
          <b>{name(row)}</b>
          <small>
            {row.url ? (
              <bdi>{urlPath(row.url ?? '')}</bdi>
            ) : row.volume === null ? (
              t('coNoPageYet')
            ) : (
              t('coSearches', { count: number(row.volume) })
            )}
          </small>
        </Tap>
      ),
    },
    {
      id: 'score',
      title: t('coScore'),
      sort: () => '',
      mobile: true,
      display: (row) => <ScoreCell row={row} />,
    },
    {
      id: 'clicks',
      title: t('coClicks'),
      sort: () => '',
      numeric: true,
      display: (row) =>
        !row.url ? (
          none
        ) : row.clicks === null ? (
          <Missing why={missingText(t, row.searchReason)} />
        ) : (
          <span className="pair">
            <ClicksDelta now={row.clicks} before={row.clickHistory?.[0]?.clicks} />
            <b>{number(row.clicks)}</b>
          </span>
        ),
    },
    {
      id: 'position',
      title: t('coPosition'),
      sort: () => '',
      numeric: true,
      display: (row) =>
        !row.url ? (
          none
        ) : row.position === null ? (
          <Missing why={missingText(t, row.positionReason)} />
        ) : (
          <span className="pair">
            <PositionDelta now={row.position} before={row.previousPosition} />
            <b>{number(row.position, 1)}</b>
          </span>
        ),
    },
    {
      id: 'potential',
      title: t('coPossible'),
      sort: () => '',
      numeric: true,
      mobile: true,
      display: (row) =>
        row.potential === null ? (
          <Missing why={missingText(t, row.potentialReason)} />
        ) : row.potential ? (
          <span className="up-n">{signed(row.potential)}</span>
        ) : (
          <span className="sub">0</span>
        ),
    },
    {
      id: 'next',
      title: t('coNext'),
      display: (row) => (
        <span className="next">
          {row.primary ? (
            <ReasonIcon reason={row.primary} />
          ) : (
            <Icon name={unseen(row) ? 'audit' : 'done'} />
          )}
          <span>{nextText(t, row)}</span>
        </span>
      ),
    },
    {
      id: 'more',
      title: t('coMore'),
      header: <span className="sr">{t('coMore')}</span>,
      display: (row) => <ActionMenu label={t('coMoreFor', { name: name(row) })} items={menu(row)} />,
    },
  ]
}

function List({
  data,
  fit,
  page,
  size,
  change,
  open,
  source,
  early,
}: {
  data: Opportunities
  fit: (node: HTMLElement | null) => void
  page: number
  size: number
  change: (next: Search) => void
  open: (row: Opportunity) => void
  source: SearchSource
  early: boolean
}) {
  const { t, search, locale, filterText, setFilterText } = usePage()
  const { tasks } = useContentRights()
  const actions = useContentActions()
  const agent = useAgentStart()
  const [shown, show] = useState<string>()
  const [selected, setSelected] = useState<ReadonlyMap<string, Opportunity>>(new Map())
  const scope = [search.coWhy, search.coAll, filterText].join('|')
  useEffect(() => {
    setSelected(new Map())
    show(undefined)
  }, [scope])
  const select = (rows: Opportunity[], on: boolean) => {
    const next = new Map(selected)
    for (const row of rows) {
      if (on) next.set(rowId(row), row)
      else next.delete(rowId(row))
    }
    setSelected(next)
  }
  const row = data.items.find((item) => rowId(item) === shown)
  const remember = useViewPosition(shown ? undefined : 'list')
  const look = (next: Opportunity) => {
    if (!shown) remember()
    show(rowId(next) === shown ? undefined : rowId(next))
  }
  const columns = useColumns(actions, open, look, selected, select, data.items)
  const sort = search.coSort ?? '-potential'
  const descending = sort.startsWith('-')
  const last = Math.max(1, Math.ceil(data.total / size))
  // A decision emptied the last page, or fewer rows are left.
  useEffect(() => {
    if (page > last) change({ page: last > 1 ? last : undefined })
  }, [page, last])
  const visible = new Map(data.items.map((item) => [rowId(item), item]))
  const selection = [...selected].map(([id, item]) => visible.get(id) ?? item)
  const picked = selection.flatMap((item) => (item.pageId ? [item.pageId] : []))
  const planned = selection.filter(plannable)
  // Only clear rows that were submitted and are still selected.
  const done = (failed: Opportunity[] = []) => {
    const keep = new Set(failed.map(rowId))
    setSelected((now) => {
      const next = new Map(now)
      for (const [id, item] of selected) if (next.get(id) === item && !keep.has(id)) next.delete(id)
      return next
    })
  }
  const only = planned.length === 1 && picked.length === 1 ? planned[0] : undefined
  const plan = () => actions.planMany(selection, done)
  return (
    <section className="panel cx-list-card" ref={fit} aria-label={t('coChances')}>
      <Tools change={change} early={early} />
      {!row && actions.command.problem}
      {agent.problem}
      <div className={'cx-split' + (row ? ' open' : '')}>
        <div className="cx-table">
          <DataTable
            caption={t('coChances')}
            rows={data.items}
            columns={columns}
            identify={rowId}
            marked={(item) => rowId(item) === shown}
            pick={look}
            serverSort={{
              column: descending ? sort.slice(1) : sort,
              descending,
              // Another column starts with what matters most: many clicks, but a poor score.
              change: (column, down) =>
                change({
                  coSort:
                    ((sort.endsWith(column) ? down : column === 'clicks' || column === 'potential')
                      ? '-'
                      : '') + column,
                }),
            }}
            empty={
              <Nothing
                data={data}
                reset={() => {
                  setFilterText('')
                  change({ coWhy: undefined })
                }}
              />
            }
          />
        </div>
        {row && (
          <aside>
            <RowDetail
              key={rowId(row)}
              row={row}
              open={() => open(row)}
              actions={actions}
              close={() => show((now) => (now === shown ? undefined : now))}
            />
          </aside>
        )}
      </div>
      {data.total > 0 && (data.total > size || search.coSize) && (
        <Pager
          page={page}
          pageSize={size}
          total={data.total}
          auto={{ label: t('coFit'), on: !search.coSize }}
          text={pagerText(t, locale)}
          change={(next) =>
            change({
              page: next.page > 1 ? next.page : undefined,
              ...(next.auto
                ? { coSize: undefined }
                : next.pageSize !== size && { coSize: next.pageSize as Search['coSize'] }),
            })
          }
        />
      )}
      <SearchHint search={source} />
      {selected.size > 0 && (
        <SelectionBar
          label={t('coSelection')}
          count={t('coSelected', { count: selected.size })}
          closeLabel={t('coDeselect')}
          moreLabel={t('coMore')}
          close={() => setSelected(new Map())}
          actions={[
            ...(tasks && only?.pageId && !only.careAction && agent.allowed
              ? [
                  {
                    id: 'agent',
                    label: t('coAgent'),
                    short: t('coAgent'),
                    icon: 'bot' as const,
                    priority: 1,
                    busy: agent.pending,
                    run: () => only.pageId && agent.page(only.pageId, only.title ?? only.url ?? ''),
                  },
                ]
              : []),
            ...(tasks
              ? [
                  {
                    id: 'plan',
                    label: t('coPlan'),
                    short: t('coPlan'),
                    icon: 'plus' as const,
                    priority: 2,
                    busy: actions.command.pending,
                    disabled: !picked.length,
                    run: plan,
                  },
                ]
              : []),
            {
              id: 'leave',
              label: t('coLeave'),
              short: t('coLeave'),
              icon: 'done',
              priority: 3,
              busy: actions.command.pending,
              run: () => actions.decide(picked, 'leave', done),
            },
          ]}
        />
      )}
      <AgentStart start={agent} />
    </section>
  )
}

function Nothing({ data, reset }: { data: Opportunities; reset: () => void }) {
  const { t, search, filterText } = usePage()
  const narrowed = !!search.coWhy || !!filterText.trim()
  const read = data.summary.pages > 0
  return (
    <div className="cx-none">
      <b>{t(narrowed ? 'coNothingFound' : read ? 'coAllFine' : 'coNoPagesYet')}</b>
      <span>
        {t(
          narrowed
            ? 'coNothingFoundText'
            : read
              ? 'coAllFineText'
              : data.auditAt
                ? 'coNoPages'
                : 'coNoGooglePages',
        )}
      </span>
      {narrowed && (
        <Button variant="link" onClick={reset}>
          {t('coReset')}
        </Button>
      )}
    </div>
  )
}

// The age of the figures, once at the end of the page.
function Stand({ data }: { data: Opportunities }) {
  const { t } = usePage()
  const { day } = useFigures()
  const parts = [
    data.auditAt && t('coPagesAt', { date: day(data.auditAt) }),
    data.period && t('coClicksTo', { date: day(data.period.to) }),
  ].filter(Boolean)
  return parts.length ? <p className="cx-stand">{parts.join(', ')}</p> : null
}
