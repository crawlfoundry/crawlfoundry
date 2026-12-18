import { useId, useState } from 'react'
import { FillBar, StackChart, Table, type ChartSource } from '@crawlfoundry/ui'
import type { ReportChart, ReportTable } from '@crawlfoundry/contracts/documents'
import { formatDay } from './analytics-labels.ts'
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
  const max = Math.max(1, ...known)
  const width = 600
  const height = 150
  const step = values.length > 1 ? width / (values.length - 1) : width
  const point = (v: number, i: number) => [i * step, height - 8 - (v / max) * (height - 24)] as const
  const shown = active ?? values.length - 1
  const current = values[shown]
  const format = (v: number | null | undefined) =>
    v === null || v === undefined ? '–' : v.toLocaleString(locale, { maximumFractionDigits: 1 })
  if (chart.kind === 'stack')
    return (
      <figure className="rp-chart" aria-label={title}>
        <StackChart
          title={title}
          columns={chart.labels.map((date, i) => ({
            date,
            values: chart.series.map((s) => s.values[i] ?? 0),
          }))}
          parts={chart.series.map((s) => s.name)}
          tick={(text) => label(text, locale)}
          display={(v) => format(v)}
        />
      </figure>
    )
  if (chart.kind === 'bars') {
    return (
      <figure className="rp-chart rp-bars" aria-label={title} data-viz={source}>
        {chart.labels.map((name, i) => {
          const v = values[i] ?? null
          return (
            <div key={i} className="rp-bar">
              <span>{label(name, locale)}</span>
              <FillBar ratio={(v ?? 0) / max} />
              <strong>{format(v)}</strong>
            </div>
          )
        })}
      </figure>
    )
  }
  const line = values
    .map((v, i) => (v === null ? null : point(v, i).join(',')))
    .filter(Boolean)
    .join(' ')
  const first = values.findIndex((v) => v !== null)
  const last = values.length - 1 - [...values].reverse().findIndex((v) => v !== null)
  const area = line && `${first * step},${height} ${line} ${last * step},${height}`
  return (
    <figure className="rp-chart" aria-label={title} data-viz={source}>
      <figcaption>
        <strong>{format(current)}</strong>
        <span>
          {series.name} · {label(chart.labels[shown] ?? '', locale)}
        </span>
      </figcaption>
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
        {area && <polygon points={area} fill={'url(#' + fill + ')'} />}
        <polyline className="rp-chart-line" points={line} fill="none" />
        {values.map((v, i) =>
          v === null ? null : (
            <rect
              key={i}
              x={i * step - step / 2}
              y={0}
              width={step}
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
      <div className="rp-chart-axis" aria-hidden="true">
        <span>{label(chart.labels[0] ?? '', locale)}</span>
        <span>{label(chart.labels.at(-1) ?? '', locale)}</span>
      </div>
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

export function ReportTableView({ table, caption }: { table: ReportTable; caption: string }) {
  return (
    <div className="rp-table">
      <Table caption={caption}>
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
      </Table>
    </div>
  )
}
