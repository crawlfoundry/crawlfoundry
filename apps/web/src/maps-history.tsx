import { useState } from 'react'
import { Badge, Button, DataTable, Panel, Select } from '@crawlfoundry/ui'
import {
  DocumentId,
  findBusiness,
  sameMapsScope,
  type MapsIdentity,
  type MapsMeasurement,
} from '@crawlfoundry/contracts/documents'
import { areaTime, formatAverage, fraction, type Band } from './area-data.ts'
import { RequestError } from './api.ts'
import { usePage } from './context.ts'
import { useSiteQuery } from './feature-state.tsx'
import {
  compareMaps,
  mapsRankText,
  mapsStats,
  type MapsComparison,
  type MapsRecord,
  type MapsRival,
} from './maps-data.ts'
import { mapsDelta } from './maps-map.tsx'

// Another business is only known from the stored listings of a measurement.
export function useMapsBody(record: MapsRecord | undefined, enabled: boolean) {
  const { client, site } = usePage()
  return useSiteQuery(
    ['maps-compare-body', record?.id],
    async (signal) => {
      const key = DocumentId.safeParse(record?.id)
      if (!key.success) return null
      const doc = await client.document('mapsMeasurement', key.data, signal).catch((error: unknown) => {
        if (error instanceof RequestError && error.code === 'not_found') return null
        throw error
      })
      if (!doc || doc.workspaceId !== site.workspaceId || doc.body.kind !== 'mapsMeasurement')
        return null
      return record && sameMapsScope(doc.body, record.maps) ? doc.body : null
    },
    enabled && Boolean(record),
  )
}

export function BusinessComparison({
  own,
  rivals,
  selected,
  band,
  point,
  record,
  body,
  choose,
}: {
  own: string
  rivals: MapsRival[]
  selected: string
  band: Band
  point: string
  record: MapsRecord
  body: MapsMeasurement
  choose: (key: string) => void
}) {
  const { t, locale } = usePage()
  if (!rivals.length) return null
  const listed = body.places[findBusiness(body.places, body.business)]
  const mine = { key: '', name: own, place: undefined, rating: listed?.rating }
  const rows = [
    mine,
    ...rivals.map(({ key, place }) => ({
      key,
      name: place.name ?? '',
      place,
      rating: place.rating,
    })),
  ].map(({ key, name, place, rating }) => {
    const stats = mapsStats(record.maps, band, place && { place, body })
    return { key, name, rating, stats, at: stats.points.find((p) => p.key === point) }
  })
  return (
    <Panel title={t('amCompare')} className="table-panel ar-domains">
      <DataTable
        caption={t('amCompare')}
        rows={rows}
        identify={(row) => row.key || 'own'}
        empty={null}
        columns={[
          {
            id: 'business',
            title: t('amBusiness'),
            mobile: true,
            display: ({ key, name, stats }) => (
              <div>
                <Button
                  variant="link"
                  aria-label={t('arShow', { domain: name })}
                  aria-pressed={key === selected}
                  onClick={() => choose(key)}
                >
                  <bdi>{name}</bdi>
                </Button>
                <div className="sub">
                  {t('arAvgPosition')}: {formatAverage(stats.average, locale)}{' '}
                  {t('amFoundAt', { found: stats.found, measured: stats.measured })}
                </div>
              </div>
            ),
          },
          {
            id: 'rating',
            title: t('amRating'),
            numeric: true,
            display: ({ rating }) =>
              rating == null ? '–' : rating.toLocaleString(locale, { minimumFractionDigits: 1 }),
          },
          {
            id: 'top3',
            title: t('klRankThree'),
            numeric: true,
            mobile: true,
            display: ({ stats }) => fraction(stats.top3),
          },
          {
            id: 'top10',
            title: t('kwTopTen'),
            numeric: true,
            mobile: true,
            display: ({ stats }) => fraction(stats.top10),
          },
          {
            id: 'rank',
            title: t('kwPosition'),
            numeric: true,
            mobile: true,
            display: ({ at }) => (at ? mapsRankText(at) : '–'),
          },
        ]}
      />
    </Panel>
  )
}

function Paired({ pair, at }: { pair: MapsComparison; at: number }) {
  const { t, locale } = usePage()
  const share = ({ eligible, currentHits, previousHits }: MapsComparison['top3']) =>
    eligible ? previousHits + '/' + eligible + ' → ' + currentHits + '/' + eligible : '–'
  const { average } = pair
  return (
    <div className="stack compact">
      <strong>{t('arPrevious', { date: areaTime(at, locale) })}</strong>
      <div className="feature-row">
        <Badge tone="teal">
          {t('klRankThree')} · {share(pair.top3)}
        </Badge>
        <Badge tone="teal">
          {t('kwTopTen')} · {share(pair.top10)}
        </Badge>
        <Badge tone="neutral">
          {t('arAvgPosition')} ·{' '}
          {average.matched
            ? formatAverage(average.previous, locale) + ' → ' + formatAverage(average.current, locale)
            : '–'}
        </Badge>
        <span className="sub">{t('amPaired')}</span>
      </div>
    </div>
  )
}

export function MapsHistory({
  current,
  body,
  entries,
  rival,
  name,
  band,
  choose,
}: {
  current: MapsRecord
  body: MapsMeasurement
  entries: MapsRecord[]
  rival: MapsIdentity | undefined
  name: string
  band: Band
  choose: (id: string) => void
}) {
  const { t, locale } = usePage()
  const [later, pickLater] = useState(current.id as string)
  const [earlier, pickEarlier] = useState('')
  const now = entries.find((row) => row.id === later) ?? current
  const before =
    entries.find((row) => row.id === earlier && row.id !== now.id) ??
    entries.find((row) => row.maps.observedAt < now.maps.observedAt) ??
    entries.find((row) => row.id !== now.id)
  const nowBody = useMapsBody(now, Boolean(rival) && now.id !== current.id)
  const beforeBody = useMapsBody(before, Boolean(rival) && before?.id !== current.id)
  // The catalogue knows the own rank only. Another business shows a dash until its
  // measurement is open, never a wrong zero.
  const statsOf = (row: MapsRecord, loaded: MapsMeasurement | null | undefined) => {
    const source = row.id === current.id ? body : loaded
    if (!rival) return mapsStats(row.maps, band)
    return source ? mapsStats(row.maps, band, { place: rival, body: source }) : undefined
  }
  const nowStats = statsOf(now, nowBody.data)
  const beforeStats = before && statsOf(before, beforeBody.data)
  const pair =
    before && nowStats && beforeStats ? compareMaps(now.maps, before.maps, nowStats, beforeStats) : null
  const comparable = pair && (pair.top3.eligible || pair.top10.eligible || pair.average.matched)
  const waiting = nowBody.isFetching || beforeBody.isFetching
  const option = (row: MapsRecord) => ({
    value: row.id as string,
    label: areaTime(row.maps.observedAt, locale),
  })
  const rows = entries.map((row) => ({
    row,
    stats: statsOf(
      row,
      row.id === now.id ? nowBody.data : row.id === before?.id ? beforeBody.data : null,
    ),
  }))
  return (
    <>
      <Panel
        className="table-panel ar-history"
        title={t('arHistory')}
        tools={<bdi className="sub">{name}</bdi>}
      >
        <div className="stack compact feature-pad">
          {before && (
            <div className="feature-row">
              <Select
                label={t('arCompareBaseline')}
                value={before.id}
                change={pickEarlier}
                options={entries.filter((row) => row.id !== now.id).map(option)}
              />
              <Select
                label={t('arCompareCurrent')}
                value={now.id}
                change={pickLater}
                options={entries.map(option)}
              />
            </div>
          )}
          {before &&
            (comparable ? (
              <Paired pair={pair} at={before.maps.observedAt} />
            ) : (
              <p className="sub">{t(waiting ? 'loading' : 'amNoPair')}</p>
            ))}
          <p className="sub">{t(before ? 'amHistoryNote' : 'arNoSeries')}</p>
        </div>
        <DataTable
          caption={t('arHistory')}
          rows={rows}
          identify={({ row }) => row.id}
          empty={null}
          columns={[
            {
              id: 'date',
              title: t('arObservation'),
              mobile: true,
              display: ({ row }) => {
                const date = areaTime(row.maps.observedAt, locale)
                return row.id === current.id ? (
                  <strong>{date}</strong>
                ) : (
                  <Button variant="link" onClick={() => choose(row.id)}>
                    {date}
                  </Button>
                )
              },
            },
            {
              id: 'coverage',
              title: t('arCoverage'),
              numeric: true,
              mobile: true,
              display: ({ row: { maps } }) =>
                maps.points.filter((p) => p.checked !== null).length + '/' + maps.points.length,
            },
            {
              id: 'top3',
              title: t('klRankThree'),
              numeric: true,
              mobile: true,
              display: ({ stats }) => (stats ? fraction(stats.top3) : '–'),
            },
            {
              id: 'top10',
              title: t('kwTopTen'),
              numeric: true,
              mobile: true,
              display: ({ stats }) => (stats ? fraction(stats.top10) : '–'),
            },
            {
              id: 'avg',
              title: t('arAvgPosition'),
              numeric: true,
              display: ({ stats }) => (stats ? formatAverage(stats.average, locale) : '–'),
            },
            {
              id: 'found',
              title: t('amFound'),
              numeric: true,
              display: ({ stats }) => (stats ? stats.found + '/' + stats.measured : '–'),
            },
          ]}
        />
      </Panel>
      {comparable && (
        <details className="ar-compare-details">
          <summary>{t('arCompareDetails')}</summary>
          <Panel title={t('arCompareDetails')} className="table-panel">
            <DataTable
              caption={t('arCompareDetails')}
              rows={pair.rows}
              identify={(row) => row.key}
              empty={null}
              columns={[
                {
                  id: 'point',
                  title: t('arLocation'),
                  mobile: true,
                  display: (row) => t('arPoint', { n: row.index + 1 }),
                },
                {
                  id: 'previous',
                  title: t('arCompareBaseline'),
                  numeric: true,
                  mobile: true,
                  display: (row) => mapsRankText(row.previous),
                },
                {
                  id: 'current',
                  title: t('arCompareCurrent'),
                  numeric: true,
                  mobile: true,
                  display: (row) => mapsRankText(row.current),
                },
                {
                  id: 'delta',
                  title: t('arDelta'),
                  numeric: true,
                  mobile: true,
                  display: (row) => mapsDelta(row, t),
                },
              ]}
            />
          </Panel>
        </details>
      )}
    </>
  )
}
