import { Badge, DataTable, Field, Loading, Segments, UrlLink, type Column } from '@crawlfoundry/ui'
import type { GroupBy, RankingCannibalization, RankingGroups } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { Delta } from './rankings-cards.tsx'
import { Bar } from './rankings-heatmap.tsx'
import { tableQuery, type Rankings } from './rankings-data.ts'
import { useCannibalization, useGroups, type GroupSort } from './rankings-depth.ts'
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

// Pages (S1): ranking pages, directories or topics of the own website in one
// table, then keywords where several own pages compete or the ranking page
// changed. Same keyword selection as the table, computed on the server.
export function RankingPages({ r }: { r: Rankings }) {
  const { t, locale, search, go, path } = usePage()
  const by: GroupBy =
    search.rkGroup === 'verzeichnisse' ? 'directory' : search.rkGroup === 'themen' ? 'topic' : 'page'
  const query = tableQuery(r, search)
  const sort = search.rkGroupSort ?? 'traffic'
  const desc = search.rkGroupSort ? search.direction === 'desc' : true
  const groups = useGroups(r, query, by, {
    page: search.page ?? 1,
    pageSize: search.rkSize ?? 50,
    sort,
    desc,
  })
  const n = (v: number) => v.toLocaleString(locale)
  const one = (v: number | null) =>
    v === null ? '–' : v.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const data = groups.data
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
      id: 'distribution',
      title: t('rkSpread'),
      display: (g) => <Spread group={g} />,
    },
    {
      id: 'position',
      title: t('rkAverageShort'),
      numeric: true,
      mobile: true,
      sort: sortable,
      sortLabel: sortLabel(t('rkAverageShort')),
      display: (g) => <b className="rk-num">{one(g.averagePosition)}</b>,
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
            <Bar parts={[{ value: (100 * g.traffic) / most, className: 'shared' }]} />
          </span>
        ),
    },
  ]
  return (
    <>
      <section className="panel rk-table-panel">
        <div className="table-filters rk-pages-head">
          <UrlSearch />
          <Segments
            label={t('rkGroupBy')}
            value={by}
            change={(next) =>
              go(path, {
                ...search,
                rkGroup:
                  next === 'directory' ? 'verzeichnisse' : next === 'topic' ? 'themen' : undefined,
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
            <div className="rk-table">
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
                  change={({ page, pageSize }) =>
                    go(path, {
                      ...search,
                      page: page > 1 ? page : undefined,
                      rkSize: pageSize === 25 || pageSize === 100 ? pageSize : undefined,
                    })
                  }
                />
              </div>
            )}
          </>
        )}
      </section>
      <Cannibalization r={r} />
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

function Spread({ group }: { group: Group }) {
  const { t } = usePage()
  const total = classes.reduce((sum, [key]) => sum + group.distribution[key], 0)
  const text = classes
    .filter(([key]) => group.distribution[key] > 0)
    .map(([key, label]) => t(label) + ' ' + group.distribution[key])
    .join(' · ')
  return (
    <span className="rk-spread" title={text} role="img" aria-label={text}>
      <Bar
        parts={classes.map(([key]) => ({
          value: (100 * group.distribution[key]) / Math.max(1, total),
          className: 'heat-' + (key === 'top100' ? 'top50' : key === 'beyond' ? 'notFound' : key),
        }))}
      />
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

// Keywords where several own pages rank or the ranking page changed.
function Cannibalization({ r }: { r: Rankings }) {
  const { t, locale, search, go, path } = usePage()
  const query = tableQuery(r, search)
  const list = useCannibalization(r, query, search.rkCPage ?? 1)
  const data = list.data
  const n = (v: number) => v.toLocaleString(locale)
  const day = (value: string) =>
    new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
      Date.parse(value),
    )
  const columns: Column<Conflict>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (c) => <bdi className="rk-truncate">{c.phrase}</bdi>,
    },
    {
      id: 'position',
      title: t('rkPositionShort'),
      numeric: true,
      display: (c) =>
        c.position === null ? <span className="rk-nil">–</span> : <b className="rk-num">{c.position}</b>,
    },
    {
      id: 'ranking',
      title: t('rkRankingUrl'),
      mobile: true,
      display: (c) => {
        const first = c.urls[0]
        return first ? (
          <span className="rk-url">
            <i className="rk-key behind" aria-hidden="true" />
            <UrlLink url={first.url} />
          </span>
        ) : (
          <span className="rk-nil">–</span>
        )
      },
    },
    {
      id: 'competing',
      title: t('rkCompetingUrl'),
      display: (c) => {
        const others = c.urls.slice(1)
        const first = others[0]
        return first ? (
          <span className="rk-url" title={others.map((u) => u.position + ' · ' + u.url).join('\n')}>
            <i className="rk-key ahead" aria-hidden="true" />
            <b className="rk-num">{first.position}</b>
            <UrlLink url={first.url} />
            {others.length > 1 && <span className="sub">+{others.length - 1}</span>}
          </span>
        ) : (
          <span className="rk-nil">–</span>
        )
      },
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
    <section className="panel rk-table-panel">
      <header className="panel-title">
        <h2>{t('rkCannibalTitle')}</h2>
        {data && (
          <span className="sub">
            {data.total
              ? t('rkCannibalSub', {
                  keywords: n(data.keywords),
                  pages: n(data.pages),
                  share: data.share.toLocaleString(locale, { maximumFractionDigits: 1 }),
                })
              : t('rkCannibalNone')}
          </span>
        )}
      </header>
      {list.isError ? (
        <LoadProblem
          error={list.error}
          retry={() => {
            list.refetch().catch(() => undefined)
          }}
        />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : data.total > 0 ? (
        <>
          <div className="rk-table">
            <DataTable
              caption={t('rkCannibalTitle')}
              rows={data.items}
              columns={columns}
              identify={(c) => c.id}
              empty={null}
            />
          </div>
          {data.total > data.pageSize && (
            <div className="rk-table-foot">
              <RankPager
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                change={({ page }) =>
                  go(path, { ...search, rkCPage: page > 1 ? page : undefined }, true)
                }
              />
            </div>
          )}
        </>
      ) : null}
    </section>
  )
}
