import { useState } from 'react'
import {
  Badge,
  Button,
  DataTable,
  Dialog,
  Field,
  Loading,
  Segments,
  UrlLink,
  urlPath,
  type Column,
} from '@crawlfoundry/ui'
import type {
  GroupBy,
  KeywordTableQuery,
  RankingCannibalization,
  RankingGroups,
} from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { Delta } from './rankings-cards.tsx'
import { Bar } from './rankings-heatmap.tsx'
import { listPageSize, sizeAddress, tableQuery, type Fit, type Rankings } from './rankings-data.ts'
import { useConflicts, useGroups, type GroupSort } from './rankings-depth.ts'
import { RankPager } from './rankings-table.tsx'
import type { Label } from './messages.ts'

type Group = RankingGroups['items'][number]
type Conflict = RankingCannibalization['items'][number]
const classes: [keyof Group['distribution'], Label][] = [
  ['top3', 'rkHeatTop3'],
  ['top10', 'rkHeatTop10'],
  ['top20', 'rkHeatTop20'],
  ['top100', 'rkHeatTop21'],
  ['notFound', 'rkHeatNotFound'],
  ['beyond', 'rkHeatBeyond'],
]
const sorts: GroupSort[] = ['name', 'keywords', 'position', 'change', 'volume', 'traffic']

// Pages (S1, round 5): ranking pages, directories or topics of the own website
// in one dense table. Each page names the own pages it competes with, a chip
// opens the shared keywords with the ranking page per measurement.
export function RankingPages({ r, fit }: { r: Rankings; fit: Fit }) {
  const { t, locale, search, go, path } = usePage()
  const by: GroupBy =
    search.rkGroup === 'verzeichnisse' ? 'directory' : search.rkGroup === 'themen' ? 'topic' : 'page'
  const query = tableQuery(r, search)
  const sort = search.rkGroupSort ?? 'traffic'
  const desc = search.rkGroupSort ? search.direction === 'desc' : true
  const size = search.rkSize ?? fit.rows ?? listPageSize
  const conflictOnly = search.rkConflict === '1' && by === 'page'
  const groups = useGroups(r, query, by, {
    page: search.page ?? 1,
    pageSize: size,
    sort,
    desc,
    ...(conflictOnly ? { conflicted: true } : {}),
  })
  const [shown, show] = useState<{ page: string; other: string }>()
  const n = (v: number) => v.toLocaleString(locale)
  const one = (v: number | null) =>
    v === null ? '–' : v.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const data = groups.data
  const conflictPages = data?.withConflict
  const most = Math.max(1, ...(data?.items.map((g) => g.traffic ?? 0) ?? []))
  const sortable = () => 0
  const sortLabel = (column: string) => t('kdSortBy', { column })
  const nameTitle = t(
    by === 'page' ? 'rkGroupPage' : by === 'directory' ? 'rkGroupDirectory' : 'rkTopic',
  )
  const columns: Column<Group>[] = [
    {
      id: 'name',
      title: nameTitle,
      mobile: true,
      sort: sortable,
      sortLabel: sortLabel(nameTitle),
      display: (g) =>
        g.name === null ? (
          <span className="sub">{t('rkNoTopic')}</span>
        ) : by === 'page' ? (
          <UrlLink url={g.name} />
        ) : by === 'directory' ? (
          <code className="rk-path">{g.name}</code>
        ) : (
          <bdi>{g.name}</bdi>
        ),
    },
    {
      id: 'keywords',
      title: t('rkHostKeywords'),
      numeric: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkHostKeywords')),
      display: (g) => n(g.keywords),
    },
    {
      id: 'position',
      title: t('rkPositions'),
      mobile: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkPositions')),
      display: (g) => <Spread group={g} average={one(g.averagePosition)} />,
    },
    {
      id: 'change',
      title: t('rkChange'),
      sort: sortable,
      sortLabel: sortLabel(t('rkChange')),
      display: (g) => <Delta value={g.change === null ? null : Math.round(g.change * 10) / 10} />,
    },
    {
      id: 'volume',
      title: t('rkVolume'),
      numeric: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkVolume')),
      display: (g) => (g.volume === null ? <span className="rk-nil">–</span> : n(g.volume)),
    },
    {
      id: 'best',
      title: t('rkBestKeyword'),
      display: (g) =>
        g.best ? (
          <span className="rk-best" title={g.best.phrase + ' · ' + g.best.position}>
            <bdi className="rk-truncate">{g.best.phrase}</bdi>
            <b className="rk-num">{g.best.position}</b>
          </span>
        ) : (
          <span className="rk-nil">–</span>
        ),
    },
    by === 'page'
      ? {
          id: 'rivals',
          title: t('rkCannibalWith'),
          display: (g) => {
            const others = g.rivals?.items ?? []
            if (!g.name || !others.length) return <span className="rk-nil">–</span>
            const rest = (g.rivals?.total ?? 0) - Math.min(2, others.length)
            return (
              <span className="rk-chips">
                {others.slice(0, 2).map((other) => (
                  <Button
                    key={other.url}
                    variant="ghost"
                    className="rk-chip"
                    title={t('rkCannibalOpen', { page: other.path })}
                    onClick={() => show({ page: g.name!, other: other.url })}
                  >
                    <bdi>{other.path}</bdi>
                    <b className="rk-num">{n(other.keywords)}</b>
                  </Button>
                ))}
                {rest > 0 && (
                  <span
                    className="sub"
                    title={others
                      .slice(2)
                      .map((o) => o.path)
                      .join(' · ')}
                  >
                    +{rest}
                  </span>
                )}
              </span>
            )
          },
        }
      : {
          id: 'conflicts',
          title: t('rkConflicts'),
          numeric: true,
          display: (g) =>
            g.conflicts ? (
              <span title={t('rkConflictsHint')}>
                <Badge tone="amber">{n(g.conflicts)}</Badge>
              </span>
            ) : (
              <span className="rk-nil">–</span>
            ),
        },
    {
      id: 'traffic',
      title: t('rkTraffic'),
      sort: sortable,
      sortLabel: sortLabel(t('rkTraffic')),
      display: (g) =>
        g.traffic === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span className="rk-traffic" title={t('rkTrafficHint')}>
            <b className="rk-num">{n(Math.round(g.traffic))}</b>
            {g.traffic > 0 && <Bar parts={[{ value: (100 * g.traffic) / most, className: 'shared' }]} />}
          </span>
        ),
    },
  ]
  return (
    <>
      <section className="panel rk-table-panel" ref={fit.ref}>
        <div className="table-filter-row rk-pages-head">
          <UrlSearch />
          {by === 'page' && (
            <span className="table-quick" role="group" aria-label={t('rkQuick')}>
              <Button
                variant="ghost"
                className="table-chip"
                aria-pressed={!conflictOnly}
                onClick={() => go(path, { ...search, rkConflict: undefined, page: undefined }, true)}
              >
                {t('rkAll')}
              </Button>
              <Button
                variant="ghost"
                className="table-chip amber"
                aria-pressed={conflictOnly}
                onClick={() => go(path, { ...search, rkConflict: '1', page: undefined }, true)}
              >
                <i className="table-chip-dot" aria-hidden="true" />
                {t('rkWithConflict')}
                {conflictPages !== undefined && <b>{n(conflictPages)}</b>}
              </Button>
            </span>
          )}
          <Segments
            label={t('rkGroupBy')}
            value={by}
            change={(next) =>
              go(path, {
                ...search,
                rkGroup:
                  next === 'directory' ? 'verzeichnisse' : next === 'topic' ? 'themen' : undefined,
                rkConflict: undefined,
                page: undefined,
              })
            }
            options={[
              { value: 'page', label: t('rkGroupPages') },
              { value: 'directory', label: t('rkGroupDirectories') },
              { value: 'topic', label: t('rkGroupTopics') },
            ]}
          />
        </div>
        {groups.isError ? (
          <LoadProblem
            error={groups.error}
            retry={() => {
              groups.refetch().catch(() => undefined)
            }}
          />
        ) : !data ? (
          <Loading label={t('loading')} />
        ) : (
          <>
            <div className="rk-table rk-group-table">
              <DataTable
                caption={t('rkGroupCaption')}
                rows={data.items}
                columns={columns}
                identify={(g) => g.name ?? '~'}
                empty={<p className="sub rk-empty-list">{t('rkGroupEmpty')}</p>}
                serverSort={{
                  column: sort,
                  descending: desc,
                  change: (column, descending) => {
                    const next = sorts.find((s) => s === column)
                    if (!next) return
                    const fresh = next !== sort
                    const down = fresh ? next !== 'name' && next !== 'position' : descending
                    go(
                      path,
                      {
                        ...search,
                        rkGroupSort: next,
                        direction: down ? 'desc' : 'asc',
                        page: undefined,
                      },
                      true,
                    )
                  },
                }}
              />
            </div>
            {data.total > 0 && (
              <div className="rk-table-foot">
                <SpreadLegend />
                <RankPager
                  page={data.page}
                  pageSize={data.pageSize}
                  total={data.total}
                  change={(next) =>
                    go(path, {
                      ...search,
                      page: next.page > 1 ? next.page : undefined,
                      rkSize: sizeAddress(next),
                    })
                  }
                />
              </div>
            )}
          </>
        )}
      </section>
      {shown && (
        <ConflictDialog
          r={r}
          query={query}
          page={shown.page}
          other={shown.other}
          close={() => show(undefined)}
        />
      )}
    </>
  )
}

function UrlSearch() {
  const { t, search, go, path } = usePage()
  return (
    <Field
      label={t('rkPageSearch')}
      placeholder={t('rkPageSearchHint')}
      value={search.rkUrl ?? ''}
      change={(text) =>
        go(path, { ...search, rkUrl: text.trim().slice(0, 200) || undefined, page: undefined }, true)
      }
    />
  )
}

// Average position and the keywords per position class in one cell. The
// title names every class with its count.
function Spread({ group, average }: { group: Group; average: string }) {
  const { t, locale } = usePage()
  const total = classes.reduce((sum, [key]) => sum + group.distribution[key], 0)
  const text =
    t('rkPosition') +
    ' ' +
    average +
    ' · ' +
    classes
      .filter(([key]) => group.distribution[key] > 0)
      .map(([key, label]) => t(label) + ': ' + group.distribution[key].toLocaleString(locale))
      .join(' · ')
  return (
    <span className="rk-spread" title={text}>
      <b className="rk-num" aria-hidden="true">
        {average}
      </b>
      {total > 0 && (
        <Bar
          parts={classes.map(([key]) => ({
            value: (100 * group.distribution[key]) / total,
            className: 'heat-' + (key === 'top100' ? 'top50' : key === 'beyond' ? 'notFound' : key),
          }))}
        />
      )}
      <span className="sr">{text}</span>
    </span>
  )
}
function SpreadLegend() {
  const { t } = usePage()
  return (
    <ul className="rk-heat-legend" aria-label={t('rkHeatLegend')}>
      {(
        [
          ['top3', 'rkHeatTop3'],
          ['top10', 'rkHeatTop10'],
          ['top20', 'rkHeatTop20'],
          ['top50', 'rkHeatTop21'],
          ['notFound', 'rkHeatNotFound'],
        ] as const
      ).map(([kind, label]) => (
        <li key={kind}>
          <i className={'heat-' + kind} aria-hidden="true" />
          {t(label)}
        </li>
      ))}
    </ul>
  )
}

// Which own page ranked when, in the colours of the URL columns.
function PageBand({
  conflict,
  day,
  first,
  second,
}: {
  conflict: Conflict
  day: (value: string) => string
  first: string
  second: string
}) {
  const { t } = usePage()
  const band = conflict.band
  if (!band.length) return <span className="rk-nil">–</span>
  const order = [
    first,
    second,
    ...conflict.urls.map((u) => u.url).filter((u) => u !== first && u !== second),
  ]
  for (const part of band) if (part.url && !order.includes(part.url)) order.push(part.url)
  const start = Date.parse(band[0]!.from)
  const span = Math.max(1, Date.parse(band.at(-1)!.to) + 86400000 - start)
  const text = (part: (typeof band)[number]) =>
    (part.url ? urlPath(part.url) : t('rkNotFoundShort')) + ' · ' + day(part.from) + ' – ' + day(part.to)
  return (
    <span className="rk-band rk-cband">
      <svg
        viewBox="0 0 100 10"
        preserveAspectRatio="none"
        role="img"
        aria-label={t('rkUrlBand') + ': ' + band.map(text).join(', ')}
      >
        {band.map((part, i) => {
          const x = ((Date.parse(part.from) - start) / span) * 100
          const w = Math.max(
            0.8,
            ((Date.parse(part.to) + 86400000 - Date.parse(part.from)) / span) * 100,
          )
          return (
            <rect
              key={i}
              className={part.url ? 'url-' + ((order.indexOf(part.url) % 4) + 1) : 'url-none'}
              x={x}
              width={w}
              height={10}
            >
              <title>{text(part)}</title>
            </rect>
          )
        })}
      </svg>
    </span>
  )
}

// The pages a keyword ranked with now or in the period.
const pagesOf = (item: Conflict) =>
  new Set([
    ...item.urls.map((u) => u.url),
    ...item.band.flatMap((part) => (part.url ? [part.url] : [])),
    ...item.switches.flatMap((s) => (s.from ? [s.from, s.to] : [s.to])),
  ])

// The keywords two own pages share, with the ranking page per measurement.
function ConflictDialog({
  r,
  query,
  page,
  other,
  close,
}: {
  r: Rankings
  query: KeywordTableQuery
  page: string
  other: string
  close: () => void
}) {
  const { t, locale } = usePage()
  // The conflicting keywords of the selection, those of this pair.
  const conflicts = useConflicts(r, query)
  const items = conflicts.items.filter((item) => {
    const pages = pagesOf(item)
    return pages.has(page) && pages.has(other)
  })
  const day = (value: string) =>
    new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
      Date.parse(value),
    )
  const positionOf = (c: Conflict, url: string) => c.urls.find((u) => u.url === url)?.position
  const columns: Column<Conflict>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (c) => <bdi className="rk-truncate">{c.phrase}</bdi>,
    },
    {
      id: 'page',
      title: urlPath(page),
      numeric: true,
      display: (c) => <b className="rk-num">{positionOf(c, page) ?? '–'}</b>,
    },
    {
      id: 'other',
      title: urlPath(other),
      numeric: true,
      display: (c) => <b className="rk-num">{positionOf(c, other) ?? '–'}</b>,
    },
    {
      id: 'band',
      title: t('rkPageBand'),
      mobile: true,
      display: (c) => <PageBand conflict={c} day={day} first={page} second={other} />,
    },
    {
      id: 'switches',
      title: t('rkSwitches'),
      numeric: true,
      display: (c) =>
        c.switches.length ? (
          <span
            title={c.switches.map((s) => day(s.day) + ': ' + (s.from ?? '–') + ' → ' + s.to).join('\n')}
          >
            <Badge tone="amber">{t('rkSwitchCount', { count: c.switches.length })}</Badge>
          </span>
        ) : (
          <span className="rk-nil">–</span>
        ),
    },
  ]
  return (
    <Dialog
      title={t('rkCannibalPair', { page: urlPath(page), other: urlPath(other) })}
      close={close}
      closeLabel={t('close')}
      dismissible
    >
      <p className="rk-pair-key">
        <span>
          <i className="rk-key url-1" aria-hidden="true" />
          <UrlLink url={page} />
        </span>
        <span>
          <i className="rk-key url-2" aria-hidden="true" />
          <UrlLink url={other} />
        </span>
      </p>
      <div className="rk-table rk-conflict-list">
        <DataTable
          caption={t('rkCannibalTitle')}
          rows={items}
          columns={columns}
          identify={(c) => c.id}
          empty={
            conflicts.first.data ? (
              <p className="sub rk-empty-list">{t('rkCannibalNone')}</p>
            ) : (
              <Loading label={t('loading')} />
            )
          }
        />
      </div>
    </Dialog>
  )
}
