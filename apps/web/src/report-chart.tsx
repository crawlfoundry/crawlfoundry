import { useId, useState } from 'react'
import { FillBar, Share, Table, type ChartSource } from '@crawlfoundry/ui'
import type { ReportChart, ReportTable } from '@crawlfoundry/contracts/documents'
import { formatDay } from './analytics-labels.ts'
import { reportText } from '@crawlfoundry/contracts/shared-reports'
import type { Locale } from './messages.ts'

const day = /^\d{4}-\d{2}-\d{2}$/
const label = (text: string, locale: Locale) => (day.test(text) ? formatDay(text, locale) : text)

// A frozen report chart: hover or focus shows the stored number of each point. The
// source gives it the colour that figure has everywhere in the product.
export function ReportChartView({
  chart,
  locale,
  title,
  source,
}: {
  chart: ReportChart
  locale: Locale
  title: string
  source?: ChartSource | undefined
}) {
  const [active, setActive] = useState<number>()
  const fill = useId()
  const series = chart.series[0]
  if (!series) return null
  const values = series.values
  const known = values.filter((v): v is number => v !== null)
  const highest = Math.max(1, ...known)
  // Half of an even number is whole. Counts such as clicks never show a decimal on the scale.
  const max = known.every(Number.isInteger) ? highest + (highest % 2) : highest
  const width = 600
  const height = 150
  const step = values.length > 1 ? width / (values.length - 1) : width
  const point = (v: number, i: number) => [i * step, height - 8 - (v / max) * (height - 24)] as const
  const shown = active ?? values.length - 1
  const current = values[shown]
  const format = (v: number | null | undefined) =>
    v === null || v === undefined ? '–' : v.toLocaleString(locale, { maximumFractionDigits: 1 })
  if (chart.kind === 'stack') return <StackView chart={chart} locale={locale} title={title} />
  if (chart.kind === 'bars') {
    return (
      <figure className="rp-chart rp-bars" aria-label={title} data-viz={source}>
        {chart.labels.map((name, i) => {
          const v = values[i] ?? null
          return (
            <div key={i} className="rp-bar">
              <span>{label(name, locale)}</span>
              <FillBar ratio={(v ?? 0) / highest} />
              <strong>{format(v)}</strong>
            </div>
          )
        })}
      </figure>
    )
  }
  const segments: { first: number; last: number; points: string[] }[] = []
  values.forEach((v, i) => {
    if (v === null) return
    const segment = segments.at(-1)
    const xy = point(v, i).join(',')
    if (segment && segment.last === i - 1) {
      segment.last = i
      segment.points.push(xy)
    } else segments.push({ first: i, last: i, points: [xy] })
  })
  return (
    <figure className="rp-chart" aria-label={title} data-viz={source}>
      <figcaption>
        <strong>{format(current)}</strong>
        <span>
          {series.name} · {label(chart.labels[shown] ?? '', locale)}
        </span>
      </figcaption>
      <div className="rp-chart-plot">
        <span className="rp-chart-scale" aria-hidden="true">
          <span>{format(max)}</span>
          <span>{format(max / 2)}</span>
          <span>0</span>
        </span>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          onMouseLeave={() => setActive(undefined)}
        >
          <defs>
            <linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
              <stop className="rp-chart-stop" offset="0" stopOpacity={0.42} />
              <stop className="rp-chart-stop" offset="1" stopOpacity={0} />
            </linearGradient>
          </defs>
          {segments.map(({ first, last, points }) => {
            const line = points.join(' ')
            if (first === last)
              return (
                <circle
                  key={first}
                  className="rp-chart-dot"
                  cx={first * step}
                  cy={point(values[first]!, first)[1]}
                  r={4}
                />
              )
            return (
              <g key={first}>
                <polygon
                  points={[first * step + ',' + height, line, last * step + ',' + height].join(' ')}
                  fill={'url(#' + fill + ')'}
                />
                <polyline className="rp-chart-line" points={line} fill="none" />
              </g>
            )
          })}
          {values.map((v, i) =>
            v === null ? null : (
              <rect
                key={i}
                x={Math.max(0, (i - 0.5) * step)}
                y={0}
                width={Math.min(width, (i + 0.5) * step) - Math.max(0, (i - 0.5) * step)}
                height={height}
                className={'rp-chart-hit' + (i === shown ? ' on' : '')}
                tabIndex={0}
                role="img"
                aria-label={label(chart.labels[i] ?? '', locale) + ': ' + format(v)}
                onMouseEnter={() => setActive(i)}
                onFocus={() => setActive(i)}
              />
            ),
          )}
          {current !== null && current !== undefined && (
            <circle
              className="rp-chart-dot"
              cx={point(current, shown)[0]}
              cy={point(current, shown)[1]}
              r={4}
            />
          )}
        </svg>
      </div>
      <div className="rp-chart-axis" aria-hidden="true">
        <span>{label(chart.labels[0] ?? '', locale)}</span>
        {chart.labels.length > 2 && (
          <span>{label(chart.labels[Math.floor(chart.labels.length / 2)] ?? '', locale)}</span>
        )}
        <span>{label(chart.labels.at(-1) ?? '', locale)}</span>
      </div>
    </figure>
  )
}

// Position groups of the rankings, in the order of the stored series. The same ladder
// colours as the ranking distribution in the rankings area (heat-*).
const ladder = ['top3', 'top10', 'top20', 'top50', 'notFound'] as const
// Stacked columns that read without hover: a value scale, counts in the segments, a day
// under every column and a legend with the newest values, so print and public copies
// show which colour is which group.
function StackView({ chart, locale, title }: { chart: ReportChart; locale: Locale; title: string }) {
  const n = (v: number) => v.toLocaleString(locale)
  const totals = chart.labels.map((_, i) => chart.series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0))
  const total = Math.max(1, ...totals)
  const width = 600
  const height = 220
  const pad = { left: 44, right: 8, top: 8, bottom: 24 }
  const plot = height - pad.top - pad.bottom
  const slot = (width - pad.left - pad.right) / Math.max(1, chart.labels.length)
  const bar = Math.max(10, Math.min(64, slot * 0.55))
  const left = (i: number) => pad.left + slot * i + (slot - bar) / 2
  const y = (v: number) => pad.top + plot - (v / total) * plot
  const grid = [0, 0.5, 1].map((f) => Math.round(f * total))
  const last = chart.labels.length - 1
  return (
    <figure className="rp-chart rp-stack" aria-label={title}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={title}>
        {grid.map((v) => (
          <g key={v} className="rk-scatter-grid">
            <line x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
            <text x={pad.left - 8} y={y(v) + 4} textAnchor="end">
              {n(v)}
            </text>
          </g>
        ))}
        {chart.labels.map((day, i) => {
          let at = 0
          return (
            <g key={i}>
              {chart.series.map((s, k) => {
                const value = s.values[i] ?? 0
                const h = (value / total) * plot
                at += value
                const heat = ladder[k] ?? 'top50'
                return h > 0 ? (
                  <g key={k}>
                    <rect
                      className={'rk-dist-bar heat-' + heat}
                      x={left(i)}
                      y={y(at)}
                      width={bar}
                      height={Math.max(1, h - 1)}
                    >
                      <title>{s.name + ': ' + n(value)}</title>
                    </rect>
                    {h >= 14 && bar >= 24 && (
                      <text
                        className={'rk-dist-count heat-' + heat}
                        x={left(i) + bar / 2}
                        y={y(at) + h / 2 + 4}
                        textAnchor="middle"
                      >
                        {n(value)}
                      </text>
                    )}
                  </g>
                ) : null
              })}
              <text className="rk-dist-day" x={left(i) + bar / 2} y={height - 6} textAnchor="middle">
                {label(day, locale)}
              </text>
            </g>
          )
        })}
      </svg>
      <ul className="rp-legend">
        {chart.series.map((s, k) => (
          <li key={k}>
            <i className={'heat-' + (ladder[k] ?? 'top50')} aria-hidden="true" />
            {s.name}
            <b>{n(s.values[last] ?? 0)}</b>
          </li>
        ))}
      </ul>
    </figure>
  )
}

// Change columns store a signed value where plus is better (for positions the places
// gained). They show as the product's delta chip.
const signedValue = /^([+\-\u2212])\s?(\d.*)$/
function Cell({ text }: { text: string }) {
  const match = signedValue.exec(text)
  if (!match) return <bdi>{text}</bdi>
  const up = match[1] === '+'
  return (
    <span className={'kt-delta ' + (up ? 'up' : 'down')}>
      {up ? '▲' : '▼'}
      {match[2]}
    </span>
  )
}

// A chart of two series holds the figures of the table before and after, row by row.
export const comparesRows = (chart: ReportChart, table: ReportTable) =>
  chart.kind === 'bars' &&
  chart.series.length === 2 &&
  chart.labels.length === table.rows.length &&
  table.columns.length === 5

// Every row shows its two figures as bars. Without them it says why.
function ComparedRows({
  table,
  chart,
  language,
}: {
  table: ReportTable
  chart: ReportChart
  language: Locale
}) {
  const [name, before, after, change] = table.columns
  const [first, second] = chart.series
  const highest = Math.max(1, ...chart.series.flatMap(({ values }) => values.map((v) => v ?? 0)))
  const bar = (label: string | undefined, value: number, now?: boolean) => (
    <span className={now ? 'now' : undefined}>
      <span className="sr">{label}</span>
      <Share className="rp-bar" value={(value / highest) * 100} />
      <b>{value.toLocaleString(language)}</b>
    </span>
  )
  return (
    <>
      <thead>
        <tr>
          <th scope="col">{name}</th>
          <th scope="col" className="rp-pair-key">
            <span>
              <i aria-hidden="true" />
              {before}
            </span>
            <span className="now">
              <i aria-hidden="true" />
              {after}
            </span>
          </th>
          <th scope="col" className="num">
            {change}
          </th>
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, i) => {
          const a = first?.values[i] ?? null
          const b = second?.values[i] ?? null
          return (
            <tr key={i}>
              <td>
                <bdi>{row[0]}</bdi>
              </td>
              <td>
                {a === null || b === null ? (
                  <span className="sub">{row[4]}</span>
                ) : (
                  <span className="rp-pair">
                    {bar(before, a)}
                    {bar(after, b, true)}
                  </span>
                )}
              </td>
              <td className="num">
                <Cell text={row[3] ?? '–'} />
              </td>
            </tr>
          )
        })}
      </tbody>
    </>
  )
}

function PlainRows({ table }: { table: ReportTable }) {
  return (
    <>
      <thead>
        <tr>
          {table.columns.map((c, i) => (
            <th key={i} scope="col" className={table.numeric.includes(i) ? 'num' : undefined}>
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, r) => (
          <tr key={r}>
            {row.map((cell, i) => (
              <td key={i} className={table.numeric.includes(i) ? 'num' : undefined}>
                {table.numeric.includes(i) ? <Cell text={cell} /> : <bdi>{cell}</bdi>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </>
  )
}

export function ReportTableView({
  table,
  chart,
  caption,
  language,
}: {
  table: ReportTable
  // Its figures stand in the rows (comparesRows).
  chart?: ReportChart | undefined
  caption: string
  language: Locale
}) {
  return (
    <div className="rp-table">
      <Table caption={caption}>
        {chart ? <ComparedRows {...{ table, chart, language }} /> : <PlainRows table={table} />}
      </Table>
      {table.total && table.total > table.rows.length && (
        <small>
          {reportText(language)('rsTableCount', { shown: table.rows.length, total: table.total })}
        </small>
      )}
    </div>
  )
}
