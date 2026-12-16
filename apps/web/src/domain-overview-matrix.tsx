import { useMemo, useState } from 'react'
import { Button, Dialog, Field, Segments, Select, Table } from '@crawlfoundry/ui'
import { formatDay } from './analytics-labels.ts'
import { usePage } from './context.ts'
import { Pages } from './documents.tsx'
import { changedPage, matchesTerm, trafficChange } from './domain-overview-data.ts'
import { historyMatrix, type HistoryPoint } from './domain-overview-history-data.ts'
import type { SnapshotReading } from './domain-overview-snapshot-data.ts'
import { ImportedEvidence } from './domain-overview-table.tsx'

const rankings = ['kwTrackAll', 'dmImproved', 'dmFell', 'dmEntered', 'dmDropped', 'rnChanges'] as const
const estimates = [
  'kwTrackAll',
  'doTrafficUp',
  'doTrafficDown',
  'doTrafficPaired',
  'doTrafficMissing',
] as const
type Filter = (typeof rankings)[number] | (typeof estimates)[number]
function matches(row: SnapshotReading, filter: Filter) {
  const { movement } = row
  switch (filter) {
    case 'kwTrackAll':
      return true
    case 'dmImproved':
      return typeof movement === 'number' && movement > 0
    case 'dmFell':
      return typeof movement === 'number' && movement < 0
    case 'dmEntered':
      return movement === 'new'
    case 'dmDropped':
      return movement === 'lost'
    case 'rnChanges':
      return changedPage(row)
    case 'doTrafficUp':
      return (trafficChange(row) ?? 0) > 0
    case 'doTrafficDown':
      return (trafficChange(row) ?? 0) < 0
    case 'doTrafficPaired':
      return trafficChange(row) !== null
    case 'doTrafficMissing':
      return row.hit !== null && row.traffic === null
  }
}

function Cell({
  point,
  row,
  open,
  traffic,
}: {
  point: HistoryPoint
  row: SnapshotReading
  open: () => void
  traffic: boolean
}) {
  const { t, locale } = usePage()
  const { position, observed } = row
  const movement = traffic ? trafficChange(row) : row.movement
  const tone =
    movement === 'new' || (typeof movement === 'number' && movement > 0)
      ? 'up'
      : movement === 'lost' || (typeof movement === 'number' && movement < 0)
        ? 'down'
        : 'flat'
  const value = traffic
    ? (row.traffic?.toLocaleString(locale) ?? '–')
    : String(position ?? (observed ? '>' + row.depth : '?'))
  const text = value + (tone === 'up' ? ' ↑' : tone === 'down' ? ' ↓' : '')
  const label = [
    text,
    row.phrase,
    formatDay(point.body.date, locale),
    traffic && t('doTraffic'),
    position == null && t(observed ? 'doMiss' : 'dmUncertain'),
    traffic && tone !== 'flat' && t(tone === 'up' ? 'doTrafficUp' : 'doTrafficDown'),
    !traffic &&
      tone !== 'flat' &&
      t(
        movement === 'new'
          ? 'dmEntered'
          : movement === 'lost'
            ? 'dmDropped'
            : tone === 'up'
              ? 'dmImproved'
              : 'dmFell',
      ),
    point.body.partial && t('mkPartial'),
    changedPage(row) && t('rnSwitch'),
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Button
      variant="ghost"
      className={'do-cell do-' + tone}
      title={label}
      aria-label={label}
      aria-haspopup="dialog"
      onClick={open}
    >
      {text}
    </Button>
  )
}

export function HistoryMatrix({ points }: { points: HistoryPoint[] }) {
  const { t, locale } = usePage()
  const [text, find] = useState('')
  const [filter, choose] = useState<Filter>('kwTrackAll')
  const [metric, setMetric] = useState<'rank' | 'traffic'>('rank')
  const [page, show] = useState(1)
  const [detail, open] = useState<{ point: HistoryPoint; row: SnapshotReading }>()
  const dates = points.toReversed()
  const terms = useMemo(() => historyMatrix(points), [points])
  const first = points[0]
  if (!terms.length || !first) return null
  const hasTraffic = points.some((point) => point.traffic !== null)
  const traffic = metric === 'traffic' && hasTraffic
  const filters: readonly Filter[] = traffic ? estimates : rankings
  const date = new Intl.DateTimeFormat(locale, {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'UTC',
    ...(dates[0]?.body.date.slice(0, 4) !== first.body.date.slice(0, 4) && { year: '2-digit' }),
  })
  const rows = terms.filter(({ readings }) =>
    [...readings.values()].some((row) => matches(row, filter) && matchesTerm(row, text)),
  )
  const limit = 20
  return (
    <details className="do-matrix">
      <summary>{t('doMatrixCount', { n: terms.length })}</summary>
      <p className="do-foot sub">
        {traffic ? t('doTrafficMatrixNote') : t('doMatrixNote', { n: first.body.depth })}
      </p>
      <div className="toolbar do-tools">
        {hasTraffic && (
          <Segments
            label={t('doMatrix')}
            value={metric}
            options={[
              { value: 'rank', label: t('kwPosition') },
              { value: 'traffic', label: t('doTraffic') },
            ]}
            change={(value) => {
              setMetric(value)
              choose('kwTrackAll')
              show(1)
            }}
          />
        )}
        <Field
          label={t('doFind')}
          autoComplete="off"
          maxLength={1024}
          value={text}
          change={(value) => {
            find(value)
            show(1)
          }}
        />
        <Select
          label={t('doMovementFilter')}
          value={filter}
          options={filters.map((value) => ({ value, label: t(value) }))}
          change={(value) => {
            choose(value)
            show(1)
          }}
        />
        <span className="sub" role="status">
          {t('doMatches', { n: rows.length, total: terms.length })}
        </span>
      </div>
      {!rows.length ? (
        <p className="feature-pad sub">{t('docEmptyFilter')}</p>
      ) : (
        <div className="do-grid" tabIndex={0} role="region" aria-label={t('doMatrix')}>
          <Table caption={t('doMatrix')}>
            <thead>
              <tr>
                <th scope="col">{t('keyword')}</th>
                {dates.map(({ id, body }) => (
                  <th scope="col" key={id}>
                    <time dateTime={body.date} title={formatDay(body.date, locale)}>
                      {date.format(new Date(body.date))}
                    </time>
                    {body.partial && <div>{t('mkPartial')}</div>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice((page - 1) * limit, page * limit).map(({ id, phrase, readings }) => (
                <tr key={id}>
                  <th scope="row">
                    <bdi>{phrase}</bdi>
                  </th>
                  {dates.map((point) => {
                    const row = readings.get(point.id)
                    return (
                      <td key={point.id}>
                        {row ? (
                          <Cell
                            point={point}
                            row={row}
                            traffic={traffic}
                            open={() => open({ point, row })}
                          />
                        ) : (
                          '–'
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
      <Pages page={page} total={rows.length} limit={limit} change={show} />
      {detail && (
        <Dialog title={detail.row.phrase} closeLabel={t('close')} close={() => open(undefined)}>
          <ImportedEvidence row={detail.row} data={detail.point.body} target={undefined} />
        </Dialog>
      )}
    </details>
  )
}
