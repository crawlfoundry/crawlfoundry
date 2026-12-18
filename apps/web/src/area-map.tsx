import { useState } from 'react'
import { Badge, Button, DataTable, Panel, Select, Values } from '@crawlfoundry/ui'
import type { AreaMeasurement } from '@crawlfoundry/contracts/documents'
import { usePage } from './context.ts'
import { formatAverage, fraction, rankText, type AreaStats, type Marker } from './area-data.ts'
import { areaCsvFileName, areaCsvRows } from './area-export-data.ts'
import { exportRows } from './delimited.ts'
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

export function AreaTotals({ stats }: { stats: AreaStats }) {
  const { t, locale } = usePage()
  const percent = (n: number, total: number) =>
    total
      ? (n / total).toLocaleString(locale, {
          style: 'percent',
          maximumFractionDigits: 1,
        })
      : ''
  return (
    <div className="stack compact">
      <Values
        items={[
          {
            icon: 'target',
            label: t('arCoverage'),
            value: stats.planned ? stats.complete + '/' + stats.planned : '–',
            note: t('arPlanned', { n: stats.planned }),
          },
          {
            icon: 'trend',
            label: t('klRankThree'),
            value: fraction(stats.top3),
            note: percent(stats.top3.hits, stats.top3.eligible),
          },
          {
            icon: 'chart',
            tone: 'teal',
            label: t('kwTopTen'),
            value: fraction(stats.top10),
            note: percent(stats.top10.hits, stats.top10.eligible),
          },
        ]}
      />
      <div className="feature-row split">
        <div className="feature-row">
          <Badge tone={stats.complete === stats.planned ? 'teal' : 'amber'}>
            {t('arStatus', { done: stats.complete, partial: stats.partial, missing: stats.missing })}
          </Badge>
          <Badge tone="neutral">
            {t('arAvgPosition')}: {formatAverage(stats.average, locale)}
          </Badge>
        </div>
        <span className="sub">{t('arExplanation')}</span>
      </div>
    </div>
  )
}

type Props = {
  body: AreaMeasurement
  stats: AreaStats
  points: Marker[]
  point: Marker
  choose: (key: string) => void
  domain: string
}
export function AreaMap({ body, stats, points, point, choose, domain }: Props) {
  const { t, locale } = usePage()
  const [view, setView] = useState<'map' | 'table'>('map')
  const scale = 200 / body.radiusM
  const size = points.length > 100 ? 11 : points.length > 40 ? 14 : 18
  const urls = body.points[point.index]?.urls
  const label = (p: Marker) => t('arPoint', { n: p.index + 1 }) + ' · ' + description(p, t)
  // Draw the active marker last. The location selector also reaches points
  // whose projected positions are too close for individual touch targets.
  const ordered = [...points.filter((p) => p !== point), point]

  function exportCsv() {
    const rows = areaCsvRows(body, stats, domain, (depth) => t('arNotFoundDepth', { n: depth }))
    exportRows(areaCsvFileName(body, domain), rows)
  }

  return (
    <Panel
      title={t('arMap')}
      {...(view === 'table' ? { className: 'table-panel' } : {})}
      tools={
        <div className="feature-row">
          <bdi className="sub">{domain}</bdi>
          <Button
            variant="link"
            icon="grid"
            aria-pressed={view === 'map'}
            onClick={() => setView('map')}
          >
            {t('arViewMap')}
          </Button>
          <Button
            variant="link"
            icon="rows"
            aria-pressed={view === 'table'}
            onClick={() => setView('table')}
          >
            {t('arViewTable')}
          </Button>
          <Button variant="link" icon="download" onClick={exportCsv}>
            {t('arExportCsv')}
          </Button>
        </div>
      }
    >
      <div className="ar-layout">
        {view === 'map' ? (
          <div className="ar-chart">
            <svg className="ar-map" viewBox="-238 -238 476 476" role="group" aria-label={t('arMap')}>
              <g aria-hidden="true" className="ar-grid">
                <circle r="200" />
                <circle r="100" strokeDasharray="4 5" />
                <path d="M-200 0h400M0 -200v400" strokeDasharray="4 5" />
                <path className="ar-cross" d="M-9 0h18M0 -9v18" />
                <path className="ar-cross" d="M-5 -214L0 -222L5 -214" />
                <text y="-225">N</text>
              </g>
              {ordered.map((p) => {
                const active = point === p
                const text = rankText(p)
                return (
                  <g
                    key={p.key}
                    role="button"
                    aria-pressed={active}
                    tabIndex={0}
                    transform={'translate(' + p.east * scale + ',' + -p.north * scale + ')'}
                    aria-label={label(p)}
                    className={'ar-marker ar-' + color(p)}
                    onClick={() => choose(p.key)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        choose(p.key)
                      }
                    }}
                  >
                    <title>{label(p)}</title>
                    <circle className="ar-ring" r={size + 4} />
                    <circle r={size} strokeDasharray={p.checked < body.depth ? '4 3' : undefined} />
                    <text y="0.5" fontSize={size * (text.length > 2 ? 0.58 : 0.82)}>
                      {text}
                    </text>
                  </g>
                )
              })}
            </svg>
            <div className="ar-legend">
              <span className="ar-first">1–3</span>
              <span className="ar-ten">4–10</span>
              <span className="ar-other">{t('arOther')}</span>
              <span className="ar-missing">{t('arMissing')}</span>
            </div>
            <div className="sub">{t('arProjection')}</div>
          </div>
        ) : (
          <div className="table-panel">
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
                    <Button
                      variant="link"
                      aria-pressed={p.key === point.key}
                      onClick={() => choose(p.key)}
                    >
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
                  display: (p) => rankText(p),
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
        )}
        <div className="stack ar-info feature-pad">
          <dl>
            <dt>{t('arCenter')}</dt>
            <dd>
              {body.center.lat}°, {body.center.lon}°
            </dd>
            <dt>{t('arRadius')}</dt>
            <dd>{body.radiusM.toLocaleString(locale)} m</dd>
          </dl>
          <Select
            label={t('arLocation')}
            value={point.key}
            change={choose}
            options={points.map((p) => ({ value: p.key, label: label(p) }))}
          />
          <div className="stack compact" aria-live="polite">
            <strong>{description(point, t)}</strong>
            {point.url && <bdi>{point.url}</bdi>}
            <dl>
              <dt>{t('arCoordinates')}</dt>
              <dd>
                {point.lat}°, {point.lon}°
              </dd>
              <dt>{t('arBand')}</dt>
              <dd>{Math.round(point.metres).toLocaleString(locale)} m</dd>
              <dt>{t('kwDepth')}</dt>
              <dd>
                {point.checked || '–'} / {body.depth}
              </dd>
            </dl>
            {point.checked > 0 && point.checked < body.depth && (
              <Badge tone="amber">{t('arPartial')}</Badge>
            )}
          </div>
          {urls && (
            <details key={point.key}>
              <summary>{t('arEvidence')}</summary>
              <ol>
                {urls.map((url, i) => (
                  <li key={url} className={point.rank === i + 1 ? 'ar-hit' : ''}>
                    <bdi>{url}</bdi>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      </div>
    </Panel>
  )
}
