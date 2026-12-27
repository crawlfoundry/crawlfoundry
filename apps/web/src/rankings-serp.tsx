import { Fragment, type ReactNode } from 'react'
import { Button, DataTable, EmptyState, GhostTable, Icon, Loading, type Column } from '@crawlfoundry/ui'
import type { SerpKeywords, SerpOverview, SerpType } from '@crawlfoundry/contracts/rankings'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import {
  exportQuery,
  listPageSize,
  resetFilters,
  tableQuery,
  type Fit,
  type Rankings,
} from './rankings-data.ts'
import { useSerp, useSerpKeywords } from './rankings-depth.ts'
import { Bar } from './rankings-heatmap.tsx'
import { serpIcon, serpLabel, serpShort } from './rankings-serp-types.ts'
import { priceText, useMeasurePrice, type Measure } from './rankings-measure.tsx'
import { KeywordSearch, RankPager } from './rankings-table.tsx'
import { OriginFigure } from './supplier-value.tsx'
import type { Label } from './messages.ts'

type Item = SerpKeywords['items'][number]
type Feature = SerpOverview['features'][number]
// The three features whose sources are stored per host.
const owned: [Item['owners'][number]['feature'], SerpType, Label][] = [
  ['ai', 'ai_overview', 'rkSerpAi'],
  ['snippet', 'featured_snippet', 'rkSerpSnippet'],
  ['local', 'local_pack', 'rkSerpLocal'],
]

// A feature filter can match older results even without stored element types.
function selectionState(data: SerpOverview | undefined, type: SerpType | undefined, changed: boolean) {
  if (!data) return undefined
  const count = type ? data.features.find((item) => item.type === type)?.keywords : data.changed
  if (!data.keywords || ((type || changed) && !count)) return 'empty'
  return !type && !changed && !data.analyzed ? 'unmeasured' : undefined
}

export function RankingSerp({ r, measure, fit }: { r: Rankings; measure: Measure; fit: Fit }) {
  const { t, locale, search, go, path } = usePage()
  const query = { ...tableQuery(r, search), pageSize: search.rkSize ?? fit.rows ?? listPageSize }
  const selection = exportQuery(query)
  const overview = useSerp(r, query)
  const list = useSerpKeywords(r, query, {
    type: search.rkFeature,
    changed: search.rkChanged === '1',
  })
  const n = (v: number) => v.toLocaleString(locale)
  const pick = (type: SerpType | undefined, changed = false) =>
    go(path, {
      ...search,
      rkFeature: type,
      rkChanged: changed ? '1' : undefined,
      page: undefined,
    })
  const data = overview.isError ? undefined : overview.data
  const features = data?.features.toSorted((a, b) => b.share - a.share).slice(0, 13) ?? []
  const byType = new Map(data?.features.map((f) => [f.type, f]) ?? [])
  // No measurement of the selection carries element types yet.
  const state = selectionState(
    overview.isPlaceholderData ? undefined : data,
    search.rkFeature,
    search.rkChanged === '1',
  )
  const bare = state === 'unmeasured'
  const empty = state === 'empty'
  const price = useMeasurePrice(
    r,
    bare ? { selection: { query: selection } } : undefined,
    measure.allowed,
  )
  return (
    <>
      {data && state ? (
        <EmptyState
          state={!empty && measure.allowed ? 'start' : 'empty'}
          backdrop={
            <GhostTable
              label={t('rkTabSerp')}
              columns={[t('esColPosition'), t('esColTitle'), t('esColUrl')]}
              rows={10}
            />
          }
          title={t(empty ? 'doMiss' : 'rkSerpLater')}
          note={empty ? undefined : t('rkSerpLaterText')}
          action={
            empty ? (
              <Button
                onClick={() =>
                  go(path, {
                    ...resetFilters(search),
                    rkFeature: undefined,
                    rkChanged: undefined,
                  })
                }
              >
                {t('kdReset')}
              </Button>
            ) : (
              measure.allowed && (
                <Button
                  icon={measure.busy || measure.progress ? 'loading' : 'refresh'}
                  disabled={measure.busy || !!measure.progress}
                  onClick={() => measure.start.query(selection, measure.approve(price))}
                >
                  {t('rkSerpMeasure', { count: data.keywords })}
                  {price !== undefined && <b className="rk-num">{priceText(price, locale, t)}</b>}
                </Button>
              )
            )
          }
        />
      ) : (
        <div className="rk-cards">
          <section className="panel rk-card rk-landscape">
            <header className="panel-title">
              <h2>{t('rkSerpFeatures')}</h2>
              {data && (
                <span
                  className="sub"
                  title={data.unknown ? t('rkSerpUnknown', { count: data.unknown }) : undefined}
                >
                  {t('rkSerpAnalyzed', { count: n(data.analyzed) })}
                </span>
              )}
            </header>
            {overview.isError ? (
              <LoadProblem query={overview} />
            ) : !data ? (
              <Loading label={t('loading')} />
            ) : features.length ? (
              <ul className="rk-landscape-list">
                {features.map((f) => (
                  <li key={f.type}>
                    <Button
                      variant="ghost"
                      aria-pressed={search.rkFeature === f.type}
                      onClick={() => pick(search.rkFeature === f.type ? undefined : f.type)}
                    >
                      <span className="rk-serp-icon">
                        <Icon name={serpIcon(f.type)} />
                      </span>
                      <bdi className="rk-truncate">{serpLabel(f.type, t)}</bdi>
                      <Bar parts={[{ value: f.share, className: 'shared' }]} />
                      <b className="rk-num">{n(Math.round(f.share))} %</b>
                      <span className="sub rk-num">
                        {f.owners?.own ? t('rkSerpOwnCount', { count: f.owners.own }) : '–'}
                      </span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sub rk-empty-list">{t('rkSerpNone')}</p>
            )}
          </section>
          <section className="panel rk-card rk-owners">
            <header className="panel-title">
              <h2>{t('rkSerpOwners')}</h2>
              <span className="sub">{t('rkSerpOwnersSub')}</span>
            </header>
            {overview.isError ? (
              <LoadProblem query={overview} />
            ) : !data ? (
              <Loading label={t('loading')} />
            ) : (
              <ul className="rk-owner-list">
                {owned.map(([, type, label]) => (
                  <Owners key={type} label={t(label)} type={type} feature={byType.get(type)} />
                ))}
              </ul>
            )}
          </section>
          <Changes query={overview} />
        </div>
      )}
      <section className="panel rk-table-panel" ref={fit.ref}>
        <div className="table-filters">
          <div className="table-filter-row" role="group" aria-label={t('kdFilters')}>
            <KeywordSearch />
            <span className="table-quick" role="group" aria-label={t('rkQuick')}>
              <Chip
                on={!search.rkFeature && !search.rkChanged}
                label={t('rkAll')}
                pick={() => pick(undefined)}
              />
              {owned.map(([, type, label]) => (
                <Chip
                  key={type}
                  on={search.rkFeature === type}
                  label={t(label)}
                  count={byType.get(type)?.keywords}
                  pick={() => pick(type)}
                />
              ))}
              <Chip
                on={search.rkChanged === '1'}
                label={t('rkSerpChanged')}
                count={data?.changed}
                pick={() => pick(undefined, true)}
              />
              {search.rkFeature && !owned.some(([, type]) => type === search.rkFeature) && (
                <Chip on label={serpLabel(search.rkFeature, t)} pick={() => pick(undefined)} />
              )}
            </span>
          </div>
        </div>
        <SerpTable data={list.data} bare={bare} error={list.error} retry={() => list.refetch()} />
      </section>
    </>
  )
}

function Chip({
  on,
  label,
  count,
  pick,
}: {
  on: boolean
  label: string
  count?: number | undefined
  pick: () => void
}) {
  const { locale } = usePage()
  return (
    <Button variant="ghost" className="table-chip" aria-pressed={on} onClick={pick}>
      {label}
      {count !== undefined && <b>{count.toLocaleString(locale)}</b>}
    </Button>
  )
}

const ownerLabel = {
  own: 'rkSerpOwnerOwn',
  competitor: 'rkSerpOwnerRival',
  other: 'rkSerpOwnerOther',
} as const

function Owners({
  label,
  type,
  feature,
}: {
  label: string
  type: SerpType
  feature: Feature | undefined
}) {
  const { t, locale } = usePage()
  const owners = feature?.owners
  const total = owners ? owners.own + owners.competitor + owners.other + owners.unknown : 0
  const parts = [
    ['own', 'rkSerpOwnerOwn'],
    ['competitor', 'rkSerpOwnerRival'],
    ['other', 'rkSerpOwnerOther'],
    ['unknown', 'rkSerpOwnerUnknown'],
  ] as const
  return (
    <li>
      <span className="rk-owner-head">
        <span className="rk-serp-icon">
          <Icon name={serpIcon(type)} />
        </span>
        <b>{label}</b>
        <span className="sub rk-num">
          {feature ? t('rkSerpOnPages', { count: feature.keywords.toLocaleString(locale) }) : '–'}
        </span>
      </span>
      {owners && total > 0 ? (
        <>
          <span
            className="rk-owner-bar"
            role="img"
            aria-label={parts.map(([k, l]) => t(l) + ' ' + owners[k]).join(' · ')}
          >
            <Bar
              parts={parts.map(([key]) => ({
                value: (100 * owners[key]) / total,
                className: 'owner-' + key,
              }))}
            />
          </span>
          <span className="rk-owner-keys sub">
            {feature?.hosts?.length
              ? feature.hosts.slice(0, 3).map((h) => (
                  <span key={h.host} title={t(ownerLabel[h.owner]) + ' · ' + h.host}>
                    <i className={'rk-key owner-' + h.owner} aria-hidden="true" />
                    <bdi className="rk-truncate">{h.host}</bdi> {h.keywords.toLocaleString(locale)}
                  </span>
                ))
              : parts
                  .filter(([key]) => owners[key] > 0)
                  .map(([key, l]) => (
                    <span key={key}>
                      <i className={'rk-key owner-' + key} aria-hidden="true" />
                      {t(l)} {owners[key].toLocaleString(locale)}
                    </span>
                  ))}
          </span>
        </>
      ) : (
        <span className="sub">{t('rkSerpNoOwners')}</span>
      )}
    </li>
  )
}

// The newest feature changes of the selection, newest first: the keyword,
// the feature by name in green (new) or red (gone), the day.
function Changes({ query }: { query: ReturnType<typeof useSerp> }) {
  const data = query.isError ? undefined : query.data
  const { t, locale } = usePage()
  return (
    <section className="panel rk-card rk-serp-changes">
      <header className="panel-title">
        <h2>{t('rkSerpChanges')}</h2>
        {data && (
          <span className="sub">
            {t('rkSerpAddedCount', { count: data.added })} ·{' '}
            {t('rkSerpRemovedCount', { count: data.changes - data.added })}
          </span>
        )}
      </header>
      {query.isError ? (
        <LoadProblem query={query} />
      ) : !data ? (
        <Loading label={t('loading')} />
      ) : data.latest.length ? (
        <ul className="rk-change-list">
          {data.latest.map((c, i) => (
            <li key={c.id + c.type + c.day + i}>
              <bdi className="rk-truncate">{c.phrase}</bdi>
              <FeatureChip type={c.type} change={c.change} />
              <span className="sub rk-num">{shortDay(c.day, locale)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub rk-empty-list">{t('rkSerpNoChanges')}</p>
      )}
    </section>
  )
}

const shortDay = (value: string | number, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
    typeof value === 'number' ? value : Date.parse(value),
  )

// A result page feature as a small chip with symbol and short name, the full
// name as title. Own: the own site appears in it. A change shows its sign in
// green (new) or red (gone) instead of the symbol.
function FeatureChip({
  type,
  own = false,
  change,
  title,
}: {
  type: SerpType
  own?: boolean
  change?: 'added' | 'removed' | undefined
  title?: string | undefined
}) {
  const { t } = usePage()
  const full = change
    ? t(change === 'added' ? 'rkSerpAddedOne' : 'rkSerpRemovedOne', { feature: serpLabel(type, t) })
    : serpLabel(type, t)
  return (
    <span
      className={'rk-feature-chip' + (own ? ' own' : '') + (change ? ' ' + change : '')}
      title={title ?? full}
    >
      {change ? (
        <b aria-hidden="true">{change === 'added' ? '+' : '−'}</b>
      ) : (
        <Icon name={serpIcon(type)} />
      )}
      <span aria-hidden="true">{change ? serpLabel(type, t) : serpShort(type, t)}</span>
      <span className="sr">{full}</span>
    </span>
  )
}

// Chips of one cell, at most `limit`, the rest as a count with their names.
function Chips({
  items,
  limit = 4,
}: {
  items: { key: string; chip: ReactNode; name: string }[]
  limit?: number
}) {
  if (!items.length) return <span className="rk-nil">–</span>
  const rest = items.slice(limit)
  return (
    <span className="rk-feature-chips">
      {items.slice(0, limit).map((item) => (
        <Fragment key={item.key}>{item.chip}</Fragment>
      ))}
      {rest.length > 0 && (
        <span className="sub rk-num" title={rest.map((item) => item.name).join(' · ')}>
          +{rest.length}
        </span>
      )}
    </span>
  )
}

const posClass = (p: number) =>
  p <= 3 ? 'top3' : p <= 10 ? 'top10' : p <= 20 ? 'top20' : p <= 50 ? 'top50' : 'top100'

function SerpTable({
  data,
  bare,
  error,
  retry,
}: {
  data: SerpKeywords | undefined
  // Nothing stored yet: the feature columns would be empty in every row.
  bare: boolean
  error: unknown
  retry: () => unknown
}) {
  const { t, locale } = usePage()
  // The feature kinds the own site appears in, and who holds the others.
  const ownTypes = (item: Item) =>
    owned.filter(([feature]) => item.owners.some((o) => o.feature === feature && o.owner === 'own'))
  const holders = (item: Item, type: SerpType) => {
    const kind = owned.find(([, o]) => o === type)?.[0]
    const hosts = item.owners.find((o) => o.feature === kind)?.hosts ?? []
    return hosts.length ? serpLabel(type, t) + ' · ' + hosts.join(' · ') : undefined
  }
  const appears = (data?.items ?? []).some((item) => ownTypes(item).length > 0)
  const hidden = bare ? ['types', 'net', ...(appears ? [] : ['own'])] : []
  const all: Column<Item>[] = [
    {
      id: 'phrase',
      title: t('rkKeyword'),
      mobile: true,
      display: (item) => <bdi>{item.phrase}</bdi>,
    },
    {
      id: 'volume',
      title: t('rkVolume'),
      numeric: true,
      display: (item) =>
        item.volume === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <OriginFigure field="volume" source={item.volumeSource}>
            {item.volume.toLocaleString(locale)}
          </OriginFigure>
        ),
    },
    {
      id: 'position',
      title: t('rkPositionShort'),
      mobile: true,
      display: (item) =>
        item.position === null ? (
          <span className="rk-nil">–</span>
        ) : (
          <span className={'rk-pos heat-' + posClass(item.position)}>{item.position}</span>
        ),
    },
    {
      id: 'own',
      title: t('rkSerpWeAppear'),
      display: (item) => (
        <Chips
          items={ownTypes(item).map(([, type]) => ({
            key: type,
            name: serpLabel(type, t),
            chip: <FeatureChip type={type} own />,
          }))}
        />
      ),
    },
    {
      id: 'types',
      title: t('rkSerpTypes'),
      display: (item) => {
        if (item.types === null)
          return (
            <span className="rk-nil" title={t('rkSerpUnknownRow')}>
              –<span className="sr">{t('rkSerpUnknownRow')}</span>
            </span>
          )
        const mine = new Set(ownTypes(item).map(([, type]) => type))
        return (
          <Chips
            items={item.types
              .filter((type) => !mine.has(type))
              .map((type) => ({
                key: type,
                name: serpLabel(type, t),
                chip: <FeatureChip type={type} title={holders(item, type)} />,
              }))}
          />
        )
      },
    },
    {
      id: 'net',
      title: t('rkSerpNet'),
      display: (item) => (
        <Chips
          limit={2}
          items={[
            ...item.added.map((type) => ({ type, change: 'added' as const })),
            ...item.removed.map((type) => ({ type, change: 'removed' as const })),
          ].map(({ type, change }) => ({
            key: change + type,
            name: t(change === 'added' ? 'rkSerpAddedOne' : 'rkSerpRemovedOne', {
              feature: serpLabel(type, t),
            }),
            chip: <FeatureChip type={type} change={change} />,
          }))}
        />
      ),
    },
    {
      id: 'measured',
      title: t('rkSerpLast'),
      numeric: true,
      display: (item) => <span className="sub rk-num">{shortDay(item.measuredAt, locale)}</span>,
    },
  ]
  const columns = all.filter((column) => !hidden.includes(column.id))
  if (error)
    return (
      <LoadProblem
        error={error}
        retry={() => {
          Promise.resolve(retry()).catch(() => undefined)
        }}
      />
    )
  if (!data) return <Loading label={t('loading')} />
  return (
    <>
      <div className={'rk-serp-table' + (bare ? ' bare' : '')}>
        <DataTable
          caption={t('rkSerpCaption')}
          rows={data.items}
          columns={columns}
          identify={(item) => item.id}
          empty={<p className="sub rk-empty-list">{t('rkNoRows')}</p>}
        />
      </div>
      {data.total > 0 && (
        <div className="rk-table-foot">
          <RankPager page={data.page} pageSize={data.pageSize} total={data.total} />
        </div>
      )}
    </>
  )
}
