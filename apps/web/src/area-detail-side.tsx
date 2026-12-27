import { useState, type ReactNode } from 'react'
import { Button, Check, DataTable, Loading, Segments, Select, type Column } from '@crawlfoundry/ui'
import {
  belongsTo,
  findBusiness,
  listedAt,
  listingKey,
  type LocalRivals,
  type LocalSurface,
  type MapsPlace,
} from '@crawlfoundry/contracts/documents'
import type { Label } from './messages.ts'
import { Bar, Dash } from './area-keywords.tsx'
import {
  averageLevel,
  frontOf,
  shortList,
  type GridPoint,
  type LocalBody,
  type Move,
  type Reading,
} from './area-view.ts'
import { shortDay } from './area-places.tsx'
import { usePage } from './context.ts'
import { LoadProblem } from './evidence.tsx'
import { useSiteQuery } from './feature-state.tsx'

const perPage = 9
export type SidePoint = GridPoint &
  Reading & {
    name: string
    // Its direction alone.
    side: string
    // Against the chosen earlier measurement.
    move: Move | undefined
    // Who stands first here. Own: this website or business. Some listings have no name.
    first: { name: string | null; own: boolean } | null
  }
export type Band = 'all' | 'inner' | 'outer'

const plain = (host: string) => host.replace(/^www\./, '')
export function firstAt(body: LocalBody, index: number): SidePoint['first'] {
  if (body.kind === 'mapsMeasurement') {
    const [place] = listedAt(body, index)
    return place ? { name: place.name, own: findBusiness([place], body.business) === 0 } : null
  }
  const url = body.points[index]?.urls?.[0]
  if (!url) return null
  const { hostname } = new URL(url)
  return { name: plain(hostname), own: belongsTo(hostname, body.domain) }
}

function MoveMark({ move }: { move: Move | undefined }) {
  const { t } = usePage()
  if (!move || move.kind === 'gap' || move.kind === 'out') return <span className="sub">–</span>
  if (move.by === null)
    return (
      <span className={'lr-move ' + (move.kind === 'new' ? 'up' : 'down')}>
        {t(move.kind === 'new' ? 'lrNew' : 'lrLost')}
      </span>
    )
  return (
    <span className={'lr-move ' + (move.by ? move.kind : 'flat')}>
      {move.by !== 0 && <span className="sr">{t(move.by > 0 ? 'lrBetter' : 'lrWorse')} </span>}
      {Math.abs(move.by)}
    </span>
  )
}

function Steps({
  page,
  pages,
  change,
}: {
  page: number
  pages: number
  change: (page: number) => void
}) {
  const { t } = usePage()
  if (pages < 2) return null
  return (
    <span className="lr-pager">
      <Button
        variant="ghost"
        icon="left"
        className="icon-only"
        aria-label={t('pagerPrevious')}
        disabled={page < 2}
        onClick={() => change(page - 1)}
      />
      {t('lrPageOf', { page, pages })}
      <Button
        variant="ghost"
        icon="right"
        className="icon-only"
        aria-label={t('pagerNext')}
        disabled={page >= pages}
        onClick={() => change(page + 1)}
      />
    </span>
  )
}

// A short table beside the map. It sorts everything and shows one page of it.
type Order = { column: string; descending: boolean }
function usePaged<T>(rows: readonly T[], columns: Column<T>[], first: Order) {
  const [order, sort] = useState(first)
  const [at, turn] = useState(1)
  const by = columns.find(({ id }) => id === order.column)?.sort
  const sorted = by
    ? rows.toSorted((a, b) => {
        const [x, y] = [by(a), by(b)]
        // What is unknown stays at the end in both directions.
        const [open, other] = [Number.isNaN(x), Number.isNaN(y)]
        if (open || other) return Number(open) - Number(other)
        const more =
          typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))
        return order.descending ? -more : more
      })
    : [...rows]
  const pages = Math.max(1, Math.ceil(rows.length / perPage))
  const page = Math.min(at, pages)
  return {
    rows: shortList(sorted, page, perPage),
    serverSort: {
      ...order,
      change: (column: string, descending: boolean) => {
        sort({ column, descending })
        turn(1)
      },
    },
    pager: <Steps page={page} pages={pages} change={turn} />,
  }
}

export function rankText({ checked, rank, waiting }: Reading): Label | null {
  if (waiting) return 'lrMeasuringPoint'
  if (checked === null) return 'lrPointGap'
  return rank === null ? 'lrAbsent' : null
}

type Common = {
  surface: LocalSurface
  body: LocalBody | undefined
  points: readonly SidePoint[]
  since: number | undefined
  pick: (index: number) => void
}
export function SidePanel({
  id,
  live,
  band,
  bandChange,
  rival,
  rivalChange,
  ...common
}: Common & {
  id: string | undefined
  live: boolean
  band: Band
  bandChange: (band: Band) => void
  rival: string | undefined
  rivalChange: (rival: { key: string; name: string } | undefined) => void
}) {
  const { t } = usePage()
  const [side, show] = useState<'points' | 'rivals'>('points')
  const head = (extra: ReactNode, pager: ReactNode) => (
    <div className="lr-side-head">
      <Segments<'points' | 'rivals'>
        label={t('lrSide')}
        value={side}
        change={show}
        options={[
          { value: 'points', label: t('lrPoints') },
          { value: 'rivals', label: t('lrRivals') },
        ]}
      />
      {extra}
      {pager}
    </div>
  )
  return (
    <div className="lr-side">
      {side === 'points' ? (
        <PointList
          {...common}
          head={(pager) =>
            head(
              common.points.length > 9 || band !== 'all' ? (
                <Select<Band>
                  label={t('lrBand')}
                  value={band}
                  change={bandChange}
                  options={[
                    { value: 'all', label: t('lrBandAll') },
                    { value: 'inner', label: t('lrBandInner') },
                    { value: 'outer', label: t('lrBandOuter') },
                  ]}
                />
              ) : null,
              pager,
            )
          }
        />
      ) : live || !id ? (
        <>
          {head(null, null)}
          <p className="lr-nothing">{t('lrAfterRun')}</p>
        </>
      ) : (
        <RivalList
          {...{ id, band, rival, rivalChange }}
          surface={common.surface}
          body={common.body}
          head={head}
        />
      )}
    </div>
  )
}

function PointList({
  surface,
  points,
  since,
  pick,
  head,
}: Common & { head: (pager: ReactNode) => ReactNode }) {
  const { t, locale } = usePage()
  const maps = surface === 'maps'
  const columns: Column<SidePoint>[] = [
    {
      id: 'point',
      title: t('lrPoint'),
      mobile: true,
      sortLabel: t('lrSortDistance'),
      sort: (point) => point.metres,
      display: (point) => (
        <Button variant="ghost" className="lr-phrase" onClick={() => pick(point.index)}>
          {point.name}
        </Button>
      ),
    },
    {
      id: 'rank',
      title: t('lrRank'),
      numeric: true,
      mobile: true,
      sort: ({ checked, rank, waiting }) => (waiting || checked === null ? NaN : (rank ?? 1000)),
      display: (point) => {
        if (point.waiting) return <span className="lr-skeleton" title={t('lrMeasuringPoint')} />
        if (point.checked === null) return <Dash why={t('lrPointGap')} />
        if (point.rank === null)
          return (
            <span
              className="lr-bad"
              title={t(maps ? 'lrAbsentMaps' : 'lrAbsentWeb', { count: point.checked })}
            >
              {t('lrAbsent')}
            </span>
          )
        return <strong className={'lr-' + averageLevel(point.rank)}>{point.rank}</strong>
      },
    },
    ...(since === undefined
      ? []
      : [
          {
            id: 'move',
            title: t('lrSince', { date: shortDay(since, locale) }),
            numeric: true,
            mobile: true,
            sort: ({ move }: SidePoint) =>
              move?.by ?? (move?.kind === 'new' ? 500 : move?.kind === 'lost' ? -500 : NaN),
            display: ({ move }: SidePoint) => <MoveMark move={move} />,
          },
        ]),
    {
      id: 'first',
      title: t('lrFirst'),
      sort: ({ first }) => (first?.own ? '' : (first?.name ?? '￿')),
      display: ({ first, waiting }) =>
        waiting ? (
          <span className="lr-skeleton wide" />
        ) : !first ? (
          <Dash why={t('lrNoResults')} />
        ) : first.own ? (
          <b className="lr-good">{t('lrYou')}</b>
        ) : (
          <bdi className="lr-cut">{first.name ?? t('lrUnnamed')}</bdi>
        ),
    },
  ]
  const table = usePaged(points, columns, { column: 'point', descending: false })
  return (
    <>
      {head(table.pager)}
      <div className="lr-side-table" data-wide={points.length > 9}>
        <DataTable<SidePoint>
          caption={t('lrPoints')}
          rows={table.rows}
          columns={columns}
          identify={(point) => String(point.index)}
          empty={null}
          serverSort={table.serverSort}
          pick={(point) => pick(point.index)}
        />
      </div>
    </>
  )
}

type RivalRow = LocalRivals['rivals'][number] | (LocalRivals['own'] & { portal: false; declared: false })
function RivalList({
  id,
  surface,
  band,
  body,
  rival,
  rivalChange,
  head,
}: {
  id: string
  surface: LocalSurface
  band: Band
  body: LocalBody | undefined
  rival: string | undefined
  rivalChange: (rival: { key: string; name: string } | undefined) => void
  head: (extra: ReactNode, pager: ReactNode) => ReactNode
}) {
  const { t, locale, client } = usePage()
  const [hide, setHide] = useState(false)
  const maps = surface === 'maps'
  const query = useSiteQuery(
    ['documents', 'local-rivals', { part: id, band }],
    (signal) => client.localRivals(id, band, signal),
    true,
  )
  const depth = query.data?.measurement.depth ?? 10
  const rows: RivalRow[] = query.data
    ? [
        { ...query.data.own, portal: false as const, declared: false as const },
        ...query.data.rivals.filter(({ portal }) => !hide || !portal),
      ]
    : []
  const places = new Map<string, MapsPlace>()
  if (body?.kind === 'mapsMeasurement')
    for (const place of body.places) {
      const key = listingKey(place)
      if (key && !places.has(key)) places.set(key, place)
    }
  const columns: Column<RivalRow>[] = [
    {
      id: 'name',
      title: t(maps ? 'lrBusiness' : 'lrDomain'),
      mobile: true,
      sort: ({ name }) => name.toLowerCase(),
      display: (row) => {
        const place = places.get(row.key)
        return (
          <>
            {row.own ? (
              <strong className="lr-cut">{row.name}</strong>
            ) : (
              <Button
                variant="ghost"
                className="lr-phrase"
                aria-pressed={row.key === rival}
                title={t('lrCompareWith', { name: row.name })}
                onClick={() => rivalChange(row.key === rival ? undefined : row)}
              >
                {row.name}
              </Button>
            )}
            {maps && place && <Rating place={place} />}
          </>
        )
      },
    },
    {
      id: 'front',
      title: t(maps ? 'lrFound' : 'lrFrontShort'),
      mobile: true,
      numeric: true,
      sort: ({ figures }) => frontOf(figures, surface, depth),
      display: ({ figures, own }) => (
        <Bar hits={frontOf(figures, surface, depth)} of={figures.measured} own={own} />
      ),
    },
    {
      id: 'average',
      title: 'Ø',
      mobile: true,
      numeric: true,
      sort: ({ figures }) => figures.average ?? 1000,
      display: ({ figures: { average } }) =>
        average === null ? (
          <Dash why={t(maps ? 'lrNoAverageMaps' : 'lrNoAverage')} />
        ) : (
          <strong>
            {average.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </strong>
        ),
    },
  ]
  const table = usePaged(rows, columns, { column: 'front', descending: true })
  return (
    <>
      {head(
        !maps && query.data?.rivals.some(({ portal }) => portal) ? (
          <Check label={t('lrNoPortals')} checked={hide} change={setHide} />
        ) : null,
        table.pager,
      )}
      {query.isError ? (
        <LoadProblem query={query} />
      ) : query.isPending ? (
        <Loading label={t('loading')} />
      ) : (
        <div className="lr-side-table lr-rivals">
          <DataTable<RivalRow>
            caption={t('lrRivals')}
            rows={table.rows}
            columns={columns}
            identify={(row) => row.key}
            empty={null}
            serverSort={table.serverSort}
            marked={(row) => row.key === rival}
            pick={(row) => {
              if (!row.own) rivalChange(row.key === rival ? undefined : row)
            }}
          />
        </div>
      )}
    </>
  )
}

export function Rating({ place }: { place: Pick<MapsPlace, 'rating' | 'reviews' | 'category'> }) {
  const { t, locale } = usePage()
  const { rating, reviews, category } = place
  if (rating === null) return category && <small>{category}</small>
  return (
    <small title={t('lrRatingHint')}>
      {rating.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ★
      {reviews !== null && ' (' + reviews.toLocaleString(locale) + ')'}
      {category && ' · ' + category}
    </small>
  )
}

type Hit = {
  key: string
  rank: number
  name: string | null
  note: ReactNode
  own: boolean
  was: Move | undefined
}
// Everything Google showed at one point, with the own result marked.
export function HitPanel({
  body,
  before,
  point,
  close,
  step,
}: {
  body: LocalBody
  // The earlier measurement of the same grid, once it is loaded.
  before: LocalBody | undefined
  point: SidePoint
  close: () => void
  step: (by: number) => void
}) {
  const { t } = usePage()
  const { index } = point
  const maps = body.kind === 'mapsMeasurement'
  const hits = maps ? mapsHits(body, before, index) : webHits(body, before, index)
  const [at, turn] = useState(() => Math.max(1, Math.ceil((hitOf(hits)?.rank ?? 1) / perPage)))
  const pages = Math.max(1, Math.ceil(hits.length / perPage))
  const page = Math.min(at, pages)
  const delivered = maps ? body.points[index]?.result?.checked : body.points[index]?.urls?.length
  const known = delivered !== undefined && delivered !== null
  return (
    <div className="lr-side">
      <div className="lr-side-head">
        <Button
          variant="ghost"
          icon="left"
          className="icon-only"
          aria-label={t('lrBackPoints')}
          title={t('lrBackPoints')}
          onClick={close}
        />
        <span className="lr-hit-head">
          <b>{point.name}</b>
          <small
            className={
              point.rank === null
                ? point.checked === null
                  ? 'sub'
                  : 'lr-bad'
                : 'lr-' + averageLevel(point.rank)
            }
            aria-live="polite"
          >
            {point.rank === null
              ? t(point.checked === null ? 'lrPointGapShort' : 'lrAbsent')
              : t('lrRankN', { rank: point.rank })}
          </small>
        </span>
        <Steps page={page} pages={pages} change={turn} />
        <span className="lr-step">
          <Button
            variant="ghost"
            icon="up"
            className="icon-only"
            aria-label={t('lrPointBefore')}
            title={t('lrPointBefore')}
            onClick={() => step(-1)}
          />
          <Button
            variant="ghost"
            icon="down"
            className="icon-only"
            aria-label={t('lrPointNext')}
            title={t('lrPointNext')}
            onClick={() => step(1)}
          />
        </span>
      </div>
      {hits.length ? (
        <ol className="lr-hits" start={(page - 1) * perPage + 1}>
          {shortList(hits, page, perPage).map((hit) => (
            <li key={hit.key} data-own={hit.own}>
              <span>{hit.rank}</span>
              <span className="lr-cut">
                <b>{hit.name ?? t('lrUnnamed')}</b>
                {hit.note}
              </span>
              {hit.was && <MoveMark move={hit.was} />}
            </li>
          ))}
        </ol>
      ) : (
        <p className="lr-nothing">{t(!known ? 'lrPointGap' : 'lrNothingListed')}</p>
      )}
      {known && maps && hits.length > 0 && hits.length < delivered ? (
        <p className="lr-hit-note sub">{t('lrStored', { stored: hits.length, total: delivered })}</p>
      ) : (
        known &&
        point.rank === null &&
        hits.length > 0 && (
          <p className="lr-hit-note sub">
            {t(maps ? 'lrAbsentMaps' : 'lrAbsentWeb', { count: delivered })}
          </p>
        )
      )}
    </div>
  )
}
const hitOf = (hits: Hit[]) => hits.find(({ own }) => own)
const against = (rank: number, old: number, known: boolean): Move | undefined =>
  !known
    ? undefined
    : old < 0
      ? { kind: 'new', by: null }
      : {
          kind: old + 1 > rank ? 'up' : old + 1 < rank ? 'down' : 'same',
          by: old + 1 - rank,
        }

function webHits(
  body: Extract<LocalBody, { kind: 'areaMeasurement' }>,
  before: LocalBody | undefined,
  index: number,
): Hit[] {
  const point = body.points[index]
  const old =
    before?.kind === 'areaMeasurement'
      ? before.points.find(({ lat, lon }) => lat === point?.lat && lon === point.lon)?.urls
      : undefined
  let own = false
  return (point?.urls ?? []).map((address, i) => {
    const url = new URL(address)
    // The first page of the website is its position, further ones only belong to it.
    const mine = !own && belongsTo(url.hostname, body.domain)
    own ||= mine
    const path = decode(url.pathname + url.search)
    return {
      ...{ key: address, rank: i + 1, name: plain(url.hostname), own: mine },
      note: path !== '/' && (
        <small title={address}>
          <bdi>{path}</bdi>
        </small>
      ),
      was: against(i + 1, old?.indexOf(address) ?? -1, !!old),
    }
  })
}
function decode(text: string) {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}
function mapsHits(
  body: Extract<LocalBody, { kind: 'mapsMeasurement' }>,
  before: LocalBody | undefined,
  index: number,
): Hit[] {
  const point = body.points[index]
  const past =
    before?.kind === 'mapsMeasurement'
      ? before.points.findIndex(({ lat, lon }) => lat === point?.lat && lon === point.lon)
      : -1
  const old = before?.kind === 'mapsMeasurement' && past >= 0 ? listedAt(before, past) : undefined
  // A shortened list cannot tell whether a listing is new.
  const result = before?.kind === 'mapsMeasurement' ? before.points[past]?.result : undefined
  const whole = !!old && !!result && old.length >= result.checked
  const places = listedAt(body, index)
  const mine = findBusiness(places, body.business)
  return places.map((place, i) => {
    const was = old ? findBusiness(old, place) : -1
    return {
      ...{ key: (listingKey(place) ?? '') + ':' + i, rank: i + 1, own: i === mine },
      name: place.name,
      note: <Rating place={place} />,
      was: against(i + 1, was, was >= 0 || whole),
    }
  })
}
