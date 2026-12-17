import { Button, Loading, Table } from '@crawlfoundry/ui'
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

export function heatText(cell: Cell) {
  if (!cell) return ''
  return cell.position === null ? '>' + cell.depth : String(cell.position)
}
export function HeatCell({ cell, title, own }: { cell: Cell; title: string; own?: boolean }) {
  const kind = !cell ? 'none' : cell.class === 'beyond' ? 'notFound' : cell.class
  return (
    <td className={'rk-heat-cell heat-' + kind + (own ? ' own' : '')} title={title}>
      <span>{heatText(cell)}</span>
    </td>
  )
}
export function HeatLegend() {
  const { t } = usePage()
  return (
    <ul className="rk-heat-legend" aria-label={t('rkHeatLegend')}>
      {heatClasses.map(([kind, label]) => (
        <li key={kind}>
          <i className={'heat-' + kind} aria-hidden="true" />
          {t(label)}
        </li>
      ))}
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
                return (
                  <HeatCell
                    key={c.from}
                    cell={cell}
                    title={
                      row.phrase +
                      ' · ' +
                      label(c) +
                      ' · ' +
                      (cell ? t('rkHeatPosition', { position: heatText(cell) }) : t('rkHeatNone'))
                    }
                  />
                )
              })}
            </tr>
          ))}
        </tbody>
      </Table>
      <HeatLegend />
    </div>
  )
}

// Position x search volume of the selection. Not found sits beyond 100,
// aggregated cells grow with their number of keywords.
export function Scatter({ data, error }: { data: RankingScatter | undefined; error: unknown }) {
  const { t, locale } = usePage()
  if (error) return <p className="sub rk-empty-list">{t(errorLabel(error))}</p>
  if (!data) return <Loading label={t('loading')} />
  const n = (v: number) => v.toLocaleString(locale)
  const width = 1000
  const height = 320
  const pad = { left: 56, right: 16, top: 12, bottom: 30 }
  const most = Math.max(10, ...data.points.map((p) => p.volume))
  const top = Math.ceil(Math.log10(most))
  const x = (position: number | null) =>
    pad.left + ((Math.min(position ?? 106, 106) - 1) / 105) * (width - pad.left - pad.right)
  const y = (volume: number) =>
    height - pad.bottom - (Math.log10(Math.max(1, volume)) / top) * (height - pad.top - pad.bottom)
  const biggest = Math.max(1, ...data.points.map((p) => p.keywords))
  return (
    <div className="rk-scatter">
      {data.points.length ? (
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t('rkScatterCaption')}>
          {Array.from({ length: top + 1 }, (_, k) => (
            <g key={k} className="rk-scatter-grid">
              <line x1={pad.left} x2={width - pad.right} y1={y(10 ** k)} y2={y(10 ** k)} />
              <text x={pad.left - 8} y={y(10 ** k) + 4} textAnchor="end">
                {n(10 ** k)}
              </text>
            </g>
          ))}
          {[1, 10, 20, 50, 100].map((p) => (
            <g key={p} className="rk-scatter-grid">
              <line x1={x(p)} x2={x(p)} y1={pad.top} y2={height - pad.bottom} />
              <text x={x(p)} y={height - 10} textAnchor="middle">
                {p}
              </text>
            </g>
          ))}
          <text className="rk-scatter-axis" x={x(106)} y={height - 10} textAnchor="middle">
            {t('rkScatterNone')}
          </text>
          {data.points.map((p, i) => {
            const kind =
              p.position === null
                ? 'notFound'
                : p.position <= 3
                  ? 'top3'
                  : p.position <= 10
                    ? 'top10'
                    : p.position <= 20
                      ? 'top20'
                      : p.position <= 50
                        ? 'top50'
                        : 'top100'
            const text =
              (p.keyword?.phrase ?? t('rkScatterGroup', { count: p.keywords })) +
              ' · ' +
              (p.position === null
                ? t('rkScatterNone')
                : t('rkHeatPosition', { position: p.position })) +
              ' · ' +
              t('rkScatterVolume', { volume: n(p.volume) })
            return (
              <circle
                key={i}
                className={'rk-dot-' + kind}
                cx={x(p.position)}
                cy={y(p.volume)}
                r={data.aggregated ? 4 + 10 * Math.sqrt(p.keywords / biggest) : 5}
              >
                <title>{text}</title>
              </circle>
            )
          })}
        </svg>
      ) : (
        <p className="sub rk-empty-list">{t('rkScatterEmpty')}</p>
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
