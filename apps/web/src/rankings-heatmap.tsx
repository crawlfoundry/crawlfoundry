import { useState } from 'react'
import { Button, Loading, Table, urlPath } from '@crawlfoundry/ui'
import type { RankingHeatmap, RankingScatter } from '@crawlfoundry/contracts/rankings'
import { errorLabel } from './api.ts'
import { usePage } from './context.ts'
import type { Label } from './messages.ts'

// A bar of consecutive parts in percent. Drawn as SVG, so widths need no inline style.
export function Bar({
  parts,
  className = '',
}: {
  parts: { value: number; className: string }[]
  className?: string
}) {
  let x = 0
  return (
    <svg
      className={'rk-bar ' + className}
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {parts.map((part, i) => {
        const width = Math.max(0, Math.min(100 - x, part.value))
        const rect = <rect key={i} x={x} width={width} height={8} className={part.className} />
        x += width
        return rect
      })}
    </svg>
  )
}

type Cell = RankingHeatmap['rows'][number]['cells'][number]
// The heat classes, a finer step of the distribution colours. No measurement
// is hatched and never a zero.
const heatClasses: [string, Label][] = [
  ['top3', 'rkHeatTop3'],
  ['top10', 'rkHeatTop10'],
  ['top20', 'rkHeatTop20'],
  ['top50', 'rkHeatTop50'],
  ['top100', 'rkHeatTop100'],
  ['notFound', 'rkHeatNotFound'],
  ['none', 'rkHeatNone'],
]

// A position as a compact chip in the colour of its class. Not found stays a
// quiet ">100", no measurement a dash.
export function PosChip({ cell, title }: { cell: Cell; title: string }) {
  if (!cell)
    return (
      <span className="rk-nil" title={title}>
        –
      </span>
    )
  if (cell.position === null)
    return (
      <span className="rk-nil rk-num" title={title}>
        {'>' + cell.depth}
      </span>
    )
  return (
    <span className={'rk-pos heat-' + cell.class} title={title}>
      {cell.position}
    </span>
  )
}

// Own and competitor position on one scale, 1 at the left. The line between
// is teal when the own site is ahead, red when behind. A missing side stands
// hollow at the end of the scale.
export function Dumbbell({ own, rival }: { own: number | null; rival: number | null }) {
  if (own === null && rival === null) return null
  const x = (p: number | null) => 4 + (88 * Math.log(Math.max(1, p ?? 101))) / Math.log(101)
  const tone =
    own === null ? 'down' : rival === null ? 'up' : own < rival ? 'up' : own > rival ? 'down' : ''
  return (
    <svg className={'rk-dumbbell ' + tone} viewBox="0 0 96 12" aria-hidden="true">
      <line className="scale" x1={4} x2={92} y1={6} y2={6} />
      <line className="span" x1={x(own)} x2={x(rival)} y1={6} y2={6} />
      <circle className={'rival' + (rival === null ? ' missing' : '')} cx={x(rival)} cy={6} r={3.5} />
      <circle className={'own' + (own === null ? ' missing' : '')} cx={x(own)} cy={6} r={3.5} />
    </svg>
  )
}

export function heatText(cell: Cell) {
  if (!cell) return ''
  return cell.position === null ? '>' + cell.depth : String(cell.position)
}
export function HeatCell({
  cell,
  title,
  own,
  switched,
}: {
  cell: Cell
  title: string
  own?: boolean
  // The ranking page differs from the measurement before: a corner mark.
  switched?: boolean
}) {
  const kind = !cell ? 'none' : cell.class === 'beyond' ? 'notFound' : cell.class
  return (
    <td
      className={'rk-heat-cell heat-' + kind + (own ? ' own' : '') + (switched ? ' switched' : '')}
      title={title}
    >
      <span>{heatText(cell)}</span>
    </td>
  )
}
export function HeatLegend({ switched }: { switched?: boolean }) {
  const { t } = usePage()
  return (
    <ul className="rk-heat-legend" aria-label={t('rkHeatLegend')}>
      {heatClasses.map(([kind, label]) => (
        <li key={kind}>
          <i className={'heat-' + kind} aria-hidden="true" />
          {t(label)}
        </li>
      ))}
      {switched && (
        <li>
          <i className="heat-switched" aria-hidden="true" />
          {t('rkHeatSwitched')}
        </li>
      )}
    </ul>
  )
}

const dayText = (locale: string, day: string) =>
  new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(
    Date.parse(day),
  )

// Keyword x measurement: one column per measurement day of the period, the
// server condenses longer periods to at most 30 columns. Rows follow the
// pages of the keyword table.
export function Heatmap({
  data,
  error,
  open,
}: {
  data: RankingHeatmap | undefined
  error: unknown
  open: (id: string) => void
}) {
  const { t, locale } = usePage()
  if (error) return <p className="sub rk-empty-list">{t(errorLabel(error))}</p>
  if (!data) return <Loading label={t('loading')} />
  if (!data.rows.length || !data.columns.length)
    return <p className="sub rk-empty-list">{t('rkHeatEmpty')}</p>
  const label = (c: RankingHeatmap['columns'][number]) =>
    c.from === c.to ? dayText(locale, c.to) : dayText(locale, c.from) + '–' + dayText(locale, c.to)
  return (
    <div className="rk-heat-scroll rk-heat">
      <Table caption={t('rkHeatCaption')}>
        <thead>
          <tr>
            <th scope="col" className="rk-heat-key">
              {t('rkKeyword')}
            </th>
            {data.columns.map((c) => (
              <th key={c.from} scope="col" className="rk-heat-day">
                {dayText(locale, c.to)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="rk-heat-key">
                <Button variant="link" className="rk-phrase" onClick={() => open(row.id)}>
                  <bdi>{row.phrase}</bdi>
                </Button>
              </th>
              {data.columns.map((c, i) => {
                const cell = row.cells[i] ?? null
                const page = row.urls[i] ?? null
                return (
                  <HeatCell
                    key={c.from}
                    cell={cell}
                    switched={page?.changed === true}
                    title={[
                      row.phrase,
                      label(c),
                      cell ? t('rkHeatPosition', { position: heatText(cell) }) : t('rkHeatNone'),
                      page?.url ? urlPath(page.url) : null,
                      page?.changed ? t('rkHeatSwitched') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  />
                )
              })}
            </tr>
          ))}
        </tbody>
      </Table>
      <HeatLegend switched />
    </div>
  )
}

// Position x search volume of the selection. Not found sits beyond 100,
// aggregated cells grow with their number of keywords.
type ScatterPoint = RankingScatter['points'][number]
type Spot = {
  x: number
  y: number
  position: number | null
  volume: number
  keywords: number
  // The strongest keywords of the cell by volume.
  members: Member[]
}
type Member = ScatterPoint['top'][number]
const kindOf = (position: number | null) =>
  position === null
    ? 'notFound'
    : position <= 3
      ? 'top3'
      : position <= 10
        ? 'top10'
        : position <= 20
          ? 'top20'
          : position <= 50
            ? 'top50'
            : 'top100'
// Above this many single points the drawing groups them into a grid.
const denseFrom = 240

// Position against search volume, cut to the occupied range. Many keywords
// fold into grid cells with their count, hover names the keywords, a single
// keyword opens its detail.
export function Scatter({
  data,
  error,
  compact = false,
  open,
}: {
  data: RankingScatter | undefined
  error: unknown
  // A card of a third of the page: taller drawing, larger type.
  compact?: boolean
  open?: ((keyword: { id: string; phrase: string }) => void) | undefined
}) {
  const { t, locale } = usePage()
  const [hover, setHover] = useState<Spot>()
  if (error) return <p className="sub rk-empty-list">{t(errorLabel(error))}</p>
  if (!data) return <Loading label={t('loading')} />
  const n = (v: number) => v.toLocaleString(locale)
  const width = compact ? 600 : 1000
  const height = compact ? 440 : 340
  const pad = compact
    ? { left: 70, right: 20, top: 16, bottom: 44 }
    : { left: 56, right: 16, top: 12, bottom: 30 }
  const points = data.points
  const found = points.filter((p) => p.position !== null).map((p) => p.position!)
  const missing = points.some((p) => p.position === null)
  // Positions: from just above the best to just below the worst, not found right of it.
  const low = Math.max(1, Math.min(...found, 100) - 1)
  const high = Math.min(100, Math.max(...found, low + 4) + 1)
  const end = high + (missing ? Math.max(2, (high - low) * 0.08) : 0)
  const x = (position: number | null) =>
    pad.left + (((position ?? end) - low) / Math.max(1, end - low)) * (width - pad.left - pad.right)
  // Volume on a log scale over the occupied decades.
  const volumes = points.map((p) => Math.max(1, p.volume))
  const bottom = Math.floor(Math.log10(Math.min(...volumes, 10)))
  const top = Math.max(bottom + 1, Math.ceil(Math.log10(Math.max(...volumes, 10))))
  const y = (volume: number) =>
    height -
    pad.bottom -
    ((Math.log10(Math.max(1, volume)) - bottom) / (top - bottom)) * (height - pad.top - pad.bottom)
  const dense = data.aggregated || points.length > denseFrom
  const cells: Spot[] = []
  if (dense) {
    const size = compact ? 26 : 22
    const grid = new Map<string, Spot>()
    for (const p of points) {
      const cx = Math.round(x(p.position) / size)
      const cy = Math.round(y(p.volume) / size)
      const key = cx + ':' + cy
      const cell = grid.get(key)
      if (cell) {
        cell.keywords += p.keywords
        cell.volume = Math.max(cell.volume, p.volume)
        cell.members.push(...p.top)
      } else
        grid.set(key, {
          x: cx * size,
          y: cy * size,
          position: p.position,
          volume: p.volume,
          keywords: p.keywords,
          members: [...p.top],
        })
    }
    cells.push(...grid.values())
    for (const cell of cells) cell.members.sort((a, b) => b.volume - a.volume)
  } else
    for (const p of points)
      cells.push({
        x: x(p.position),
        y: y(p.volume),
        position: p.position,
        volume: p.volume,
        keywords: p.keywords,
        members: [...p.top],
      })
  const biggest = Math.max(1, ...cells.map((c) => c.keywords))
  const radius = (c: Spot) =>
    c.keywords > 1 ? 5 + (compact ? 11 : 9) * Math.sqrt(c.keywords / biggest) : 5
  const marks = [1, 3, 10, 20, 30, 50, 75, 100].filter(
    (p) => p >= low && p <= high && (!missing || x(p) < width - pad.right - (compact ? 170 : 110)),
  )
  const label = (c: Spot) => {
    const single = c.keywords === 1 ? c.members[0] : undefined
    return (
      (single ? single.phrase : t('rkScatterGroup', { count: c.keywords })) +
      ' · ' +
      (c.position === null ? t('rkScatterNone') : t('rkHeatPosition', { position: c.position })) +
      ' · ' +
      t('rkScatterVolume', { volume: n(c.volume) })
    )
  }
  return (
    <div
      className={'rk-scatter' + (compact ? ' compact' : '')}
      onPointerLeave={() => setHover(undefined)}
    >
      {points.length ? (
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('rkScatterCaption')}>
          {Array.from({ length: top - bottom + 1 }, (_, k) => 10 ** (bottom + k)).map((v) => (
            <g key={v} className="rk-scatter-grid">
              <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text x={pad.left - 8} y={y(v) + 4} textAnchor="end">
                {n(v)}
              </text>
            </g>
          ))}
          {marks.map((p) => (
            <g key={p} className="rk-scatter-grid">
              <line x1={x(p)} x2={x(p)} y1={pad.top} y2={height - pad.bottom} />
              <text x={x(p)} y={height - (compact ? 14 : 10)} textAnchor="middle">
                {p}
              </text>
            </g>
          ))}
          {missing && (
            <text
              className="rk-scatter-axis"
              x={width - pad.right}
              y={height - (compact ? 14 : 10)}
              textAnchor="end"
            >
              {t('rkScatterNone')}
            </text>
          )}
          {cells.map((c, i) => {
            const single = c.keywords === 1 ? c.members[0] : undefined
            return (
              <g key={i} className={'rk-dot' + (hover === c ? ' on' : '')}>
                <circle
                  className={'rk-dot-' + kindOf(c.position)}
                  cx={c.x}
                  cy={c.y}
                  r={radius(c)}
                  onPointerEnter={() => setHover(c)}
                  onClick={single && open ? () => open(single) : undefined}
                >
                  <title>{label(c)}</title>
                </circle>
                {dense && c.keywords > 1 && radius(c) >= 10 && (
                  <text className="rk-dot-count" x={c.x} y={c.y + 4} textAnchor="middle">
                    {n(c.keywords)}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      ) : (
        <p className="sub rk-empty-list">{t('rkScatterEmpty')}</p>
      )}
      {hover && (
        <div className={'rk-scatter-tip' + (hover.x > width / 2 ? ' left' : '')} role="tooltip">
          <b>{label(hover)}</b>
          {hover.keywords > 1 &&
            hover.members.slice(0, 5).map((m) => (
              <span key={m.id}>
                <bdi>{m.phrase}</bdi>
                <span className="rk-num">
                  {m.position ?? '–'} · {n(m.volume)}
                </span>
              </span>
            ))}
        </div>
      )}
      <div className="rk-scatter-foot">
        <HeatLegend />
        <span className="sub">
          {t('rkScatterCount', { plotted: n(data.plotted), missing: n(data.withoutVolume) })}
        </span>
      </div>
    </div>
  )
}
