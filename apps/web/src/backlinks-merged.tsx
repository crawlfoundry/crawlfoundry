import { useEffect, useState, type ReactNode } from 'react'
import {
  mergedFilters,
  mergedSorts,
  type BacklinkMerged,
  type MergedRow,
} from '@crawlfoundry/contracts/backlinks'
import { Button, DataTable, Field, Loading, Pager, Share, type Column } from '@crawlfoundry/ui'
import { usePage, type Search } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { RequestError } from './api.ts'
import { downloadText } from './delimited.ts'
import { useMarketExport } from './market-export.tsx'
import { euro } from './order-money.tsx'
import { pagerText } from './overview-pager.ts'
import { Mark, Meter, OriginMarks } from './backlinks-charts.tsx'
import type { Fetch } from './backlinks-purchase.tsx'
import {
  authorityTone,
  longDay,
  number,
  percent,
  type useBacklinkMerged,
  useBacklinks,
} from './backlinks-state.ts'

const dayMs = 86400000

const filterNames = {
  all: 'b2All',
  multi: 'b3FilterMulti',
  single: 'b3FilterSingle',
  visits: 'b3FilterVisits',
  conflict: 'b3FilterConflict',
} as const
const metricNames = { visitors: 'b3Visitors', visits: 'b3Visits', views: 'b3Views' } as const

// ---------------------------------------------------------------- own sources

const shareKeys = ['all', 'two', 'links', 'search', 'visits'] as const
const shareNames = {
  all: 'b3InAll',
  two: 'b3InTwo',
  links: 'b3OnlyLinks',
  search: 'b3OnlySearch',
  visits: 'b3OnlyVisits',
} as const

function SourceRow({
  letter,
  kind,
  name,
  detail,
  value,
  max,
  action,
}: {
  letter: string
  kind: 'links' | 'search' | 'visits'
  name: string
  detail: ReactNode
  value: number | null
  max: number
  action: ReactNode
}) {
  const { locale } = usePage()
  return (
    <li className={'bl3-source ' + kind}>
      <span className={'bl3-origin big on ' + kind} aria-hidden="true">
        {letter}
      </span>
      <span className="bl3-two">
        <strong>{name}</strong>
        <span className="sub">{detail}</span>
      </span>
      <span className={'bl3-bar ' + kind} aria-hidden="true">
        <Share value={max > 0 ? ((value ?? 0) / max) * 100 : 0} />
      </span>
      <b className="bl2-num">{value === null ? '–' : number(value, locale)}</b>
      {action}
    </li>
  )
}

export function SourcesCard({
  merged,
  ownFetch,
  importFile,
}: {
  merged: BacklinkMerged | undefined
  ownFetch: Fetch
  importFile: () => void
}) {
  const { t, locale, site, go } = usePage()
  if (!merged)
    return (
      <section className="panel bl2-card bl3-sources">
        <Loading label={t('loading')} />
      </section>
    )
  const { sources, overlap } = merged
  const max = Math.max(sources.links.domains, sources.search.domains, sources.visits.domains)
  const stale = sources.search.date && Date.now() - Date.parse(sources.search.date) > 30 * dayMs
  const empty = overlap.merged === 0
  const busy = ownFetch.pending || ownFetch.waiting
  return (
    <section className="panel bl2-card bl3-sources">
      <header className="panel-title">
        <h2>{t('b3OwnSources')}</h2>
        <span className="sub bl2-note">{t('b3OnlyOwn', { domain: site.domain })}</span>
      </header>
      <div className="bl2-body">
        <ul className="bl3-source-list">
          <SourceRow
            letter="L"
            kind="links"
            name={t('b3SrcLinks')}
            detail={
              sources.links.date
                ? t('b3LinksStand', { date: longDay(sources.links.date, locale) })
                : t('b3LinksNone')
            }
            value={sources.links.date ? sources.links.domains : null}
            max={max}
            action={
              <Button
                icon={busy ? 'loading' : 'refresh'}
                disabled={!ownFetch.canBuy || !ownFetch.parts.length || busy}
                onClick={() => ownFetch.start()}
              >
                {t(sources.links.date ? 'b3Refresh' : 'b3Check', {
                  price: euro(ownFetch.total, locale),
                })}
              </Button>
            }
          />
          <SourceRow
            letter="S"
            kind="search"
            name={t('b3SrcSearch')}
            detail={
              sources.search.date ? (
                <>
                  {t('b3SearchStand', { date: longDay(sources.search.date, locale) })}
                  {stale && <span className="bl3-stale"> · {t('b3Stale')}</span>}
                </>
              ) : (
                t(sources.search.connected ? 'b3SearchConnected' : 'b3SearchNone')
              )
            }
            value={sources.search.date ? sources.search.domains : null}
            max={max}
            action={
              <Button icon="document" onClick={importFile}>
                {t('b3ImportFile')}
              </Button>
            }
          />
          <SourceRow
            letter="B"
            kind="visits"
            name={t('b3SrcVisits')}
            detail={
              sources.visits.connected && sources.visits.from && sources.visits.to
                ? t('b3VisitsStand', {
                    count: number(sources.visits.visits, locale),
                    metric: t(metricNames[sources.visits.metric ?? 'visits']),
                    from: longDay(sources.visits.from, locale),
                    to: longDay(sources.visits.to, locale),
                  })
                : t('b3VisitsNone')
            }
            value={sources.visits.connected ? sources.visits.domains : null}
            max={max}
            action={
              <Button
                icon={sources.visits.connected ? 'external' : 'link'}
                onClick={() => go('/uebersicht', { tab: 'besucher' })}
              >
                {t(sources.visits.connected ? 'b3OpenVisits' : 'b3ConnectVisits')}
              </Button>
            }
          />
        </ul>
        <div className="bl3-total">
          <span className="bl3-big">
            <b className="bl2-num">{number(overlap.merged, locale)}</b>
            <span className="sub">{t('b3Merged')}</span>
          </span>
          <span className="sub bl3-total-note">
            {empty ? (
              t('b3MergedEmpty')
            ) : (
              <>
                <strong>
                  {t('b3Entries', {
                    entries: number(overlap.entries, locale),
                    duplicates: number(overlap.entries - overlap.merged, locale),
                  })}
                </strong>
                <br />
                {t('b3Active', {
                  active: number(overlap.active, locale),
                  conflict: number(overlap.conflict, locale),
                })}
              </>
            )}
          </span>
        </div>
        <div className="bl3-stack" role="img" aria-label={t('b3Split')}>
          {empty ? (
            <span className="bl3-seg none" />
          ) : (
            shareKeys.map((key) =>
              overlap[key] ? (
                <Share key={key} size="grow" value={overlap[key]} className={'bl3-seg ' + key} />
              ) : null,
            )
          )}
        </div>
        <ul className="bl2-share-list bl3-split">
          {shareKeys.map((key) => (
            <li key={key}>
              <span className="bl3-split-row">
                <span className={'bl2-swatch bl3-seg ' + key} aria-hidden="true" />
                <span>{t(shareNames[key])}</span>
                <b className="bl2-num">{empty ? '–' : number(overlap[key], locale)}</b>
                <span className="sub bl2-num">
                  {empty ? '' : percent(overlap[key], overlap.merged, locale)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- merged list

function MergedState({ state }: { state: MergedRow['state'] }) {
  const { t } = usePage()
  const mark = state === 'conflict' ? 'spam' : state
  return (
    <span className={'bl2-state ' + (state === 'conflict' ? 'warn' : state)}>
      <Mark kind={mark} />
      {t(
        state === 'new'
          ? 'b2New'
          : state === 'lost'
            ? 'b2Lost'
            : state === 'conflict'
              ? 'b3Conflict'
              : 'b2Active',
      )}
    </span>
  )
}

function Seen({ day, from }: { day: string | null; from: MergedRow['firstFrom'] }) {
  const { locale } = usePage()
  if (!day) return <span className="bl2-nil">–</span>
  return (
    <span className="bl3-seen">
      <span>{longDay(day, locale)}</span>
      {from && <OriginMarks origins={[from]} only />}
    </span>
  )
}

export function mergedQuery(search: Search) {
  return {
    filter: mergedFilters.find((key) => key === search.filter) ?? 'all',
    sort: mergedSorts.find((key) => key === search.blSort) ?? 'links',
    descending: search.direction !== 'asc',
    text: search.blText ?? '',
    page: search.page ?? 1,
    size: Number(search.blSize ?? 25) as 10 | 25 | 50 | 100,
  }
}

export function MergedList({
  merged,
  refetch,
}: {
  merged: ReturnType<typeof useBacklinkMerged>
  refetch: () => void
}) {
  const { t, locale, search, go } = usePage()
  const api = useBacklinks()
  const data = merged.data
  const { filter, sort, descending, size } = mergedQuery(search)
  const [text, setText] = useState(search.blText ?? '')
  const output = useMarketExport(data?.sources.links.date ?? undefined)
  useEffect(() => setText(search.blText ?? ''), [search.blText])
  const change = (patch: Partial<Search>) =>
    go(
      '/backlinks',
      {
        filter: filter === 'all' ? undefined : filter,
        blSort: sort === 'links' ? undefined : sort,
        direction: descending ? undefined : 'asc',
        blSize: search.blSize,
        blText: search.blText,
        page: undefined,
        ...patch,
      },
      true,
    )
  useEffect(() => {
    if (text === (search.blText ?? '')) return
    const timer = window.setTimeout(() => change({ blText: text || undefined }), 300)
    return () => window.clearTimeout(timer)
  })
  if (merged.isError) return <LoadProblem error={merged.error} retry={refetch} />
  if (!data) return <Loading label={t('loading')} />
  const visits = data.sources.visits.connected
  const metric = t(metricNames[data.sources.visits.metric ?? 'visits'])
  const col = (
    id: string,
    title: string,
    display: (row: MergedRow) => ReactNode,
    numeric = false,
  ): Column<MergedRow> => ({
    id,
    title,
    display,
    numeric,
    ...((mergedSorts as readonly string[]).includes(id) && {
      sort: () => 0,
      sortLabel: t('b2SortBy', { column: title }),
    }),
  })
  const columns: Column<MergedRow>[] = [
    col('domain', t('b3Referring'), (row) => (
      <span className="bl3-check">
        <span className="bl3-avatar" aria-hidden="true">
          {row.domain[0]?.toUpperCase()}
        </span>
        <bdi>{row.domain}</bdi>
      </span>
    )),
    col('sources', t('b3Sources'), (row) => <OriginMarks origins={row.origins} />),
    col('authority', t('b2Authority'), (row) =>
      row.authority === null ? (
        <span className="bl2-nil">{t('b3NotMeasured')}</span>
      ) : (
        <span className="bl2-authority-line">
          <b className={'bl2-num ' + authorityTone(row.authority)}>{row.authority}</b>
          <Meter value={row.authority} tone={authorityTone(row.authority)} />
        </span>
      ),
    ),
    col(
      'links',
      t('b2Links'),
      (row) =>
        row.links === null ? (
          '–'
        ) : (
          <span className="bl3-seen end">
            <b className="bl2-num">{number(row.links, locale)}</b>
            {row.linksFrom === 'search' && <OriginMarks origins={['search']} only />}
          </span>
        ),
      true,
    ),
    ...(visits
      ? [col('visits', metric, (row) => (row.visits === null ? '–' : number(row.visits, locale)), true)]
      : []),
    col('first', t('b2FirstSeen'), (row) => <Seen day={row.first} from={row.firstFrom} />),
    col('last', t('b3LastSeen'), (row) => <Seen day={row.last} from={row.lastFrom} />),
    { id: 'state', title: t('b2State'), display: (row) => <MergedState state={row.state} /> },
  ]
  function download() {
    if (!data) return
    output.run(async (signal) => {
      const rows: MergedRow[] = []
      const pages = Math.min(50, Math.ceil(data.total / 100))
      for (let page = 1; page <= pages; page++) {
        const batch = await api.merged(
          { filter, sort, descending, text: search.blText ?? '', page, size: 100 },
          signal,
        )
        if (
          batch.domain !== data.domain ||
          batch.sources.links.date !== data.sources.links.date ||
          batch.total !== data.total
        )
          throw new RequestError('conflict')
        rows.push(...batch.rows)
      }
      const head = ['domain', 'sources', 'authority', 'links', 'visits', 'first', 'last', 'state']
      const cell = (value: unknown) =>
        '"' +
        (typeof value === 'string' || typeof value === 'number' ? String(value) : '').replaceAll(
          '"',
          '""',
        ) +
        '"'
      const lines = rows.map((r) =>
        [r.domain, r.origins.join(' '), r.authority, r.links, r.visits, r.first, r.last, r.state]
          .map(cell)
          .join(';'),
      )
      return {
        checks: rows.some((r) => r.origins.includes('links'))
          ? [{ kind: 'backlinks', table: 'merged', domain: data.domain, date: data.sources.links.date }]
          : [],
        write: () =>
          downloadText(
            `backlinks-${data.domain}-merged.csv`,
            '\ufeff' + [head.join(';'), ...lines].join('\n'),
            'text/csv;charset=utf-8',
          ),
      }
    })
  }
  return (
    <section className="panel bl2-table bl3-merged" aria-label={t('b3MergedList')}>
      <div className="table-filters compact bl2-tools">
        <div className="table-filter-row" role="group" aria-label={t('b2Filters')}>
          <span className="bl2-search">
            <Field
              type="search"
              label={t('b3FindMerged', { count: number(data.overlap.merged, locale) })}
              value={text}
              change={setText}
            />
          </span>
          <span className="table-quick" role="group" aria-label={t('b2Filters')}>
            {mergedFilters.map((id) => (
              <Button
                key={id}
                variant="ghost"
                className="table-chip"
                aria-pressed={id === filter}
                disabled={id === 'visits' && !visits}
                onClick={() => change({ filter: id === 'all' ? undefined : id })}
              >
                {id === 'conflict' && <Mark kind="spam" />}
                {t(filterNames[id])}
                <b>{number(data.counts[id] ?? 0, locale)}</b>
              </Button>
            ))}
          </span>
          <span className="table-filter-end">
            <Button
              icon={output.pending ? 'loading' : 'download'}
              disabled={!data.total || output.pending}
              onClick={download}
            >
              {t('b2CsvShort')}
            </Button>
          </span>
        </div>
      </div>
      {output.problem}
      <DataTable<MergedRow>
        caption={t('b3MergedList')}
        rows={data.rows}
        columns={columns}
        identify={(row) => row.domain}
        empty={<p className="sub bl2-empty-list">{t('b2NoRows')}</p>}
        serverSort={{
          column: sort,
          descending,
          change: (column, desc) =>
            change({
              blSort: column === 'links' ? undefined : column,
              direction: desc ? undefined : 'asc',
            }),
        }}
      />
      <Pager
        page={data.page}
        pageSize={size}
        total={data.total}
        sizes={[10, 25, 50, 100]}
        change={(next) =>
          change({
            page: next.page > 1 ? next.page : undefined,
            blSize: next.pageSize === 25 ? undefined : (String(next.pageSize) as Search['blSize']),
          })
        }
        text={pagerText(t, locale)}
      />
    </section>
  )
}
