import { AreaBasemap, positionOnMap } from './area-basemap.tsx'
import { useRef, useState, useLayoutEffect, type ReactNode } from 'react'
import { Badge, Button, DataTable, Dialog, Placed } from '@crawlfoundry/ui'
import { coordinateKey, sameAreaScope, type AreaMeasurement } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { deltaLabel, useOptionalAreaBody } from './area-history.tsx'
import {
  areaTime,
  compareAreaMeasurements,
  type AreaRecord,
  type ComparisonPointRow,
  type Band,
  formatAverage,
  fraction,
  rankText,
  type AreaStats,
  type Marker,
  areaCsvFileName,
  areaCsvRows,
} from './area-data.ts'
import { exportRows } from './delimited.ts'
import { useMarketExport } from './market-export.tsx'
import type { Translate } from './messages.ts'

function description(point: Marker, t: Translate) {
  if (!point.checked) return t('arMissing')
  return point.rank === null
    ? t('arOutside', { depth: point.checked })
    : t('arRank', { rank: point.rank })
}
function color(point: Marker) {
  if (!point.checked) return 'missing'
  if (point.rank !== null && point.rank <= 3) return 'first'
  if (point.rank !== null && point.rank <= 10) return 'ten'
  return 'other'
}

function markerChange(row: ComparisonPointRow, t: Translate) {
  switch (row.status) {
    case 'gap':
      return { text: t('arGap'), tone: 'missing' }
    case 'outside':
      return { text: '>' + row.currentChecked, tone: 'ten' }
    case 'same':
      return { text: '0', tone: 'ten' }
    case 'improved':
      return { text: deltaLabel(row, t), tone: 'first' }
    case 'declined':
      return { text: deltaLabel(row, t), tone: 'other' }
  }
}

function AreaTotals({ stats }: { stats: AreaStats }) {
  const { t, locale } = usePage()
  return (
    <div className="ar-totals">
      <div className="feature-values" title={t('arExplanation')}>
        <div>
          {t('arCoverage')}{' '}
          <strong>
            {stats.complete}/{stats.planned}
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
        {t('arAvgPosition')}: {formatAverage(stats.average, locale)}
      </span>
    </div>
  )
}

type Props = {
  delta: boolean
  current: AreaRecord
  previous: AreaRecord | undefined
  band: Band
  body: AreaMeasurement
  stats: AreaStats
  points: Marker[]
  point: Marker
  choose: (key: string) => void
  domain: string
  // Measures the grid again, right below the map.
  measure?: ReactNode
}
export function AreaMap({
  delta,
  current,
  previous,
  band,
  body,
  stats,
  points,
  point,
  choose,
  domain,
  measure,
}: Props) {
  const { t, locale } = usePage()
  const map = useRef<HTMLDivElement>(null)
  const output = useMarketExport([current.id, current.version, domain, band])
  const [detail, open] = useState(false)
  function inspect(p: Marker) {
    choose(p.key)
    open(true)
  }
  const table = useRef<HTMLDivElement>(null)
  const prior = useOptionalAreaBody(previous?.id, undefined, Boolean(previous))
  const old =
    prior.data &&
    previous &&
    sameAreaScope(body, prior.data) &&
    prior.data.observedAt === previous.area.observedAt
      ? prior.data
      : undefined
  const changes = previous
    ? compareAreaMeasurements(current.area, previous.area, domain, band, body, old)?.rows
    : undefined
  const selected = changes?.find((row) => row.key === point.key)
  const before = old?.points.find((p) => coordinateKey(p) === point.key)?.urls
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
  const urls = body.points[point.index]?.urls
  const label = (p: Marker) => t('arPoint', { n: p.index + 1 }) + ' · ' + description(p, t)
  function exportCsv() {
    const rows = areaCsvRows(body, stats, domain, (depth) => t('arNotFoundDepth', { n: depth }))
    exportRows(areaCsvFileName(body, domain), rows)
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
          points.map((p, i) => {
            const { left, top } = positionOnMap(body, p, size.width, size.height)
            const row = changes?.[i]
            const show = delta && row
            const { text, tone } = show ? markerChange(row, t) : { text: rankText(p), tone: color(p) }
            return (
              <Placed key={p.key} x={left / 100} y={top / 100} className="ar-pin">
                <Button
                  variant="ghost"
                  className={'ar-marker ar-' + tone}
                  data-size={points.length > 100 ? 'small' : points.length > 40 ? 'medium' : 'normal'}
                  data-long={text.length > 2}
                  aria-label={label(p) + (show ? ' · ' + t('arDelta') + ' ' + text : '')}
                  title={label(p) + (row ? ' · ' + t('arDelta') + ' ' + deltaLabel(row, t) : '')}
                  aria-pressed={p.key === point.key}
                  data-partial={p.checked < body.depth}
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
            {selected && (
              <>
                {selected.previousChecked
                  ? (selected.previousRank ?? '>' + selected.previousChecked)
                  : '–'}{' '}
                →{' '}
              </>
            )}
            {rankText(point)}
          </span>
          {selected && <b data-change={selected.status}>{deltaLabel(selected, t)}</b>}
          <Button variant="link" onClick={() => open(true)}>
            {t('arShowResults')}
          </Button>
        </div>
        <AreaTotals stats={stats} />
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
                {areaTime(body.observedAt, locale)} · {domain}
              </span>
              <strong aria-live="polite">{description(point, t)}</strong>
              {previous && (
                <span>{t('arPrevious', { date: areaTime(previous.area.observedAt, locale) })}</span>
              )}
              <span>
                {point.lat}°, {point.lon}° · {Math.round(point.metres).toLocaleString(locale)} m ·{' '}
                {point.checked || '–'}/{body.depth}
              </span>
              {point.checked > 0 && point.checked < body.depth && (
                <Badge tone="amber">{t('arPartial')}</Badge>
              )}
            </div>
            {point.url && <bdi className="ar-match">{point.url}</bdi>}
            <div className="sub">
              {t('arStatus', { done: stats.complete, partial: stats.partial, missing: stats.missing })}
            </div>
            <div>
              <strong>{t('arOrganic')}</strong>
              {urls?.length ? (
                <ol tabIndex={0}>
                  {urls.map((url, i) => {
                    const rank = before?.indexOf(url) ?? -1
                    return (
                      <li key={url} className={point.rank === i + 1 ? 'ar-hit' : ''}>
                        <strong>{new URL(url).hostname}</strong>
                        {previous && (
                          <small>
                            {t('arBefore')}{' '}
                            {rank >= 0 ? rank + 1 : before?.length ? '>' + before.length : '–'} → {i + 1}
                          </small>
                        )}
                        <bdi>{url}</bdi>
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <p>{t('arMissing')}</p>
              )}
              {previous && (
                <details>
                  <summary>
                    {t('arBefore')} · {t('arEvidence')}
                  </summary>
                  {before?.length ? (
                    <ol tabIndex={0}>
                      {before.map((url) => (
                        <li key={url}>
                          <bdi>{url}</bdi>
                        </li>
                      ))}
                    </ol>
                  ) : prior.isPending ? (
                    '…'
                  ) : (
                    t('arMissing')
                  )}
                </details>
              )}
            </div>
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
              write: exportCsv,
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
            {
              id: 'coords',
              title: t('arCoordinates'),
              display: (p) => `${p.lat}°, ${p.lon}°`,
            },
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
                  {rankText(p)}
                  {p.checked < body.depth && (
                    <small>{p.checked ? t('arPartial') : t('arMissing')}</small>
                  )}
                </>
              ),
            },
            {
              id: 'previous',
              title: t('arBefore'),
              mobile: true,
              display: (p) => {
                const row = changes?.find((r) => r.key === p.key)
                return row?.previousChecked ? (row.previousRank ?? '>' + row.previousChecked) : '–'
              },
            },
            {
              id: 'change',
              title: t('arDelta'),
              mobile: true,
              display: (p) => {
                const row = changes?.find((r) => r.key === p.key)
                return row ? deltaLabel(row, t) : '–'
              },
            },
            {
              id: 'checked',
              title: t('kwDepth'),
              numeric: true,
              display: (p) => `${p.checked || '–'} / ${body.depth}`,
            },
            {
              id: 'url',
              title: t('arUrl'),
              display: (p) => (p.url ? <bdi>{p.url}</bdi> : '–'),
            },
          ]}
        />
      </div>
    </div>
  )
}
