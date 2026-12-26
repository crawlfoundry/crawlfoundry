import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Badge, Button, DataTable, Dialog, Placed } from '@crawlfoundry/ui'
import { findBusiness, type MapsIdentity, type MapsMeasurement } from '@crawlfoundry/contracts/documents'
import { AreaBasemap, positionOnMap } from './area-basemap.tsx'
import { areaTime, formatAverage, fraction } from './area-data.ts'
import { usePage } from './context.ts'
import { exportRows } from './delimited.ts'
import { useMarketExport } from './market-export.tsx'
import {
  listedAt,
  mapsCsvFileName,
  mapsCsvRows,
  mapsRankText,
  placeKey,
  type MapsChange,
  type MapsComparison,
  type MapsPoint,
  type MapsRecord,
  type MapsStats,
} from './maps-data.ts'
import type { Translate } from './messages.ts'

function description({ checked, rank }: MapsPoint, t: Translate) {
  if (checked === null) return t('arMissing')
  return rank === null ? t('amNotListed', { n: checked }) : t('arRank', { rank })
}
function color({ checked, rank }: MapsPoint) {
  if (checked === null) return 'missing'
  if (rank !== null && rank <= 3) return 'first'
  return rank !== null && rank <= 10 ? 'ten' : 'other'
}

export function mapsDelta(row: MapsChange, t: Translate) {
  switch (row.status) {
    case 'gap':
      return t('arDeltaGap')
    case 'outside':
      return '–'
    case 'same':
      return t('arDeltaSame')
    case 'improved':
    case 'declined':
      if (row.delta === null) return t(row.status === 'improved' ? 'arEntered' : 'arExited')
      return row.delta > 0 ? '+' + row.delta : String(row.delta)
  }
}
function markerChange(row: MapsChange, t: Translate) {
  switch (row.status) {
    case 'gap':
      return { text: t('arGap'), tone: 'missing' }
    case 'outside':
      return { text: mapsRankText(row.current), tone: 'other' }
    case 'same':
      return { text: '0', tone: 'ten' }
    case 'improved':
    case 'declined':
      return { text: mapsDelta(row, t), tone: row.status === 'improved' ? 'first' : 'other' }
  }
}

function MapsTotals({ stats }: { stats: MapsStats }) {
  const { t, locale } = usePage()
  return (
    <div className="ar-totals">
      <div className="feature-values" title={t('amExplanation')}>
        <div>
          {t('arCoverage')}{' '}
          <strong>
            {stats.measured}/{stats.planned}
          </strong>
        </div>
        <div>
          {t('klRankThree')} <strong>{fraction(stats.top3)}</strong>
        </div>
        <div>
          {t('kwTopTen')} <strong>{fraction(stats.top10)}</strong>
        </div>
      </div>
      <span>
        {t('arAvgPosition')}: {formatAverage(stats.average, locale)}{' '}
        {t('amFoundAt', { found: stats.found, measured: stats.measured })}
      </span>
    </div>
  )
}

// Every stored listing at one point, with the rank it had there.
function Listings({
  body,
  point,
  business,
}: {
  body: MapsMeasurement
  point: MapsPoint
  business: MapsIdentity
}) {
  const { t, locale } = usePage()
  const listed = listedAt(body, point.index)
  const total = body.points[point.index]?.result?.checked ?? 0
  const own = findBusiness(listed, business)
  if (!total) return <p>{t(point.checked === null ? 'amFailedPoint' : 'amNoListings')}</p>
  return (
    <>
      {listed.length < total && <p className="sub">{t('amStored', { stored: listed.length, total })}</p>}
      <div className="table-panel ar-listings">
        <DataTable
          caption={t('amListings')}
          rows={listed.map((place, index) => ({ place, index }))}
          identify={(row) => row.index + '/' + placeKey(row.place)}
          empty={null}
          columns={[
            {
              id: 'rank',
              title: t('kwPosition'),
              numeric: true,
              mobile: true,
              display: (row) => row.index + 1,
            },
            {
              id: 'business',
              title: t('amBusiness'),
              mobile: true,
              display: ({ place, index }) => {
                const name = <bdi>{place.name ?? t('amUnnamed')}</bdi>
                return (
                  <div>
                    {index === own ? <strong className="ar-match">{name}</strong> : name}
                    {(place.category || place.address) && (
                      <div className="sub">
                        <bdi>{place.category ?? place.address}</bdi>
                      </div>
                    )}
                  </div>
                )
              },
            },
            {
              id: 'rating',
              title: t('amRating'),
              numeric: true,
              mobile: true,
              display: ({ place }) => (
                <div>
                  {place.rating === null
                    ? '–'
                    : place.rating.toLocaleString(locale, {
                        minimumFractionDigits: 1,
                        maximumFractionDigits: 1,
                      })}
                  {place.reviews !== null && (
                    <div className="sub">{t('amReviews', { n: place.reviews })}</div>
                  )}
                </div>
              ),
            },
          ]}
        />
      </div>
    </>
  )
}

export function MapsMap({
  delta,
  current,
  body,
  stats,
  point,
  choose,
  business,
  name,
  previous,
  comparison,
  measure,
}: {
  delta: boolean
  current: MapsRecord
  body: MapsMeasurement
  stats: MapsStats
  point: MapsPoint
  choose: (key: string) => void
  business: MapsIdentity
  name: string
  previous: MapsRecord | undefined
  comparison: MapsComparison | null
  // Measures the grid again, right below the map.
  measure?: ReactNode
}) {
  const { t, locale } = usePage()
  const map = useRef<HTMLDivElement>(null)
  const table = useRef<HTMLDivElement>(null)
  const output = useMarketExport([current.id, current.version, name, stats.planned])
  const [detail, open] = useState(false)
  const [size, resize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = map.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resize({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const changes = new Map(comparison?.rows.map((row) => [row.key, row]))
  const selected = changes.get(point.key)
  const { points } = stats
  const label = (p: MapsPoint) => t('arPoint', { n: p.index + 1 }) + ' · ' + description(p, t)
  function inspect(p: MapsPoint) {
    choose(p.key)
    open(true)
  }
  return (
    <div className="ar-layout">
      <div className="ar-canvas" ref={map} tabIndex={-1} role="group" aria-label={t('arMap')}>
        <AreaBasemap body={body} width={size.width} height={size.height} />
        <span className="ar-stamp">
          {body.market.location} · {points.length} {t('arMap')} · {body.radiusM.toLocaleString(locale)} m
        </span>
        {size.width > 0 &&
          size.height > 0 &&
          points.map((p) => {
            const { left, top } = positionOnMap(body, p, size.width, size.height)
            const row = changes.get(p.key)
            const shown = delta && row
            const { text, tone } = shown
              ? markerChange(row, t)
              : { text: mapsRankText(p), tone: color(p) }
            return (
              <Placed key={p.key} x={left / 100} y={top / 100} className="ar-pin">
                <Button
                  variant="ghost"
                  className={'ar-marker ar-' + tone}
                  data-size={points.length > 100 ? 'small' : points.length > 40 ? 'medium' : 'normal'}
                  data-long={text.length > 2}
                  aria-label={label(p) + (shown ? ' · ' + t('arDelta') + ' ' + text : '')}
                  title={label(p) + (row ? ' · ' + t('arDelta') + ' ' + mapsDelta(row, t) : '')}
                  aria-pressed={p.key === point.key}
                  onClick={() => inspect(p)}
                >
                  {text}
                </Button>
              </Placed>
            )
          })}
      </div>
      <div className="ar-summary">
        <div className="ar-selected">
          <strong>{t('arPoint', { n: point.index + 1 })}</strong>
          <span>
            {selected && mapsRankText(selected.previous) + ' → '}
            {mapsRankText(point)}
          </span>
          {selected && <b data-change={selected.status}>{mapsDelta(selected, t)}</b>}
          <Button variant="link" onClick={() => open(true)}>
            {t('amShowListings')}
          </Button>
        </div>
        <MapsTotals stats={stats} />
      </div>
      {measure}
      {detail && (
        <Dialog
          title={t('arPoint', { n: point.index + 1 }) + ' · ' + body.phrase}
          dismissible
          closeLabel={t('close')}
          close={() => open(false)}
        >
          <div className="ar-info">
            <div className="ar-selected">
              <span>
                {areaTime(body.observedAt, locale)} · <bdi>{name}</bdi>
              </span>
              <strong aria-live="polite">{description(point, t)}</strong>
              {selected && previous && (
                <span>
                  {t('arPrevious', { date: areaTime(previous.maps.observedAt, locale) })}:{' '}
                  {mapsRankText(selected.previous)}
                </span>
              )}
              {!point.whole && <Badge tone="amber">{t('amShortened')}</Badge>}
            </div>
            <Listings body={body} point={point} business={business} />
          </div>
        </Dialog>
      )}
      <div className="ar-table-head">
        <strong>{t('arMap')}</strong>
        <Button variant="link" onClick={() => map.current?.focus()}>
          {t('arViewMap')}
        </Button>
        <Button variant="link" onClick={() => table.current?.focus()}>
          {t('arViewTable')}
        </Button>
        <Button
          variant="link"
          icon="download"
          disabled={output.pending}
          onClick={() =>
            output.run({
              checks: [{ kind: 'area', id: current.id, revision: current.version }],
              write: () => exportRows(mapsCsvFileName(body, name), mapsCsvRows(body, stats, name)),
            })
          }
        >
          {t('arExportCsv')}
        </Button>
      </div>
      {output.problem}
      <div ref={table} tabIndex={-1} className="table-panel ar-point-table">
        <DataTable
          caption={t('arMap')}
          rows={points}
          identify={(p) => p.key}
          empty={null}
          columns={[
            {
              id: 'point',
              title: t('arLocation'),
              mobile: true,
              display: (p) => (
                <Button variant="link" aria-pressed={p.key === point.key} onClick={() => inspect(p)}>
                  {t('arPoint', { n: p.index + 1 })}
                </Button>
              ),
            },
            { id: 'coords', title: t('arCoordinates'), display: (p) => `${p.lat}°, ${p.lon}°` },
            {
              id: 'distance',
              title: t('arDistance'),
              numeric: true,
              display: (p) => `${Math.round(p.metres).toLocaleString(locale)} m`,
            },
            {
              id: 'rank',
              title: t('kwPosition'),
              numeric: true,
              mobile: true,
              display: (p) => (
                <>
                  {mapsRankText(p)}
                  {p.checked === null && <small>{t('arMissing')}</small>}
                </>
              ),
            },
            {
              id: 'previous',
              title: t('arBefore'),
              numeric: true,
              mobile: true,
              display: (p) => {
                const row = changes.get(p.key)
                return row ? mapsRankText(row.previous) : '–'
              },
            },
            {
              id: 'change',
              title: t('arDelta'),
              mobile: true,
              display: (p) => {
                const row = changes.get(p.key)
                return row ? mapsDelta(row, t) : '–'
              },
            },
            {
              id: 'checked',
              title: t('amChecked'),
              numeric: true,
              display: (p) =>
                p.checked === null || p.delivered === null
                  ? '–'
                  : p.checked < p.delivered
                    ? t('amCheckedOf', { checked: p.checked, total: p.delivered })
                    : p.checked,
            },
            {
              id: 'first',
              title: t('amFirst'),
              display: (p) => {
                const first = listedAt(body, p.index)[0]
                return first ? <bdi>{first.name ?? t('amUnnamed')}</bdi> : '–'
              },
            },
          ]}
        />
      </div>
    </div>
  )
}
